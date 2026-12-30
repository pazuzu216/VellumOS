// @ts-nocheck
import fs from "fs";
import path from "path";
import https from "https";
import { withRollBudget } from "../../shared/src/rng/roll-budget";
import express from "express";
import session from "express-session";
import cors from "cors";
import compression from "compression";
import {
  CardService,
  FortuneStore,
  RngService,
  SessionStore,
  sharedPlaceholder,
} from "../../shared/src/index";
import { createTerningRouter, verifyUserCredentials, getRegisteredUsers, getUserQuota, getUserGroups, getGameSessionSwitchDiagnostics, isSlUsername } from "./routes/terningRouter";
import { createWebDAVMiddleware } from "./services/webdavService";
import { openUploadSpace, saveUploadedFile, startUploadTempCleanup, UploadSaveError } from "./services/uploadSaveService";
import { activeUploadTempFiles, UploadSpace, UploadSpaceError } from "./services/uploadSpace";
import { pipeline } from "stream/promises";
import { configuredByteLimit, ContentReadError, createReadSlots, MiB, readProxyBody } from "./services/boundedContentRead";
import { isPathInside, requirePortableRelativePath } from "./services/hostileContentPolicy";
import {
  decodePublicWebPath, getPublicWebOrigin, isOpaqueBrowserOrigin, isPublicWebPage,
  PUBLIC_WEB_PREVIEW_PATH, PublicWebPreviewGrants, resolvePublicWebFile, sendPublicWebViewer,
  setPublicWebFileHeaders, WEB_PROXY_VERSION, WEB_PROXY_VERSION_HEADER,
} from "./services/publicWebContent";
import { publicFileOperationGate, getPublicFileOperationQueueState, getWebSocketFileOperationQueueState } from "./services/publicFileOperationQueue";
import { classifyFuploadQueuePriority } from "./services/fuploadQueuePriority";
import { mapSnapshotLookupService } from "./services/mapSnapshotLookupService";
import { getMapSnapshotRetentionCapabilities, scheduleMapSnapshotRetentionForUpload } from "./services/mapSnapshotRetentionService";
import { getDirectoryListQueueState } from "./services/safeDirectoryList";
import { PersistentFortuneStore } from "./services/persistentFortuneStore";
import { BroadcastConfigStore, applyGlobalBroadcast } from "./services/broadcastConfigStore";
import { TokenSnapshotStore, TokenSnapshotType } from "./services/tokenSnapshotStore";
import { UdpDiceClient } from "./services/udpDiceClient";
import { startUdpEntropyWorker } from "./services/udpEntropyWorker";
import { YearZeroBridge } from "./services/yearZeroBridge";
import { TokenLibrary } from "./services/tokenLibrary";
import { LegacyTokenService } from "./services/legacyTokenService";
import { AudioEntropyService } from "./services/audioEntropyService";
import { WebSocketService } from "./services/websocketService";
import { getBrowserRequestPolicy, classifyLegacyCommand, type BrowserRequestPolicy } from "./services/browserRequestPolicy";
import { TransferLimitStore } from "./services/transferLimitStore";
import { RefreshTokenStore } from "./services/refreshTokenStore";
import { JourneyAuditService } from "./services/journeyAuditService";
import { PersistentSessionStore } from "./services/persistentSessionStore";
import { OperationalHealthService } from "./services/operationalHealthService";
import { GoogleDriveService } from "./services/googleDriveService";
import { VerifiableEntropyCoordinator } from "./services/verifiableEntropyCoordinator";
import { ShakeEntropyService } from "./services/shakeEntropyService";
import { RollLogService } from "./services/rollLogService";
import { ensureAtomicFileRecovery, getAtomicFileStorageState } from "./services/atomicFileWrite";
import { createGoogleDriveRouter } from "./routes/googleDriveRouter";
import { loadConfig, loadSessionSecret, requireAdminPassword, resolveConfigPath } from "./config";
import multer from "multer";
import os from "os";
import { randomBytes, timingSafeEqual } from "crypto";
import { ControlledServerShutdown } from "./services/controlledServerShutdown";
import {
  SafeStartupService,
  createTrackedHttpServer,
  planStartupPorts,
  probeExternalHttpService,
  runSafeStartupPreflight,
} from "./services/safeStartupService";
import { fetchXcResource, XcApiError } from "./services/xcApiService";
import {
  findPublishedRoomManifest,
  findPublishedRoomManifests,
  normalizePublishedRoomId,
} from "./services/publicRoomManifestService";
import {
  RuntimeDeploymentProfile,
  resolveDeploymentProfile,
} from "./services/deploymentProfile";

// Load configuration from config.json (with env var overrides)
const config = loadConfig();
if (process.env.TSIM_SKIP_AUTO_START !== "true") {
  if (!config.accountStore) {
    requireAdminPassword(config.gmPassword);
    console.warn("Legacy settings: run the offline upgrade to migrate credentials and review network access.");
  } else {
    const users = JSON.parse(fs.readFileSync(resolveConfigPath(path.join(config.dataRoot, "users.json")), "utf8"));
    if (!Array.isArray(users) || !users.some(u => u.username === "SL" && u.isSL && u.passwordHash))
      throw Error("Missing SL account. Restore the account store from backup.");
    if (!config.network?.playerHost || !config.network.adminHost) throw Error("Missing network settings");
  }
}
const withWebProxyReadSlot = createReadSlots(4, "WEB_PROXY_BUSY");
const runtimeDeploymentProfile = resolveDeploymentProfile(config.deploymentProfile);
const serverProcessStartedAt = Date.now();

function resolveWatchdogStateFilePath(): string {
  if (process.env.TSIM_WATCHDOG_STATE_FILE) {
    return path.resolve(process.env.TSIM_WATCHDOG_STATE_FILE);
  }
  for (const startPath of [process.cwd(), __dirname]) {
    let current = path.resolve(startPath);
    for (let depth = 0; depth < 8; depth += 1) {
      if (fs.existsSync(path.join(current, "scripts", "tsim-watchdog.cjs"))) {
        return path.join(current, "logs", "tsim-watchdog-state.json");
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return path.resolve(process.cwd(), "logs", "tsim-watchdog-state.json");
}

type SharedServices = {
  sessionStore: SessionStore;
  cardService: CardService;
  rngService: RngService;
  fortuneStore: FortuneStore;
  tokenSnapshotStore: TokenSnapshotStore;
  rollLogService?: RollLogService;
};

function setLegacyStaticHeaders(res: express.Response, filePath: string) {
  const lowerPath = filePath.toLowerCase();
  if (lowerPath.endsWith(".json.br")) {
    res.set("Content-Type", "application/json; charset=utf-8");
    res.set("Content-Encoding", "br");
    res.set("Vary", "Accept-Encoding");
    return;
  }
  if (lowerPath.endsWith(".ztxt") || lowerPath.endsWith(".zjs") || lowerPath.endsWith(".zcss") || lowerPath.endsWith(".ztoken") || lowerPath.endsWith(".zhtml")) {
    res.set("Content-Type", "text/plain; charset=utf-8");
  }
}

const LEGACY_STATIC_MEMORY_CACHE_MAX_FILE_BYTES = 4 * 1024 * 1024;
const LEGACY_STATIC_MEMORY_CACHE_MAX_TOTAL_BYTES = 48 * 1024 * 1024;
const legacyStaticMemoryCache = new Map<string, { body: Buffer; filePath: string }>();
const legacyStaticMemoryReads = new Map<string, Promise<{ body: Buffer; filePath: string } | null>>();
let legacyStaticMemoryCacheBytes = 0;

function cacheableLegacyStaticExtension(filePath: string): boolean {
  return /\.(?:js|css|json|wasm|woff2?|ttf|otf)$/i.test(filePath);
}

function resolveLegacyStaticAsset(root: string, requestPath: string): string | null {
  let decoded = "";
  try {
    decoded = decodeURIComponent(String(requestPath || ""));
  } catch (_error) {
    return null;
  }
  const relative = decoded.replace(/^[/\\]+/, "");
  if (!relative || relative.includes("\0")) return null;
  const absolute = path.resolve(root, relative);
  const relation = path.relative(path.resolve(root), absolute);
  if (!relation || relation.startsWith("..") || path.isAbsolute(relation)) return null;
  return absolute;
}

function rememberLegacyStaticAsset(key: string, value: { body: Buffer; filePath: string }): void {
  if (value.body.length > LEGACY_STATIC_MEMORY_CACHE_MAX_FILE_BYTES) return;
  const previous = legacyStaticMemoryCache.get(key);
  if (previous === value) return;
  if (previous) {
    legacyStaticMemoryCache.delete(key);
    legacyStaticMemoryCacheBytes -= previous.body.length;
  }
  while (
    legacyStaticMemoryCache.size > 0 &&
    legacyStaticMemoryCacheBytes + value.body.length > LEGACY_STATIC_MEMORY_CACHE_MAX_TOTAL_BYTES
  ) {
    const oldestKey = legacyStaticMemoryCache.keys().next().value as string | undefined;
    if (!oldestKey) break;
    const oldest = legacyStaticMemoryCache.get(oldestKey);
    legacyStaticMemoryCache.delete(oldestKey);
    legacyStaticMemoryCacheBytes = Math.max(0, legacyStaticMemoryCacheBytes - (oldest?.body.length || 0));
  }
  legacyStaticMemoryCache.set(key, value);
  legacyStaticMemoryCacheBytes += value.body.length;
}

function serveVersionedLegacyStaticFromMemory(root: string): express.RequestHandler {
  return async (req, res, next) => {
    if ((req.method !== "GET" && req.method !== "HEAD") || req.headers.range) return next();
    const version = typeof req.query.v === "string" ? req.query.v.trim() : "";
    if (!version) return next();
    const filePath = resolveLegacyStaticAsset(root, req.path);
    if (!filePath || !cacheableLegacyStaticExtension(filePath)) return next();
    const key = `${filePath}\0${version}`;
    let cached = legacyStaticMemoryCache.get(key) || null;
    if (!cached) {
      let read = legacyStaticMemoryReads.get(key);
      if (!read) {
        read = fs.promises.stat(filePath).then(async (stat) => {
          if (!stat.isFile() || stat.size > LEGACY_STATIC_MEMORY_CACHE_MAX_FILE_BYTES) return null;
          return { body: await fs.promises.readFile(filePath), filePath };
        }).catch(() => null).finally(() => {
          legacyStaticMemoryReads.delete(key);
        });
        legacyStaticMemoryReads.set(key, read);
      }
      cached = await read;
      if (!cached) return next();
      rememberLegacyStaticAsset(key, cached);
    }
    setLegacyStaticHeaders(res, cached.filePath);
    res.type(cached.filePath);
    res.set("Cache-Control", "public, max-age=31536000, immutable");
    res.set("Content-Length", String(cached.body.length));
    if (req.method === "HEAD") return res.status(200).end();
    return res.status(200).send(cached.body);
  };
}

function readRequestCookie(req: express.Request, name: string): string {
  const rawCookie = String(req.headers.cookie || "");
  if (!rawCookie || !name) return "";
  const prefix = `${name}=`;
  for (const part of rawCookie.split(";")) {
    const trimmed = part.trim();
    if (!trimmed.startsWith(prefix)) continue;
    try {
      return decodeURIComponent(trimmed.slice(prefix.length));
    } catch (_err) {
      return trimmed.slice(prefix.length);
    }
  }
  return "";
}

function normalizeLaunchTargetPreference(value: string): "vellumos" | "vtt" | "" {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "vellumos") return "vellumos";
  if (raw === "vtt" || raw === "lobby") return "vtt";
  return "";
}

function normalizeLaunchUsername(value: unknown): string {
  return String(value || "").trim().toLowerCase();
}

function findEntropyAgentPackageZip(): string {
  const candidates = [
    path.resolve(process.cwd(), "dist-package", "entropy-agent.zip"),
    path.resolve(__dirname, "..", "..", "..", "dist-package", "entropy-agent.zip"),
    path.resolve(__dirname, "..", "..", "..", "..", "..", "..", "dist-package", "entropy-agent.zip"),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return "";
}

function getPublicRequestOrigin(req: express.Request): string {
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  const proto = forwardedProto || req.protocol || "http";
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  return `${proto}://${host || "127.0.0.1"}`;
}

function psSingleQuoted(value: string): string {
  return String(value || "").replace(/'/g, "''");
}

function toEntropyAgentWebSocketUrl(origin: string): string {
  const url = new URL(origin || "http://127.0.0.1");
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/api/entropy/agent";
  url.search = "";
  url.hash = "";
  return url.toString();
}

function buildEntropyAgentBootstrapScript(origin: string, pairingSecret = ""): string {
  const packageUrl = `${origin.replace(/\/+$/, "")}/api/entropy/agent-package.zip`;
  const serverUrl = toEntropyAgentWebSocketUrl(origin);
  return `# TSim Entropy Agent bootstrap installer
param(
  [string]$InstallDir = "$env:USERPROFILE\\TSim\\entropy-agent",
  [switch]$NoRepair,
  [switch]$NoStart
)
$ErrorActionPreference = "Stop"
$PackageUrl = '${psSingleQuoted(packageUrl)}'
$ServerUrl = '${psSingleQuoted(serverUrl)}'
$PairingSecret = '${psSingleQuoted(pairingSecret)}'
$TempZip = Join-Path $env:TEMP ("tsim-entropy-agent-" + [guid]::NewGuid().ToString() + ".zip")
$StageDir = Join-Path $env:TEMP ("tsim-entropy-agent-stage-" + [guid]::NewGuid().ToString())
Add-Type -AssemblyName System.IO.Compression.FileSystem
function Stop-ExistingEntropyAgentGui {
  param([int]$Port = 18190)
  $connections = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  foreach ($connection in $connections) {
    $owner = [int]$connection.OwningProcess
    if ($owner -le 0 -or $owner -eq $PID) { continue }
    $processInfo = Get-CimInstance Win32_Process -Filter "ProcessId = $owner" -ErrorAction SilentlyContinue
    $commandLine = [string]$processInfo.CommandLine
    if ($commandLine -match '(?i)entropy-agent' -and $commandLine -match '(?i)(index\\.js|start-gui|node)') {
      Write-Host "Stopping existing TSim Entropy Agent GUI on 127.0.0.1:$Port (PID $owner)"
      Stop-Process -Id $owner -Force -ErrorAction SilentlyContinue
      Start-Sleep -Milliseconds 500
    } else {
      Write-Warning "Port 127.0.0.1:$Port is in use by another process and was not stopped: $commandLine"
    }
  }
}
Stop-ExistingEntropyAgentGui
function Get-ExpectedPackageLength {
  try {
    $Head = Invoke-WebRequest -UseBasicParsing -Method Head -Uri $PackageUrl -TimeoutSec 60
    $RawLength = $Head.Headers["Content-Length"]
    if ($RawLength -is [array]) { $RawLength = $RawLength[0] }
    $Parsed = [int64]0
    if ([int64]::TryParse([string]$RawLength, [ref]$Parsed)) { return $Parsed }
  } catch {
    Write-Warning ("Could not read package Content-Length: " + $_.Exception.Message)
  }
  return [int64]0
}
function Test-EntropyAgentZip {
  param([string]$Path, [int64]$ExpectedLength)
  if (!(Test-Path -LiteralPath $Path)) { return $false }
  $Item = Get-Item -LiteralPath $Path
  if ($Item.Length -lt 1048576) {
    Write-Warning ("Downloaded package is too small to be entropy-agent.zip: " + $Item.Length + " bytes")
    return $false
  }
  if ($ExpectedLength -gt 0 -and $Item.Length -ne $ExpectedLength) {
    Write-Warning ("Downloaded package size mismatch. Expected " + $ExpectedLength + " bytes, got " + $Item.Length + " bytes.")
    return $false
  }
  $Zip = $null
  try {
    $Zip = [System.IO.Compression.ZipFile]::OpenRead($Path)
    $HasAgentFolder = $false
    foreach ($Entry in $Zip.Entries) {
      $EntryName = [string]$Entry.FullName
      if ($EntryName -like "entropy-agent/*" -or $EntryName -like "entropy-agent\\*") {
        $HasAgentFolder = $true
        break
      }
    }
    if (!$HasAgentFolder) {
      Write-Warning "Downloaded zip did not contain entropy-agent/ or entropy-agent\\."
      return $false
    }
    return $true
  } catch {
    Write-Warning ("Downloaded package is not a valid zip: " + $_.Exception.Message)
    return $false
  } finally {
    if ($Zip) { $Zip.Dispose() }
  }
}
function Download-EntropyAgentPackage {
  $ExpectedLength = Get-ExpectedPackageLength
  for ($Attempt = 1; $Attempt -le 4; $Attempt++) {
    if (Test-Path -LiteralPath $TempZip) { Remove-Item -LiteralPath $TempZip -Force -ErrorAction SilentlyContinue }
    Write-Host ("Downloading TSim Entropy Agent from " + $PackageUrl + " (attempt " + $Attempt + "/4)")
    try {
      Invoke-WebRequest -UseBasicParsing -Uri $PackageUrl -OutFile $TempZip -TimeoutSec 300
    } catch {
      Write-Warning ("Download failed: " + $_.Exception.Message)
    }
    if (Test-EntropyAgentZip -Path $TempZip -ExpectedLength $ExpectedLength) { return }
    Start-Sleep -Seconds ([Math]::Min(2 * $Attempt, 8))
  }
  throw "Downloaded entropy-agent.zip was incomplete or corrupt after 4 attempts. Delete any old installer and download a fresh CMD installer from Entropy Admin."
}
Download-EntropyAgentPackage
if (Test-Path -LiteralPath $StageDir) { Remove-Item -LiteralPath $StageDir -Recurse -Force }
New-Item -ItemType Directory -Path $StageDir -Force | Out-Null
[System.IO.Compression.ZipFile]::ExtractToDirectory($TempZip, $StageDir)
$SourceDir = Join-Path $StageDir "entropy-agent"
if (!(Test-Path -LiteralPath $SourceDir)) { throw "Package did not contain entropy-agent folder" }
New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
$ExistingConfig = Join-Path $InstallDir "entropy-agent.json"
if (Test-Path -LiteralPath $ExistingConfig) {
  Copy-Item -LiteralPath $ExistingConfig -Destination (Join-Path $env:TEMP "entropy-agent.json.backup") -Force
  Write-Host "Keeping existing entropy-agent.json"
}
Get-ChildItem -LiteralPath $InstallDir -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -ine "entropy-agent.json" } | ForEach-Object {
  Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
}
Get-ChildItem -LiteralPath $SourceDir -Force | ForEach-Object {
  if ($_.Name -ieq "entropy-agent.json" -and (Test-Path -LiteralPath $ExistingConfig)) {
    Write-Host "Skipped packaged entropy-agent.json"
  } else {
    Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $InstallDir $_.Name) -Recurse -Force
  }
}
Set-Location -LiteralPath $InstallDir
Write-Host "Installed to $InstallDir"
function Invoke-AgentNode {
  param([Parameter(ValueFromRemainingArguments=$true)][string[]]$NodeArgs)
  powershell -NoProfile -ExecutionPolicy Bypass -File ".\\node-run.ps1" @NodeArgs
}
function Ensure-AgentNode {
  Invoke-AgentNode "--version"
  $CheckExit = [int]$LASTEXITCODE
  if ($CheckExit -eq 9009) {
    Write-Host "Node.js is required for the entropy agent. Running packaged Node installer..."
    powershell -NoProfile -ExecutionPolicy Bypass -File ".\\install-node.ps1"
    Invoke-AgentNode "--version"
    $CheckExit = [int]$LASTEXITCODE
  }
  if ($CheckExit -ne 0) { throw "Node.js is not available for the entropy agent. Run install-node.cmd, then run start-gui.cmd." }
}
Ensure-AgentNode
if (!(Test-Path -LiteralPath ".\\entropy-agent.json")) {
  $SafeComputer = (($env:COMPUTERNAME -replace '[^A-Za-z0-9._-]', '-') -replace '-+', '-').Trim('-').ToLowerInvariant()
  if (!$SafeComputer) { $SafeComputer = "pc" }
  $CreatedConfig = $false
  for ($Attempt = 1; $Attempt -le 8; $Attempt++) {
    if (Test-Path -LiteralPath ".\\entropy-agent.json") {
      $CreatedConfig = $true
      break
    }
    $Suffix = ([guid]::NewGuid().ToString("N")).Substring(0, 8)
    $AgentId = "agent-$SafeComputer-$Suffix"
    Write-Host "Creating entropy-agent.json for $ServerUrl as $AgentId"
    Invoke-AgentNode "dist\\packages\\entropy-agent\\src\\index.js" "init" "--config" "entropy-agent.json" "--id" $AgentId "--server" $ServerUrl
    $InitExit = [int]$LASTEXITCODE
    if ($InitExit -eq 0 -and (Test-Path -LiteralPath ".\\entropy-agent.json")) {
      $CreatedConfig = $true
      break
    }
    Write-Warning "Agent config init attempt $Attempt failed with exit code $InitExit; retrying with a new id."
    if (Test-Path -LiteralPath ".\\entropy-agent.json") {
      $CreatedConfig = $true
      break
    }
  }
  if (!$CreatedConfig) { throw "agent config init failed after retries" }
} else {
  Write-Host "Existing entropy-agent.json kept."
}
if ($PairingSecret) {
  Write-Host "Pairing this agent with TSim..."
  $PairLabel = $env:COMPUTERNAME
  if (!$PairLabel) { $PairLabel = "Entropy Agent" }
  Invoke-AgentNode "dist\\packages\\entropy-agent\\src\\index.js" "pair" "--config" "entropy-agent.json" "--server" $ServerUrl "--pairing" $PairingSecret "--label" $PairLabel
  $PairExit = [int]$LASTEXITCODE
  if ($PairExit -ne 0) { throw "agent pairing failed with exit code $PairExit" }
}
if (!$NoRepair) {
  Write-Host "Checking packaged native audio modules for this PC/Node runtime..."
  powershell -ExecutionPolicy Bypass -File .\\install-windows.ps1 -SkipNativeRebuild
  $AudioCheckExit = [int]$LASTEXITCODE
  if ($AudioCheckExit -ne 0) {
    Write-Warning "Packaged native audio modules are not usable on this PC. Running native audio repair now..."
    powershell -ExecutionPolicy Bypass -File .\\install-windows.ps1
    $RepairExit = [int]$LASTEXITCODE
    if ($RepairExit -ne 0) {
      Write-Warning "Native audio repair exited with $RepairExit. Agent still works with OS crypto entropy, but Node direct audio is unavailable."
    }
  }
}
Write-Host ""
Write-Host "Quick audio diagnose:"
Invoke-AgentNode "dist\\packages\\entropy-agent\\src\\index.js" "audio-diagnose" | Out-Null
if (!$NoStart) {
  Write-Host "Starting local GUI..."
  Stop-ExistingEntropyAgentGui
  Start-Process -FilePath "cmd.exe" -ArgumentList "/k cd /d \`"$InstallDir\`" && start-gui.cmd"
}
Write-Host "Done."
`;
}

function buildEntropyAgentCmdInstaller(origin: string, pairingSecret = ""): string {
  const scriptUrl = `${origin.replace(/\/+$/, "")}/api/entropy/agent-install.ps1${pairingSecret ? `?pairing=${encodeURIComponent(pairingSecret)}` : ""}`;
  return `@echo off
setlocal
set "SCRIPT_URL=${scriptUrl.replace(/"/g, "")}"
set "SCRIPT_FILE=%TEMP%\\install-tsim-entropy-agent-%RANDOM%-%RANDOM%.ps1"
echo Downloading TSim Entropy Agent installer from:
echo   %SCRIPT_URL%
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; Invoke-WebRequest -UseBasicParsing -Uri '%SCRIPT_URL%' -OutFile '%SCRIPT_FILE%'"
if errorlevel 1 (
  echo.
  echo Download failed.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_FILE%"
set EXITCODE=%ERRORLEVEL%
echo.
if not "%EXITCODE%"=="0" echo Installer failed with exit code %EXITCODE%.
pause
exit /b %EXITCODE%
`;
}

function buildEntropyAgentBootstrapCommand(origin: string, pairingSecret = ""): string {
  const scriptUrl = `${origin.replace(/\/+$/, "")}/api/entropy/agent-install.ps1${pairingSecret ? `?pairing=${encodeURIComponent(pairingSecret)}` : ""}`;
  return `powershell -NoProfile -ExecutionPolicy Bypass -Command "$u='${psSingleQuoted(scriptUrl)}'; $f=Join-Path $env:TEMP 'install-tsim-entropy-agent.ps1'; Invoke-WebRequest -UseBasicParsing -Uri $u -OutFile $f; & powershell -NoProfile -ExecutionPolicy Bypass -File $f"`;
}

function readLaunchTargetPreferenceMap(req: express.Request): Record<string, "vellumos" | "vtt"> {
  const raw = readRequestCookie(req, "coc_launch_target_map");
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: Record<string, "vellumos" | "vtt"> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const userKey = normalizeLaunchUsername(key);
      const target = normalizeLaunchTargetPreference(String(value || ""));
      if (userKey && target) result[userKey] = target;
    }
    return result;
  } catch (_err) {
    return {};
  }
}

function getLaunchTargetPreference(
  req: express.Request,
  deploymentProfile: RuntimeDeploymentProfile = runtimeDeploymentProfile,
): "vellumos" | "vtt" {
  if (!deploymentProfile.features.vtt) return deploymentProfile.defaultLaunchTarget;

  const queryLaunch = typeof req.query.launch === "string" ? normalizeLaunchTargetPreference(req.query.launch) : "";
  if (queryLaunch) return queryLaunch;

  const sessionUser = normalizeLaunchUsername(req.session?.username);
  if (sessionUser) {
    const byUser = readLaunchTargetPreferenceMap(req);
    const userTarget = byUser[sessionUser];
    if (userTarget) return userTarget;
  }

  const cookieLaunch = normalizeLaunchTargetPreference(readRequestCookie(req, "coc_launch_target"));
  return cookieLaunch || "vellumos";
}

function buildVellumOsLaunchUrl(
  req: express.Request,
  deploymentProfile: RuntimeDeploymentProfile = runtimeDeploymentProfile,
): string {
  const target = new URL("/sheet/4/coc/225/", "http://local");
  target.searchParams.set("tsim_entry", "login");
  target.searchParams.set("deployment_profile", deploymentProfile.id);
  const keys = ["server", "mdvcversion", "clienthash", "navn", "room", "room_manifest"];
  for (const key of keys) {
    const value = req.query[key];
    if (typeof value === "string" && value.trim()) {
      target.searchParams.set(key, value.trim());
    }
  }
  return target.pathname + target.search;
}

export type AppOptions = {
  deploymentProfile?: RuntimeDeploymentProfile;
  browserRequestPolicy?: BrowserRequestPolicy;
  gmMode: boolean;
  gmProxyTarget?: string;
  gmPassword?: string;
  sessionSecret?: string;
  defaultGmName?: string;
  legacyRoot: string;
  legacyIndex: string;
  legacySlIndex: string;
  dataRoot: string;
  usersRoot?: string;  // User home directories root (Linux-style)
  shared?: SharedServices;
  broadcastStore: BroadcastConfigStore;
  tokenSnapshotStore: TokenSnapshotStore;
  yearZeroBridge?: YearZeroBridge;
  tokenService?: LegacyTokenService;
  tokenLibrary?: TokenLibrary;
  audioEntropyService?: AudioEntropyService;
  refreshTokenStore?: RefreshTokenStore;
  journeyAuditService?: JourneyAuditService;
  verifiableEntropyCoordinator?: VerifiableEntropyCoordinator;
  shakeEntropyService?: ShakeEntropyService;
  playerPort?: number;
  gmPort?: number;
  httpSessionStore?: session.Store;  // Shared express-session store for cross-port sessions
  debugStateProvider?: () => Record<string, any>;
  diagnosticReportProvider?: (id: string) => Record<string, any> | null | Promise<Record<string, any> | null>;
  reproducibleEventLogProvider?: (minutes: number) => Record<string, any>;
  vfsIntegrityRunProvider?: (reason: string) => Promise<Record<string, any>>;
  requestControlledShutdown?: (reason: string) => Promise<unknown>;
  controlledShutdownStatusProvider?: () => Record<string, any>;
  startupStatusProvider?: (includeSensitive?: boolean) => Record<string, any>;
  deepHealthProvider?: () => Record<string, any>;
};

// Resolve paths from config (relative to config.json location)
const legacyRoot = resolveConfigPath(config.legacyRoot);
const legacyIndex = path.join(legacyRoot, "index_rp.html");
const legacySlIndex = path.join(legacyRoot, "index_sl.html");
const gmPassword = config.gmPassword;
const defaultGmName = config.defaultGmName;
const dataRoot = resolveConfigPath(config.dataRoot);
const usersRoot = resolveConfigPath(config.usersRoot);
const safeStartupService = new SafeStartupService(serverProcessStartedAt);
const safeStartupPreflight = runSafeStartupPreflight(safeStartupService, {
  dataRoot,
  usersRoot,
  legacyRoot,
  requiredLegacyFiles: runtimeDeploymentProfile.features.vtt
    ? [
        "index_rp.html",
        "index_sl.html",
        "parse.js",
        "token.js",
      ]
    : [
        "login.html",
        "sheet/4/coc/225/index.html",
      ],
});
const activeUsersRoot = safeStartupPreflight.usersRootUsable ? usersRoot : undefined;
const watchdogStateFile = resolveWatchdogStateFilePath();
const fortuneStoreFile = path.join(dataRoot, "fortune-store.json");
const broadcastConfigFile = path.join(dataRoot, "broadcast-config.json");
const tokenSnapshotFile = path.join(dataRoot, "token-snapshots.json");
const transferLimitFile = path.join(dataRoot, "server-transfer-limits.json");
const refreshTokenFile = path.join(dataRoot, "auth", "refresh-tokens.json");
const httpSessionDirectory = path.join(dataRoot, "auth", "http-sessions");
const audioEntropyStateFile = path.join(dataRoot, "entropy", "audio-input-state.json");
const googleDriveService = safeStartupPreflight.dataRootUsable
  ? new GoogleDriveService({
      config: config.googleDrive,
      dataRoot,
    })
  : null;

if (!config.googleDrive.enabled) {
  safeStartupService.setService({
    id: "external:google-drive",
    category: "external",
    label: "Google Drive",
    state: "disabled",
    required: false,
    message: "Google Drive integration is disabled.",
  });
} else if (!googleDriveService?.isConfigured()) {
  safeStartupService.setService({
    id: "external:google-drive",
    category: "external",
    label: "Google Drive",
    state: "unavailable",
    required: false,
    message: "Google Drive is enabled but its client credentials are incomplete.",
    remediation: "Configure clientId and clientSecret, or disable Google Drive.",
  });
} else {
  safeStartupService.setService({
    id: "external:google-drive",
    category: "external",
    label: "Google Drive",
    state: "starting",
    required: false,
    message: "Google Drive is configured; connectivity has not been checked yet.",
  });
}

if (!runtimeDeploymentProfile.features.dice) {
  safeStartupService.setService({
    id: "entropy:udp",
    category: "entropy",
    label: "UDP entropy",
    state: "disabled",
    required: false,
    message: `UDP entropy is disabled by the ${runtimeDeploymentProfile.label} deployment profile.`,
  });
  safeStartupService.setCapability("udp-entropy", false);
}

safeStartupService.setService({
  id: "entropy:audio",
  category: "entropy",
  label: "Audio entropy",
  state: runtimeDeploymentProfile.features.dice && config.audioEntropy.autoStart ? "starting" : "disabled",
  required: false,
  message: !runtimeDeploymentProfile.features.dice
    ? `Audio entropy is disabled by the ${runtimeDeploymentProfile.label} deployment profile.`
    : config.audioEntropy.autoStart
    ? `Audio entropy is configured to start on device ${config.audioEntropy.deviceId}.`
    : "Audio entropy input is disabled in configuration.",
});
safeStartupService.setCapability("audio-entropy", false);
safeStartupService.setService({
  id: "entropy:verifiable",
  category: "entropy",
  label: "Verifiable entropy",
  state: runtimeDeploymentProfile.features.dice && config.verifiableEntropy.enabled ? "starting" : "disabled",
  required: false,
  message: !runtimeDeploymentProfile.features.dice
    ? `Verifiable entropy is disabled by the ${runtimeDeploymentProfile.label} deployment profile.`
    : config.verifiableEntropy.enabled
    ? "Verifiable entropy is configured and will be evaluated when game services start."
    : "Verifiable entropy is disabled.",
});
safeStartupService.setCapability(
  "verifiable-entropy",
  runtimeDeploymentProfile.features.dice && config.verifiableEntropy.enabled,
);
for (const [feature, enabled] of Object.entries(runtimeDeploymentProfile.features)) {
  safeStartupService.setCapability(`profile:${feature}`, enabled);
}

console.log(
  `[config] Deployment profile: ${runtimeDeploymentProfile.label} (${runtimeDeploymentProfile.id})`,
);
console.log("[config] Legacy root configured");
console.log("[config] Data root configured");

function createAudioEntropyService(rngService: RngService): AudioEntropyService {
  const service = new AudioEntropyService({
    rngService,
    deviceId: config.audioEntropy.deviceId,
    autoStart: config.audioEntropy.autoStart,
    stateFilePath: audioEntropyStateFile,
  });
  safeStartupService.setService({
    id: "entropy:audio",
    category: "entropy",
    label: "Audio entropy",
    state: service.shouldAutoStart() ? "starting" : "disabled",
    required: false,
    message: service.shouldAutoStart()
      ? `Audio entropy is configured to start on device ${service.getConfiguredDeviceId()}.`
      : "Audio entropy input is disabled.",
  });
  safeStartupService.setDynamicServiceProvider("entropy:audio", () => {
    const status = service.getStatus();
    if (status.running && status.qualityPaused) {
      return {
        state: "degraded",
        message: "Audio capture is running, but its quality gate has paused entropy input.",
        detail: {
          deviceId: status.configuredDeviceId,
          deviceName: status.deviceName,
          bytesExtracted: status.bytesExtracted,
          qualityPaused: true,
        },
      };
    }
    if (status.running) {
      return {
        state: "running",
        message: `Audio entropy is capturing from ${status.deviceName || `device ${status.configuredDeviceId}`}.`,
        detail: {
          deviceId: status.configuredDeviceId,
          deviceName: status.deviceName,
          bytesExtracted: status.bytesExtracted,
          qualityPaused: false,
        },
      };
    }
    if (!status.desiredRunning) {
      return {
        state: "disabled",
        message: "Audio entropy input is disabled.",
        detail: { deviceId: status.configuredDeviceId },
      };
    }
    if (status.errorMessage) {
      return {
        state: "unavailable",
        message: `Audio entropy is unavailable: ${status.errorMessage}`,
        remediation: "Select an available audio input in Entropy Admin, or disable audio entropy.",
        detail: { deviceId: status.configuredDeviceId, error: status.errorMessage },
      };
    }
    return {
      state: "starting",
      message: `Audio entropy is waiting for device ${status.configuredDeviceId}.`,
      detail: { deviceId: status.configuredDeviceId },
    };
  });
  return service;
}

function restoreAudioEntropyInput(service: AudioEntropyService): void {
  if (!service.shouldAutoStart()) {
    safeStartupService.setCapability("audio-entropy", false);
    return;
  }
  const maxAttempts = 3;
  const retryDelayMs = 5_000;
  const attemptRestore = async (attempt: number): Promise<void> => {
    if (!service.shouldAutoStart()) return;
    console.log(`[server] Restoring audio entropy input on device ${service.getConfiguredDeviceId()} (attempt ${attempt}/${maxAttempts})...`);
    try {
      const probe = await AudioEntropyService.probeNativeAccess(15_000);
      if (!probe.ok) throw new Error(probe.error || "Audio device probe failed");
      const started = await service.start();
      if (!started) throw new Error(service.getStatus().errorMessage || "Audio input failed to start");
      safeStartupService.setCapability("audio-entropy", true);
      console.log("[server] Audio entropy input restored successfully");
      safeStartupService.logSummary("audio entropy");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (attempt < maxAttempts && service.shouldAutoStart()) {
        console.warn(`[server] Audio entropy restore attempt ${attempt} failed: ${message}; retrying in ${retryDelayMs}ms`);
        const timer = setTimeout(() => void attemptRestore(attempt + 1), retryDelayMs);
        timer.unref?.();
        return;
      }
      service.recordStartFailure(message);
      safeStartupService.setCapability("audio-entropy", false);
      console.warn(`[server] Audio entropy input could not be restored: ${message}`);
      safeStartupService.logSummary("audio entropy");
    }
  };

  // createApp performs synchronous recovery and legacy initialization. Starting
  // the native probe afterwards prevents those tasks from consuming its timeout.
  setImmediate(() => void attemptRestore(1));
}

function registerVerifiableEntropyStatus(coordinator: VerifiableEntropyCoordinator): void {
  safeStartupService.setService({
    id: "entropy:verifiable",
    category: "entropy",
    label: "Verifiable entropy",
    state: coordinator.enabled ? "starting" : "disabled",
    required: false,
    message: coordinator.enabled
      ? "Verifiable entropy is checking its configured sources."
      : "Verifiable entropy is disabled.",
  });
  safeStartupService.setCapability("verifiable-entropy", coordinator.enabled);
  safeStartupService.setDynamicServiceProvider("entropy:verifiable", () => {
    const status = coordinator.getPublicStatus(false);
    if (!status.enabled) {
      return {
        state: "disabled",
        message: "Verifiable entropy is disabled.",
      };
    }
    const policy = status.policy || {};
    const requiredExternal = Math.max(0, Number(policy.minExternalSources) || 0);
    const connectedExternal = Math.max(0, Number(status.highAssuranceConnectedCount) || 0);
    const hasFallback = policy.allowCryptoOnlyFallback === true || policy.allowDegradedSlFallback === true;
    if (connectedExternal < requiredExternal && !hasFallback) {
      return {
        state: "degraded",
        message: `Verifiable entropy is waiting for ${requiredExternal - connectedExternal} required external source(s). Other TSim services remain available.`,
        remediation: "Start or pair the required entropy agents, or explicitly configure an approved fallback policy.",
        detail: {
          configuredAgentCount: status.configuredAgentCount,
          connectedAgentCount: status.connectedAgentCount,
          highAssuranceConnectedCount: connectedExternal,
          requiredExternal,
          required: status.required === true,
        },
      };
    }
    return {
      state: "running",
      message: connectedExternal >= requiredExternal
        ? `Verifiable entropy has ${connectedExternal} high-assurance external source(s).`
        : "Verifiable entropy is available through its configured fallback policy.",
      detail: {
        configuredAgentCount: status.configuredAgentCount,
        connectedAgentCount: status.connectedAgentCount,
        highAssuranceConnectedCount: connectedExternal,
        requiredExternal,
        required: status.required === true,
      },
    };
  });
}

function pruneEmptyDirectoryChain(startPath: string, stopBeforePath: string): void {
  let current = path.resolve(startPath);
  const stopPath = path.resolve(stopBeforePath);
  while (current.startsWith(stopPath + path.sep)) {
    try {
      if (!fs.existsSync(current)) break;
      const entries = fs.readdirSync(current);
      if (entries.length) break;
      fs.rmdirSync(current);
      current = path.dirname(current);
    } catch {
      break;
    }
  }
}

function mergeMoveDirectory(sourceRoot: string, targetRoot: string, label: string): boolean {
  if (!fs.existsSync(sourceRoot)) return false;
  try {
    fs.mkdirSync(path.dirname(targetRoot), { recursive: true });
    if (!fs.existsSync(targetRoot)) {
      try {
        fs.renameSync(sourceRoot, targetRoot);
        console.log("[mirror-migrate] Moved directory");
        return true;
      } catch (renameErr: any) {
        if (!renameErr || renameErr.code !== "EXDEV") throw renameErr;
      }
    }
    fs.cpSync(sourceRoot, targetRoot, {
      recursive: true,
      force: true,
      errorOnExist: false,
      preserveTimestamps: true,
    });
    fs.rmSync(sourceRoot, { recursive: true, force: true });
    console.log("[mirror-migrate] Merged directory");
    return true;
  } catch (err) {
    console.error("[mirror-migrate] Migration failed");
    return false;
  }
}

function getSharedAppStoreRoot(usersRootPath?: string): string | null {
  if (!usersRootPath) return null;
  return path.resolve(usersRootPath, "_shared", "appdata", "coc", "app-store");
}

function getSharedSystemEtcRoot(usersRootPath?: string): string | null {
  if (!usersRootPath) return null;
  return path.resolve(usersRootPath, "_shared", "appdata", "coc", "etc");
}

function loadPermissionsFile(dirPath: string, defaultOwner: string, defaultGroup: string) {
  const filePath = path.join(dirPath, ".permissions.json");
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, "utf-8");
      const parsed = JSON.parse(raw);
      return {
        files: parsed && typeof parsed.files === "object" ? parsed.files : {},
        default: parsed && parsed.default && typeof parsed.default === "object"
          ? {
              owner: String(parsed.default.owner || defaultOwner),
              group: String(parsed.default.group || defaultGroup),
              fileMode: String(parsed.default.fileMode || "0644"),
              dirMode: String(parsed.default.dirMode || "0755"),
            }
          : {
              owner: defaultOwner,
              group: defaultGroup,
              fileMode: "0644",
              dirMode: "0755",
            },
      };
    }
  } catch {
    // ignore malformed permissions and rebuild below
  }
  return {
    files: {},
    default: {
      owner: defaultOwner,
      group: defaultGroup,
      fileMode: "0644",
      dirMode: "0755",
    },
  };
}

function savePermissionsFile(dirPath: string, data: any): void {
  fs.mkdirSync(dirPath, { recursive: true });
  fs.writeFileSync(path.join(dirPath, ".permissions.json"), JSON.stringify(data, null, 2), "utf-8");
}

function ensureDirectoryPermissionsFile(dirPath: string, owner: string, group: string): void {
  const data = loadPermissionsFile(dirPath, owner, group);
  data.default = {
    owner,
    group,
    fileMode: "0644",
    dirMode: "0755",
  };
  if (!data.files || typeof data.files !== "object") data.files = {};
  savePermissionsFile(dirPath, data);
}

function ensurePermissionEntry(dirPath: string, entryName: string, owner: string, group: string, mode: string): void {
  const data = loadPermissionsFile(dirPath, "admin", "admin");
  if (!data.files || typeof data.files !== "object") data.files = {};
  data.files[entryName] = {
    owner,
    group,
    mode,
  };
  savePermissionsFile(dirPath, data);
}

function ensureSharedRemoteTrees(usersRootPath?: string): void {
  if (!usersRootPath) return;
  const sharedRoot = path.resolve(usersRootPath, "_shared");
  const appdataRoot = path.join(sharedRoot, "appdata");
  const cocRoot = path.join(appdataRoot, "coc");
  const etcRoot = getSharedSystemEtcRoot(usersRootPath);
  const appStoreRoot = getSharedAppStoreRoot(usersRootPath);
  try {
    fs.mkdirSync(sharedRoot, { recursive: true });
    fs.mkdirSync(appdataRoot, { recursive: true });
    fs.mkdirSync(cocRoot, { recursive: true });
    if (etcRoot) fs.mkdirSync(etcRoot, { recursive: true });
    if (appStoreRoot) fs.mkdirSync(appStoreRoot, { recursive: true });
    ensurePermissionEntry(usersRootPath, "_shared", "admin", "admin", "0755");
    ensureDirectoryPermissionsFile(sharedRoot, "admin", "admin");
    ensureDirectoryPermissionsFile(appdataRoot, "admin", "admin");
    ensureDirectoryPermissionsFile(cocRoot, "admin", "admin");
    if (etcRoot) ensureDirectoryPermissionsFile(etcRoot, "admin", "admin");
    if (appStoreRoot) ensureDirectoryPermissionsFile(appStoreRoot, "admin", "admin");
  } catch (err) {
    console.error("[shared-remote] Failed to ensure shared remote trees:", (err as Error).message);
  }
}

function migrateLegacyHomeMirrorTree(legacyRootPath: string, usersRootPath?: string): void {
  if (!usersRootPath) return;
  const legacyHomeRoot = path.resolve(legacyRootPath, "appdata", "coc", "mirror", "d", "home");
  if (!fs.existsSync(legacyHomeRoot)) return;

  let ownerDirs: fs.Dirent[] = [];
  try {
    ownerDirs = fs.readdirSync(legacyHomeRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  } catch (err) {
    console.error("[mirror-migrate] Failed to read legacy home mirror root:", (err as Error).message);
    return;
  }

  ownerDirs.forEach((entry) => {
    const owner = String(entry.name || "").replace(/[^a-zA-Z0-9._-]/g, "_");
    if (!owner || owner === "." || owner === "..") return;
    const sourceRoot = path.join(legacyHomeRoot, owner);
    const targetRoot = path.resolve(usersRootPath, owner);
    mergeMoveDirectory(sourceRoot, targetRoot, "legacy-home");
  });

  try {
    const remaining = fs.existsSync(legacyHomeRoot) ? fs.readdirSync(legacyHomeRoot) : [];
    if (!remaining.length) {
      fs.rmSync(legacyHomeRoot, { recursive: true, force: true });
      console.log("[mirror-migrate] Removed empty legacy home");
      pruneEmptyDirectoryChain(path.dirname(legacyHomeRoot), legacyRootPath);
    }
  } catch (err) {
    console.error("[mirror-migrate] Failed to clean legacy home mirror root:", (err as Error).message);
  }
}

function migrateUsersRootHomeMirrorTrees(usersRootPath?: string): void {
  if (!usersRootPath || !fs.existsSync(usersRootPath)) return;
  let loginDirs: fs.Dirent[] = [];
  try {
    loginDirs = fs.readdirSync(usersRootPath, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  } catch (err) {
    console.error("[mirror-migrate] Failed to read users root for home mirror migration:", (err as Error).message);
    return;
  }

  loginDirs.forEach((loginEntry) => {
    const safeLogin = String(loginEntry.name || "").replace(/[^a-zA-Z0-9._-]/g, "_");
    if (!safeLogin || safeLogin === "." || safeLogin === "..") return;
    const loginHome = path.resolve(usersRootPath, safeLogin);
    const sourceHomeRoot = path.resolve(loginHome, "appdata", "coc", "mirror", "d", "home");
    if (!fs.existsSync(sourceHomeRoot)) return;
    let ownerDirs: fs.Dirent[] = [];
    try {
      ownerDirs = fs.readdirSync(sourceHomeRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    } catch (err) {
      console.error("[mirror-migrate] Home read failed");
      return;
    }
    ownerDirs.forEach((ownerEntry) => {
      const owner = String(ownerEntry.name || "").replace(/[^a-zA-Z0-9._-]/g, "_");
      if (!owner || owner === "." || owner === "..") return;
      const sourceRoot = path.resolve(sourceHomeRoot, owner);
      const targetRoot = path.resolve(usersRootPath, owner);
      mergeMoveDirectory(sourceRoot, targetRoot, "users-root-home");
    });
    try {
      pruneEmptyDirectoryChain(sourceHomeRoot, loginHome);
    } catch (err) {
      console.error("[mirror-migrate] Home cleanup failed");
    }
  });
}

function migrateLegacySystemMirrorTree(legacyRootPath: string, dataRootPath: string): void {
  const legacySystemRoot = path.resolve(legacyRootPath, "appdata", "coc", "mirror", "d", "system");
  if (!fs.existsSync(legacySystemRoot)) return;
  const targetSystemRoot = path.resolve(dataRootPath, "mirror", "d", "system");
  try {
    fs.mkdirSync(path.dirname(targetSystemRoot), { recursive: true });
    if (!fs.existsSync(targetSystemRoot)) {
      try {
        fs.renameSync(legacySystemRoot, targetSystemRoot);
        console.log("[mirror-migrate] Moved system directory");
      } catch (renameErr: any) {
        if (!renameErr || renameErr.code !== "EXDEV") throw renameErr;
        fs.cpSync(legacySystemRoot, targetSystemRoot, {
          recursive: true,
          force: true,
          errorOnExist: false,
          preserveTimestamps: true,
        });
        fs.rmSync(legacySystemRoot, { recursive: true, force: true });
        console.log("[mirror-migrate] Copied system directory");
      }
    } else {
      fs.cpSync(legacySystemRoot, targetSystemRoot, {
        recursive: true,
        force: true,
        errorOnExist: false,
        preserveTimestamps: true,
      });
      fs.rmSync(legacySystemRoot, { recursive: true, force: true });
      console.log("[mirror-migrate] Merged system directory");
    }
    pruneEmptyDirectoryChain(path.dirname(legacySystemRoot), legacyRootPath);
  } catch (err) {
    console.error("[mirror-migrate] Failed to migrate legacy system mirror root:", (err as Error).message);
  }
}

function migratePerUserSystemMirrorTree(dataRootPath: string, usersRootPath?: string): void {
  if (!usersRootPath) return;
  const settingsUsersRoot = path.resolve(dataRootPath, "mirror", "d", "system", "settings", "users");
  const roomsUsersRoot = path.resolve(dataRootPath, "mirror", "d", "system", "rooms", "users");
  const migrateUserScopedTree = (sourceUsersRoot: string, targetSubPath: string, label: string) => {
    if (!fs.existsSync(sourceUsersRoot)) return;
    let userDirs: fs.Dirent[] = [];
    try {
      userDirs = fs.readdirSync(sourceUsersRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    } catch (err) {
      console.error("[mirror-migrate] Source read failed");
      return;
    }
    userDirs.forEach((userEntry) => {
      const safeUser = String(userEntry.name || "").replace(/[^a-zA-Z0-9._-]/g, "_");
      if (!safeUser || safeUser === "." || safeUser === "..") return;
      const sourceRoot = path.resolve(sourceUsersRoot, safeUser);
      const targetRoot = path.resolve(usersRootPath, safeUser, ...targetSubPath.split("/"));
      mergeMoveDirectory(sourceRoot, targetRoot, label);
    });
    try {
      pruneEmptyDirectoryChain(sourceUsersRoot, dataRootPath);
    } catch (err) {
      console.error("[mirror-migrate] Cleanup failed");
    }
  };

  migrateUserScopedTree(settingsUsersRoot, "appdata/coc/settings", "system-settings");
  migrateUserScopedTree(roomsUsersRoot, "appdata/coc/rooms", "system-rooms");
}

function migrateSharedSystemEtcTree(dataRootPath: string, usersRootPath?: string): void {
  const targetRoot = getSharedSystemEtcRoot(usersRootPath);
  if (!targetRoot) return;
  const sourceRoot = path.resolve(dataRootPath, "mirror", "d", "system", "etc");
  if (!fs.existsSync(sourceRoot)) return;
  const moved = mergeMoveDirectory(sourceRoot, targetRoot, "system-etc");
  if (!moved) return;
  try {
    pruneEmptyDirectoryChain(sourceRoot, dataRootPath);
  } catch (err) {
    console.error("[mirror-migrate] Configuration cleanup failed");
  }
}

function migrateSharedAppStoreTree(dataRootPath: string, usersRootPath?: string): void {
  const targetRoot = getSharedAppStoreRoot(usersRootPath);
  if (!targetRoot) return;
  const sourceRoot = path.resolve(dataRootPath, "mirror", "d", "system", "app-store");
  if (!fs.existsSync(sourceRoot)) return;
  const moved = mergeMoveDirectory(sourceRoot, targetRoot, "system-app-store");
  if (!moved) return;
  try {
    pruneEmptyDirectoryChain(sourceRoot, dataRootPath);
  } catch (err) {
    console.error("[mirror-migrate] App store cleanup failed");
  }
}

migrateLegacyHomeMirrorTree(legacyRoot, activeUsersRoot);
migrateUsersRootHomeMirrorTrees(activeUsersRoot);
if (safeStartupPreflight.dataRootUsable) {
  migrateLegacySystemMirrorTree(legacyRoot, dataRoot);
  migratePerUserSystemMirrorTree(dataRoot, activeUsersRoot);
  migrateSharedSystemEtcTree(dataRoot, activeUsersRoot);
  migrateSharedAppStoreTree(dataRoot, activeUsersRoot);
}
ensureSharedRemoteTrees(activeUsersRoot);

const persistentFortuneStore = safeStartupPreflight.dataRootUsable
  ? new PersistentFortuneStore(fortuneStoreFile)
  : null;
const broadcastConfigStore = safeStartupPreflight.dataRootUsable
  ? new BroadcastConfigStore(broadcastConfigFile)
  : null;
const tokenSnapshotStore = safeStartupPreflight.dataRootUsable
  ? new TokenSnapshotStore(tokenSnapshotFile)
  : null;
const transferLimitStore = safeStartupPreflight.dataRootUsable
  ? new TransferLimitStore(transferLimitFile)
  : null;
const refreshTokenStore = safeStartupPreflight.dataRootUsable
  ? new RefreshTokenStore(refreshTokenFile)
  : null;
const journeyAuditService = new JourneyAuditService(
  path.join(path.dirname(resolveWatchdogStateFilePath()), "tsim-journey-audit.jsonl"),
);

function attachWebSocketDebugRoute(
  app: any,
  debugStateProvider?: () => Record<string, any>,
  diagnosticReportProvider?: (id: string) => Record<string, any> | null | Promise<Record<string, any> | null>,
  reproducibleEventLogProvider?: (minutes: number) => Record<string, any>,
  startupStatusProvider?: (includeSensitive?: boolean) => Record<string, any>,
  vfsIntegrityRunProvider?: (reason: string) => Promise<Record<string, any>>,
  journeyAudit?: JourneyAuditService,
) {
  const requireDebugAdmin = (req: any, res: any): boolean => {
    const username = String(req.session?.username || "");
    const displayName = String(req.session?.displayName || "");
    const isAdmin = !!req.session?.isGM || isSlUsername(username) || isSlUsername(displayName);
    if (!req.session?.isPlayer && !req.session?.isGM) {
      res.status(401).json({ error: "Login required" });
      return false;
    }
    if (!isAdmin) {
      res.status(403).json({ error: "SL/admin required" });
      return false;
    }
    return true;
  };

  app.get("/api/debug/ws-state", async (req: any, res: any) => {
    // Shared guard returns "SL/admin required" for authenticated non-admin users.
    if (!requireDebugAdmin(req, res)) return;
    try {
      const debugState = debugStateProvider ? debugStateProvider() : { websocketAvailable: false };
      res.json({
        ...debugState,
        browserRequestPolicy: getBrowserRequestPolicy().snapshot(),
        publicFileHttp: getPublicFileOperationQueueState(),
        webSocketFile: getWebSocketFileOperationQueueState(),
        directoryList: getDirectoryListQueueState(),
        storage: getAtomicFileStorageState(),
        journey: journeyAudit ? {
          health: journeyAudit.getHealthSnapshot(),
          events: journeyAudit.getRecentEvents({ limit: 80 }),
        } : null,
      });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  app.get("/api/debug/startup-status", (req: any, res: any) => {
    if (!requireDebugAdmin(req, res)) return;
    try {
      res.setHeader("Cache-Control", "no-store");
      return res.json(startupStatusProvider
        ? startupStatusProvider(true)
        : {
            schema: "tsim-safe-startup-v1",
            version: 1,
            mode: "normal",
            ready: true,
            acceptingTraffic: true,
            checks: [],
            services: [],
          });
    } catch (error) {
      return res.status(500).json({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  app.post("/api/vellumos/journey-event", async (req: any, res: any) => {
    if (!req.session?.isPlayer && !req.session?.isGM) {
      return res.status(401).json({ error: "Login required" });
    }
    if (!journeyAudit) return res.status(503).json({ error: "Journey audit unavailable" });
    try {
      if (Object.prototype.hasOwnProperty.call(req.body || {}, "username")) {
        return res.status(400).json({ error: "username is derived from the authenticated session" });
      }
      const stage = String(req.body?.stage || "");
      const journeyId = String(req.body?.journeyId || "");
      await journeyAudit.record({
        journeyId,
        stage,
        source: "client",
        username: req.session.username || req.session.displayName || "",
        operationId: req.body?.operationId,
        sessionEpoch: req.body?.sessionEpoch,
        outcome: req.body?.outcome,
        elapsedMs: req.body?.elapsedMs,
        code: req.body?.code,
        detail: req.body?.detail,
        ip: req.ip || req.socket?.remoteAddress || "",
      } as any);
      return res.status(204).end();
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get("/api/debug/journey-audit", async (req: any, res: any) => {
    if (!requireDebugAdmin(req, res)) return;
    if (!journeyAudit) return res.status(503).json({ error: "Journey audit unavailable" });
    try {
      res.setHeader("Cache-Control", "no-store");
      return res.json({
        schema: "tsim-journey-audit-v1",
        generatedAt: Date.now(),
        health: journeyAudit.getHealthSnapshot(),
        events: await journeyAudit.query({
          username: req.query?.username,
          journeyId: req.query?.journeyId,
          operationId: req.query?.operationId,
          outcome: req.query?.outcome,
          since: req.query?.since,
          until: req.query?.until,
          limit: req.query?.limit,
        }),
      });
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post("/api/debug/vfs-integrity/run", async (req: any, res: any) => {
    if (!requireDebugAdmin(req, res)) return;
    if (!vfsIntegrityRunProvider) {
      return res.status(503).json({ error: "VFS integrity service is unavailable" });
    }
    try {
      res.setHeader("Cache-Control", "no-store");
      const reasonSuffix = String(req.query?.reason || "manual").trim().slice(0, 80) || "manual";
      return res.json(await vfsIntegrityRunProvider(`gm-${reasonSuffix}`));
    } catch (error) {
      return res.status(500).json({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  app.get("/api/debug/production-timeline", (req: any, res: any) => {
    if (!requireDebugAdmin(req, res)) return;
    try {
      const debugState = debugStateProvider ? debugStateProvider() : { websocketAvailable: false };
      const timeline = debugState.productionTimeline && typeof debugState.productionTimeline === "object"
        ? debugState.productionTimeline
        : { schema: "tsim-production-timeline-v1", events: [] };
      const since = Math.max(0, Number(req.query?.since) || 0);
      const limit = Math.max(1, Math.min(1200, Math.floor(Number(req.query?.limit) || 400)));
      const categories = new Set(String(req.query?.category || "")
        .split(",")
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean));
      const severities = new Set(String(req.query?.severity || "")
        .split(",")
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean));
      const correlationId = String(req.query?.correlationId || "").trim().slice(0, 120);
      const username = String(req.query?.username || "").trim().toLowerCase().slice(0, 100);
      const events = (Array.isArray(timeline.events) ? timeline.events : []).filter((entry: any) => {
        if (since && Number(entry?.ts || 0) < since) return false;
        if (categories.size && !categories.has(String(entry?.category || "").toLowerCase())) return false;
        if (severities.size && !severities.has(String(entry?.severity || "").toLowerCase())) return false;
        if (correlationId && String(entry?.correlationId || "") !== correlationId) return false;
        if (username && String(entry?.username || "").toLowerCase() !== username) return false;
        return true;
      }).slice(-limit);
      const response = {
        ...timeline,
        generatedAt: Date.now(),
        events,
        currentQueues: {
          publicFileHttp: getPublicFileOperationQueueState(),
          webSocketFile: getWebSocketFileOperationQueueState(),
          directoryList: getDirectoryListQueueState(),
          storage: getAtomicFileStorageState(),
        },
      };
      res.setHeader("Cache-Control", "no-store");
      if (String(req.query?.format || "").toLowerCase() === "ndjson") {
        res.type("application/x-ndjson");
        return res.send(events.map((entry: any) => JSON.stringify(entry)).join("\n") + (events.length ? "\n" : ""));
      }
      return res.json(response);
    } catch (error) {
      return res.status(500).json({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  app.get("/api/debug/reproducible-event-log", (req: any, res: any) => {
    if (!requireDebugAdmin(req, res)) return;
    try {
      const requestedMinutes = Number(req.query?.minutes);
      const minutes = Number.isFinite(requestedMinutes)
        ? Math.max(1, Math.min(30, Math.floor(requestedMinutes)))
        : 10;
      const recording = reproducibleEventLogProvider
        ? reproducibleEventLogProvider(minutes)
        : {
          schema: "tsim-reproducible-event-log-v1",
          version: 1,
          generatedAt: Date.now(),
          sanitized: true,
          events: [],
        };
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Disposition", `attachment; filename="tsim-hendelseslogg-${stamp}.json"`);
      return res.json(recording);
    } catch (error) {
      return res.status(500).json({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  app.get("/api/debug/connection-report/:id", async (req: any, res: any) => {
    // Shared guard returns "SL/admin required" for authenticated non-admin users.
    if (!requireDebugAdmin(req, res)) return;
    try {
      const report = diagnosticReportProvider
        ? await diagnosticReportProvider(String(req.params?.id || ""))
        : null;
      if (!report) {
        return res.status(404).json({ error: "Diagnostic report not found" });
      }
      res.setHeader("Cache-Control", "no-store");
      return res.json(report);
    } catch (error) {
      return res.status(500).json({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}
const udpEntropyFactory = safeStartupPreflight.applicationReady && runtimeDeploymentProfile.features.dice
  ? resolveUdpEntropyFactory()
  : undefined;
const yearZeroBridge = safeStartupPreflight.legacyRootUsable && runtimeDeploymentProfile.features.vtt
  ? new YearZeroBridge(path.join(legacyRoot, "parse.js"))
  : undefined;
const legacyTokenService = safeStartupPreflight.legacyRootUsable && runtimeDeploymentProfile.features.vtt
  ? new LegacyTokenService(path.join(legacyRoot, "token.js"))
  : undefined;
const tokenLibrary = safeStartupPreflight.dataRootUsable && runtimeDeploymentProfile.features.vtt
  ? new TokenLibrary(path.join(dataRoot, "tokens"))
  : undefined;

const legacyPortPrefix = /^\/:\d+\//;
const fuploadRoutePath = /^\/api\/fupload\/?$/i;

const stripLegacyPortPrefix: express.RequestHandler = (req, _res, next) => {
  req.url = req.url.replace(legacyPortPrefix, "/");
  next();
};

// Per-IP state store (mimics Delphi's Users[] array behavior)
interface IpState {
  system?: string;
  navn?: string;
  targetdefault?: number;
}
const ipStateStore = new Map<string, IpState>();

// Express only accepts forwarding headers from the locally trusted Caddy hop.
function getClientIp(req: express.Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

// Get or create state for an IP
function getIpState(ip: string): IpState {
  let state = ipStateStore.get(ip);
  if (!state) {
    state = {};
    ipStateStore.set(ip, state);
  }
  return state;
}

function isPrivateIpv4Host(hostname: string): boolean {
  const parts = hostname.split(".").map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part) || part < 0 || part > 255)) {
    return false;
  }

  if (parts[0] === 10) return true;
  if (parts[0] === 127) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 169 && parts[1] === 254) return true;
  return false;
}

function isBlockedProxyHostname(hostname: string): boolean {
  const host = (hostname || "").trim().toLowerCase();
  if (!host) return true;
  if (host === "localhost" || host === "0.0.0.0" || host === "::1" || host === "[::1]") return true;
  if (host.endsWith(".local")) return true;
  if (isPrivateIpv4Host(host)) return true;
  if (host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")) return true;
  return false;
}

// Store system selection for an IP
function storeSystemForIp(ip: string, system: string): void {
  if (system && typeof system === 'string') {
    getIpState(ip).system = system.toLowerCase();
  }
}

// Get stored system for an IP
function getSystemForIp(ip: string): string | undefined {
  return ipStateStore.get(ip)?.system;
}

// Store user name for an IP (empty string clears the stored name)
function storeNavnForIp(ip: string, navn: string): void {
  if (typeof navn === 'string') {
    getIpState(ip).navn = navn || undefined;
  }
}

// Get stored user name for an IP
function getNavnForIp(ip: string): string | undefined {
  return ipStateStore.get(ip)?.navn;
}

// Store targetdefault for an IP (used for WoD/WoDv2 systems)
function storeTargetdefaultForIp(ip: string, target: number): void {
  getIpState(ip).targetdefault = target;
}

// Get stored targetdefault for an IP
function getTargetdefaultForIp(ip: string): number | undefined {
  return ipStateStore.get(ip)?.targetdefault;
}

function resolveOwnUserHomePath(usersRoot: string, username: string, relPath: string): string | null {
  const safeName = String(username || "").replace(/[^a-zA-Z0-9._-]/g, "_");
  if (!safeName || safeName === "." || safeName === "..") return null;

  const userHome = path.resolve(usersRoot, safeName);
  let sanitizedRelPath = "";
  try {
    sanitizedRelPath = requirePortableRelativePath(relPath);
  } catch {
    return null;
  }
  const absolutePath = path.resolve(userHome, sanitizedRelPath);

  if (!isPathInside(userHome, absolutePath, false)) return null;
  return absolutePath;
}

// Get system-specific default targetdefault value (matches Delphi behavior)
// Delphi returns 0 for most systems, only B5 gets -8088 as "undefined" marker
function getSystemDefaultTarget(system: string | undefined): number {
  if (!system) return 0;
  const sysLower = system.toLowerCase();
  if (sysLower === 'b5') {
    return -8088;  // Undefined marker for B5
  }
  return 0;  // All other systems default to 0
}

// Format date in Delphi DateTimeToStr format: DD/MM/YYYY HH:MM:SS,mmm
function formatDelphiDateTime(date: Date): string {
  const pad = (n: number, len = 2) => n.toString().padStart(len, '0');
  const day = pad(date.getDate());
  const month = pad(date.getMonth() + 1);
  const year = date.getFullYear();
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  const seconds = pad(date.getSeconds());
  const millis = pad(date.getMilliseconds(), 3);
  return `${day}/${month}/${year} ${hours}:${minutes}:${seconds},${millis}`;
}

// Format date for cache-busting query string: DD/MM/YYYY_HH:MM:SS,mmm (underscore separator)
function formatDelphiFileVersion(date: Date): string {
  const pad = (n: number, len = 2) => n.toString().padStart(len, '0');
  const day = pad(date.getDate());
  const month = pad(date.getMonth() + 1);
  const year = date.getFullYear();
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  const seconds = pad(date.getSeconds());
  const millis = pad(date.getMilliseconds(), 3);
  return `${day}/${month}/${year}_${hours}:${minutes}:${seconds},${millis}`;
}

// Timezone offset in hours for file version timestamps (default 0)
// Set TSIM_FILE_VERSION_TZ_OFFSET=-1 to subtract 1 hour from timestamps
const fileVersionTzOffset = Number(process.env.TSIM_FILE_VERSION_TZ_OFFSET ?? 0);

function getFileVersion(baseDir: string, filename: string): string {
  try {
    const fullPath = path.join(baseDir, filename);
    const stats = fs.statSync(fullPath);
    // Apply timezone offset if configured and truncate milliseconds to match Delphi behavior
    const msTime = stats.mtime.getTime() + fileVersionTzOffset * 3600000;
    const mtime = new Date(Math.floor(msTime / 1000) * 1000); // Truncate ms to 000
    return formatDelphiFileVersion(mtime);
  } catch {
    return '';
  }
}

// Read HTML file and inject timestamps (loadloctid + script cache-busting)
function sendHtmlWithTimestamp(res: express.Response, filePath: string, legacyRoot: string, system?: string, navn?: string, targetdefault?: number): void {
  try {
    console.log("[html] Reading page");
    let html = fs.readFileSync(filePath, 'utf-8');
    const timestamp = formatDelphiDateTime(new Date());

    // Normalize all line endings to CRLF (Windows) like Delphi sends
    html = html.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
    // Strip any leading whitespace/newlines - browser View Source adds a leading newline when saving
    html = html.trimStart();

    // Replace the placeholder timestamp in loadloctid VALUE
    html = html.replace(
      /(<INPUT[^>]*NAME="loadloctid"[^>]*VALUE=")([^"]*)/i,
      `$1${timestamp}`
    );

    // Update selected system in the dropdown if specified
    if (system) {
      // Remove SELECTED from all options, then add it to the correct one
      html = html.replace(/(<option[^>]*) SELECTED>/gi, '$1>');
      // Add SELECTED to the matching system option (case-insensitive match on VALUE)
      const systemRegex = new RegExp(`(<option VALUE="${system}")>`, 'i');
      html = html.replace(systemRegex, '$1 SELECTED>');
    }

    // Update navn input field value if specified
    if (navn) {
      html = html.replace(
        /(<INPUT[^>]*NAME="navn"[^>]*VALUE=")([^"]*)/i,
        `$1${navn}`
      );
    }

    // Update targetdefault if specified (used for WoD/WoDv2/B5 systems)
    if (targetdefault !== undefined) {
      html = html.replace(
        /(<INPUT[^>]*NAME="targetdefault"[^>]*VALUE=")([^"]*)/i,
        `$1${targetdefault}`
      );
    }

    // Add cache-busting timestamps to local script src attributes (not CDN URLs)
    const scriptsToVersion = [
      'lz-string.min.js',
      'tooltip.js',
      'token.js',
      'B5.js',
      'suggest.js',
      'parse.js',
      'RPmain.js',
      'SLmain.js'
    ];

    for (const script of scriptsToVersion) {
      const version = getFileVersion(legacyRoot, script);
      if (version) {
        // Match script src without existing query string
        const regex = new RegExp(`(<script[^>]*src=")${script}(")`,'gi');
        html = html.replace(regex, `$1${script}?${version}$2`);
      }
    }

    res.type('html').send(html);
  } catch (err) {
    console.error("[html] Page read failed");
    res.status(500).send('Error reading HTML file');
  }
}

export function createApp(options: AppOptions): express.Express {
  const mapSnapshotLookup = mapSnapshotLookupService;
  const deploymentProfile = options.deploymentProfile || resolveDeploymentProfile("vtt");
  if (options.usersRoot) {
    const recovery = ensureAtomicFileRecovery(options.usersRoot);
    if (recovery.scanned || recovery.unresolved) {
      console.log(`[file-recovery] scanned=${recovery.scanned} restored=${recovery.restored} committed=${recovery.committed} cleaned=${recovery.cleaned} unresolved=${recovery.unresolved}`);
    }
  }
  const app = express();
  const browserPolicy = options.browserRequestPolicy ?? getBrowserRequestPolicy();
  app.use(compression({
    threshold: 1024,
    filter: (req, res) => {
      // Byte-range media must retain its original representation and offsets.
      if (req.headers.range) return false;
      // This in-memory status probe must not wait for gzip behind filesystem work.
      if (req.path === "/api/debug/ws-state") return false;
      return compression.filter(req, res);
    },
  }));
  app.set("trust proxy", (ip: string) => {
    const normalized = String(ip || "").toLowerCase().replace(/^::ffff:/, "");
    return normalized === "127.0.0.1" || normalized === "::1";
  });
  const isIsolatedAppRequest = (req: express.Request): boolean =>
    String(req.query.__cocTier || "").trim().toLowerCase() === "isolated";
  const isolatedPermissionsPolicy =
    "camera=(), microphone=(), geolocation=(), serial=(), storage-access=(), clipboard-read=(), clipboard-write=()";
  const isolatedAppCsp = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'self'",
    "worker-src 'none'",
    "sandbox allow-scripts allow-modals allow-downloads"
  ].join("; ");
  const setIsolatedContentHeaders = (res: express.Response): void => {
    res.setHeader("Permissions-Policy", isolatedPermissionsPolicy);
    res.setHeader("Content-Security-Policy", isolatedAppCsp);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
  };
  app.use((req, res, next) => {
    const route = req.path.replace(legacyPortPrefix, "/");
    const opaque = isOpaqueBrowserOrigin(req.get("Origin"));
    const crossSite = req.get("Sec-Fetch-Site") === "cross-site";
    const rejected = browserPolicy.evaluate(browserPolicy.httpFindings(req, route, req.query), req);
    if (rejected) {
      res.setHeader("Cache-Control", "no-store");
      if (rejected.status === 405) res.setHeader("Allow", "POST, OPTIONS");
      const code = rejected.status === 405 ? "TSIM_METHOD_NOT_ALLOWED" : "TSIM_BROWSER_REQUEST_DENIED";
      res.setHeader("X-TSim-Error-Code", code);
      return res.status(rejected.status).json({ error: code });
    }
    // Legacy command URLs include writes over GET. Do not treat GET as consent.
    if ((opaque || crossSite) && /^(?:\/api(?:\/|$)|\/terning\.html(?:\/|$))/i.test(route)) {
      return res.status(403).json({ error: "Browser origin is not allowed" });
    }
    next();
  });
  // Skip CORS middleware for /dav — the WebDAV server handles its own OPTIONS with DAV headers.
  // Without this, the cors() middleware intercepts OPTIONS and omits the DAV: 1,2 header
  // that Windows Explorer requires to detect WebDAV support.
  app.use((req, res, next) => {
    const route = req.path.replace(legacyPortPrefix, "/");
    if (req.path.startsWith('/dav') || route.toLowerCase().startsWith(PUBLIC_WEB_PREVIEW_PATH) ||
        isOpaqueBrowserOrigin(req.get("Origin"))) return next();
    const origin = req.get("Origin");
    if (!browserPolicy.observesCors() && !browserPolicy.allowsOrigin(origin, browserPolicy.target(req))) {
      res.vary("Origin");
      return next();
    }
    cors({
      credentials: true,
      origin: true,
      exposedHeaders: [
        "X-TSim-Error-Code",
        "Retry-After",
        "Accept-Ranges",
        "Content-Range",
        "ETag",
        "Last-Modified",
        "X-TSim-Journey-Id",
        "X-TSim-Operation-Id",
        "Server-Timing",
      ],
    })(req, res, next);
  });
  const parseJson = express.json({ limit: "5mb" });
  // WebDAV handles its own bodies. File uploads parse JSON only after session validation.
  app.use((req, res, next) => {
    if (req.path.startsWith('/dav')) return next();
    if (req.method === "POST" && fuploadRoutePath.test(req.path.replace(legacyPortPrefix, "/"))) return next();
    parseJson(req, res, next);
  });

  app.post("/api/internal/graceful-shutdown", (req, res) => {
    const expectedToken = String(process.env.TSIM_CONTROL_TOKEN || "");
    const suppliedToken = String(req.headers["x-tsim-control-token"] || "");
    const remoteAddress = String(req.socket.remoteAddress || "").toLowerCase();
    const loopback = remoteAddress === "127.0.0.1"
      || remoteAddress === "::1"
      || remoteAddress === "::ffff:127.0.0.1";
    const expectedBuffer = Buffer.from(expectedToken, "utf8");
    const suppliedBuffer = Buffer.from(suppliedToken, "utf8");
    const tokenAccepted = expectedBuffer.length > 0
      && suppliedBuffer.length === expectedBuffer.length
      && timingSafeEqual(suppliedBuffer, expectedBuffer);
    if (!loopback || !tokenAccepted) {
      return res.status(403).json({ error: "Forbidden" });
    }
    if (!options.requestControlledShutdown) {
      return res.status(503).json({ error: "Controlled shutdown is unavailable" });
    }
    const reason = String(req.body?.reason || "watchdog-restart").trim().slice(0, 240) || "watchdog-restart";
    const state = options.controlledShutdownStatusProvider?.() || {};
    res.status(202).json({ accepted: true, reason, state });
    setImmediate(() => {
      void options.requestControlledShutdown!(reason).catch((error) => {
        console.error(
          "[shutdown] Controlled shutdown request failed:",
          error instanceof Error ? error.message : String(error),
        );
      });
    });
  });

  // Session middleware for GM authentication
  // Use shared session store if provided (for dual-port mode), otherwise express-session uses its default MemoryStore
  const httpSessionStore = options.httpSessionStore || new session.MemoryStore();
  const sessionConfig: session.SessionOptions = {
    store: httpSessionStore,
    secret: options.sessionSecret ?? (httpSessionStore instanceof PersistentSessionStore
      ? loadSessionSecret(options.dataRoot) : randomBytes(32).toString("hex")),
    name: config.accountStore && options.gmMode ? 'tsim.admin.sid' : 'tsim.sid',
    resave: false,  // Only save if session was modified
    saveUninitialized: false,  // Don't save empty sessions
    cookie: {
      secure: "auto",
      httpOnly: true, // Prevents JavaScript access to cookie
      sameSite: 'lax', // CSRF protection
      maxAge: 24 * 60 * 60 * 1000,  // 24 hours
      path: '/'
    }
  };
  app.use(session(sessionConfig));
  app.use((req: any, res, next) => {
    req.adminListener = config.accountStore && options.gmMode;
    req.playerListener = config.accountStore && !options.gmMode;
    if (req.playerListener && req.session?.isGM) return res.sendStatus(403);
    next();
  });

  app.use(stripLegacyPortPrefix);

  app.use((req, res, next) => {
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Permissions-Policy", isolatedPermissionsPolicy);
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    if (isIsolatedAppRequest(req)) {
      setIsolatedContentHeaders(res);
    }
    next();
  });

  const sendRuntimeDeploymentProfile = (res: express.Response) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-TSim-Deployment-Profile", deploymentProfile.id);
    return res.json(deploymentProfile);
  };
  app.get("/api/vellumos/runtime-profile", (_req, res) => {
    return sendRuntimeDeploymentProfile(res);
  });
  app.get("/api/vellumos/runtime-profile.js", (_req, res) => {
    const serialized = JSON.stringify(deploymentProfile).replace(/</g, "\\u003c");
    const runtimeConfig = JSON.stringify({
      schema: "tsim-runtime-config-v1",
      version: 1,
      gmMode: options.gmMode === true,
      playerPort: Number(options.playerPort) || 0,
      gmPort: Number(options.gmPort) || 0,
    }).replace(/</g, "\\u003c");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-TSim-Deployment-Profile", deploymentProfile.id);
    return res
      .type("application/javascript")
      .send(
        `window.VELLUM_DEPLOYMENT_PROFILE=${serialized};\n`
        + `window.TSIM_RUNTIME_CONFIG=${runtimeConfig};\n`
        + "window.isTsimGmPort=function(port){var c=window.TSIM_RUNTIME_CONFIG||{};var current=String(window.location&&window.location.port||'');var target=port==null||port===''?current:String(port);if(target===current&&typeof c.gmMode==='boolean')return c.gmMode;if(c.gmPort!=null&&String(c.gmPort)!=='0'&&String(c.gmPort)!=='')return target===String(c.gmPort);return target==='8082'||target==='18082';};\n",
      );
  });
  app.get("/vellumos-recover", (req, res) => {
    const target = new URL(buildVellumOsLaunchUrl(req, deploymentProfile), "http://local");
    target.searchParams.set("tsim_entry", "recovery");
    target.searchParams.set("vellumos_cache_cleared", String(Date.now()));
    const targetPath = JSON.stringify(`${target.pathname}${target.search}`).replace(/</g, "\\u003c");
    res.setHeader("Cache-Control", "no-store");
    return res.type("html").send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Repairing VellumOS</title>
</head>
<body>
  <main>
    <h1>Repairing VellumOS</h1>
    <p id="status">Removing the previous offline build...</p>
  </main>
  <script>
  (function () {
    var target = ${targetPath};
    var tasks = [];
    if ('serviceWorker' in navigator) {
      tasks.push(navigator.serviceWorker.getRegistrations().then(function (registrations) {
        return Promise.all((registrations || []).map(function (registration) {
          return registration.unregister().catch(function () { return false; });
        }));
      }).catch(function () {}));
    }
    if (window.caches && typeof window.caches.keys === 'function') {
      tasks.push(window.caches.keys().then(function (names) {
        return Promise.all((names || []).map(function (name) {
          return window.caches.delete(name).catch(function () { return false; });
        }));
      }).catch(function () {}));
    }
    Promise.race([
      Promise.all(tasks),
      new Promise(function (resolve) { setTimeout(resolve, 10000); })
    ]).then(function () {
      document.getElementById('status').textContent = 'Repair complete. Opening VellumOS...';
      window.location.replace(target);
    });
  })();
  </script>
</body>
</html>`);
  });

  const sendDisabledVttFeature = (
    res: express.Response,
    feature: "vtt" | "dice" | "maps",
  ) => {
    res.setHeader("X-TSim-Error-Code", "TSIM_FEATURE_DISABLED");
    return res.status(409).json({
      error: "TSIM_FEATURE_DISABLED",
      feature,
      deploymentProfile: deploymentProfile.id,
      message: `${feature} is disabled by the ${deploymentProfile.label} deployment profile.`,
    });
  };

  app.get(["/lobby.html", "/index_sl.html"], (req, res, next) => {
    if (deploymentProfile.features.vtt) return next();
    if (!req.session?.isPlayer && !req.session?.isGM) {
      return res.sendFile(path.join(options.legacyRoot, "login.html"));
    }
    return res.redirect(buildVellumOsLaunchUrl(req, deploymentProfile));
  });

  attachWebSocketDebugRoute(
    app,
    options.debugStateProvider,
    options.diagnosticReportProvider,
    options.reproducibleEventLogProvider,
    options.startupStatusProvider,
    options.vfsIntegrityRunProvider,
    options.journeyAuditService,
  );

  if (googleDriveService) {
    app.use("/api/google-drive", createGoogleDriveRouter(googleDriveService));
  }
  if (options.verifiableEntropyCoordinator) {
    const requireEntropyLogin = (req: express.Request, res: express.Response): boolean => {
      if (req.session?.isPlayer || req.session?.isGM) return true;
      res.status(401).json({ error: "Login required" });
      return false;
    };
    const getEntropySessionInfo = (req: express.Request) => ({
      username: req.session?.username || "",
      displayName: req.session?.displayName || "",
      isGM: !!req.session?.isGM,
      isPlayer: !!req.session?.isPlayer,
      gmPort: !!options.gmMode,
    });
    const isEntropyAdminSession = (req: express.Request): boolean => {
      return isSlUsername(String(req.session?.username || ""))
        || isSlUsername(String(req.session?.displayName || ""));
    };
    const requireEntropyAdmin = (req: express.Request, res: express.Response): boolean => {
      if (!req.session?.isPlayer && !req.session?.isGM) {
        const session = getEntropySessionInfo(req);
        console.warn("[entropy-admin] login-required");
        res.status(401).json({ error: "Login required", session });
        return false;
      }
      if (isEntropyAdminSession(req)) return true;
      const session = getEntropySessionInfo(req);
      console.warn("[entropy-admin] denied");
      res.status(403).json({ error: "SL/admin required", session });
      return false;
    };
    const normalizeEntropyProofIdentity = (value: unknown): string => String(value || "").trim().toLowerCase();
    const canViewFullEntropyProof = (req: express.Request, proof: any): boolean => {
      if (isEntropyAdminSession(req)) return true;
      const sessionIds = [
        normalizeEntropyProofIdentity(req.session?.username),
        normalizeEntropyProofIdentity(req.session?.displayName),
      ].filter(Boolean);
      const transcript = proof?.transcript || {};
      const proofIds = [
        normalizeEntropyProofIdentity(transcript.loginUsername),
        normalizeEntropyProofIdentity(transcript.player),
      ].filter(Boolean);
      return sessionIds.some((sessionId) => proofIds.includes(sessionId));
    };
    const audioEntropyStatus = () => {
      const audio = options.audioEntropyService;
      if (!audio) return { available: false, running: false };
      const status = audio.getStatus();
      return {
        available: true,
        running: status.running,
        captureStalled: status.captureStalled,
        lastBufferAt: status.lastBufferAt,
        sampleAgeMs: status.sampleAgeMs,
        desiredRunning: status.desiredRunning,
        configuredDeviceId: status.configuredDeviceId,
        deviceName: status.deviceName,
        sampleRate: status.sampleRate,
        bytesExtracted: status.bytesExtracted,
        bufferLevel: status.bufferLevel,
        volumePercent: status.volumePercent,
        volumeAverage: status.volumeAverage,
        noisePercent: status.noisePercent,
        qualityGateEnabled: status.qualityGateEnabled,
        qualityPaused: status.qualityPaused,
        errorMessage: status.errorMessage,
        meterActive: audio.isMeterActive(),
      };
    };
    app.get("/api/entropy/status", (_req, res) => {
      res.json(options.verifiableEntropyCoordinator.getPublicStatus(false));
    });
    app.get("/api/entropy/dashboard", (req, res) => {
      if (!requireEntropyLogin(req, res)) return;
      const isAdmin = isEntropyAdminSession(req);
      res.json({
        entropyApiVersion: "entropy-primary-source-persistence-v2",
        isAdmin,
        session: getEntropySessionInfo(req),
        audio: audioEntropyStatus(),
        verifiable: isAdmin
          ? options.verifiableEntropyCoordinator.getStatus()
          : options.verifiableEntropyCoordinator.getPublicStatus(),
      });
    });
    app.get("/api/entropy/persistence-diagnostics", (req, res) => {
      if (!requireEntropyAdmin(req, res)) return;
      res.json(options.verifiableEntropyCoordinator.getRuntimeConfigDiagnostics());
    });
    app.get("/api/entropy/agent-package.zip", (_req, res) => {
      const zipPath = findEntropyAgentPackageZip();
      if (!zipPath) {
        res.status(404).type("text/plain").send("entropy-agent.zip not built on this TSim server. Run npm run package:entropy-agent.");
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      res.download(zipPath, "entropy-agent.zip");
    });
    app.get("/api/entropy/agent-install.ps1", (req, res) => {
      const zipPath = findEntropyAgentPackageZip();
      if (!zipPath) {
        res.status(404).type("text/plain").send("entropy-agent.zip not built on this TSim server. Run npm run package:entropy-agent.");
        return;
      }
      const origin = getPublicRequestOrigin(req);
      const pairingSecret = typeof req.query.pairing === "string" ? req.query.pairing : "";
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Disposition", "attachment; filename=\"install-tsim-entropy-agent.ps1\"");
      res.type("text/plain; charset=utf-8").send(buildEntropyAgentBootstrapScript(origin, pairingSecret));
    });
    app.get("/api/entropy/agent-install.cmd", (req, res) => {
      const zipPath = findEntropyAgentPackageZip();
      if (!zipPath) {
        res.status(404).type("text/plain").send("entropy-agent.zip not built on this TSim server. Run npm run package:entropy-agent.");
        return;
      }
      const origin = getPublicRequestOrigin(req);
      const pairingSecret = typeof req.query.pairing === "string" ? req.query.pairing : "";
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Disposition", "attachment; filename=\"install-tsim-entropy-agent.cmd\"");
      res.type("text/plain; charset=utf-8").send(buildEntropyAgentCmdInstaller(origin, pairingSecret));
    });
    app.post("/api/entropy/pairings", (req, res) => {
      if (!requireEntropyAdmin(req, res)) return;
      try {
        const createdBy = getEntropySessionInfo(req).username || getEntropySessionInfo(req).displayName || "admin";
        const result = options.verifiableEntropyCoordinator.createPairing({ ...(req.body || {}), createdBy });
        const origin = getPublicRequestOrigin(req);
        const pairingSecret = String(result.pairingSecret || "");
        const psUrl = `/api/entropy/agent-install.ps1?pairing=${encodeURIComponent(pairingSecret)}`;
        const cmdUrl = `/api/entropy/agent-install.cmd?pairing=${encodeURIComponent(pairingSecret)}`;
        res.json({
          ...result,
          install: {
            psUrl,
            cmdUrl,
            installCommand: buildEntropyAgentBootstrapCommand(origin, pairingSecret),
          },
        });
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
      }
    });
    app.get("/api/entropy/pairings", (req, res) => {
      if (!requireEntropyAdmin(req, res)) return;
      try {
        res.json({ ok: true, pairings: options.verifiableEntropyCoordinator.listPairings() });
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
      }
    });
    app.post("/api/entropy/pairings/:pairingId/cancel", (req, res) => {
      if (!requireEntropyAdmin(req, res)) return;
      try {
        const by = getEntropySessionInfo(req).username || getEntropySessionInfo(req).displayName || "admin";
        res.json(options.verifiableEntropyCoordinator.cancelPairing(String(req.params.pairingId || ""), by));
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
      }
    });
    app.post("/api/entropy/agent-pair/claim", (req, res) => {
      try {
        res.json(options.verifiableEntropyCoordinator.claimPairing({
          ...(req.body || {}),
          lastSeenHost: String(req.ip || req.socket?.remoteAddress || ""),
        }));
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
      }
    });
    app.post("/api/entropy/policy", (req, res) => {
      if (!requireEntropyAdmin(req, res)) return;
      try {
        res.json(options.verifiableEntropyCoordinator.updatePolicy(req.body || {}));
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
      }
    });
    app.post("/api/entropy/primary-source-policy", (req, res) => {
      if (!requireEntropyAdmin(req, res)) return;
      try {
        res.json(options.verifiableEntropyCoordinator.updatePrimarySourcePolicy(req.body || {}));
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
      }
    });
    app.post("/api/entropy/agents/:agentId", (req, res) => {
      if (!requireEntropyAdmin(req, res)) return;
      try {
        res.json(options.verifiableEntropyCoordinator.updateAgent(String(req.params.agentId || ""), req.body || {}));
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
      }
    });
    app.post("/api/entropy/agents/:agentId/trust-received", (req, res) => {
      if (!requireEntropyAdmin(req, res)) return;
      try {
        res.json(options.verifiableEntropyCoordinator.trustRecentAuthFailure(String(req.params.agentId || ""), req.body || {}));
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
      }
    });
    app.post("/api/entropy/agents", (req, res) => {
      if (!requireEntropyAdmin(req, res)) return;
      try {
        res.json(options.verifiableEntropyCoordinator.registerAgent(req.body || {}));
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
      }
    });
    app.post("/api/entropy/agent-debug", (req, res) => {
      try {
        res.json(options.verifiableEntropyCoordinator.storeAgentDebugReport(req.body || {}));
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
      }
    });
    app.get("/api/entropy/agent-debug/:reportId", (req, res) => {
      if (!requireEntropyAdmin(req, res)) return;
      const report = options.verifiableEntropyCoordinator.getAgentDebugReport(req.params.reportId);
      if (!report) {
        res.status(404).json({ error: "debug report not found" });
        return;
      }
      res.json(report);
    });
    app.get("/api/entropy/proofs/:rollId", (req, res) => {
      if (!requireEntropyLogin(req, res)) return;
      const proof = options.verifiableEntropyCoordinator.getProof(req.params.rollId);
      if (!proof) {
        res.status(404).json({ error: "proof not found" });
        return;
      }
      res.json(canViewFullEntropyProof(req, proof)
        ? options.verifiableEntropyCoordinator.getFullProofForResponse(proof)
        : options.verifiableEntropyCoordinator.getRedactedProofForResponse(proof));
    });
    app.post("/api/entropy/verify", (req, res) => {
      if (!requireEntropyLogin(req, res)) return;
      res.json(options.verifiableEntropyCoordinator.verifyProof(req.body));
    });
  }

  // Middleware to capture and store system/navn/target per IP
  // Only store when there's a command (kom) - matches Delphi behavior which only stores on dice rolls
  app.use((req, _res, next) => {
    const hasKom = typeof req.query.kom !== 'undefined';
    if (hasKom) {
      const ip = getClientIp(req);
      const system = req.query.system;
      if (typeof system === 'string' && system) {
        storeSystemForIp(ip, system);
        // Store targetdefault for WoD/WoDv2 systems (like Delphi does)
        const sysLower = system.toLowerCase();
        if (sysLower === 'wod' || sysLower === 'wodv2') {
          const target = req.query.target;
          if (typeof target === 'string') {
            const targetNum = parseInt(target, 10);
            if (!isNaN(targetNum)) {
              storeTargetdefaultForIp(ip, targetNum);
            }
          }
        }
      }
      const navn = req.query.navn;
      if (typeof navn === 'string') {
        storeNavnForIp(ip, navn);
      }
    }
    next();
  });

  const normalizeWebProxyCharset = (value: string | null | undefined): string => {
    const normalized = String(value || "")
      .trim()
      .replace(/^['"]+|['"]+$/g, "")
      .toLowerCase();
    if (!normalized) return "";
    if (normalized === "utf8") return "utf-8";
    if (
      normalized === "latin1" ||
      normalized === "latin-1" ||
      normalized === "iso-8859-1" ||
      normalized === "iso8859-1" ||
      normalized === "iso_8859-1" ||
      normalized === "cp1252" ||
      normalized === "windows1252" ||
      normalized === "win-1252"
    ) {
      return "windows-1252";
    }
    return normalized;
  };

  const sniffWebProxyCharset = (buffer: Buffer, contentType: string | null): string => {
    const headerMatch = String(contentType || "").match(/charset\s*=\s*([^;]+)/i);
    const headerCharset = normalizeWebProxyCharset(headerMatch?.[1]);
    if (headerCharset) return headerCharset;

    const headSample = buffer.subarray(0, Math.min(buffer.length, 4096)).toString("latin1");
    const metaCharsetMatch =
      headSample.match(/<meta[^>]+charset\s*=\s*["']?\s*([^"'>\s;/]+)/i) ||
      headSample.match(/<meta[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([^"'>\s;/]+)/i);
    return normalizeWebProxyCharset(metaCharsetMatch?.[1]);
  };

  const decodeWebProxyBody = (buffer: Buffer, contentType: string | null, mode: string): string => {
    const labels = new Set<string>();
    const sniffedCharset = sniffWebProxyCharset(buffer, contentType);
    if (sniffedCharset) labels.add(sniffedCharset);
    labels.add(mode === "reader" ? "utf-8" : "utf-8");
    labels.add("windows-1252");

    for (const label of labels) {
      try {
        return new TextDecoder(label).decode(buffer);
      } catch (_error) {
        // Try the next label.
      }
    }

    return buffer.toString("utf8");
  };

  const handleWebBrowserProxyRequest = async (req: express.Request, res: express.Response) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
    if (!req.session?.isPlayer && !req.session?.isGM) {
      return res.status(401).type("text/plain").send("Login required");
    }
    if (req.get(WEB_PROXY_VERSION_HEADER) !== WEB_PROXY_VERSION) {
      return res.status(426).type("text/plain").send("Update VellumOS to use the Web Browser proxy.");
    }

    const rawUrl = typeof req.query.url === "string" ? req.query.url.trim() : "";
    const mode = typeof req.query.mode === "string" ? req.query.mode.trim().toLowerCase() : "raw";
    if (!rawUrl) {
      return res.status(400).type("text/plain").send("Missing url");
    }

    let target: URL;
    try {
      target = new URL(rawUrl);
    } catch (_error) {
      return res.status(400).type("text/plain").send("Invalid url");
    }

    if (target.protocol !== "http:" && target.protocol !== "https:") {
      return res.status(400).type("text/plain").send("Unsupported protocol");
    }
    if (isBlockedProxyHostname(target.hostname)) {
      return res.status(400).type("text/plain").send("Blocked host");
    }

    let fetchUrl = target.toString();
    if (mode === "reader") {
      fetchUrl = `https://r.jina.ai/${fetchUrl}`;
    } else if (mode !== "raw") {
      return res.status(400).type("text/plain").send("Unsupported mode");
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);
    const onClose = () => controller.abort();
    res.once("close", onClose);

    try {
      await withWebProxyReadSlot(async () => {
        const response = await fetch(fetchUrl, {
          method: "GET",
          redirect: "follow",
          signal: controller.signal,
          headers: {
            "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36 VellumOSBrowser/1.0",
            "accept": mode === "reader"
              ? "text/plain,text/markdown;q=0.9,*/*;q=0.5"
              : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "accept-language": typeof req.headers["accept-language"] === "string"
              ? req.headers["accept-language"]
              : "en-US,en;q=0.9",
          },
        });

        if (!response.ok) {
          controller.abort();
          return res.status(502).type("text/plain").send(`Upstream status ${response.status}`);
        }

        const bodyBuffer = await readProxyBody(response, configuredByteLimit("TSIM_WEB_PROXY_MAX_BYTES", 8 * MiB, 32 * MiB));
        const bodyText = decodeWebProxyBody(bodyBuffer, response.headers.get("content-type"), mode);
        res.setHeader(WEB_PROXY_VERSION_HEADER, WEB_PROXY_VERSION);
        return res.type("text/plain; charset=utf-8").send(bodyText);
      });
    } catch (error) {
      if (res.destroyed) return;
      if (error instanceof ContentReadError) {
        res.setHeader("X-TSim-Error-Code", error.code);
        return res.status(error.status).type("text/plain").send(error.message);
      }
      return res.status(502).type("text/plain").send("Proxy fetch failed");
    } finally {
      clearTimeout(timeoutId);
      res.off("close", onClose);
      controller.abort();
    }
  };

  app.all("/api/iptv/proxy", (_req, res) => {
    res.status(410).type("text/plain").send("IPTV server relay is disabled. Streams must play directly in the browser.");
  });

  app.post("/api/iptv/xc", async (req, res) => {
    res.setHeader("X-TSim-XC-Route", "1");
    if (!req.session?.isPlayer && !req.session?.isGM) {
      return res.status(401).json({ error: "Login required", code: "XC_LOGIN_REQUIRED" });
    }
    try {
      const resource = req.body?.resource === "xmltv" ? "xmltv" : "api";
      const payload = await fetchXcResource({
        serverUrl: req.body?.serverUrl,
        username: req.body?.username,
        password: req.body?.password,
        resource,
        action: req.body?.action,
        categoryId: req.body?.categoryId,
        streamId: req.body?.streamId,
        limit: req.body?.limit,
      });
      res.setHeader("Cache-Control", "no-store");
      if (resource === "xmltv") {
        return res.type("application/xml; charset=utf-8").send(String(payload || ""));
      }
      return res.json(payload);
    } catch (error) {
      const failure = error instanceof XcApiError
        ? error
        : new XcApiError("XC provider request failed");
      console.warn(`[iptv-xc] request failed code=${failure.code} status=${failure.status}`);
      return res.status(failure.status).json({
        error: failure.message,
        code: failure.code,
      });
    }
  });

  const NRK_PSAPI_BASE = "https://psapi.nrk.no";
  const NRK_CHANNEL_RE = /^[a-z0-9_]{2,64}$/;
  const NRK_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const NRK_VOD_ID_RE = /^[a-z0-9_-]{1,120}$/i;
  const NRK_PROGRAM_ID_RE = /^[a-z0-9_-]{4,80}$/i;
  let nrkTlsFallbackWarned = false;

  const hasVellumLogin = (req: express.Request): boolean => {
    return !!(req.session?.isPlayer || req.session?.isGM);
  };

  const normalizeNrkChannelId = (value: unknown): string => {
    const id = String(value ?? "").trim().toLowerCase();
    return NRK_CHANNEL_RE.test(id) ? id : "";
  };

  const normalizeNrkDate = (value: unknown): string => {
    const date = String(value ?? "").trim();
    if (!date) return "";
    if (!NRK_DATE_RE.test(date)) return "";
    const parsed = new Date(`${date}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) ? date : "";
  };

  const normalizeNrkVodId = (value: unknown): string => {
    const id = String(value ?? "").trim().toLowerCase();
    return NRK_VOD_ID_RE.test(id) ? id : "";
  };

  const normalizeNrkProgramId = (value: unknown): string => {
    const id = String(value ?? "").trim();
    return NRK_PROGRAM_ID_RE.test(id) ? id : "";
  };

  const normalizeNrkSearchText = (value: unknown): string => {
    return String(value ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
  };

  const NRK_POPULAR_SEARCH_SEED_QUERIES = [
    "Dagsrevyen",
    "Nytt p\u00e5 nytt",
    "Sport",
    "Film",
    "Barn",
    "Dokumentar",
    "Humor",
    "Nyheter",
    "Musikk",
    "Natur",
  ];

  type NrkSearchStat = {
    query: string;
    count: number;
    lastSearchedAt: number;
  };

  const nrkSearchStats = new Map<string, NrkSearchStat>();

  const nrkSearchKey = (query: string): string => query.toLocaleLowerCase("nb-NO");

  const recordNrkSearchQuery = (query: string): void => {
    const normalized = normalizeNrkSearchText(query);
    if (normalized.length < 2) {
      return;
    }

    const key = nrkSearchKey(normalized);
    const existing = nrkSearchStats.get(key);
    nrkSearchStats.set(key, {
      query: existing?.query || normalized,
      count: (existing?.count || 0) + 1,
      lastSearchedAt: Date.now(),
    });

    if (nrkSearchStats.size > 300) {
      const keep = Array.from(nrkSearchStats.entries())
        .sort((a, b) => b[1].lastSearchedAt - a[1].lastSearchedAt)
        .slice(0, 240);
      nrkSearchStats.clear();
      keep.forEach(([statKey, stat]) => nrkSearchStats.set(statKey, stat));
    }
  };

  const getNrkPopularSearchQueries = (limit: number): NrkSearchStat[] => {
    const safeLimit = Math.max(1, Math.min(50, Math.floor(limit) || 12));
    const results = Array.from(nrkSearchStats.values())
      .sort((a, b) => {
        const countDelta = b.count - a.count;
        if (countDelta) {
          return countDelta;
        }
        return b.lastSearchedAt - a.lastSearchedAt;
      })
      .slice(0, safeLimit);

    const seen = new Set(results.map((item) => nrkSearchKey(item.query)));
    for (const query of NRK_POPULAR_SEARCH_SEED_QUERIES) {
      if (results.length >= safeLimit) {
        break;
      }
      const key = nrkSearchKey(query);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      results.push({ query, count: 0, lastSearchedAt: 0 });
    }
    return results;
  };

  const normalizeNrkPageNumber = (value: unknown): string => {
    const raw = String(value ?? "").trim();
    if (!raw) return "0";
    const number = Number(raw);
    if (!Number.isInteger(number) || number < 0 || number > 500) return "";
    return String(number);
  };

  const normalizeNrkPageSize = (value: unknown): string => {
    const raw = String(value ?? "").trim();
    if (!raw) return "20";
    const number = Number(raw);
    if (!Number.isInteger(number) || number < 1 || number > 60) return "";
    return String(number);
  };

  const parseNrkChannelList = (value: unknown): string[] => {
    const raw = String(value ?? "nrk1,nrk2,nrk3,nrksuper").trim();
    const channels = raw
      .split(",")
      .map((item) => normalizeNrkChannelId(item))
      .filter(Boolean);
    return Array.from(new Set(channels)).slice(0, 20);
  };

  const isNrkTlsVerificationError = (error: any): boolean => {
    const code = String(error?.code || error?.cause?.code || "").toUpperCase();
    return [
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      "UNABLE_TO_GET_ISSUER_CERT",
      "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
      "SELF_SIGNED_CERT_IN_CHAIN",
      "CERT_HAS_EXPIRED",
      "CERT_UNTRUSTED"
    ].includes(code);
  };

  const nrkHttpsGetBuffer = (
    urlValue: string,
    headers: Record<string, string>,
    timeoutMs: number,
    allowInsecureTls: boolean,
    redirects = 0
  ): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> => {
    return new Promise((resolve, reject) => {
      let url: URL;
      try {
        url = new URL(urlValue);
      } catch (error) {
        reject(error);
        return;
      }
      if (url.protocol !== "https:") {
        reject(new Error("NRK HTTPS request requires https"));
        return;
      }

      const req = https.request(url, {
        method: "GET",
        headers,
        rejectUnauthorized: !allowInsecureTls
      }, (response) => {
        const status = response.statusCode || 0;
        const location = response.headers.location;
        if (status >= 300 && status < 400 && location && redirects < 5) {
          response.resume();
          const nextUrl = new URL(Array.isArray(location) ? location[0] : location, url).toString();
          nrkHttpsGetBuffer(nextUrl, headers, timeoutMs, allowInsecureTls, redirects + 1).then(resolve, reject);
          return;
        }
        const chunks: Buffer[] = [];
        response.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        response.on("end", () => {
          resolve({
            status,
            headers: response.headers,
            body: Buffer.concat(chunks)
          });
        });
      });

      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error("NRK request timed out"));
      });
      req.on("error", reject);
      req.end();
    });
  };

  const nrkHttpsGetBufferWithTlsFallback = async (
    urlValue: string,
    headers: Record<string, string>,
    timeoutMs: number
  ): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> => {
    try {
      return await nrkHttpsGetBuffer(urlValue, headers, timeoutMs, false);
    } catch (error: any) {
      if (!isNrkTlsVerificationError(error)) throw error;
      if (!nrkTlsFallbackWarned) {
        nrkTlsFallbackWarned = true;
        console.warn("[nrk-tv] Node could not verify NRK/Akamai TLS certificate chain. Retrying NRK-only requests with TLS verification disabled. Prefer starting Node with NODE_OPTIONS=--use-system-ca when possible.");
      }
      return nrkHttpsGetBuffer(urlValue, headers, timeoutMs, true);
    }
  };

  const fetchNrkPsapiJson = async (pathname: string, query?: Record<string, string>) => {
    const url = new URL(pathname, NRK_PSAPI_BASE);
    Object.entries(query || {}).forEach(([key, value]) => {
      if (value) url.searchParams.set(key, value);
    });

    const response = await nrkHttpsGetBufferWithTlsFallback(url.toString(), {
      "accept": "application/json",
      "user-agent": "VellumOS-NRK-TV/1.0"
    }, 15000);
    const text = response.body.toString("utf8");
    if (response.status < 200 || response.status >= 300) {
      const err: any = new Error(`NRK upstream status ${response.status}`);
      err.status = response.status;
      err.upstreamBody = text;
      throw err;
    }
    try {
      return JSON.parse(text);
    } catch (_error) {
      const err: any = new Error("NRK upstream returned invalid JSON");
      err.status = 502;
      throw err;
    }
  };

  const sendNrkError = (res: express.Response, error: any) => {
    const status = Number(error && error.status) || 502;
    const safeStatus = status >= 400 && status < 600 ? status : 502;
    const message = safeStatus === 404
      ? "NRK resource not found"
      : ((error && error.message) || "NRK request failed");
    return res.status(safeStatus).json({ error: message });
  };

  const normalizeNrkImageUrl = (value: unknown): string => {
    const raw = String(value ?? "").trim();
    if (!raw || raw.length > 1200) return "";
    try {
      const url = new URL(raw);
      if (url.protocol !== "https:") return "";
      if (url.hostname.toLowerCase() !== "gfx.nrk.no") return "";
      url.username = "";
      url.password = "";
      return url.toString();
    } catch (_error) {
      return "";
    }
  };

  const sendNrkImage = async (req: express.Request, res: express.Response) => {
    const imageUrl = normalizeNrkImageUrl(req.query.url);
    if (!imageUrl) {
      return res.status(400).json({ error: "Invalid image url" });
    }
    try {
      const response = await nrkHttpsGetBufferWithTlsFallback(imageUrl, {
        "accept": "image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
        "user-agent": "VellumOS-NRK-TV/1.0"
      }, 15000);
      if (response.status < 200 || response.status >= 300) {
        return res.status(response.status >= 400 && response.status < 600 ? response.status : 502)
          .json({ error: "NRK image unavailable" });
      }
      const contentType = String(response.headers["content-type"] || "application/octet-stream").toLowerCase();
      if (!contentType.startsWith("image/")) {
        return res.status(502).json({ error: "NRK image response was not an image" });
      }
      const buffer = response.body;
      if (buffer.length > 10 * 1024 * 1024) {
        return res.status(502).json({ error: "NRK image too large" });
      }
      res.setHeader("Cache-Control", "public, max-age=21600");
      res.setHeader("Content-Type", contentType);
      return res.send(buffer);
    } catch (_error) {
      return res.status(502).json({ error: "NRK image fetch failed" });
    }
  };

  app.get(["/api/nrk-tv/image", "/api/nrk-tv2/image", "/_nrk-tv/image"], sendNrkImage);

  const isProxyMode = Boolean(options.gmMode && options.gmProxyTarget);
  if (isProxyMode) {
    app.get("/api/web-browser-proxy", handleWebBrowserProxyRequest);

    app.get("/", (req, res, next) => {
      if (typeof req.query.kom !== "undefined") {
        return next();
      }
      if (req.query.loggedout === "1") {
        const sendLogin = () => {
          res.clearCookie(sessionConfig.name!, { path: "/" });
          return res.sendFile(path.join(options.legacyRoot, "login.html"));
        };
        if (req.session && typeof req.session.destroy === "function") {
          return req.session.destroy(() => sendLogin());
        }
        return sendLogin();
      }
      if (!deploymentProfile.features.vtt) {
        if (!req.session?.isPlayer && !req.session?.isGM) {
          return res.sendFile(path.join(options.legacyRoot, "login.html"));
        }
        return res.redirect(buildVellumOsLaunchUrl(req, deploymentProfile));
      }
      const wantsMdvcLobby = typeof req.query.mdvcversion !== "undefined";
      if (wantsMdvcLobby) {
        if (!req.session?.isPlayer && !req.session?.isGM) {
          return res.sendFile(path.join(options.legacyRoot, "login.html"));
        }
        const query = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";
        return res.redirect("/lobby" + query);
      }
      const ip = getClientIp(req);
      // Delphi prioritizes stored system over URL parameter
      const system = getSystemForIp(ip) || (typeof req.query.system === 'string' ? req.query.system : undefined);
      // Only inject navn if explicitly in current request (matches Delphi behavior)
      const navn = typeof req.query.navn === 'string' ? req.query.navn : undefined;
      // Use stored targetdefault if available, otherwise use system-specific default (like Delphi)
      const storedTarget = getTargetdefaultForIp(ip);
      const targetdefault = storedTarget !== undefined ? storedTarget : getSystemDefaultTarget(system);
      return sendHtmlWithTimestamp(res, options.legacySlIndex, options.legacyRoot, system, navn, targetdefault);
    });

    app.use(async (req, res, next) => {
      const hasKom = typeof req.query.kom !== "undefined";
      const isTerning = req.path.startsWith("/terning.html");
      if (!hasKom && !isTerning) {
        return next();
      }
      try {
        const targetUrl = new URL(req.url, options.gmProxyTarget);
        if (targetUrl.origin !== new URL(options.gmProxyTarget!).origin) {
          return res.status(400).type("text/plain").send("Invalid proxy route");
        }
        if (!targetUrl.searchParams.get("navn") && options.defaultGmName) {
          targetUrl.searchParams.set("navn", options.defaultGmName);
        }
        const headers: Record<string, string> = {};
        Object.entries(req.headers).forEach(([key, value]) => {
          if (Array.isArray(value)) {
            headers[key] = value.join(", ");
          } else if (typeof value === "string") {
            headers[key] = value;
          }
        });
        delete headers["x-tsim-internal-ws"];
        delete headers["x-tsim-internal-auth"];
        delete headers["content-length"];
        delete headers["transfer-encoding"];
        headers["x-forwarded-proto"] = req.protocol;

        const response = await fetch(targetUrl.toString(), {
          method: req.method,
          headers,
          body: req.method !== "GET" && req.method !== "HEAD" && req.body !== undefined
            ? JSON.stringify(req.body) : undefined,
          redirect: "manual",
        });

        response.headers.forEach((value, name) => {
          if (name.toLowerCase() === "content-length") return;
          res.setHeader(name, value);
        });
        res.status(response.status);
        const buffer = Buffer.from(await response.arrayBuffer());
        res.send(buffer);
      } catch (_error) {
        res.status(502).type("text/plain").send("Proxy error");
      }
    });

    app.use(serveVersionedLegacyStaticFromMemory(options.legacyRoot));
    app.use(express.static(options.legacyRoot, {
      setHeaders: (res, filePath, stat) => setLegacyStaticHeaders(res, filePath)
    }));
    // Match Delphi behavior: return 200 with empty content for missing files instead of 404
    app.use((_req, res) => {
      res.status(200).send('');
    });
    return app;
  }

  const services =
    options.shared ??
    ({
      sessionStore: new SessionStore(),
      cardService: new CardService(),
      rngService: new RngService(),
      fortuneStore: new FortuneStore(),
      tokenSnapshotStore: new TokenSnapshotStore(tokenSnapshotFile),
      rollLogService: deploymentProfile.features.dice && options.usersRoot
        ? new RollLogService(options.usersRoot)
        : undefined,
    } satisfies SharedServices);

  const { sessionStore, cardService, rngService, fortuneStore, tokenSnapshotStore, rollLogService } = services;
  if (process.env.NODE_ENV === "test" && process.env.TSIM_TEST_ALLOW_LEGACY_DICE_UNAUTH === "true") {
    rngService.setEntropyRequired(false);
  }

  if (options.broadcastStore.isEnabled()) {
    applyGlobalBroadcast(sessionStore, true);
  }

  const terningRouter = createTerningRouter(
    sessionStore,
    rngService,
    cardService,
    fortuneStore,
    options.broadcastStore,
    tokenSnapshotStore,
    {
      legacyIndex: options.legacyIndex,
      legacySlIndex: options.legacySlIndex,
      gmPassword: options.gmPassword,
      defaultGmName: options.gmMode ? options.defaultGmName : undefined,
      yearZeroBridge: options.yearZeroBridge,
      tokenService: options.tokenService,
      tokenLibrary: options.tokenLibrary,
      audioEntropyService: options.audioEntropyService,
      refreshTokenStore: options.refreshTokenStore,
      journeyAuditService: options.journeyAuditService,
      verifiableEntropyCoordinator: options.verifiableEntropyCoordinator,
      shakeEntropyService: options.shakeEntropyService,
      dataRoot: options.dataRoot,
      usersRoot: options.usersRoot,
      rollLogService,
      vttFeaturesEnabled: deploymentProfile.features.vtt,
    },
  );

  app.use((req, res, next) => {
    const rootCommand = (req.path === "/" || req.path === "") && typeof req.query.kom !== "undefined";
    if ((rootCommand || /^\/terning\.html(?:\/|$)/i.test(req.path)) && classifyLegacyCommand(req.query).command === "LOGOUT") {
      googleDriveService.lockSession(req.sessionID);
    }
    if (rootCommand) {
      return terningRouter(req, res, next);
    }
    return next();
  });
  app.use("/terning.html", terningRouter);

  if (!deploymentProfile.features.maps) {
    app.use("/api/ttrpg-map", (_req, res) => {
      return sendDisabledVttFeature(res, "maps");
    });
  }

  // File upload endpoint — multipart (streams to disk) or JSON+base64 (legacy fallback)
  type StagedUpload = { path: string; size: number; uploadSpace: UploadSpace };
  const removeStagedUpload = async (file?: Partial<StagedUpload>) => {
    if (!file?.path) return;
    try {
      await fs.promises.unlink(file.path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[fupload] Staging cleanup deferred");
    } finally {
      activeUploadTempFiles.delete(file.path);
      file.uploadSpace?.release();
    }
  };
  const fuploadStorage: multer.StorageEngine = {
    _handleFile(req, file, cb) {
      const controller = new AbortController();
      const abort = () => controller.abort();
      req.once("aborted", abort);
      if (req.aborted) abort();
      void (async () => {
        const destination = path.resolve(os.tmpdir());
        const filename = `fup_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        const tempPath = path.join(destination, filename);
        const space = await openUploadSpace(options.usersRoot!, req.session!.username!, destination);
        let created = false;
        let size = 0;
        try {
          await space.ensure(0);
          controller.signal.throwIfAborted();
          const handle = await fs.promises.open(tempPath, "wx");
          created = true;
          activeUploadTempFiles.add(tempPath);
          try {
            await pipeline(file.stream, async () => {
              // Let pipeline destroy the stream with the write error, rather
              // than letting iterator teardown replace it with AbortError.
              for await (const chunk of file.stream.iterator({ destroyOnReturn: false })) {
                await space.ensure(size + chunk.length, true);
                controller.signal.throwIfAborted();
                await handle.writeFile(chunk);
                size += chunk.length;
                space.noteStaged(chunk.length);
              }
            }, { signal: controller.signal });
          } finally {
            await handle.close();
          }
          return { destination, filename, path: tempPath, size, uploadSpace: space };
        } catch (error) {
          if (created) await removeStagedUpload({ path: tempPath, uploadSpace: space });
          else space.release();
          throw error;
        }
      })().then((staged) => cb(null, staged), (error) => cb(error)).finally(() => req.off("aborted", abort));
    },
    _removeFile(_req, file, cb) {
      void removeStagedUpload(file).then(() => cb(null), cb);
    },
  };
  const fuploadMultipart = multer({ storage: fuploadStorage, limits: { fileSize: Infinity } });
  const fuploadGate = publicFileOperationGate("http:FUPLOAD", {
    resolvePriority: (req) => {
      const fields = req.body || {};
      const originalFilename = (req as any).file?.originalname || fields.filename || "";
      const requestedPriority = req.query?.priority || req.get("X-TSim-File-Priority") || "";
      return classifyFuploadQueuePriority(fields.path || "", originalFilename, requestedPriority);
    },
  });

  const getFuploadOperationId = (req: express.Request): string => {
    const value = String(req.get("X-TSim-Operation-Id") || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 120);
    return /^[a-zA-Z0-9_-]{8,120}$/.test(value) ? value : "";
  };

  const requireFuploadSession: express.RequestHandler = (req, res, next) => {
    const operationId = getFuploadOperationId(req);
    if (operationId) res.setHeader("X-TSim-Operation-Id", operationId);
    const username = req.session?.username;
    if (!username) return res.status(401).type("text/plain").send("Login required");

    if (operationId) {
      void options.journeyAuditService?.record({
        journeyId: operationId,
        operationId,
        stage: "file-copy-request-received",
        source: "server",
        username,
        outcome: "progress",
        detail: "target=same-origin route=/api/fupload",
        ip: req.ip || req.socket?.remoteAddress || "",
      }).catch(() => undefined);
    }
    next();
  };

  async function handleFupload(req: express.Request, res: express.Response) {
    const username = req.session?.username;
    if (!username) return res.status(401).type("text/plain").send("Login required");
    if (!options.usersRoot) return res.status(500).type("text/plain").send("Storage not configured");

    // Extract params from multipart fields or JSON body
    const staged = req.file as (Express.Multer.File & StagedUpload) | undefined;
    let cleanupPending = true;
    const cleanup = async () => {
      if (!cleanupPending) return;
      cleanupPending = false;
      await removeStagedUpload(staged);
    };
    const isMultipart = !!staged;
    const fields = isMultipart ? (req.body || {}) : (req.body || {});
    const origFilename = isMultipart ? (req as any).file.originalname : fields.filename;
    const relDir = fields.path || "";
    const compressed = isMultipart
      ? (fields.compressed === "1" || fields.compressed === "true")
      : !!fields.compressed;
    const operationId = getFuploadOperationId(req);
    const requestedPriority = req.query?.priority || req.get("X-TSim-File-Priority") || "";
    const filePriority = classifyFuploadQueuePriority(relDir, origFilename, requestedPriority);

    try {
      if (!origFilename) return res.status(400).type("text/plain").send("Missing filename");
      if (!isMultipart && !fields.content) return res.status(400).type("text/plain").send("Missing content");
      if (res.destroyed) return;
      const result = await saveUploadedFile({
        usersRoot: options.usersRoot,
        username,
        originalFilename: origFilename,
        relDir,
        compressed,
        tempFilePath: isMultipart ? (req as any).file.path : undefined,
        buffer: isMultipart ? undefined : Buffer.from(String(fields.content || ""), "base64"),
        fileSize: isMultipart ? (req as any).file.size : undefined,
        priority: filePriority,
      }, staged?.uploadSpace);
      await cleanup();
      const retention = scheduleMapSnapshotRetentionForUpload(
        result.safeDir,
        result.safeFilename,
        result.targetDir,
      );
      if (retention) void retention.catch(() => undefined);
      if (operationId) {
        void options.journeyAuditService?.record({
          journeyId: operationId,
          operationId,
          stage: "file-copy-storage-completed",
          source: "server",
          username,
          outcome: "ok",
          elapsedMs: result.totalMs,
          detail: `bytes=${result.fileSize} strategy=${result.writeStrategy}`,
          ip: req.ip || req.socket?.remoteAddress || "",
        }).catch(() => undefined);
      }
      console.log(`[fupload] Saved ${result.fileSize} bytes in ${result.totalMs}ms`);
      return res.type("text/plain").send(`OK: ${result.displayPath} (${result.fileSize} bytes)`);
    } catch (err: any) {
      await cleanup();
      if (err instanceof UploadSaveError) {
        if (operationId) {
          void options.journeyAuditService?.record({
            journeyId: operationId,
            operationId,
            stage: "file-copy-failed",
            source: "server",
            username,
            outcome: "failed",
            code: err.code,
            detail: "storage-save-failed",
            ip: req.ip || req.socket?.remoteAddress || "",
          }).catch(() => undefined);
        }
        res.setHeader("X-TSim-Error-Code", err.code);
        if (err.retryAfterMs > 0) {
          res.setHeader("Retry-After", String(Math.max(1, Math.ceil(err.retryAfterMs / 1000))));
        }
        return res.status(err.status).type("text/plain").send(err.message);
      }
      console.error("[fupload] Error writing upload:", err);
      return res.status(500).type("text/plain").send("Error writing file");
    } finally {
      await cleanup();
    }
  }

  app.post(
    fuploadRoutePath,
    requireFuploadSession,
    (req, res, next) => fuploadMultipart.single("file")(req, res, (error) => {
      if (error instanceof UploadSpaceError || error instanceof UploadSaveError) {
        res.setHeader("X-TSim-Error-Code", error.code);
        return res.status(error instanceof UploadSaveError ? error.status : 507).type("text/plain").send(error.message);
      }
      if (error?.code === "ENOSPC" || error?.code === "EDQUOT") {
        res.setHeader("X-TSim-Error-Code", "STORAGE_LOW_SPACE");
        return res.status(507).type("text/plain").send("Insufficient upload storage; the previous file was preserved.");
      }
      return next(error);
    }),
    parseJson,
    (req, res, next) => {
      fuploadGate(req, res, (err?: unknown) => {
        if (err) {
          void removeStagedUpload(req.file);
        }
        next(err);
      });
    },
    handleFupload,
  );

  // Lobby page - post-login hub
  app.get("/lobby", (req, res) => {
    if (!req.session?.isPlayer && !req.session?.isGM) {
      return res.sendFile(path.join(options.legacyRoot, "login.html"));
    }
    if (!deploymentProfile.features.vtt) {
      return res.redirect(buildVellumOsLaunchUrl(req, deploymentProfile));
    }
    const lobbyPath = path.join(options.legacyRoot, "lobby.html");
    let html = fs.readFileSync(lobbyPath, "utf8");
    const origins = config.network ? {
      player: config.network.playerUrl || `http://${config.network.playerHost}:${options.playerPort}`,
      admin: config.network.adminUrl || null
    } : null;
    const flag = `<script>window.listenerOrigins=${JSON.stringify(origins).replace(/</g, "\\u003c")};var LOBBY_IS_GM_PORT=${options.gmMode ? "true" : "false"};var LOBBY_PLAYER_PORT=${options.playerPort};var LOBBY_GM_PORT=${options.gmPort};</script>`;
    html = html.replace("<canvas", flag + "\n<canvas");
    res.type("html").send(html);
  });

  // Session-based routing for root path
  app.get("/", (req, res, next) => {
    if (typeof req.query.kom !== "undefined") {
      return terningRouter(req, res, next);
    }
    if (req.query.loggedout === "1") {
      const sendLogin = () => {
        res.clearCookie(sessionConfig.name!, { path: "/" });
        return res.sendFile(path.join(options.legacyRoot, "login.html"));
      };
      if (req.session && typeof req.session.destroy === "function") {
        return req.session.destroy(() => sendLogin());
      }
      return sendLogin();
    }

    const wantsMdvcLobby = typeof req.query.mdvcversion !== "undefined";

    const wantsTerminalLanding = req.query.terminal === "1" ||
      typeof req.query.system !== "undefined" ||
      typeof req.query.loadsheet !== "undefined" ||
      typeof req.query.protect !== "undefined" ||
      typeof req.query.navn !== "undefined" ||
      typeof req.query.targetdefault !== "undefined";

    const ip = getClientIp(req);
    const system = getSystemForIp(ip) || (typeof req.query.system === 'string' ? req.query.system : undefined);
    const navn = typeof req.query.navn === 'string' ? req.query.navn : (req.session?.displayName || undefined);
    const storedTarget = getTargetdefaultForIp(ip);
    const targetdefault = storedTarget !== undefined ? storedTarget : getSystemDefaultTarget(system);

    // Check session state and route accordingly
    if (!req.session?.isPlayer && !req.session?.isGM) {
      // Not logged in - serve login page
      return res.sendFile(path.join(options.legacyRoot, "login.html"));
    }

    if (wantsMdvcLobby && deploymentProfile.features.vtt) {
      const query = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";
      return res.redirect("/lobby" + query);
    }

    if (!deploymentProfile.features.vtt) {
      return res.redirect(buildVellumOsLaunchUrl(req, deploymentProfile));
    }

    if (!wantsTerminalLanding) {
      if (getLaunchTargetPreference(req, deploymentProfile) === "vellumos") {
        return res.redirect(buildVellumOsLaunchUrl(req, deploymentProfile));
      }
      return res.redirect("/lobby");
    }

    if (options.gmMode) {
      // This is port 18082 (GM port)
      if (req.session.isGM) {
        // SL logged in on GM port - serve SL page
        return sendHtmlWithTimestamp(res, options.legacySlIndex, options.legacyRoot, system, "SL", targetdefault);
      } else {
        // Not logged in as GM on GM port - show login page so they can log in as SL
        return res.sendFile(path.join(options.legacyRoot, "login.html"));
      }
    } else {
      // This is port 18081 (player port)
      // Serve player page to anyone logged in (player OR GM)
      // This allows GM to view the player interface in a separate tab
      return sendHtmlWithTimestamp(res, options.legacyIndex, options.legacyRoot, system, navn, targetdefault);
    }
  });

  // Explicit routes for player and SL pages (with session checks)
  app.get("/index_rp.html", (req, res) => {
    if (!req.session?.isPlayer && !req.session?.isGM) {
      return res.redirect("/");
    }
    if (!deploymentProfile.features.vtt) {
      return res.redirect(buildVellumOsLaunchUrl(req, deploymentProfile));
    }
    const ip = getClientIp(req);
    const system = getSystemForIp(ip) || (typeof req.query.system === 'string' ? req.query.system : undefined);
    const navn = typeof req.query.navn === 'string' ? req.query.navn : (req.session?.displayName || undefined);
    const storedTarget = getTargetdefaultForIp(ip);
    const targetdefault = storedTarget !== undefined ? storedTarget : getSystemDefaultTarget(system);
    return sendHtmlWithTimestamp(res, options.legacyIndex, options.legacyRoot, system, navn, targetdefault);
  });

  app.get("/helpSL.html", (req, res) => {
    if (!req.session?.isGM) {
      // Not logged in as SL - redirect to login
      return res.redirect("/");
    }
    if (!deploymentProfile.features.vtt) {
      return sendDisabledVttFeature(res, "vtt");
    }
    // Serve the actual helpSL.html file
    return res.sendFile(path.join(options.legacyRoot, "helpSL.html"));
  });

  app.get(/^\/sheet\/[^/]+\/[^/]+\/[^/]+\/index(?:_rp|_sl)?\.html$/i, (req, res, next) => {
    if (typeof req.query.mdvcversion === "undefined" && deploymentProfile.features.vtt) {
      return next();
    }
    if (!req.session?.isPlayer && !req.session?.isGM) {
      return res.sendFile(path.join(options.legacyRoot, "login.html"));
    }
    const query = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";
    return deploymentProfile.features.vtt
      ? res.redirect("/lobby" + query)
      : res.redirect(buildVellumOsLaunchUrl(req, deploymentProfile));
  });

  const getPublicStartupStatus = () => options.startupStatusProvider
    ? options.startupStatusProvider(false)
    : null;
  app.get("/healthz", (_req, res) => {
    const startup = getPublicStartupStatus();
    const mode = String(startup?.mode || "normal");
    res.setHeader("Cache-Control", "no-store");
    res.json({
      status: mode === "normal" ? "ok" : mode,
      shared: sharedPlaceholder,
      ...(options.gmMode ? { gm: true } : {}),
      processId: process.pid,
      startedAt: serverProcessStartedAt,
      deploymentProfile,
      ...(startup ? {
        startup: {
          schema: startup.schema,
          version: startup.version,
          mode: startup.mode,
          ready: startup.ready,
          acceptingTraffic: startup.acceptingTraffic,
          capabilities: startup.capabilities,
          missing: startup.missing,
        },
      } : {}),
    });
  });
  app.get("/healthz/deep", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const health = options.deepHealthProvider
      ? options.deepHealthProvider()
      : {
          schema: "tsim-deep-health-v1",
          status: "degraded",
          restartable: false,
          sampledAt: Date.now(),
          reasons: [{ code: "DEEP_HEALTH_UNAVAILABLE", restartable: false }],
        };
    return res.json({
      ...health,
      queues: {
        publicFileHttp: getPublicFileOperationQueueState(),
        atomicStorage: getAtomicFileStorageState(),
      },
    });
  });
  app.get("/readyz", (_req, res) => {
    const startup = getPublicStartupStatus();
    const ready = !startup || startup.ready === true;
    res.status(ready ? 200 : 503).json({
      status: ready ? "ready" : "not-ready",
      mode: startup?.mode || "normal",
      acceptingTraffic: startup?.acceptingTraffic ?? true,
    });
  });

  if (!options.gmMode) {

    // API endpoints require login
    app.get("/api/cards", (req, res) => {
      if (!req.session?.isPlayer && !req.session?.isGM) {
        return res.status(401).json({ error: "Login required" });
      }
      res.json({ decks: cardService.list() });
    });

    app.post("/api/cards/:id", (req, res) => {
      if (!req.session?.isPlayer && !req.session?.isGM) {
        return res.status(401).json({ error: "Login required" });
      }
      const { id } = req.params;
      const min = Number(req.query.min ?? 0);
      const max = Number(req.query.max ?? 0);
      cardService.createDeck(id, min, max);
      res.json({ id, min, max });
    });

    app.post("/api/cards/:id/pull", (req, res) => {
      if (!req.session?.isPlayer && !req.session?.isGM) {
        return res.status(401).json({ error: "Login required" });
      }
      const { id } = req.params;
      const nr = Number(req.query.nr ?? 0);
      const pid = Number(req.query.pid ?? 0);
      try {
        const card = cardService.pull(id, nr, pid);
        res.json({ card });
      } catch (error) {
        res.status(404).json({ error: (error as Error).message });
      }
    });

    app.post("/api/cards/:id/push", (req, res) => {
      if (!req.session?.isPlayer && !req.session?.isGM) {
        return res.status(401).json({ error: "Login required" });
      }
      const { id } = req.params;
      const card = Number(req.query.card);
      try {
        cardService.push(id, card);
        res.json({ card });
      } catch (error) {
        res.status(404).json({ error: (error as Error).message });
      }
    });

    app.get("/api/dice", (req, res) => {
      if (!req.session?.isPlayer && !req.session?.isGM) {
        return res.status(401).json({ error: "Login required" });
      }
      const count = Number(req.query.count ?? 1);
      const sides = Number(req.query.sides ?? 6);
      try {
        const result = withRollBudget(rngService).rollDice(count, sides);
        res.json(result);
      } catch (error) {
        res.status(400).json({ error: (error as Error).message });
      }
    });
  }

  app.get("/api/token-snapshots", (req, res) => {
    if (!req.session?.isPlayer && !req.session?.isGM) {
      return res.status(401).json({ error: "Login required" });
    }
    res.json({ records: options.tokenSnapshotStore.list() });
  });

  app.get("/api/token-snapshots/latest", (req, res) => {
    if (!req.session?.isPlayer && !req.session?.isGM) {
      return res.status(401).json({ error: "Login required" });
    }
    const type = String(req.query.type ?? "").toLowerCase();
    if (!type) {
      return res.status(400).json({ error: "Missing type" });
    }
    const record = options.tokenSnapshotStore.latestByType(type as TokenSnapshotType);
    if (!record) {
      return res.status(404).json({ error: "Not found" });
    }
    return res.json(record);
  });

  app.use(["/api/nrk-tv", "/api/nrk-tv2", "/_nrk-tv"], (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  app.all(["/api/nrk-tv/live", "/api/nrk-tv2/live", "/_nrk-tv/live"], async (req, res) => {
    if (!hasVellumLogin(req)) {
      return res.status(401).json({ error: "Login required" });
    }
    try {
      const payload = await fetchNrkPsapiJson("/tv/live");
      res.setHeader("Cache-Control", "no-store");
      return res.json(payload);
    } catch (error: any) {
      return sendNrkError(res, error);
    }
  });

  app.all(["/api/nrk-tv/manifest/:channelId", "/api/nrk-tv2/manifest/:channelId", "/_nrk-tv/manifest/:channelId"], async (req, res) => {
    if (!hasVellumLogin(req)) {
      return res.status(401).json({ error: "Login required" });
    }
    const channelId = normalizeNrkChannelId(req.params.channelId);
    if (!channelId) {
      return res.status(400).json({ error: "Invalid channel id" });
    }
    try {
      const payload = await fetchNrkPsapiJson(`/playback/manifest/channel/${channelId}`);
      res.setHeader("Cache-Control", "no-store");
      return res.json(payload);
    } catch (error: any) {
      return sendNrkError(res, error);
    }
  });

  app.all(["/api/nrk-tv/epg", "/api/nrk-tv2/epg", "/_nrk-tv/epg"], async (req, res) => {
    if (!hasVellumLogin(req)) {
      return res.status(401).json({ error: "Login required" });
    }
    const channels = parseNrkChannelList(req.query.channels);
    if (!channels.length) {
      return res.status(400).json({ error: "Invalid channels" });
    }
    const date = normalizeNrkDate(req.query.date);
    if (req.query.date && !date) {
      return res.status(400).json({ error: "Invalid date" });
    }
    try {
      const payload = await fetchNrkPsapiJson(`/tv/epg/${channels.join(",")}`, date ? { date } : undefined);
      res.setHeader("Cache-Control", "no-store");
      return res.json(payload);
    } catch (error: any) {
      return sendNrkError(res, error);
    }
  });

  app.all(["/api/nrk-tv/search/popular", "/api/nrk-tv2/search/popular", "/_nrk-tv/search/popular"], (req, res) => {
    if (!hasVellumLogin(req)) {
      return res.status(401).json({ error: "Login required" });
    }
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) ? rawLimit : 12;
    res.setHeader("Cache-Control", "no-store");
    return res.json({
      queries: getNrkPopularSearchQueries(limit).map((item) => ({
        query: item.query,
        count: item.count,
        seeded: item.count === 0,
      })),
    });
  });

  app.all(["/api/nrk-tv/vod/search", "/api/nrk-tv2/vod/search", "/_nrk-tv/vod/search"], async (req, res) => {
    if (!hasVellumLogin(req)) {
      return res.status(401).json({ error: "Login required" });
    }
    const q = normalizeNrkSearchText(req.query.q);
    const page = normalizeNrkPageNumber(req.query.page);
    const pageSize = normalizeNrkPageSize(req.query.pageSize);
    const shouldRecordSearch = String(req.query.record ?? "1") !== "0";
    if (!q) {
      return res.status(400).json({ error: "Missing query" });
    }
    if (!page || !pageSize) {
      return res.status(400).json({ error: "Invalid paging" });
    }
    try {
      const payload = await fetchNrkPsapiJson("/search", {
        q,
        page,
        maxResultsPerPage: pageSize,
        medium: "tv",
        includeHighLights: "false"
      });
      if (shouldRecordSearch) {
        recordNrkSearchQuery(q);
      }
      res.setHeader("Cache-Control", "no-store");
      return res.json(payload);
    } catch (error: any) {
      return sendNrkError(res, error);
    }
  });

  app.all(["/api/nrk-tv/vod/pages", "/api/nrk-tv2/vod/pages", "/_nrk-tv/vod/pages"], async (req, res) => {
    if (!hasVellumLogin(req)) {
      return res.status(401).json({ error: "Login required" });
    }
    try {
      const payload = await fetchNrkPsapiJson("/tv/pages");
      res.setHeader("Cache-Control", "no-store");
      return res.json(payload);
    } catch (error: any) {
      return sendNrkError(res, error);
    }
  });

  app.all(["/api/nrk-tv/vod/page/:pageId", "/api/nrk-tv2/vod/page/:pageId", "/_nrk-tv/vod/page/:pageId"], async (req, res) => {
    if (!hasVellumLogin(req)) {
      return res.status(401).json({ error: "Login required" });
    }
    const pageId = normalizeNrkVodId(req.params.pageId);
    if (!pageId) {
      return res.status(400).json({ error: "Invalid page id" });
    }
    try {
      const payload = await fetchNrkPsapiJson(`/tv/pages/${pageId}`);
      res.setHeader("Cache-Control", "no-store");
      return res.json(payload);
    } catch (error: any) {
      return sendNrkError(res, error);
    }
  });

  app.all(["/api/nrk-tv/vod/series/:seriesId", "/api/nrk-tv2/vod/series/:seriesId", "/_nrk-tv/vod/series/:seriesId"], async (req, res) => {
    if (!hasVellumLogin(req)) {
      return res.status(401).json({ error: "Login required" });
    }
    const seriesId = normalizeNrkVodId(req.params.seriesId);
    if (!seriesId) {
      return res.status(400).json({ error: "Invalid series id" });
    }
    try {
      const payload = await fetchNrkPsapiJson(`/tv/catalog/series/${seriesId}`);
      res.setHeader("Cache-Control", "no-store");
      return res.json(payload);
    } catch (error: any) {
      return sendNrkError(res, error);
    }
  });

  app.all(["/api/nrk-tv/vod/series/:seriesId/seasons/:seasonId", "/api/nrk-tv2/vod/series/:seriesId/seasons/:seasonId", "/_nrk-tv/vod/series/:seriesId/seasons/:seasonId"], async (req, res) => {
    if (!hasVellumLogin(req)) {
      return res.status(401).json({ error: "Login required" });
    }
    const seriesId = normalizeNrkVodId(req.params.seriesId);
    const seasonId = normalizeNrkVodId(req.params.seasonId);
    if (!seriesId || !seasonId) {
      return res.status(400).json({ error: "Invalid series or season id" });
    }
    try {
      const payload = await fetchNrkPsapiJson(`/tv/catalog/series/${seriesId}/seasons/${seasonId}`);
      res.setHeader("Cache-Control", "no-store");
      return res.json(payload);
    } catch (error: any) {
      return sendNrkError(res, error);
    }
  });

  app.all(["/api/nrk-tv/vod/series/:seriesId/instalments", "/api/nrk-tv2/vod/series/:seriesId/instalments", "/_nrk-tv/vod/series/:seriesId/instalments"], async (req, res) => {
    if (!hasVellumLogin(req)) {
      return res.status(401).json({ error: "Login required" });
    }
    const seriesId = normalizeNrkVodId(req.params.seriesId);
    const page = normalizeNrkVodId(req.query.page);
    const pageSize = normalizeNrkPageSize(req.query.pageSize);
    if (!seriesId || !pageSize) {
      return res.status(400).json({ error: "Invalid series id or paging" });
    }
    const query: Record<string, string> = { pageSize };
    if (page) query.page = page;
    try {
      const payload = await fetchNrkPsapiJson(`/tv/catalog/series/${seriesId}/instalments`, query);
      res.setHeader("Cache-Control", "no-store");
      return res.json(payload);
    } catch (error: any) {
      return sendNrkError(res, error);
    }
  });

  app.all(["/api/nrk-tv/vod/program/:programId", "/api/nrk-tv2/vod/program/:programId", "/_nrk-tv/vod/program/:programId"], async (req, res) => {
    if (!hasVellumLogin(req)) {
      return res.status(401).json({ error: "Login required" });
    }
    const programId = normalizeNrkProgramId(req.params.programId);
    if (!programId) {
      return res.status(400).json({ error: "Invalid program id" });
    }
    try {
      const payload = await fetchNrkPsapiJson(`/tv/catalog/programs/${programId}`);
      res.setHeader("Cache-Control", "no-store");
      return res.json(payload);
    } catch (error: any) {
      return sendNrkError(res, error);
    }
  });

  app.all(["/api/nrk-tv/vod/metadata/:programId", "/api/nrk-tv2/vod/metadata/:programId", "/_nrk-tv/vod/metadata/:programId"], async (req, res) => {
    if (!hasVellumLogin(req)) {
      return res.status(401).json({ error: "Login required" });
    }
    const programId = normalizeNrkProgramId(req.params.programId);
    if (!programId) {
      return res.status(400).json({ error: "Invalid program id" });
    }
    try {
      const payload = await fetchNrkPsapiJson(`/playback/metadata/program/${programId}`);
      res.setHeader("Cache-Control", "no-store");
      return res.json(payload);
    } catch (error: any) {
      return sendNrkError(res, error);
    }
  });

  app.all(["/api/nrk-tv/vod/manifest/:programId", "/api/nrk-tv2/vod/manifest/:programId", "/_nrk-tv/vod/manifest/:programId"], async (req, res) => {
    if (!hasVellumLogin(req)) {
      return res.status(401).json({ error: "Login required" });
    }
    const programId = normalizeNrkProgramId(req.params.programId);
    if (!programId) {
      return res.status(400).json({ error: "Invalid program id" });
    }
    try {
      const payload = await fetchNrkPsapiJson(`/playback/manifest/program/${programId}`);
      res.setHeader("Cache-Control", "no-store");
      return res.json(payload);
    } catch (error: any) {
      return sendNrkError(res, error);
    }
  });

  app.get("/api/web-browser-proxy", handleWebBrowserProxyRequest);

  // Check .access ACL for public_html directories
  // Walks from the requested file's directory up to publicHtmlRoot looking for .access
  async function checkPublicHtmlAccess(publicHtmlRoot: string, reqPath: string, requestingUser: string): Promise<boolean> {
    return (await resolvePublicHtmlAccess(publicHtmlRoot, reqPath, requestingUser)) !== false;
  }

  // An empty ACL identifier means there was no .access file.
  async function resolvePublicHtmlAccess(publicHtmlRoot: string, reqPath: string, requestingUser: string): Promise<string | false> {
    const resolved = path.resolve(publicHtmlRoot, reqPath.replace(/^\/+/, ""));
    const normalizedRoot = path.resolve(publicHtmlRoot);
    if (!isPathInside(normalizedRoot, resolved, true)) return false;
    let dir = path.dirname(resolved);
    try {
      if ((await fs.promises.stat(resolved)).isDirectory()) dir = resolved;
    } catch (error: any) {
      if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") return false;
    }

    while (isPathInside(normalizedRoot, dir, true)) {
      const accessFile = path.join(dir, ".access");
      let content: string | null = null;
      try {
        content = await fs.promises.readFile(accessFile, "utf-8");
      } catch (error: any) {
        // Missing ACLs inherit; unreadable ACLs must never grant access.
        if (error?.code !== "ENOENT") return false;
      }
      if (content !== null) {
        try {
          const lines = content.split(/\r?\n/);
          const allowed: string[] = [];
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith("#")) continue;
            const match = trimmed.match(/^allow\s*:\s*(.+)$/i);
            if (match) {
              const entries = match[1].split(",").map(e => e.trim().toLowerCase());
            if (entries.includes("all")) return accessFile;
              if (entries.includes("none")) return false;
              allowed.push(...entries);
            }
          }
          if (allowed.includes(requestingUser.toLowerCase())) return accessFile;
          // .access file exists but no allow: line → deny
          return false;
        } catch {
          return false;
        }
      }
      if (dir === normalizedRoot) break;
      dir = path.dirname(dir);
    }
    // No .access file found anywhere → default allow all
    return "";
  }

  function sanitizeLiveBootstrapLogin(value: unknown): string {
    return String(value ?? "").trim().replace(/[^a-zA-Z0-9._-]/g, "");
  }

  function sanitizeLiveBootstrapGameId(value: unknown): string {
    return String(value ?? "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "");
  }

  app.get("/api/rooms/public-manifest/:roomId", async (req, res) => {
    if (!req.session?.isPlayer && !req.session?.isGM) {
      return res.status(401).json({ error: "Login required" });
    }
    if (!options.usersRoot) {
      return res.status(500).json({ error: "Storage not configured" });
    }

    const rawRoomId = String(req.params.roomId || "").trim().toLowerCase();
    const roomId = normalizePublishedRoomId(rawRoomId);
    if (!roomId || roomId !== rawRoomId) {
      return res.status(400).json({ error: "Invalid room id" });
    }

    const requestingUser = String(req.session?.username || "").trim();
    const requestedOwner = sanitizeLiveBootstrapLogin(req.query.owner).toLowerCase();
    const discovered = requestedOwner
      ? [await findPublishedRoomManifest(options.usersRoot, requestedOwner, roomId)]
          .filter(Boolean)
      : await findPublishedRoomManifests(options.usersRoot, roomId);
    const accessible: typeof discovered = [];
    for (const candidate of discovered) {
      if (requestedOwner && candidate.owner.toLowerCase() !== requestedOwner) continue;
      const publicHtmlRoot = path.join(options.usersRoot!, candidate.owner, "public_html");
      if (await checkPublicHtmlAccess(publicHtmlRoot, candidate.relativePath, requestingUser)) accessible.push(candidate);
    }

    if (!accessible.length) {
      return res.status(404).json({ error: "Published room manifest not found" });
    }

    const ownManifest = accessible.find(
      (candidate) => candidate.owner.toLowerCase() === requestingUser.toLowerCase(),
    );
    if (!requestedOwner && !ownManifest && accessible.length > 1) {
      return res.status(409).json({
        error: "More than one owner published this room id; specify the room owner",
        code: "ROOM_OWNER_AMBIGUOUS",
      });
    }

    const selected = ownManifest || accessible[0];
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Location", `/~${encodeURIComponent(selected.owner)}/${selected.relativePath}`);
    res.setHeader("X-Vellum-Room-Owner", selected.owner);
    return res.type("application/json").send(selected.text);
  });

  app.get("/api/ttrpg-map/live-current", async (req, res) => {
    if (!req.session?.isPlayer && !req.session?.isGM) {
      return res.status(401).json({ error: "Login required" });
    }
    if (!options.usersRoot) {
      return res.status(500).json({ error: "Storage not configured" });
    }

    const gmLogin = sanitizeLiveBootstrapLogin(req.query.gm);
    const gameId = sanitizeLiveBootstrapGameId(req.query.game);
    if (!gmLogin || !gameId) {
      return res.status(400).json({ error: "Missing gm or game" });
    }

    const publicHtmlRoot = path.join(options.usersRoot, gmLogin, "public_html");
    const snapshotsDir = path.join(publicHtmlRoot, "ttrpg-map", "live-v3", gameId, "snapshots");
    let currentSnapshot: Awaited<ReturnType<typeof mapSnapshotLookup.readLatest>>;
    try {
      currentSnapshot = await mapSnapshotLookup.readLatest(snapshotsDir, "live");
    } catch (error: any) {
      return res.status(500).json({ error: "Could not read live snapshots" });
    }
    if (!currentSnapshot) {
      return res.status(404).json({ error: "Not found", snapshotRetention: getMapSnapshotRetentionCapabilities() });
    }

    const requestingUser = String(req.session?.username || "").trim();
    const manifestUrl = `/api/ttrpg-map/live-current?gm=${encodeURIComponent(gmLogin)}&game=${encodeURIComponent(gameId)}`;

    const snapshotName = currentSnapshot.snapshotName;
    const requestRelPath = path.posix.join("ttrpg-map", "live-v3", gameId, "snapshots", snapshotName);
    if (!await checkPublicHtmlAccess(publicHtmlRoot, requestRelPath, requestingUser)) {
      return res.status(403).json({ error: "Access denied" });
    }
    const parsed = currentSnapshot.snapshot;
    const project = parsed && typeof parsed === "object" ? (parsed as any).project : null;
    const snapshotUrl = `/~${encodeURIComponent(gmLogin)}/ttrpg-map/live-v3/${encodeURIComponent(gameId)}/snapshots/${encodeURIComponent(snapshotName)}`;
    return res.json({
      version: Number((parsed as any)?.version || 0) || 0,
      appVersion: String((parsed as any)?.appVersion || "").trim(),
      gameId,
      gameName: String((parsed as any)?.gameName || "").trim(),
      gmLogin,
      revision: Number(project?.revision || 0) || 0,
      activeSceneId: String(project?.activeSceneId || "").trim(),
      manifestUrl,
      snapshotUrl,
      snapshotName,
      snapshotRetention: getMapSnapshotRetentionCapabilities(),
      updatedAt: Number((parsed as any)?.savedAt || Date.now()) || Date.now(),
    });
  });

  app.get("/api/ttrpg-map/draft-current", async (req, res) => {
    if (!req.session?.isPlayer && !req.session?.isGM) {
      return res.status(401).json({ error: "Login required" });
    }
    if (!options.usersRoot) {
      return res.status(500).json({ error: "Storage not configured" });
    }

    const username = sanitizeLiveBootstrapLogin(req.session?.username);
    const gameId = sanitizeLiveBootstrapGameId(req.query.game);
    if (!username || !gameId) {
      return res.status(400).json({ error: "Missing game" });
    }

    const publicHtmlRoot = path.join(options.usersRoot, username, "public_html");
    const snapshotsDir = path.join(publicHtmlRoot, "ttrpg-map", "draft-v1", gameId, "snapshots");
    let currentSnapshot: Awaited<ReturnType<typeof mapSnapshotLookup.readLatest>>;
    try {
      currentSnapshot = await mapSnapshotLookup.readLatest(snapshotsDir, "draft");
    } catch (error: any) {
      return res.status(500).json({ error: "Could not read draft snapshots" });
    }
    if (!currentSnapshot) {
      return res.status(404).json({ error: "Not found", snapshotRetention: getMapSnapshotRetentionCapabilities() });
    }

    const manifestUrl = `/api/ttrpg-map/draft-current?game=${encodeURIComponent(gameId)}`;
    const snapshotName = currentSnapshot.snapshotName;
    const parsed = currentSnapshot.snapshot;
    const project = parsed && typeof parsed === "object" ? (parsed as any).project : null;
    const snapshotUrl = `/~${encodeURIComponent(username)}/ttrpg-map/draft-v1/${encodeURIComponent(gameId)}/snapshots/${encodeURIComponent(snapshotName)}`;
    return res.json({
      version: Number((parsed as any)?.version || 0) || 0,
      appVersion: String((parsed as any)?.appVersion || "").trim(),
      gameId,
      gameName: String((parsed as any)?.gameName || "").trim(),
      gmLogin: String((parsed as any)?.gmLogin || username).trim() || username,
      revision: Number(project?.revision || 0) || 0,
      activeSceneId: String(project?.activeSceneId || "").trim(),
      manifestUrl,
      snapshotUrl,
      snapshotName,
      snapshotRetention: getMapSnapshotRetentionCapabilities(),
      updatedAt: Number((parsed as any)?.savedAt || Date.now()) || Date.now(),
      snapshot: parsed,
    });
  });

  // Serve the newest immutable release behind legacy "latest" links. Published
  // pointer files can be read-only on shared storage and may be stale.
  app.get(
    /^\/~([a-zA-Z0-9._-]+)\/rooms\/([a-z0-9][a-z0-9_-]{0,127})\/latest-room-manifest\.json$/,
    async (req, res, next) => {
      if (!req.session?.isPlayer && !req.session?.isGM) return next();
      if (!options.usersRoot) return next();

      const requestedOwner = String(req.params[0] || "").trim();
      const roomId = normalizePublishedRoomId(req.params[1]);
      const requestingUser = String(req.session?.username || "").trim();
      if (!roomId || !requestingUser) return next();

      const selected = await findPublishedRoomManifest(
        options.usersRoot,
        requestedOwner,
        roomId,
      );
      if (!selected) {
        if (requestedOwner.toLowerCase() !== requestingUser.toLowerCase()) {
          return next();
        }
        res.setHeader("Cache-Control", "no-store");
        return res.redirect(
          307,
          `/api/rooms/public-manifest/${encodeURIComponent(roomId)}`,
        );
      }

      const publicHtmlRoot = path.join(
        options.usersRoot,
        selected.owner,
        "public_html",
      );
      if (!await checkPublicHtmlAccess(
        publicHtmlRoot,
        selected.relativePath,
        requestingUser,
      )) {
        return res.status(403).type("text/plain").send(
          "Access denied / Ingen tilgang",
        );
      }
      res.setHeader("Cache-Control", "no-store");
      res.setHeader(
        "Content-Location",
        `/~${encodeURIComponent(selected.owner)}/${selected.relativePath}`,
      );
      res.setHeader("X-Vellum-Room-Owner", selected.owner);
      return res.type("application/json").send(selected.text);
    },
  );

  // Serve user public_html directories at /~username/
  if (options.usersRoot) {
    console.log("[static] User directories configured");
    const previewGrants = new PublicWebPreviewGrants();
    app.use(PUBLIC_WEB_PREVIEW_PATH, async (req, res) => {
      res.setHeader("Cache-Control", "private, no-store");
      const unavailable = () => res.status(404).type("text/plain").send("Published preview unavailable. Reopen the original link.");
      if (req.method !== "GET" && req.method !== "HEAD") return unavailable();
      if (!req.originalUrl.startsWith(PUBLIC_WEB_PREVIEW_PATH + "/")) return unavailable();
      const match = /^\/([A-Za-z0-9_-]{32})\/(.+)$/.exec(req.path);
      if (!match) return unavailable();
      const origin = getPublicWebOrigin(req);
      const grant = previewGrants.find(match[1], origin, String(req.ip || ""));
      if (!grant) return unavailable();

      try {
        const assetPath = decodePublicWebPath(match[2]);
        if (!assetPath || assetPath.startsWith("/")) return unavailable();
        // Check the issuing login without attaching it as this request's session.
        const viewer = await new Promise<session.SessionData | null | undefined>((resolve, reject) => {
          httpSessionStore.get(grant.sessionId, (error, value) => error ? reject(error) : resolve(value));
        });
        if ((!viewer?.isGM && !viewer?.isPlayer) || viewer.username !== grant.username) return unavailable();
        const publicHtml = path.join(options.usersRoot, grant.owner, "public_html");
        let relativePath = path.join(grant.directory, assetPath);
        if (assetPath.endsWith("/")) relativePath = path.join(relativePath, "index.html");
        const acl = await resolvePublicHtmlAccess(publicHtml, relativePath, grant.username);
        // A grant must never cross into another publication with different sharing rules.
        if (acl === false || acl !== grant.acl) return unavailable();
        const file = await resolvePublicWebFile(options.usersRoot, path.join(grant.owner, "public_html", relativePath));
        if (!file) return unavailable();
        if (isPublicWebPage(file) && req.get("Sec-Fetch-Dest") === "document") return unavailable();
        setPublicWebFileHeaders(res, file, origin + PUBLIC_WEB_PREVIEW_PATH + "/" + match[1] + "/");
        if (!isPublicWebPage(file)) res.setHeader("Access-Control-Allow-Origin", "*");
        res.removeHeader("X-Frame-Options");
        return res.sendFile(file, { cacheControl: false }, error => {
          if (!error) return;
          if (res.headersSent) res.destroy();
          else unavailable();
        });
      } catch {
        return unavailable();
      }
    });

    app.use(/^\/~([a-zA-Z0-9_-][a-zA-Z0-9._-]*)(?=\/|$)/, async (req, res, next) => {
      // Require login
      if (!req.session?.isPlayer && !req.session?.isGM) {
        return res.status(401).type("text/plain").send("Login required / Innlogging kreves");
      }

      // Use the same decoded path for ACL lookup as for static delivery.
      let urlPath: string;
      try {
        urlPath = decodePublicWebPath(req.path);
      } catch {
        return res.status(404).type("text/plain").send("Not found");
      }

      const username = req.params[0];
      const publicHtml = path.join(options.usersRoot!, username, "public_html");

      // Check .access ACL
      const requestingUser = req.session?.username || "";
      const access = await resolvePublicHtmlAccess(publicHtml, urlPath, requestingUser);
      if (access === false) {
        return res.status(403).type("text/plain").send("Access denied / Ingen tilgang");
      }

      if (req.method === "GET" || req.method === "HEAD") {
        try {
          const relativePath = urlPath.replace(/^\/+/, "");
          const pagePath = isPublicWebPage(relativePath) ? relativePath :
            !relativePath || urlPath.endsWith("/") || !path.extname(relativePath)
              ? path.join(relativePath, "index.html") : "";
          const origin = getPublicWebOrigin(req);
          if (pagePath && origin) {
            const page = await resolvePublicWebFile(options.usersRoot!, path.join(username, "public_html", pagePath));
            if (page) {
              const acl = await resolvePublicHtmlAccess(publicHtml, pagePath, requestingUser);
              if (acl === false) return res.status(403).type("text/plain").send("Access denied / Ingen tilgang");
              const token = previewGrants.issue({
                owner: username, directory: path.dirname(pagePath), acl,
                username: requestingUser, sessionId: req.sessionID,
                origin, clientIp: String(req.ip || ""),
              });
              return sendPublicWebViewer(res, PUBLIC_WEB_PREVIEW_PATH + "/" + token, origin, path.basename(pagePath));
            }
          }
        } catch (error: any) {
          if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") {
            return res.status(404).type("text/plain").send("Published page unavailable");
          }
        }
      }

      express.static(publicHtml, {
        dotfiles: "deny",
        setHeaders: (response, filePath) => setPublicWebFileHeaders(response, filePath),
      })(req, res, next);
    });

    // WebDAV file server at /dav/
    const webdavMiddleware = createWebDAVMiddleware({
      usersRoot: options.usersRoot,
      verifyUser: verifyUserCredentials,
      getRegisteredUsers,
      getUserQuota,
      getUserGroups,
      dataRoot: options.dataRoot,
    });
    app.use("/dav", webdavMiddleware);
    console.log(`[webdav] WebDAV server mounted at /dav/`);
  }

  // Serve installed app package files directly from the server mirror as a
  // fallback for origins where Service Workers are unavailable (for example
  // http://LAN-IP:18081). The client still uses /_vfs/... URLs, but on these
  // origins the browser will hit this HTTP route instead of the SW.
  app.get(/.*\/_vfs(u)?\/(.+)/, (req, res, next) => {
    const requestPath = String(req.path || req.url || "");
    const ownerScopedIdx = requestPath.indexOf("/_vfsu/");
    const legacyIdx = requestPath.indexOf("/_vfs/");
    let ownerName = "";
    let relPart = "";
    if (ownerScopedIdx >= 0) {
      const ownerScopedRaw = requestPath.slice(ownerScopedIdx + "/_vfsu/".length);
      const ownerScopedSegments = ownerScopedRaw.split("/").filter(Boolean);
      if (ownerScopedSegments.length < 2) {
        return res.status(400).type("text/plain").send("Invalid app path");
      }
      try {
        ownerName = decodeURIComponent(ownerScopedSegments[0] || "");
      } catch {
        ownerName = ownerScopedSegments[0] || "";
      }
      try {
        relPart = ownerScopedSegments.slice(1).map((segment) => decodeURIComponent(segment)).join("/");
      } catch {
        relPart = ownerScopedSegments.slice(1).join("/");
      }
    } else if (legacyIdx >= 0) {
      const sessionUser = req.session?.username;
      if (!sessionUser) {
        return res.status(401).type("text/plain").send("Login required");
      }
      ownerName = sessionUser;
      relPart = requestPath.slice(legacyIdx + "/_vfs/".length);
      try {
        relPart = relPart.split("/").map((segment) => decodeURIComponent(segment)).join("/");
      } catch {
        // Keep raw path if decode fails; resolveUserPath below will still sanitize it.
      }
    } else {
      return next();
    }

    ownerName = String(ownerName || "").replace(/[^a-zA-Z0-9._-]/g, "_");
    try {
      relPart = requirePortableRelativePath(relPart);
    } catch {
      return res.status(400).type("text/plain").send("Invalid app path");
    }
    if (!ownerName || !relPart) return next();

    const mirrorRoot = getSharedAppStoreRoot(options.usersRoot);
    if (!mirrorRoot) {
      return res.status(500).type("text/plain").send("Shared app store not configured");
    }
    const absolutePath = path.resolve(mirrorRoot, relPart);
    if (!isPathInside(mirrorRoot, absolutePath, false)) {
      return res.status(400).type("text/plain").send("Invalid app path");
    }

    try {
      if (!fs.existsSync(absolutePath)) return next();
      const stat = fs.statSync(absolutePath);
      if (!stat.isFile()) return next();
      setIsolatedContentHeaders(res);
      setLegacyStaticHeaders(res, absolutePath);
      return res.sendFile(absolutePath);
    } catch (err) {
      console.error("[app-vfs] File response failed");
      return res.status(500).type("text/plain").send("Error reading app file");
    }
  });

  // Serve Home-backed files directly from the local/server mirror so large media
  // and similar consumers can stream without forcing a full VFS blob read first.
  // URL pattern: {scope}_homeu/{owner}/{relPath}
  app.get(/.*\/_homeu\/([^\/?#]+)\/(.+)/, (req, res, next) => {
    const requestPath = String(req.path || req.url || "");
    const homeIdx = requestPath.indexOf("/_homeu/");
    if (homeIdx < 0) return next();

    const rawPart = requestPath.slice(homeIdx + "/_homeu/".length);
    const segments = rawPart.split("/").filter(Boolean);
    if (segments.length < 2) {
      return res.status(400).type("text/plain").send("Invalid home path");
    }

    let ownerName = "";
    let relPart = "";
    try {
      ownerName = decodeURIComponent(segments[0] || "");
    } catch {
      ownerName = segments[0] || "";
    }
    try {
      relPart = segments.slice(1).map((segment) => decodeURIComponent(segment)).join("/");
    } catch {
      relPart = segments.slice(1).join("/");
    }

    ownerName = String(ownerName || "").replace(/[^a-zA-Z0-9._-]/g, "_");
    try {
      relPart = requirePortableRelativePath(relPart);
    } catch {
      return res.status(400).type("text/plain").send("Invalid home path");
    }
    if (!ownerName || !relPart) return next();

    const sessionUser = String(req.session?.username || "").replace(/[^a-zA-Z0-9._-]/g, "_");
    const sessionIsGM = !!req.session?.isGM;
    if (!options.usersRoot) return next();
    if (!sessionUser && !sessionIsGM) return next();
    if (!sessionIsGM && sessionUser !== ownerName) return next();

    const effectiveOwner = sessionIsGM ? ownerName : sessionUser;
    const absolutePath = resolveOwnUserHomePath(options.usersRoot, effectiveOwner, relPart);
    const rootPath = path.resolve(options.usersRoot, effectiveOwner);
    if (!absolutePath) {
      return res.status(400).type("text/plain").send("Invalid home path");
    }

    if (!isPathInside(rootPath, absolutePath, false)) {
      return res.status(400).type("text/plain").send("Invalid home path");
    }

    try {
      if (!fs.existsSync(absolutePath)) return next();
      const stat = fs.statSync(absolutePath);
      if (!stat.isFile()) return next();
      setIsolatedContentHeaders(res);
      return res.sendFile(absolutePath);
    } catch (err) {
      console.error("[home-stream] File response failed");
      return res.status(500).type("text/plain").send("Error reading home file");
    }
  });

  console.log("[static] Serving static files");
  app.use(serveVersionedLegacyStaticFromMemory(options.legacyRoot));
  app.use(express.static(options.legacyRoot, {
    setHeaders: (res, filePath, stat) => setLegacyStaticHeaders(res, filePath)
  }));
  // Match Delphi behavior: return 200 with empty content for missing files instead of 404
  app.use((req, res) => {
    // Log missing file requests for debugging
    if (req.path.startsWith('/sheet/')) {
      console.log("[static] File not found");
    }
    res.status(200).send('');
  });
  return app;
}

const explicitProxyTarget = process.env.GM_PROXY_PLAYER || process.env.GM_PROXY_TARGET;
const playerPort = config.playerPort;
const gmPort = config.gmPort;
const explicitPort = process.env.PORT ? Number(process.env.PORT) : undefined;
const dualPortEnv = process.env.TSIM_DUAL_PORT_MODE;
const dualPortMode = !explicitPort && dualPortEnv !== "false";
const gmModeEnv = process.env.GM_PORT_MODE === "true";
const gmProxyFallback = process.env.GM_PROXY_DEFAULT ?? "http://localhost:8081";
const gmProxyTarget = gmModeEnv ? explicitProxyTarget || (dualPortMode ? undefined : gmProxyFallback) : undefined;
const startupPortPlans = planStartupPorts(
  safeStartupService,
  dualPortMode
    ? [
        { id: "http:player", label: "Player HTTP service", port: playerPort, host: config.network?.playerHost },
        { id: "http:gm", label: "GM HTTP service", port: gmPort, host: config.network?.adminHost },
      ]
    : [{
        id: gmModeEnv ? "http:gm" : "http:player",
        label: gmModeEnv ? "GM HTTP service" : "Player HTTP service",
        port: explicitPort ?? (gmModeEnv ? gmPort : playerPort),
        host: gmModeEnv ? config.network?.adminHost : config.network?.playerHost,
      }],
);
const startupStatusProvider = (includeSensitive = false) => safeStartupService.getSnapshot({ includeSensitive });

if (gmModeEnv && !explicitProxyTarget && gmProxyTarget) {
  console.log(`[server] GM proxy defaulting to ${gmProxyTarget} (set GM_PROXY_PLAYER to override)`);
}

let exportedApp: express.Express;
let processShutdownController: ControlledServerShutdown | null = null;
let processShutdownExitScheduled = false;
let processShutdownSignalsInstalled = false;

function getControlledProcessShutdownState(): Record<string, any> {
  return processShutdownController
    ? processShutdownController.getState()
    : { active: false, available: false };
}

function requestControlledProcessShutdown(reason: string): Promise<unknown> {
  if (!processShutdownController) {
    return Promise.reject(new Error("CONTROLLED_SHUTDOWN_NOT_READY"));
  }
  const operation = processShutdownController.request(reason);
  if (!processShutdownExitScheduled) {
    processShutdownExitScheduled = true;
    operation.then(() => {
      process.exitCode = 0;
      setImmediate(() => process.exit(0));
    }).catch((error) => {
      processShutdownExitScheduled = false;
      process.exitCode = 1;
      console.error(
        "[shutdown] Controlled process shutdown failed; process left running:",
        error instanceof Error ? error.message : String(error),
      );
    });
  }
  return operation;
}

function installControlledProcessShutdownSignals(): void {
  if (processShutdownSignalsInstalled) return;
  processShutdownSignalsInstalled = true;
  const handleSignal = (signal: string) => {
    console.log(`[shutdown] ${signal} received; beginning controlled shutdown`);
    void requestControlledProcessShutdown(signal.toLowerCase());
  };
  process.once("SIGINT", () => handleSignal("SIGINT"));
  process.once("SIGTERM", () => handleSignal("SIGTERM"));
}

function isLoopbackAddress(value: string): boolean {
  const address = String(value || "").trim().toLowerCase();
  return address === "127.0.0.1"
    || address === "::1"
    || address === "::ffff:127.0.0.1";
}

function createStartupDiagnosticsApp(gmMode: boolean): express.Express {
  const app = express();
  app.disable("x-powered-by");
  app.get("/healthz", (_req, res) => {
    const startup = safeStartupService.getPublicSnapshot();
    res.setHeader("Cache-Control", "no-store");
    res.json({
      status: startup.mode,
      recoveryOnly: true,
      gm: gmMode,
      processId: process.pid,
      startedAt: serverProcessStartedAt,
      deploymentProfile: runtimeDeploymentProfile,
      startup,
    });
  });
  app.get("/healthz/deep", (_req, res) => {
    const startup = safeStartupService.getPublicSnapshot();
    res.setHeader("Cache-Control", "no-store");
    return res.json({
      schema: "tsim-deep-health-v1",
      status: "failed",
      restartable: false,
      sampledAt: Date.now(),
      processId: process.pid,
      startedAt: serverProcessStartedAt,
      reasons: [{ code: "REDUCED_STARTUP_MODE", restartable: false, detail: startup.mode }],
    });
  });
  app.get("/api/vellumos/runtime-profile", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-TSim-Deployment-Profile", runtimeDeploymentProfile.id);
    return res.json(runtimeDeploymentProfile);
  });
  app.get("/api/vellumos/runtime-profile.js", (_req, res) => {
    const serialized = JSON.stringify(runtimeDeploymentProfile).replace(/</g, "\\u003c");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-TSim-Deployment-Profile", runtimeDeploymentProfile.id);
    return res.type("application/javascript").send(
      `window.VELLUM_DEPLOYMENT_PROFILE=${serialized};\n`,
    );
  });
  app.get("/readyz", (_req, res) => {
    const startup = safeStartupService.getPublicSnapshot();
    res.status(503).json({
      status: "not-ready",
      recoveryOnly: true,
      mode: startup.mode,
      acceptingTraffic: startup.acceptingTraffic,
    });
  });
  app.get("/api/debug/startup-status", (req, res) => {
    const expectedToken = String(process.env.TSIM_CONTROL_TOKEN || "");
    const suppliedToken = String(req.headers["x-tsim-control-token"] || "");
    const expectedBuffer = Buffer.from(expectedToken, "utf8");
    const suppliedBuffer = Buffer.from(suppliedToken, "utf8");
    const tokenAccepted = expectedBuffer.length > 0
      && suppliedBuffer.length === expectedBuffer.length
      && timingSafeEqual(suppliedBuffer, expectedBuffer);
    const allowed = isLoopbackAddress(String(req.socket.remoteAddress || "")) || tokenAccepted;
    if (!allowed) {
      return res.status(403).json({ error: "Local access or TSim control token required" });
    }
    res.setHeader("Cache-Control", "no-store");
    return res.json(safeStartupService.getSnapshot({ includeSensitive: true }));
  });
  app.use((_req, res) => {
    const startup = safeStartupService.getPublicSnapshot();
    res.status(503).json({
      error: "TSIM_REDUCED_STARTUP_MODE",
      message: "TSim services are unavailable because critical startup validation failed.",
      startup,
    });
  });
  return app;
}

function startConfiguredExternalProbes(): void {
  if (process.env.TSIM_STARTUP_EXTERNAL_PROBES === "false") return;
  if (googleDriveService?.isConfigured()) {
    void probeExternalHttpService(safeStartupService, {
      id: "external:google-drive",
      label: "Google Drive",
      url: "https://www.googleapis.com/discovery/v1/apis/drive/v3/rest",
      timeoutMs: Number(process.env.TSIM_STARTUP_EXTERNAL_TIMEOUT_MS) || 2500,
    });
  }
  if (gmProxyTarget) {
    try {
      const healthUrl = new URL("/healthz", gmProxyTarget).toString();
      void probeExternalHttpService(safeStartupService, {
        id: "external:gm-player-proxy",
        label: "GM player-server proxy",
        url: healthUrl,
        timeoutMs: Number(process.env.TSIM_STARTUP_EXTERNAL_TIMEOUT_MS) || 2500,
      });
    } catch (error) {
      safeStartupService.setService({
        id: "external:gm-player-proxy",
        category: "external",
        label: "GM player-server proxy",
        state: "unavailable",
        required: false,
        message: `GM proxy target is invalid: ${error instanceof Error ? error.message : String(error)}`,
        remediation: "Set GM_PROXY_PLAYER to a valid HTTP(S) URL.",
      });
    }
  } else {
    safeStartupService.setService({
      id: "external:gm-player-proxy",
      category: "external",
      label: "GM player-server proxy",
      state: "disabled",
      required: false,
      message: "A separate GM-to-player proxy is not used in this server mode.",
    });
  }
}

function markOptionalServicesUnavailableInReducedMode(): void {
  safeStartupService.setService({
    id: "entropy:udp",
    category: "entropy",
    label: "UDP entropy",
    state: runtimeDeploymentProfile.features.dice && config.udpRng.enabled ? "unavailable" : "disabled",
    required: false,
    message: !runtimeDeploymentProfile.features.dice
      ? `UDP entropy is disabled by the ${runtimeDeploymentProfile.label} deployment profile.`
      : config.udpRng.enabled
      ? "UDP entropy was not started because core game services are in reduced startup mode."
      : "UDP entropy is disabled; OS crypto remains available.",
  });
  safeStartupService.setService({
    id: "entropy:audio",
    category: "entropy",
    label: "Audio entropy",
    state: runtimeDeploymentProfile.features.dice && config.audioEntropy.autoStart ? "unavailable" : "disabled",
    required: false,
    message: !runtimeDeploymentProfile.features.dice
      ? `Audio entropy is disabled by the ${runtimeDeploymentProfile.label} deployment profile.`
      : config.audioEntropy.autoStart
      ? "Audio entropy was not started because core game services are in reduced startup mode."
      : "Audio entropy input is disabled.",
  });
  safeStartupService.setService({
    id: "entropy:verifiable",
    category: "entropy",
    label: "Verifiable entropy",
    state: runtimeDeploymentProfile.features.dice && config.verifiableEntropy.enabled ? "unavailable" : "disabled",
    required: false,
    message: !runtimeDeploymentProfile.features.dice
      ? `Verifiable entropy is disabled by the ${runtimeDeploymentProfile.label} deployment profile.`
      : config.verifiableEntropy.enabled
      ? "Verifiable entropy was not started because core game services are in reduced startup mode."
      : "Verifiable entropy is disabled.",
  });
  if (googleDriveService?.isConfigured()) {
    safeStartupService.setService({
      id: "external:google-drive",
      category: "external",
      label: "Google Drive",
      state: "unavailable",
      required: false,
      message: "Google Drive was not started because core game services are in reduced startup mode.",
    });
  }
  safeStartupService.setService({
    id: "external:gm-player-proxy",
    category: "external",
    label: "GM player-server proxy",
    state: "disabled",
    required: false,
    message: "The GM player-server proxy is disabled in reduced startup mode.",
  });
  safeStartupService.setCapability("udp-entropy", false);
  safeStartupService.setCapability("audio-entropy", false);
  safeStartupService.setCapability("verifiable-entropy", false);
}

if (process.env.TSIM_SKIP_AUTO_START !== "true") {
  const rotation = path.join(dataRoot, "auth", "http-session-rotation-v1");
  if (fs.existsSync(rotation) && !fs.existsSync(path.join(rotation, "committed"))) {
    throw new Error("HTTP session rotation is pending. Resume the controlled rotation before starting TSim.");
  }
  startUploadTempCleanup();
  if (!safeStartupPreflight.applicationReady) {
    markOptionalServicesUnavailableInReducedMode();
    const playerPlan = startupPortPlans.find((plan) => plan.id === "http:player");
    const gmPlan = startupPortPlans.find((plan) => plan.id === "http:gm");
    const playerDiagnostics = createStartupDiagnosticsApp(false);
    const gmDiagnostics = createStartupDiagnosticsApp(true);
    if (playerPlan) createTrackedHttpServer(playerDiagnostics, safeStartupService, playerPlan);
    if (gmPlan) createTrackedHttpServer(gmDiagnostics, safeStartupService, gmPlan);
    safeStartupService.logSummary("reduced startup");
    exportedApp = playerPlan ? playerDiagnostics : gmDiagnostics;
  } else if (dualPortMode) {
    let dualWsService: WebSocketService | null = null;
    const dualDebugStateProvider = () => dualWsService ? dualWsService.getDebugState() : { websocketAvailable: false };
    const dualDiagnosticReportProvider = (id: string) => dualWsService ? dualWsService.getConnectionDiagnosticReportAsync(id) : null;
    const dualReproducibleEventLogProvider = (minutes: number) => dualWsService
      ? dualWsService.getReproducibleEventLog(minutes)
      : { schema: "tsim-reproducible-event-log-v1", version: 1, sanitized: true, events: [] };
    const dualVfsIntegrityRunProvider = (reason: string) => dualWsService
      ? dualWsService.runVfsIntegrityCheck(reason)
      : Promise.reject(new Error("WebSocket service is not ready"));
    const sharedServices: SharedServices = {
      sessionStore: new SessionStore(),
      cardService: new CardService(),
      rngService: new RngService(),
      fortuneStore: persistentFortuneStore,
      tokenSnapshotStore,
      rollLogService: runtimeDeploymentProfile.features.dice && activeUsersRoot
        ? new RollLogService(activeUsersRoot)
        : undefined,
    };
    udpEntropyFactory?.(sharedServices.rngService);

    // One durable store is shared by both ports, so active browser sessions
    // survive a TSim restart without requiring another password login.
    const sharedHttpSessionStore = new PersistentSessionStore(httpSessionDirectory);
    const sessionSecret = loadSessionSecret(dataRoot);
    const dualOperationalHealth = new OperationalHealthService({
      sessionStore: sharedHttpSessionStore,
      authDiagnostics: () => refreshTokenStore?.getDiagnostics() || {},
      journeyDiagnostics: () => journeyAuditService.getHealthSnapshot(),
      gameSwitchDiagnostics: () => getGameSessionSwitchDiagnostics(),
    });
    console.log("[server] Persistent HTTP session store enabled");

    // Dice-specific entropy sources are not started in the neutral desktop profile.
    let audioEntropyService: AudioEntropyService | undefined;
    let verifiableEntropyCoordinator: VerifiableEntropyCoordinator | undefined;
    let shakeEntropyService: ShakeEntropyService | undefined;
    if (runtimeDeploymentProfile.features.dice) {
      const audioBufferLimit = config.udpRng.bufferTarget || 512;
      sharedServices.rngService.setMaxBufferSize(audioBufferLimit);
      audioEntropyService = createAudioEntropyService(sharedServices.rngService);
      verifiableEntropyCoordinator = new VerifiableEntropyCoordinator(config.verifiableEntropy, dataRoot, {
        rngService: sharedServices.rngService,
        audioEntropyService,
      });
      shakeEntropyService = new ShakeEntropyService({ dataRoot });
      registerVerifiableEntropyStatus(verifiableEntropyCoordinator);
      restoreAudioEntropyInput(audioEntropyService);
    }

    const playerApp = createApp({
      deploymentProfile: runtimeDeploymentProfile,
      gmMode: false,
      gmPassword,
      defaultGmName,
      legacyRoot,
      legacyIndex,
      legacySlIndex,
      dataRoot,
      usersRoot: activeUsersRoot,
      shared: sharedServices,
      broadcastStore: broadcastConfigStore,
      tokenSnapshotStore,
      yearZeroBridge,
      tokenService: legacyTokenService,
      tokenLibrary,
      audioEntropyService,  // Allow players to view entropy status/meter
      refreshTokenStore,
      journeyAuditService,
      verifiableEntropyCoordinator,
      shakeEntropyService,
      playerPort,
      gmPort,
      httpSessionStore: sharedHttpSessionStore,
      sessionSecret,
      debugStateProvider: dualDebugStateProvider,
      diagnosticReportProvider: dualDiagnosticReportProvider,
      reproducibleEventLogProvider: dualReproducibleEventLogProvider,
      vfsIntegrityRunProvider: dualVfsIntegrityRunProvider,
      requestControlledShutdown: requestControlledProcessShutdown,
      controlledShutdownStatusProvider: getControlledProcessShutdownState,
      startupStatusProvider,
      deepHealthProvider: () => dualOperationalHealth.getSnapshot(),
    });

    const gmApp = createApp({
      deploymentProfile: runtimeDeploymentProfile,
      gmMode: true,
      gmPassword,
      defaultGmName,
      legacyRoot,
      legacyIndex,
      legacySlIndex,
      dataRoot,
      usersRoot: activeUsersRoot,
      shared: sharedServices,
      broadcastStore: broadcastConfigStore,
      tokenSnapshotStore,
      yearZeroBridge,
      tokenService: legacyTokenService,
      tokenLibrary,
      audioEntropyService,
      refreshTokenStore,
      journeyAuditService,
      verifiableEntropyCoordinator,
      shakeEntropyService,
      playerPort,
      gmPort,
      httpSessionStore: sharedHttpSessionStore,
      sessionSecret,
      debugStateProvider: dualDebugStateProvider,
      diagnosticReportProvider: dualDiagnosticReportProvider,
      reproducibleEventLogProvider: dualReproducibleEventLogProvider,
      vfsIntegrityRunProvider: dualVfsIntegrityRunProvider,
      requestControlledShutdown: requestControlledProcessShutdown,
      controlledShutdownStatusProvider: getControlledProcessShutdownState,
      startupStatusProvider,
      deepHealthProvider: () => dualOperationalHealth.getSnapshot(),
    });

    console.log(`[server] Starting with playerPort=${playerPort}, gmPort=${gmPort}`);
    const playerPlan = startupPortPlans.find((plan) => plan.id === "http:player")!;
    const gmPlan = startupPortPlans.find((plan) => plan.id === "http:gm")!;
    const playerServer = createTrackedHttpServer(playerApp, safeStartupService, playerPlan);
    const gmServer = createTrackedHttpServer(gmApp, safeStartupService, gmPlan);

    // WebSocket service on both ports
    dualWsService = new WebSocketService({
      network: config.network,
      playerServer,
      gmServer,
      sessionStore: sharedServices.sessionStore,
      httpSessionStore: sharedHttpSessionStore,
      sessionSecret,
      playerPort,
      gmPort,
      legacyRoot,
      dataRoot,
      usersRoot: activeUsersRoot,
      debugStateFilePath: path.join(dataRoot, "ws-debug-state.json"),
      watchdogStateFilePath: watchdogStateFile,
      diagnosticReportStorePath: path.join(dataRoot, "connection-diagnostic-reports"),
      transferLimitStore,
      rollLogDiagnosticsProvider: () => sharedServices.rollLogService?.getDiagnostics() ?? null,
      rollLogCompactionProvider: () => sharedServices.rollLogService?.compact() ?? Promise.resolve(null),
      shakeEntropyService,
    });
    verifiableEntropyCoordinator?.attachToServer(playerServer);
    verifiableEntropyCoordinator?.attachToServer(gmServer);
    processShutdownController = new ControlledServerShutdown({
      webSocketService: dualWsService,
      servers: [playerServer, gmServer],
      flushables: [
        ...(sharedServices.rollLogService ? [sharedServices.rollLogService] : []),
        sharedHttpSessionStore,
        journeyAuditService,
      ],
    });
    installControlledProcessShutdownSignals();
    startConfiguredExternalProbes();
    safeStartupService.logSummary("services initialized");

    console.log("[server] dual-port mode enabled (shared session store)");
    exportedApp = playerApp;
  } else {
    const singleServices: SharedServices = {
      sessionStore: new SessionStore(),
      cardService: new CardService(),
      rngService: new RngService(),
      fortuneStore: persistentFortuneStore,
      tokenSnapshotStore,
      rollLogService: runtimeDeploymentProfile.features.dice && activeUsersRoot
        ? new RollLogService(activeUsersRoot)
        : undefined,
    };
    udpEntropyFactory?.(singleServices.rngService);

    // Audio entropy service (optional, controlled via SL commands) - only for GM mode
    // Set buffer limit if UDP didn't set it (audio generates ~11KB/sec at 44100Hz)
    if (runtimeDeploymentProfile.features.dice && gmModeEnv && !udpEntropyFactory) {
      const audioBufferLimit = config.udpRng.bufferTarget || 512;
      singleServices.rngService.setMaxBufferSize(audioBufferLimit);
    }
    const audioEntropyService = runtimeDeploymentProfile.features.dice && gmModeEnv
      ? createAudioEntropyService(singleServices.rngService)
      : undefined;
    const verifiableEntropyCoordinator = runtimeDeploymentProfile.features.dice
      ? new VerifiableEntropyCoordinator(config.verifiableEntropy, dataRoot, {
          rngService: singleServices.rngService,
          audioEntropyService,
        })
      : undefined;
    const shakeEntropyService = runtimeDeploymentProfile.features.dice
      ? new ShakeEntropyService({ dataRoot })
      : undefined;
    if (verifiableEntropyCoordinator) {
      registerVerifiableEntropyStatus(verifiableEntropyCoordinator);
    }
    if (audioEntropyService) {
      restoreAudioEntropyInput(audioEntropyService);
    } else if (runtimeDeploymentProfile.features.dice) {
      safeStartupService.setService({
        id: "entropy:audio",
        category: "entropy",
        label: "Audio entropy",
        state: "disabled",
        required: false,
        message: "Audio entropy is disabled in standalone player mode.",
      });
      safeStartupService.setCapability("audio-entropy", false);
    }

    // The same directory is safe for standalone player/GM processes because
    // each session is written as its own atomic file.
    const singleHttpSessionStore = new PersistentSessionStore(httpSessionDirectory);
    const sessionSecret = loadSessionSecret(dataRoot);
    const singleOperationalHealth = new OperationalHealthService({
      sessionStore: singleHttpSessionStore,
      authDiagnostics: () => refreshTokenStore?.getDiagnostics() || {},
      journeyDiagnostics: () => journeyAuditService.getHealthSnapshot(),
      gameSwitchDiagnostics: () => getGameSessionSwitchDiagnostics(),
    });

    let singleWsService: WebSocketService | null = null;
    const singleDebugStateProvider = () => singleWsService ? singleWsService.getDebugState() : { websocketAvailable: false };
    const singleDiagnosticReportProvider = (id: string) => singleWsService ? singleWsService.getConnectionDiagnosticReportAsync(id) : null;
    const singleReproducibleEventLogProvider = (minutes: number) => singleWsService
      ? singleWsService.getReproducibleEventLog(minutes)
      : { schema: "tsim-reproducible-event-log-v1", version: 1, sanitized: true, events: [] };
    const singleVfsIntegrityRunProvider = (reason: string) => singleWsService
      ? singleWsService.runVfsIntegrityCheck(reason)
      : Promise.reject(new Error("WebSocket service is not ready"));

    const app = createApp({
      deploymentProfile: runtimeDeploymentProfile,
      gmMode: gmModeEnv,
      gmProxyTarget,
      gmPassword,
      defaultGmName,
      legacyRoot,
      legacyIndex,
      legacySlIndex,
      dataRoot,
      usersRoot: activeUsersRoot,
      shared: singleServices,
      broadcastStore: broadcastConfigStore,
      tokenSnapshotStore,
      yearZeroBridge,
      tokenService: legacyTokenService,
      tokenLibrary,
      audioEntropyService,
      refreshTokenStore,
      journeyAuditService,
      verifiableEntropyCoordinator,
      shakeEntropyService,
      httpSessionStore: singleHttpSessionStore,
      sessionSecret,
      debugStateProvider: singleDebugStateProvider,
      diagnosticReportProvider: singleDiagnosticReportProvider,
      reproducibleEventLogProvider: singleReproducibleEventLogProvider,
      vfsIntegrityRunProvider: singleVfsIntegrityRunProvider,
      requestControlledShutdown: requestControlledProcessShutdown,
      controlledShutdownStatusProvider: getControlledProcessShutdownState,
      startupStatusProvider,
      deepHealthProvider: () => singleOperationalHealth.getSnapshot(),
    });

    const port = explicitPort ?? (gmModeEnv ? gmPort : playerPort);
    const singlePlan = startupPortPlans[0];
    const server = createTrackedHttpServer(app, safeStartupService, singlePlan);

    // WebSocket service on single port
    singleWsService = new WebSocketService({
      network: config.network,
      playerServer: server,
      gmServer: server,
      sessionStore: singleServices.sessionStore,
      httpSessionStore: singleHttpSessionStore,
      sessionSecret,
      playerPort: port,
      gmPort: port,
      legacyRoot,
      dataRoot,
      usersRoot: activeUsersRoot,
      debugStateFilePath: path.join(dataRoot, "ws-debug-state.json"),
      watchdogStateFilePath: watchdogStateFile,
      diagnosticReportStorePath: path.join(dataRoot, "connection-diagnostic-reports"),
      transferLimitStore,
      rollLogDiagnosticsProvider: () => singleServices.rollLogService?.getDiagnostics() ?? null,
      rollLogCompactionProvider: () => singleServices.rollLogService?.compact() ?? Promise.resolve(null),
      shakeEntropyService,
    });
    verifiableEntropyCoordinator?.attachToServer(server);
    processShutdownController = new ControlledServerShutdown({
      webSocketService: singleWsService,
      servers: [server],
      flushables: [
        ...(singleServices.rollLogService ? [singleServices.rollLogService] : []),
        singleHttpSessionStore,
        journeyAuditService,
      ],
    });
    installControlledProcessShutdownSignals();
    startConfiguredExternalProbes();
    safeStartupService.logSummary("services initialized");

    exportedApp = app;
  }
}

export default exportedApp;

type UdpEntropyFactory = (rngService: RngService) => void;

function resolveUdpEntropyFactory(): UdpEntropyFactory | undefined {
  // Check config first, then env var override
  if (!config.udpRng.enabled) {
    console.log("[server] UDP RNG disabled in config");
    safeStartupService.setService({
      id: "entropy:udp",
      category: "entropy",
      label: "UDP entropy",
      state: "disabled",
      required: false,
      message: "UDP entropy is disabled; OS crypto remains available.",
    });
    safeStartupService.setCapability("udp-entropy", false);
    return undefined;
  }

  const host = config.udpRng.host;
  const port = config.udpRng.port;
  const timeoutMs = config.udpRng.timeoutMs;
  const blockSize = config.udpRng.blockSize;
  let localPort = config.udpRng.localPort;
  const bufferTarget = config.udpRng.bufferTarget;
  const idleMs = 50;  // Hardcoded for now
  const retryMs = 500;

  if (!Number.isFinite(port) || port <= 0) {
    console.warn("[server] invalid TSIM_UDP_RNG_PORT; falling back to crypto RNG");
    reportUdpEntropyConfigurationFailure("UDP entropy port is invalid.");
    return undefined;
  }

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    console.warn("[server] invalid TSIM_UDP_RNG_TIMEOUT; falling back to crypto RNG");
    reportUdpEntropyConfigurationFailure("UDP entropy timeout is invalid.");
    return undefined;
  }

  if (!Number.isFinite(blockSize) || blockSize <= 0) {
    console.warn("[server] invalid TSIM_UDP_RNG_BLOCK_SIZE; falling back to crypto RNG");
    reportUdpEntropyConfigurationFailure("UDP entropy block size is invalid.");
    return undefined;
  }

  if (!Number.isFinite(bufferTarget) || bufferTarget <= 0) {
    console.warn("[server] invalid TSIM_UDP_RNG_BUFFER_TARGET; falling back to crypto RNG");
    reportUdpEntropyConfigurationFailure("UDP entropy buffer target is invalid.");
    return undefined;
  }

  if (!Number.isFinite(localPort) || localPort < 0) {
    console.warn("[server] invalid TSIM_UDP_RNG_LOCAL_PORT; defaulting to 0");
    localPort = 0;
  }

  try {
    const client = new UdpDiceClient({ host, port, timeoutMs, localPort });
    console.log(`[server] UDP RNG enabled via ${host}:${port}`);
    safeStartupService.setService({
      id: "entropy:udp",
      category: "entropy",
      label: "UDP entropy",
      state: "starting",
      required: false,
      message: `UDP entropy is waiting for ${host}:${port}.`,
      detail: { host, port, localPort, timeoutMs },
    });
    return (rngService: RngService) => {
      startUdpEntropyWorker({
        rngService,
        client,
        blockSize,
        highWaterMark: bufferTarget,
        idleMs,
        retryMs,
        onStatus: (status) => {
          safeStartupService.setService({
            id: "entropy:udp",
            category: "entropy",
            label: "UDP entropy",
            state: status.state,
            required: false,
            message: status.message,
            remediation: status.state === "unavailable"
              ? "Check the UDP entropy source, routing, and firewall. OS crypto fallback remains available."
              : undefined,
            detail: {
              host,
              port,
              localPort,
              timeoutMs,
              consecutiveFailures: status.consecutiveFailures,
              error: status.error,
            },
          });
          safeStartupService.setCapability("udp-entropy", status.state === "running");
          if (status.state === "running" || status.state === "unavailable") {
            safeStartupService.logSummary("UDP entropy");
          }
        },
      });
    };
  } catch (error) {
    console.warn("[server] failed to initialize UDP RNG:", (error as Error).message);
    reportUdpEntropyConfigurationFailure(`UDP entropy initialization failed: ${(error as Error).message}`);
    return undefined;
  }
}

function reportUdpEntropyConfigurationFailure(message: string): void {
  safeStartupService.setService({
    id: "entropy:udp",
    category: "entropy",
    label: "UDP entropy",
    state: "unavailable",
    required: false,
    message: `${message} OS crypto fallback remains available.`,
    remediation: "Correct udpRng in config.json, or disable the integration.",
  });
  safeStartupService.setCapability("udp-entropy", false);
}
import './room-manifest-overwrite-shim';
