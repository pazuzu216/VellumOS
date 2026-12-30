import fs from "fs";
import os from "os";
import path from "path";
import { randomUUID } from "crypto";
import { brotliDecompressSync } from "zlib";
import { writeFileAtomically } from "./atomicFileWrite";
import { recordProductionDiagnostic } from "./productionDiagnosticTimeline";

export const ASSET_CLEANUP_STATE_SCHEMA = "tsim-asset-cleanup-state-v1";
export const ASSET_QUARANTINE_ENTRY_SCHEMA = "tsim-asset-quarantine-entry-v1";

const GAME_BACKUP_MAGIC = Buffer.from("VELLUM-GAME-BACKUP-V1\n", "ascii");
const DEFAULT_INTERVAL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_INITIAL_DELAY_MS = 15 * 60 * 1000;
const DEFAULT_MINIMUM_ASSET_AGE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_UNREFERENCED_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_QUARANTINE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_MAX_USERS = 500;
const DEFAULT_MAX_CANDIDATES = 100_000;
const DEFAULT_MAX_REFERENCE_FILES = 100_000;
const DEFAULT_MAX_MOVES_PER_RUN = 250;
const DEFAULT_MAX_DELETES_PER_RUN = 25;
const MAX_REFERENCE_JSON_BYTES = 64 * 1024 * 1024;
const MAX_REFERENCE_JSON_EXPANDED_BYTES = 256 * 1024 * 1024;
const MAX_BACKUP_MANIFEST_BYTES = 16 * 1024 * 1024;
const MAX_REFERENCE_NODES = 1_000_000;
const LOCK_STALE_MS = 2 * 60 * 60 * 1000;
const LOCK_HEARTBEAT_MS = 30 * 1000;
const DELETE_QUIET_PERIOD_MS = 50;

type AssetCandidateKind =
  | "map-asset"
  | "app-game-asset"
  | "app-room-asset"
  | "published-room-asset";

interface AssetFingerprint {
  type: "file" | "directory";
  bytes: number;
  files: number;
  maxMtimeMs: number;
}

interface AssetCandidate {
  owner: string;
  userHome: string;
  sourcePath: string;
  relativePath: string;
  kind: AssetCandidateKind;
  fingerprint: AssetFingerprint;
  aliases: string[];
}

interface ReferenceFileSnapshot {
  filePath: string;
  size: number;
  mtimeMs: number;
}

interface ReferenceIndex {
  paths: Set<string>;
  aliases: Set<string>;
  externalPaths: Map<string, Set<string>>;
  files: ReferenceFileSnapshot[];
  referenceFilesScanned: number;
}

interface UserCleanupPlan {
  owner: string;
  userHome: string;
  candidates: AssetCandidate[];
  references: ReferenceIndex;
}

interface UnreferencedObservation {
  firstUnreferencedAt: number;
  lastSeenAt: number;
  fingerprint: string;
  kind: AssetCandidateKind;
}

interface AssetCleanupPersistentState {
  schema: typeof ASSET_CLEANUP_STATE_SCHEMA;
  version: 1;
  updatedAt: number;
  observations: Record<string, UnreferencedObservation>;
}

export interface AssetQuarantineEntry {
  schema: typeof ASSET_QUARANTINE_ENTRY_SCHEMA;
  version: 1;
  id: string;
  owner: string;
  sourceRelativePath: string;
  kind: AssetCandidateKind;
  unitType: "file" | "directory";
  bytes: number;
  files: number;
  sourceMaxMtimeMs: number;
  aliases: string[];
  quarantinedAt: number;
  deleteAfter: number;
  state: "prepared" | "quarantined";
}

interface LoadedQuarantineEntry {
  metadata: AssetQuarantineEntry;
  entryDirectory: string;
  payloadPath: string;
}

export interface AssetCleanupRunResult {
  schema: typeof ASSET_CLEANUP_STATE_SCHEMA;
  reason: string;
  startedAt: number;
  completedAt: number;
  durationMs: number;
  skippedDueToLock: boolean;
  usersScanned: number;
  usersBlocked: number;
  referenceFilesScanned: number;
  candidatesScanned: number;
  candidatesReferenced: number;
  candidatesObserved: number;
  candidatesTooYoung: number;
  quarantined: number;
  restored: number;
  permanentlyDeleted: number;
  bytesQuarantined: number;
  bytesRestored: number;
  bytesDeleted: number;
  quarantineEntries: number;
  errors: Array<{ scope: string; message: string }>;
}

export interface AssetCleanupServiceOptions {
  usersRoot?: string;
  dataRoot?: string;
  quarantineRoot?: string;
  statePath?: string;
  intervalMs?: number;
  initialDelayMs?: number;
  minimumAssetAgeMs?: number;
  unreferencedGraceMs?: number;
  quarantineRetentionMs?: number;
  maxUsers?: number;
  maxCandidates?: number;
  maxReferenceFiles?: number;
  maxMovesPerRun?: number;
  maxDeletesPerRun?: number;
  autoStart?: boolean;
  enabled?: boolean;
  nowProvider?: () => number;
  scheduledRunGate?: () => string | false | null | undefined;
  scheduledRetryMs?: number;
}

function clampInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.floor(parsed)));
}

function envInteger(name: string, fallback: number, minimum: number, maximum: number): number {
  return clampInteger(process.env[name], fallback, minimum, maximum);
}

function envEnabled(name: string, fallback: boolean): boolean {
  const raw = String(process.env[name] ?? "").trim().toLowerCase();
  if (!raw) return fallback;
  if (["0", "false", "off", "no", "disabled"].includes(raw)) return false;
  if (["1", "true", "on", "yes", "enabled"].includes(raw)) return true;
  return fallback;
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error || "unknown error"))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

function portableRelative(root: string, target: string): string {
  return path.relative(root, target).split(path.sep).join("/");
}

function canonicalRelative(value: string): string {
  const normalized = String(value || "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function safePortableRelative(value: unknown): string | null {
  const raw = String(value ?? "").replace(/\\/g, "/").trim().replace(/^\/+/, "");
  if (!raw || raw.includes("\0") || /^[a-zA-Z]:/.test(raw)) return null;
  const parts = raw.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return null;
  return parts.join("/");
}

function isSafeOwnerSegment(value: unknown): boolean {
  const owner = String(value ?? "").trim();
  return Boolean(
    owner
    && owner !== "."
    && owner !== ".."
    && owner.toLowerCase() !== ".tsim-asset-quarantine"
    && !owner.includes("/")
    && !owner.includes("\\")
    && safePortableRelative(owner) === owner
  );
}

function isInside(rootValue: string, targetValue: string): boolean {
  const root = path.resolve(rootValue);
  const target = path.resolve(targetValue);
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return target === root || target.startsWith(prefix);
}

function resolveInside(rootValue: string, relativeValue: string): string {
  const relative = safePortableRelative(relativeValue);
  if (!relative) throw new Error("Unsafe relative asset path");
  const root = path.resolve(rootValue);
  const target = path.resolve(root, ...relative.split("/"));
  if (!isInside(root, target) || target === root) throw new Error("Asset path escapes its storage root");
  return target;
}

function observationKey(owner: string, relativePath: string): string {
  return canonicalRelative(`${owner}/${relativePath}`);
}

function fingerprintKey(value: AssetFingerprint): string {
  return `${value.type}:${value.bytes}:${value.files}:${Math.floor(value.maxMtimeMs)}`;
}

function isMetadataName(name: string): boolean {
  const normalized = String(name || "").toLowerCase();
  return normalized === ".permissions.json"
    || normalized.startsWith(".tsim-")
    || normalized.endsWith(".tmp")
    || normalized.endsWith(".part");
}

async function listDirectories(root: string): Promise<string[]> {
  try {
    const entries = await fs.promises.readdir(root, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .map((entry) => path.join(root, entry.name))
      .sort((left, right) => left.localeCompare(right));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function listUserDirectories(usersRoot: string, quarantineRoot: string): Promise<string[]> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(usersRoot, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const resolvedQuarantineRoot = path.resolve(quarantineRoot);
  const directories: string[] = [];
  for (const entry of entries) {
    const entryPath = path.join(usersRoot, entry.name);
    if (path.resolve(entryPath) === resolvedQuarantineRoot) continue;
    if (entry.isSymbolicLink()) {
      throw new Error(`User root contains a symbolic link: ${entry.name}`);
    }
    if (entry.isDirectory()) directories.push(entryPath);
  }
  return directories.sort((left, right) => left.localeCompare(right));
}

async function listAssetUnits(root: string): Promise<string[]> {
  try {
    const entries = await fs.promises.readdir(root, { withFileTypes: true });
    return entries
      .filter((entry) => (
        !entry.isSymbolicLink()
        && (entry.isFile() || entry.isDirectory())
        && !isMetadataName(entry.name)
      ))
      .map((entry) => path.join(root, entry.name))
      .sort((left, right) => left.localeCompare(right));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function yieldToEventLoop(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

async function assertExistingPathHasNoSymlinks(rootValue: string, targetValue: string): Promise<void> {
  const root = path.resolve(rootValue);
  const target = path.resolve(targetValue);
  if (!isInside(root, target) || target === root) {
    throw new Error("Asset path escapes its user home");
  }
  let cursor = root;
  for (const segment of path.relative(root, target).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, segment);
    const stats = await fs.promises.lstat(cursor);
    if (stats.isSymbolicLink()) throw new Error("Asset path has symbolic-link ancestry");
  }
}

async function fingerprintAsset(sourcePath: string): Promise<AssetFingerprint> {
  const rootStats = await fs.promises.lstat(sourcePath);
  if (rootStats.isSymbolicLink()) throw new Error("Symbolic-link asset units are not eligible for cleanup");
  if (rootStats.isFile()) {
    return {
      type: "file",
      bytes: rootStats.size,
      files: 1,
      maxMtimeMs: rootStats.mtimeMs,
    };
  }
  if (!rootStats.isDirectory()) throw new Error("Unsupported asset unit type");

  let bytes = 0;
  let files = 0;
  let maxMtimeMs = rootStats.mtimeMs;
  let visited = 0;
  const pending = [sourcePath];
  while (pending.length) {
    const directory = pending.pop()!;
    const entries = await fs.promises.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        throw new Error("Asset unit contains a symbolic link");
      }
      const childPath = path.join(directory, entry.name);
      const stats = await fs.promises.lstat(childPath);
      maxMtimeMs = Math.max(maxMtimeMs, stats.mtimeMs);
      if (entry.isDirectory()) {
        pending.push(childPath);
      } else if (entry.isFile()) {
        bytes += stats.size;
        files += 1;
      } else {
        throw new Error("Asset unit contains an unsupported filesystem entry");
      }
      visited += 1;
      if (visited % 250 === 0) await yieldToEventLoop();
    }
  }
  return { type: "directory", bytes, files, maxMtimeMs };
}

function candidateAliases(relativePath: string): string[] {
  const aliases = new Set<string>();
  const basename = path.posix.basename(relativePath);
  if (basename) aliases.add(basename.toLowerCase());
  const hash = /^sha256-([a-f0-9]{64})$/i.exec(basename);
  if (hash) {
    aliases.add(hash[1].toLowerCase());
    aliases.add(`sha256:${hash[1].toLowerCase()}`);
    aliases.add(`sha256-${hash[1].toLowerCase()}`);
  }
  return Array.from(aliases);
}

async function addCandidate(
  candidates: AssetCandidate[],
  owner: string,
  userHome: string,
  sourcePath: string,
  kind: AssetCandidateKind,
  maxCandidates: number,
): Promise<void> {
  if (candidates.length >= maxCandidates) {
    throw new Error(`Asset candidate limit exceeded (${maxCandidates})`);
  }
  await assertExistingPathHasNoSymlinks(userHome, sourcePath);
  const relativePath = portableRelative(userHome, sourcePath);
  const fingerprint = await fingerprintAsset(sourcePath);
  candidates.push({
    owner,
    userHome,
    sourcePath,
    relativePath,
    kind,
    fingerprint,
    aliases: candidateAliases(relativePath),
  });
}

async function discoverUserCandidates(
  owner: string,
  userHome: string,
  maxCandidates: number,
): Promise<AssetCandidate[]> {
  const candidates: AssetCandidate[] = [];
  const mapAssetsRoot = path.join(userHome, "public_html", "ttrpg-map", "assets-v4");
  for (const gameDirectory of await listDirectories(mapAssetsRoot)) {
    for (const unit of await listAssetUnits(gameDirectory)) {
      await addCandidate(candidates, owner, userHome, unit, "map-asset", maxCandidates);
    }
  }

  const appsRoot = path.join(userHome, "apps");
  for (const appDirectory of await listDirectories(appsRoot)) {
    let entries: fs.Dirent[] = [];
    try {
      entries = await fs.promises.readdir(appDirectory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const lowerName = entry.name.toLowerCase();
      const kind = lowerName.startsWith("game-assets__game_")
        ? "app-game-asset"
        : lowerName.startsWith("room-assets__room_")
          ? "app-room-asset"
          : null;
      if (!kind) continue;
      for (const unit of await listAssetUnits(path.join(appDirectory, entry.name))) {
        await addCandidate(candidates, owner, userHome, unit, kind, maxCandidates);
      }
    }
  }

  const roomsRoot = path.join(userHome, "public_html", "rooms");
  for (const roomDirectory of await listDirectories(roomsRoot)) {
    const directAssets = path.join(roomDirectory, "assets");
    for (const unit of await listAssetUnits(directAssets)) {
      await addCandidate(candidates, owner, userHome, unit, "published-room-asset", maxCandidates);
    }
    const releasesRoot = path.join(roomDirectory, "releases");
    for (const releaseDirectory of await listDirectories(releasesRoot)) {
      const releaseAssets = path.join(releaseDirectory, "assets");
      for (const unit of await listAssetUnits(releaseAssets)) {
        await addCandidate(candidates, owner, userHome, unit, "published-room-asset", maxCandidates);
      }
    }
  }
  return candidates;
}

function isReferenceJson(filePath: string, rootKind: "map" | "rooms" | "apps" | "room-state" | "backups"): boolean {
  const name = path.basename(filePath).toLowerCase();
  const normalized = filePath.replace(/\\/g, "/").toLowerCase();
  const isJson = name.endsWith(".json") || name.endsWith(".json.br");
  if (rootKind === "backups") return isJson || name.endsWith(".vellum-game");
  if (!isJson) return false;
  if (rootKind === "map" || rootKind === "room-state") return true;
  if (rootKind === "rooms") return name.includes("manifest") || name.includes("snapshot");
  return (
    name.startsWith("appstate__")
    || name.includes("manifest")
    || /\/(?:game|room)-sync__[^/]+\//.test(normalized)
  );
}

async function walkReferenceFiles(
  root: string,
  rootKind: "map" | "rooms" | "apps" | "room-state" | "backups",
  output: Set<string>,
  maxReferenceFiles: number,
): Promise<void> {
  let rootStats: fs.Stats;
  try {
    rootStats = await fs.promises.lstat(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) {
    throw new Error(`Unsafe asset reference root: ${root}`);
  }

  const pending = [root];
  let visited = 0;
  while (pending.length) {
    const directory = pending.pop()!;
    const entries = await fs.promises.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const childPath = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error(`Asset reference tree contains a symbolic link: ${childPath}`);
      }
      if (entry.isDirectory()) {
        const lowerName = entry.name.toLowerCase();
        if (
          lowerName === ".tsim-asset-quarantine"
          || lowerName === "assets-v4"
          || lowerName.startsWith("game-assets__game_")
          || lowerName.startsWith("room-assets__room_")
          || (rootKind === "rooms" && lowerName === "assets")
        ) {
          continue;
        }
        pending.push(childPath);
      } else if (entry.isFile() && isReferenceJson(childPath, rootKind)) {
        output.add(path.resolve(childPath));
        if (output.size > maxReferenceFiles) {
          throw new Error(`Asset reference file limit exceeded (${maxReferenceFiles})`);
        }
      }
      visited += 1;
      if (visited % 500 === 0) await yieldToEventLoop();
    }
  }
}

async function discoverReferenceFiles(
  userHome: string,
  globalBackupRoot: string | undefined,
  maxReferenceFiles: number,
): Promise<string[]> {
  const files = new Set<string>();
  await walkReferenceFiles(
    path.join(userHome, "public_html", "ttrpg-map", "draft-v1"),
    "map",
    files,
    maxReferenceFiles,
  );
  await walkReferenceFiles(
    path.join(userHome, "public_html", "ttrpg-map", "live-v3"),
    "map",
    files,
    maxReferenceFiles,
  );
  await walkReferenceFiles(
    path.join(userHome, "public_html", "rooms"),
    "rooms",
    files,
    maxReferenceFiles,
  );
  await walkReferenceFiles(
    path.join(userHome, "apps"),
    "apps",
    files,
    maxReferenceFiles,
  );
  await walkReferenceFiles(
    path.join(userHome, "appdata", "coc", "rooms"),
    "room-state",
    files,
    maxReferenceFiles,
  );
  await walkReferenceFiles(
    path.join(userHome, "backups"),
    "backups",
    files,
    maxReferenceFiles,
  );
  if (globalBackupRoot) {
    await walkReferenceFiles(globalBackupRoot, "backups", files, maxReferenceFiles);
  }
  return Array.from(files).sort((left, right) => left.localeCompare(right));
}

function decodePathText(value: string): string {
  let result = String(value || "").trim();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const decoded = decodeURIComponent(result);
      if (decoded === result) break;
      result = decoded;
    } catch {
      break;
    }
  }
  return result;
}

function addAliasReferences(index: ReferenceIndex, value: string): void {
  const normalized = String(value || "").trim().toLowerCase();
  if (!normalized || normalized.length > 512) return;
  if (/^[a-z0-9_.:-]+$/i.test(normalized)) index.aliases.add(normalized);
  const hashes = normalized.match(/(?:sha256[:-])?[a-f0-9]{64}/g) || [];
  for (const rawHash of hashes) {
    const hash = rawHash.replace(/^sha256[:-]/, "");
    index.aliases.add(hash);
    index.aliases.add(`sha256:${hash}`);
    index.aliases.add(`sha256-${hash}`);
  }
}

function explicitPublicReference(value: string): { owner: string; relativePath: string } | null {
  let raw = decodePathText(value).replace(/\\/g, "/").trim();
  if (!raw || raw.length > 8192 || /^data:|^blob:/i.test(raw)) return null;
  try {
    if (/^https?:\/\//i.test(raw)) raw = new URL(raw).pathname;
  } catch {
    return null;
  }
  raw = decodePathText(raw.split(/[?#]/, 1)[0]);
  const match = /^\/?~([^/]+)\/(.+)$/i.exec(raw);
  if (!match) return null;
  const owner = decodePathText(match[1]).trim();
  const publicPath = safePortableRelative(`public_html/${match[2]}`);
  if (!isSafeOwnerSegment(owner) || !publicPath) return null;
  return {
    owner: owner.toLowerCase(),
    relativePath: canonicalRelative(publicPath),
  };
}

function normalizeReferencePath(
  value: string,
  owner: string,
  userHome: string,
  referenceFile: string,
): string | null {
  let raw = decodePathText(value).replace(/\\/g, "/").trim();
  if (!raw || raw.length > 8192 || /^data:|^blob:/i.test(raw)) return null;

  try {
    if (/^https?:\/\//i.test(raw)) raw = new URL(raw).pathname;
  } catch {
    return null;
  }
  raw = raw.split(/[?#]/, 1)[0];
  raw = decodePathText(raw);

  const publicMatch = /^\/?~([^/]+)\/(.+)$/i.exec(raw);
  if (publicMatch) {
    if (decodePathText(publicMatch[1]).toLowerCase() !== owner.toLowerCase()) return null;
    raw = `public_html/${publicMatch[2]}`;
  }
  raw = raw.replace(/^(?:home|main|server|srv|remote):\/+/i, "");
  if (path.isAbsolute(raw) || /^[a-zA-Z]:\//.test(raw)) {
    const absolute = path.resolve(raw);
    if (!isInside(userHome, absolute) || absolute === path.resolve(userHome)) return null;
    return canonicalRelative(portableRelative(userHome, absolute));
  }
  raw = raw.replace(/^\/+/, "");

  if (/^(?:public_html|apps|appdata)\//i.test(raw)) {
    const direct = safePortableRelative(raw);
    return direct ? canonicalRelative(direct) : null;
  }
  if (!raw.includes("/")) return null;
  const referenceDirectory = path.dirname(referenceFile);
  const contextual = path.resolve(referenceDirectory, ...raw.split("/"));
  if (!isInside(userHome, contextual) || contextual === path.resolve(userHome)) return null;
  return canonicalRelative(portableRelative(userHome, contextual));
}

function addReferenceString(
  index: ReferenceIndex,
  value: string,
  owner: string,
  userHome: string,
  referenceFile: string,
): void {
  addAliasReferences(index, value);
  const external = explicitPublicReference(value);
  if (external) {
    const paths = index.externalPaths.get(external.owner) || new Set<string>();
    paths.add(external.relativePath);
    index.externalPaths.set(external.owner, paths);
  }
  const normalizedPath = normalizeReferencePath(value, owner, userHome, referenceFile);
  if (normalizedPath) index.paths.add(normalizedPath);
}

function extractJsonReferences(
  value: unknown,
  index: ReferenceIndex,
  owner: string,
  userHome: string,
  referenceFile: string,
): void {
  const pending: unknown[] = [value];
  let visited = 0;
  while (pending.length) {
    const current = pending.pop();
    visited += 1;
    if (visited > MAX_REFERENCE_NODES) {
      throw new Error(`Reference document exceeds ${MAX_REFERENCE_NODES} JSON nodes`);
    }
    if (typeof current === "string") {
      addReferenceString(index, current, owner, userHome, referenceFile);
    } else if (Array.isArray(current)) {
      for (const item of current) pending.push(item);
    } else if (current && typeof current === "object") {
      for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
        addReferenceString(index, key, owner, userHome, referenceFile);
        pending.push(child);
      }
    }
  }
}

async function readBackupManifest(filePath: string): Promise<unknown> {
  const handle = await fs.promises.open(filePath, "r");
  try {
    const header = Buffer.alloc(GAME_BACKUP_MAGIC.length + 4);
    const headerRead = await handle.read(header, 0, header.length, 0);
    if (headerRead.bytesRead !== header.length) throw new Error("Incomplete Vellum game backup header");
    if (!header.subarray(0, GAME_BACKUP_MAGIC.length).equals(GAME_BACKUP_MAGIC)) {
      throw new Error("Invalid Vellum game backup header");
    }
    const manifestBytes = header.readUInt32BE(GAME_BACKUP_MAGIC.length);
    if (manifestBytes <= 0 || manifestBytes > MAX_BACKUP_MANIFEST_BYTES) {
      throw new Error("Vellum game backup manifest exceeds the safe scan limit");
    }
    const manifestBuffer = Buffer.alloc(manifestBytes);
    const manifestRead = await handle.read(manifestBuffer, 0, manifestBytes, header.length);
    if (manifestRead.bytesRead !== manifestBytes) throw new Error("Incomplete Vellum game backup manifest");
    return JSON.parse(manifestBuffer.toString("utf8"));
  } finally {
    await handle.close();
  }
}

async function readReferenceJson(filePath: string, stats: fs.Stats): Promise<unknown> {
  if (stats.size <= 0 || stats.size > MAX_REFERENCE_JSON_BYTES) {
    throw new Error(`Reference file has an unsafe size: ${path.basename(filePath)}`);
  }
  const content = await fs.promises.readFile(filePath);
  if (filePath.toLowerCase().endsWith(".json.br")) {
    const expanded = brotliDecompressSync(content, {
      maxOutputLength: MAX_REFERENCE_JSON_EXPANDED_BYTES,
    });
    return JSON.parse(expanded.toString("utf8"));
  }
  return JSON.parse(content.toString("utf8"));
}

async function scanReferences(
  owner: string,
  userHome: string,
  referenceFiles: string[],
): Promise<ReferenceIndex> {
  const index: ReferenceIndex = {
    paths: new Set<string>(),
    aliases: new Set<string>(),
    externalPaths: new Map<string, Set<string>>(),
    files: [],
    referenceFilesScanned: 0,
  };
  for (const filePath of referenceFiles) {
    const before = await fs.promises.stat(filePath);
    let parsed: unknown;
    if (filePath.toLowerCase().endsWith(".vellum-game")) {
      parsed = await readBackupManifest(filePath);
      const backupOwner = String(
        (parsed as any)?.source?.username
        || (parsed as any)?.game?.gm
        || "",
      ).trim();
      if (backupOwner && backupOwner.toLowerCase() !== owner.toLowerCase()) {
        const afterSkipped = await fs.promises.stat(filePath);
        index.files.push({ filePath, size: afterSkipped.size, mtimeMs: afterSkipped.mtimeMs });
        index.referenceFilesScanned += 1;
        continue;
      }
    } else {
      parsed = await readReferenceJson(filePath, before);
    }
    const after = await fs.promises.stat(filePath);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
      throw new Error(`Reference file changed during asset scan: ${path.basename(filePath)}`);
    }
    extractJsonReferences(parsed, index, owner, userHome, filePath);
    index.files.push({ filePath, size: after.size, mtimeMs: after.mtimeMs });
    index.referenceFilesScanned += 1;
    if (index.referenceFilesScanned % 50 === 0) await yieldToEventLoop();
  }
  return index;
}

async function referencesAreUnchanged(files: ReferenceFileSnapshot[]): Promise<boolean> {
  for (const snapshot of files) {
    try {
      const current = await fs.promises.stat(snapshot.filePath);
      if (current.size !== snapshot.size || current.mtimeMs !== snapshot.mtimeMs) return false;
    } catch {
      return false;
    }
  }
  return true;
}

async function referenceGraphIsUnchanged(
  plans: UserCleanupPlan[],
  usersRoot: string,
  quarantineRoot: string,
  globalBackupRoot: string | undefined,
  maxReferenceFiles: number,
): Promise<boolean> {
  let currentUserHomes: string[];
  try {
    currentUserHomes = (await listUserDirectories(usersRoot, quarantineRoot))
      .map((directory) => path.resolve(directory))
      .sort((left, right) => left.localeCompare(right));
  } catch {
    return false;
  }
  const expectedUserHomes = plans
    .map((plan) => path.resolve(plan.userHome))
    .sort((left, right) => left.localeCompare(right));
  if (
    currentUserHomes.length !== expectedUserHomes.length
    || currentUserHomes.some((userHome, index) => userHome !== expectedUserHomes[index])
  ) {
    return false;
  }
  for (const plan of plans) {
    let currentFiles: string[];
    try {
      currentFiles = await discoverReferenceFiles(
        plan.userHome,
        globalBackupRoot,
        maxReferenceFiles,
      );
    } catch {
      return false;
    }
    const expectedFiles = plan.references.files
      .map((entry) => path.resolve(entry.filePath))
      .sort((left, right) => left.localeCompare(right));
    if (
      currentFiles.length !== expectedFiles.length
      || currentFiles.some((filePath, index) => path.resolve(filePath) !== expectedFiles[index])
    ) {
      return false;
    }
    if (!(await referencesAreUnchanged(plan.references.files))) return false;
  }
  return true;
}

function unitIsReferenced(relativePath: string, aliases: string[], index: ReferenceIndex): boolean {
  const unit = canonicalRelative(relativePath);
  for (const referencedPath of index.paths) {
    if (
      referencedPath === unit
      || referencedPath.startsWith(`${unit}/`)
    ) {
      return true;
    }
  }
  return aliases.some((alias) => index.aliases.has(alias.toLowerCase()));
}

function emptyPersistentState(): AssetCleanupPersistentState {
  return {
    schema: ASSET_CLEANUP_STATE_SCHEMA,
    version: 1,
    updatedAt: 0,
    observations: {},
  };
}

function loadPersistentState(statePath: string): { state: AssetCleanupPersistentState; error?: string } {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
    if (
      !parsed
      || parsed.schema !== ASSET_CLEANUP_STATE_SCHEMA
      || parsed.version !== 1
      || !parsed.observations
      || typeof parsed.observations !== "object"
      || Array.isArray(parsed.observations)
    ) {
      throw new Error("Invalid asset cleanup state schema");
    }
    return { state: parsed as AssetCleanupPersistentState };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: emptyPersistentState() };
    return { state: emptyPersistentState(), error: errorMessage(error) };
  }
}

async function savePersistentState(
  statePath: string,
  quarantineRoot: string,
  state: AssetCleanupPersistentState,
): Promise<void> {
  state.updatedAt = Date.now();
  const buffer = Buffer.from(`${JSON.stringify(state, null, 2)}\n`, "utf8");
  await writeFileAtomically({
    targetPath: statePath,
    transactionRoot: quarantineRoot,
    buffer,
    expectedSize: buffer.length,
    priority: "background",
    recordDiagnostics: false,
    integrity: "sha256",
  });
}

function parseQuarantineMetadata(value: unknown): AssetQuarantineEntry | null {
  const item = value as Partial<AssetQuarantineEntry> | null;
  if (
    !item
    || item.schema !== ASSET_QUARANTINE_ENTRY_SCHEMA
    || item.version !== 1
    || !/^[a-z0-9-]{8,80}$/i.test(String(item.id || ""))
    || !isSafeOwnerSegment(item.owner)
    || !safePortableRelative(item.sourceRelativePath)
    || !["file", "directory"].includes(String(item.unitType || ""))
    || !["map-asset", "app-game-asset", "app-room-asset", "published-room-asset"].includes(String(item.kind || ""))
  ) {
    return null;
  }
  const quarantinedAt = Math.max(0, Math.floor(Number(item.quarantinedAt) || 0));
  return {
    schema: ASSET_QUARANTINE_ENTRY_SCHEMA,
    version: 1,
    id: String(item.id),
    owner: String(item.owner).trim(),
    sourceRelativePath: safePortableRelative(item.sourceRelativePath)!,
    kind: item.kind as AssetCandidateKind,
    unitType: item.unitType as "file" | "directory",
    bytes: Math.max(0, Math.floor(Number(item.bytes) || 0)),
    files: Math.max(0, Math.floor(Number(item.files) || 0)),
    sourceMaxMtimeMs: Math.max(0, Number(item.sourceMaxMtimeMs) || 0),
    aliases: Array.from(new Set(
      (Array.isArray(item.aliases) ? item.aliases : [])
        .map((alias) => String(alias || "").trim().toLowerCase())
        .filter((alias) => alias && alias.length <= 512),
    )),
    quarantinedAt,
    deleteAfter: Math.max(quarantinedAt, Math.floor(Number(item.deleteAfter) || quarantinedAt)),
    state: item.state === "prepared" ? "prepared" : "quarantined",
  };
}

async function loadQuarantineEntries(
  entriesRoot: string,
  errors: Array<{ scope: string; message: string }>,
): Promise<LoadedQuarantineEntry[]> {
  const entries: LoadedQuarantineEntry[] = [];
  for (const entryDirectory of await listDirectories(entriesRoot)) {
    const metadataPath = path.join(entryDirectory, "entry.json");
    const payloadPath = path.join(entryDirectory, "payload");
    try {
      const raw = await fs.promises.readFile(metadataPath, "utf8");
      const metadata = parseQuarantineMetadata(JSON.parse(raw));
      if (!metadata || path.basename(entryDirectory) !== metadata.id) {
        throw new Error("Invalid quarantine entry metadata");
      }
      const entryStats = await fs.promises.lstat(entryDirectory);
      if (!entryStats.isDirectory() || entryStats.isSymbolicLink()) {
        throw new Error("Unsafe quarantine entry");
      }
      entries.push({ metadata, entryDirectory, payloadPath });
    } catch (error) {
      errors.push({
        scope: "quarantine",
        message: `${path.basename(entryDirectory)}: ${errorMessage(error)}`,
      });
    }
  }
  return entries;
}

async function writeQuarantineMetadata(
  entryDirectory: string,
  metadata: AssetQuarantineEntry,
): Promise<void> {
  const metadataPath = path.join(entryDirectory, "entry.json");
  const buffer = Buffer.from(`${JSON.stringify(metadata, null, 2)}\n`, "utf8");
  await writeFileAtomically({
    targetPath: metadataPath,
    transactionRoot: entryDirectory,
    buffer,
    expectedSize: buffer.length,
    priority: "background",
    recordDiagnostics: false,
    integrity: "sha256",
  });
}

async function assertNoSymlinkAncestry(rootValue: string, targetParentValue: string): Promise<void> {
  const root = path.resolve(rootValue);
  const targetParent = path.resolve(targetParentValue);
  if (!isInside(root, targetParent)) throw new Error("Restore target escapes users root");
  const relative = path.relative(root, targetParent);
  let cursor = root;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, segment);
    try {
      const stats = await fs.promises.lstat(cursor);
      if (stats.isSymbolicLink()) throw new Error("Restore target has symbolic-link ancestry");
      if (!stats.isDirectory()) throw new Error("Restore target parent is not a directory");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await fs.promises.mkdir(cursor);
    }
  }
}

async function removeVerifiedQuarantineEntry(entryDirectory: string, entriesRoot: string): Promise<void> {
  const resolvedRoot = path.resolve(entriesRoot);
  const resolvedEntry = path.resolve(entryDirectory);
  if (
    resolvedEntry === resolvedRoot
    || path.dirname(resolvedEntry) !== resolvedRoot
    || !isInside(resolvedRoot, resolvedEntry)
  ) {
    throw new Error("Refusing to remove an unsafe quarantine path");
  }
  const stats = await fs.promises.lstat(resolvedEntry);
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new Error("Refusing to remove an unsafe quarantine entry");
  }
  await fs.promises.rm(resolvedEntry, { recursive: true, force: false });
}

async function restoreQuarantineEntry(
  entry: LoadedQuarantineEntry,
  usersRoot: string,
  entriesRoot: string,
): Promise<void> {
  const ownerHome = resolveInside(usersRoot, entry.metadata.owner);
  if (path.dirname(ownerHome) !== path.resolve(usersRoot)) {
    throw new Error("Quarantine owner is not a direct user home");
  }
  const sourcePath = resolveInside(ownerHome, entry.metadata.sourceRelativePath);
  const payloadStats = await fs.promises.lstat(entry.payloadPath);
  if (payloadStats.isSymbolicLink()) throw new Error("Quarantine payload is a symbolic link");
  try {
    await fs.promises.lstat(sourcePath);
    throw new Error("Restore target already exists");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await assertNoSymlinkAncestry(usersRoot, path.dirname(sourcePath));
  await fs.promises.rename(entry.payloadPath, sourcePath);
  await removeVerifiedQuarantineEntry(entry.entryDirectory, entriesRoot);
}

async function quarantineCandidate(
  candidate: AssetCandidate,
  entriesRoot: string,
  retentionMs: number,
  now: number,
): Promise<LoadedQuarantineEntry> {
  await assertExistingPathHasNoSymlinks(candidate.userHome, candidate.sourcePath);
  const currentFingerprint = await fingerprintAsset(candidate.sourcePath);
  if (fingerprintKey(currentFingerprint) !== fingerprintKey(candidate.fingerprint)) {
    throw new Error("Asset changed after it was marked; quarantine deferred");
  }
  const id = `${now.toString(36)}-${randomUUID()}`;
  const entryDirectory = path.join(entriesRoot, id);
  const payloadPath = path.join(entryDirectory, "payload");
  if (!isInside(entriesRoot, entryDirectory) || path.dirname(entryDirectory) !== path.resolve(entriesRoot)) {
    throw new Error("Unsafe quarantine target");
  }
  await fs.promises.mkdir(entryDirectory, { recursive: false });
  const metadata: AssetQuarantineEntry = {
    schema: ASSET_QUARANTINE_ENTRY_SCHEMA,
    version: 1,
    id,
    owner: candidate.owner,
    sourceRelativePath: candidate.relativePath,
    kind: candidate.kind,
    unitType: candidate.fingerprint.type,
    bytes: candidate.fingerprint.bytes,
    files: candidate.fingerprint.files,
    sourceMaxMtimeMs: candidate.fingerprint.maxMtimeMs,
    aliases: candidate.aliases,
    quarantinedAt: now,
    deleteAfter: now + retentionMs,
    state: "prepared",
  };
  try {
    await writeQuarantineMetadata(entryDirectory, metadata);
    await fs.promises.rename(candidate.sourcePath, payloadPath);
    metadata.state = "quarantined";
    await writeQuarantineMetadata(entryDirectory, metadata);
    return { metadata, entryDirectory, payloadPath };
  } catch (error) {
    try {
      const payloadExists = await fs.promises.lstat(payloadPath).then(() => true, () => false);
      const sourceExists = await fs.promises.lstat(candidate.sourcePath).then(() => true, () => false);
      if (payloadExists && !sourceExists) {
        await fs.promises.rename(payloadPath, candidate.sourcePath);
      }
      const remainingPayload = await fs.promises.lstat(payloadPath).then(() => true, () => false);
      if (!remainingPayload) await removeVerifiedQuarantineEntry(entryDirectory, entriesRoot);
    } catch {
      // A prepared entry is intentionally left for safe inspection/recovery.
    }
    throw error;
  }
}

async function acquireRunLock(
  quarantineRoot: string,
  now: number,
): Promise<{ acquired: boolean; token: string; lockPath: string }> {
  const lockPath = path.join(quarantineRoot, "asset-cleanup.lock");
  const token = `${process.pid}-${randomUUID()}`;
  const attempt = async (): Promise<boolean> => {
    try {
      const handle = await fs.promises.open(lockPath, "wx");
      try {
        await handle.writeFile(JSON.stringify({
          token,
          pid: process.pid,
          hostname: os.hostname(),
          createdAt: now,
        }), "utf8");
      } finally {
        await handle.close();
      }
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      return false;
    }
  };
  if (await attempt()) return { acquired: true, token, lockPath };
  try {
    const stats = await fs.promises.stat(lockPath);
    if (now - stats.mtimeMs <= LOCK_STALE_MS) return { acquired: false, token, lockPath };
    try {
      const metadata = JSON.parse(await fs.promises.readFile(lockPath, "utf8"));
      const lockPid = Math.floor(Number(metadata?.pid) || 0);
      const sameHost = String(metadata?.hostname || "").toLowerCase() === os.hostname().toLowerCase();
      if (sameHost && lockPid > 0) {
        try {
          process.kill(lockPid, 0);
          return { acquired: false, token, lockPath };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EPERM") {
            return { acquired: false, token, lockPath };
          }
        }
      }
    } catch {
      // An unreadable old lock can be replaced after the stale interval.
    }
    await fs.promises.unlink(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return { acquired: false, token, lockPath };
  }
  return { acquired: await attempt(), token, lockPath };
}

function startRunLockHeartbeat(lock: { token: string; lockPath: string }): ReturnType<typeof setInterval> {
  let refreshing = false;
  const timer = setInterval(() => {
    if (refreshing) return;
    refreshing = true;
    void (async () => {
      const parsed = JSON.parse(await fs.promises.readFile(lock.lockPath, "utf8"));
      if (String(parsed?.token || "") !== lock.token) return;
      const now = new Date();
      await fs.promises.utimes(lock.lockPath, now, now);
    })().catch(() => undefined).finally(() => {
      refreshing = false;
    });
  }, LOCK_HEARTBEAT_MS);
  try { (timer as any).unref?.(); } catch {}
  return timer;
}

async function releaseRunLock(lock: { token: string; lockPath: string }): Promise<void> {
  try {
    const parsed = JSON.parse(await fs.promises.readFile(lock.lockPath, "utf8"));
    if (String(parsed?.token || "") === lock.token) await fs.promises.unlink(lock.lockPath);
  } catch {
    // A stale or replaced lock must not be removed by this process.
  }
}

function createRunResult(reason: string, startedAt: number): AssetCleanupRunResult {
  return {
    schema: ASSET_CLEANUP_STATE_SCHEMA,
    reason,
    startedAt,
    completedAt: startedAt,
    durationMs: 0,
    skippedDueToLock: false,
    usersScanned: 0,
    usersBlocked: 0,
    referenceFilesScanned: 0,
    candidatesScanned: 0,
    candidatesReferenced: 0,
    candidatesObserved: 0,
    candidatesTooYoung: 0,
    quarantined: 0,
    restored: 0,
    permanentlyDeleted: 0,
    bytesQuarantined: 0,
    bytesRestored: 0,
    bytesDeleted: 0,
    quarantineEntries: 0,
    errors: [],
  };
}

export class AssetCleanupService {
  private readonly usersRoot?: string;
  private readonly quarantineRoot?: string;
  private readonly entriesRoot?: string;
  private readonly statePath?: string;
  private readonly globalBackupRoot?: string;
  private readonly intervalMs: number;
  private readonly initialDelayMs: number;
  private readonly minimumAssetAgeMs: number;
  private readonly unreferencedGraceMs: number;
  private readonly quarantineRetentionMs: number;
  private readonly maxUsers: number;
  private readonly maxCandidates: number;
  private readonly maxReferenceFiles: number;
  private readonly maxMovesPerRun: number;
  private readonly maxDeletesPerRun: number;
  private readonly enabled: boolean;
  private readonly nowProvider: () => number;
  private readonly scheduledRunGate?: () => string | false | null | undefined;
  private readonly scheduledRetryMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private runPromise: Promise<AssetCleanupRunResult> | null = null;
  private stopped = false;
  private runs = 0;
  private failures = 0;
  private observationCount = 0;
  private deferredRuns = 0;
  private lastDeferredAt = 0;
  private lastDeferredReason = "";
  private lastResult: AssetCleanupRunResult | null = null;

  constructor(options: AssetCleanupServiceOptions = {}) {
    this.usersRoot = options.usersRoot ? path.resolve(options.usersRoot) : undefined;
    this.quarantineRoot = this.usersRoot
      ? path.resolve(options.quarantineRoot || path.join(this.usersRoot, ".tsim-asset-quarantine"))
      : undefined;
    this.entriesRoot = this.quarantineRoot ? path.join(this.quarantineRoot, "entries") : undefined;
    this.statePath = this.quarantineRoot
      ? path.resolve(options.statePath || path.join(this.quarantineRoot, "asset-cleanup-state.json"))
      : undefined;
    this.globalBackupRoot = options.dataRoot
      ? path.join(path.resolve(options.dataRoot), "backups")
      : undefined;
    this.intervalMs = clampInteger(
      options.intervalMs,
      envInteger("TSIM_ASSET_CLEANUP_INTERVAL_MS", DEFAULT_INTERVAL_MS, 60_000, 7 * 24 * 60 * 60 * 1000),
      1000,
      7 * 24 * 60 * 60 * 1000,
    );
    this.initialDelayMs = clampInteger(
      options.initialDelayMs,
      envInteger("TSIM_ASSET_CLEANUP_INITIAL_DELAY_MS", DEFAULT_INITIAL_DELAY_MS, 1000, 24 * 60 * 60 * 1000),
      0,
      24 * 60 * 60 * 1000,
    );
    this.minimumAssetAgeMs = clampInteger(
      options.minimumAssetAgeMs,
      envInteger("TSIM_ASSET_CLEANUP_MINIMUM_AGE_MS", DEFAULT_MINIMUM_ASSET_AGE_MS, 0, 365 * 24 * 60 * 60 * 1000),
      0,
      365 * 24 * 60 * 60 * 1000,
    );
    this.unreferencedGraceMs = clampInteger(
      options.unreferencedGraceMs,
      envInteger("TSIM_ASSET_CLEANUP_GRACE_MS", DEFAULT_UNREFERENCED_GRACE_MS, 0, 365 * 24 * 60 * 60 * 1000),
      0,
      365 * 24 * 60 * 60 * 1000,
    );
    this.quarantineRetentionMs = clampInteger(
      options.quarantineRetentionMs,
      envInteger("TSIM_ASSET_QUARANTINE_RETENTION_MS", DEFAULT_QUARANTINE_RETENTION_MS, 0, 2 * 365 * 24 * 60 * 60 * 1000),
      0,
      2 * 365 * 24 * 60 * 60 * 1000,
    );
    this.maxUsers = clampInteger(options.maxUsers, DEFAULT_MAX_USERS, 1, 10_000);
    this.maxCandidates = clampInteger(options.maxCandidates, DEFAULT_MAX_CANDIDATES, 1, 1_000_000);
    this.maxReferenceFiles = clampInteger(
      options.maxReferenceFiles,
      DEFAULT_MAX_REFERENCE_FILES,
      1,
      1_000_000,
    );
    this.maxMovesPerRun = clampInteger(options.maxMovesPerRun, DEFAULT_MAX_MOVES_PER_RUN, 1, 100_000);
    this.maxDeletesPerRun = clampInteger(options.maxDeletesPerRun, DEFAULT_MAX_DELETES_PER_RUN, 1, 100_000);
    this.enabled = Boolean(
      this.usersRoot
      && this.quarantineRoot
      && this.entriesRoot
      && isInside(this.usersRoot, this.quarantineRoot)
      && path.resolve(this.usersRoot) !== path.resolve(this.quarantineRoot)
      && (options.enabled ?? envEnabled("TSIM_ASSET_CLEANUP_ENABLED", true)),
    );
    this.nowProvider = options.nowProvider || (() => Date.now());
    this.scheduledRunGate = options.scheduledRunGate;
    this.scheduledRetryMs = clampInteger(options.scheduledRetryMs, 60_000, 1_000, 60 * 60 * 1000);
    if (this.statePath) {
      this.observationCount = Object.keys(loadPersistentState(this.statePath).state.observations).length;
    }
    if (this.enabled && options.autoStart !== false) this.schedule(this.initialDelayMs);
  }

  runNow(reason = "manual"): Promise<AssetCleanupRunResult> {
    if (this.runPromise) return this.runPromise;
    this.runPromise = this.performRun(reason).finally(() => {
      this.runPromise = null;
    });
    return this.runPromise;
  }

  getState() {
    return {
      schema: ASSET_CLEANUP_STATE_SCHEMA,
      enabled: this.enabled,
      running: this.runPromise !== null,
      scheduled: this.timer !== null,
      intervalMs: this.intervalMs,
      minimumAssetAgeMs: this.minimumAssetAgeMs,
      unreferencedGraceMs: this.unreferencedGraceMs,
      quarantineRetentionMs: this.quarantineRetentionMs,
      quarantineRoot: this.quarantineRoot || "",
      observations: this.observationCount,
      runs: this.runs,
      failures: this.failures,
      deferredRuns: this.deferredRuns,
      lastDeferredAt: this.lastDeferredAt,
      lastDeferredReason: this.lastDeferredReason,
      lastResult: this.lastResult,
    };
  }

  async shutdown(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.runPromise) await this.runPromise;
  }

  private schedule(delayMs: number): void {
    if (this.stopped || !this.enabled || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const deferReason = this.getScheduledDeferReason();
      if (deferReason) {
        this.deferredRuns += 1;
        this.lastDeferredAt = Math.max(0, Math.floor(this.nowProvider()));
        this.lastDeferredReason = deferReason;
        recordProductionDiagnostic("asset-cleanup:deferred", {
          reason: deferReason,
          retryMs: this.scheduledRetryMs,
          deferredRuns: this.deferredRuns,
        }, { category: "file", severity: "info" });
        this.schedule(this.scheduledRetryMs);
        return;
      }
      void this.runNow("scheduled")
        .catch(() => undefined)
        .finally(() => this.schedule(this.intervalMs));
    }, Math.max(0, delayMs));
    try { (this.timer as any).unref?.(); } catch {}
  }

  private getScheduledDeferReason(): string {
    if (!this.scheduledRunGate) return "";
    try {
      const reason = this.scheduledRunGate();
      return reason ? String(reason).trim().slice(0, 160) : "";
    } catch {
      return "";
    }
  }

  private async performRun(reasonValue: string): Promise<AssetCleanupRunResult> {
    const startedAt = Math.max(0, Math.floor(this.nowProvider()));
    const reason = String(reasonValue || "manual").trim().slice(0, 120) || "manual";
    const result = createRunResult(reason, startedAt);
    if (!this.enabled || !this.usersRoot || !this.quarantineRoot || !this.entriesRoot || !this.statePath) {
      result.completedAt = Math.max(startedAt, Math.floor(this.nowProvider()));
      result.durationMs = result.completedAt - startedAt;
      this.lastResult = result;
      return result;
    }

    let lock: Awaited<ReturnType<typeof acquireRunLock>>;
    try {
      await fs.promises.mkdir(this.entriesRoot, { recursive: true });
      await assertExistingPathHasNoSymlinks(this.usersRoot, this.quarantineRoot);
      await assertExistingPathHasNoSymlinks(this.usersRoot, this.entriesRoot);
      lock = await acquireRunLock(this.quarantineRoot, startedAt);
    } catch (error) {
      result.errors.push({ scope: "initialization", message: errorMessage(error) });
      return this.completeRun(result);
    }
    if (!lock.acquired) {
      result.skippedDueToLock = true;
      result.completedAt = Math.max(startedAt, Math.floor(this.nowProvider()));
      result.durationMs = result.completedAt - startedAt;
      this.lastResult = result;
      return result;
    }
    const lockHeartbeat = startRunLockHeartbeat(lock);

    try {
      const loadedState = loadPersistentState(this.statePath);
      const state = loadedState.state;
      let globalSweepBlocked = false;
      if (loadedState.error) {
        result.errors.push({ scope: "state", message: loadedState.error });
        globalSweepBlocked = true;
      }
      const quarantineEntries = await loadQuarantineEntries(this.entriesRoot, result.errors);
      result.quarantineEntries = quarantineEntries.length;
      const entriesByOwner = new Map<string, LoadedQuarantineEntry[]>();
      for (const entry of quarantineEntries) {
        const key = entry.metadata.owner.toLowerCase();
        const list = entriesByOwner.get(key) || [];
        list.push(entry);
        entriesByOwner.set(key, list);
      }

      const userDirectories = await listUserDirectories(this.usersRoot, this.quarantineRoot);
      if (userDirectories.length > this.maxUsers) {
        throw new Error(`Asset cleanup user limit exceeded (${this.maxUsers})`);
      }
      const seenObservationKeys = new Set<string>();
      let moveBudget = this.maxMovesPerRun;
      let deleteBudget = this.maxDeletesPerRun;
      const plans: UserCleanupPlan[] = [];
      const plansByOwner = new Map<string, UserCleanupPlan>();

      // Complete the mark phase for every user before any source asset is moved.
      for (const userHome of userDirectories) {
        const owner = path.basename(userHome);
        if (!isSafeOwnerSegment(owner)) {
          result.usersBlocked += 1;
          result.errors.push({ scope: "users", message: `Unsafe user directory skipped: ${owner}` });
          continue;
        }
        let candidates: AssetCandidate[] = [];
        let references: ReferenceIndex;
        try {
          const remainingCandidateBudget = this.maxCandidates - result.candidatesScanned;
          if (remainingCandidateBudget <= 0) {
            throw new Error(`Asset candidate limit exceeded (${this.maxCandidates})`);
          }
          candidates = await discoverUserCandidates(owner, userHome, remainingCandidateBudget);
          const referenceFiles = await discoverReferenceFiles(
            userHome,
            this.globalBackupRoot,
            this.maxReferenceFiles,
          );
          references = await scanReferences(owner, userHome, referenceFiles);
          result.usersScanned += 1;
          result.referenceFilesScanned += references.referenceFilesScanned;
          result.candidatesScanned += candidates.length;
          if (!(await referencesAreUnchanged(references.files))) {
            throw new Error("Reference data changed after scanning; sweep deferred");
          }
        } catch (error) {
          result.usersBlocked += 1;
          result.errors.push({ scope: owner, message: errorMessage(error) });
          continue;
        }
        const plan = { owner, userHome, candidates, references };
        plans.push(plan);
        plansByOwner.set(owner.toLowerCase(), plan);
      }

      if (result.usersBlocked === 0 && !globalSweepBlocked) {
        for (const sourcePlan of plans) {
          for (const [targetOwner, paths] of sourcePlan.references.externalPaths) {
            const targetPlan = plansByOwner.get(targetOwner);
            if (!targetPlan) continue;
            for (const referencedPath of paths) targetPlan.references.paths.add(referencedPath);
          }
        }
        if (!(await referenceGraphIsUnchanged(
          plans,
          this.usersRoot,
          this.quarantineRoot,
          this.globalBackupRoot,
          this.maxReferenceFiles,
        ))) {
          result.usersBlocked += 1;
          globalSweepBlocked = true;
          result.errors.push({
            scope: "mark",
            message: "Reference data changed before sweep; no assets were moved",
          });
        }
      }

      if (result.usersBlocked > 0 || globalSweepBlocked) {
        result.errors.push({
          scope: "mark",
          message: "Asset sweep deferred because the complete reference graph was unavailable",
        });
        await savePersistentState(this.statePath, this.quarantineRoot, state);
        this.observationCount = Object.keys(state.observations).length;
        return this.completeRun(result);
      }

      const pendingDeletions: Array<{
        owner: string;
        references: ReferenceIndex;
        entry: LoadedQuarantineEntry;
      }> = [];
      let sweepBecameStale = false;

      planLoop:
      for (const plan of plans) {
        const { owner, candidates, references } = plan;
        if (!(await referenceGraphIsUnchanged(
          plans,
          this.usersRoot,
          this.quarantineRoot,
          this.globalBackupRoot,
          this.maxReferenceFiles,
        ))) {
          result.usersBlocked += 1;
          result.errors.push({
            scope: "mark",
            message: "Reference tree changed before a quarantine batch; remaining work deferred",
          });
          sweepBecameStale = true;
          break;
        }
        const ownerEntries = entriesByOwner.get(owner.toLowerCase()) || [];
        const deletionCandidates = ownerEntries.slice();
        for (const entry of ownerEntries) {
          if (!unitIsReferenced(entry.metadata.sourceRelativePath, entry.metadata.aliases, references)) continue;
          try {
            await restoreQuarantineEntry(entry, this.usersRoot, this.entriesRoot);
            result.restored += 1;
            result.bytesRestored += entry.metadata.bytes;
            result.quarantineEntries = Math.max(0, result.quarantineEntries - 1);
          } catch (error) {
            result.errors.push({
              scope: owner,
              message: `Could not restore ${entry.metadata.id}: ${errorMessage(error)}`,
            });
          }
        }

        for (const candidate of candidates) {
          const key = observationKey(owner, candidate.relativePath);
          seenObservationKeys.add(key);
          if (unitIsReferenced(candidate.relativePath, candidate.aliases, references)) {
            result.candidatesReferenced += 1;
            delete state.observations[key];
            continue;
          }

          const fingerprint = fingerprintKey(candidate.fingerprint);
          const previous = state.observations[key];
          const observation = previous && previous.fingerprint === fingerprint
            ? {
                ...previous,
                lastSeenAt: startedAt,
              }
            : {
                firstUnreferencedAt: startedAt,
                lastSeenAt: startedAt,
                fingerprint,
                kind: candidate.kind,
              };
          state.observations[key] = observation;
          result.candidatesObserved += 1;

          const assetOldEnough = startedAt - candidate.fingerprint.maxMtimeMs >= this.minimumAssetAgeMs;
          const observedLongEnough = startedAt - observation.firstUnreferencedAt >= this.unreferencedGraceMs;
          if (!assetOldEnough || !observedLongEnough || moveBudget <= 0) {
            result.candidatesTooYoung += 1;
            continue;
          }
          if (!(await referencesAreUnchanged(references.files))) {
            result.usersBlocked += 1;
            result.errors.push({
              scope: owner,
              message: "Reference data changed immediately before quarantine; remaining assets deferred",
            });
            sweepBecameStale = true;
            break planLoop;
          }
          try {
            const entry = await quarantineCandidate(
              candidate,
              this.entriesRoot,
              this.quarantineRetentionMs,
              startedAt,
            );
            result.quarantined += 1;
            result.bytesQuarantined += candidate.fingerprint.bytes;
            result.quarantineEntries += 1;
            moveBudget -= 1;
            delete state.observations[key];
            const list = entriesByOwner.get(owner.toLowerCase()) || [];
            list.push(entry);
            entriesByOwner.set(owner.toLowerCase(), list);
          } catch (error) {
            result.errors.push({
              scope: owner,
              message: `Could not quarantine ${candidate.relativePath}: ${errorMessage(error)}`,
            });
          }
        }

        for (const entry of deletionCandidates) {
          if (result.restored && !(await fs.promises.lstat(entry.entryDirectory).then(() => true, () => false))) {
            continue;
          }
          if (unitIsReferenced(entry.metadata.sourceRelativePath, entry.metadata.aliases, references)) continue;
          if (startedAt < entry.metadata.deleteAfter) continue;
          pendingDeletions.push({ owner, references, entry });
        }
      }

      if (sweepBecameStale) {
        result.errors.push({
          scope: "mark",
          message: "Permanent deletion skipped because the reference graph changed during sweep",
        });
      } else {
        for (const pending of pendingDeletions) {
          if (deleteBudget <= 0) break;
          const { owner, references, entry } = pending;
          if (unitIsReferenced(entry.metadata.sourceRelativePath, entry.metadata.aliases, references)) continue;
          try {
            if (!(await referenceGraphIsUnchanged(
              plans,
              this.usersRoot,
              this.quarantineRoot,
              this.globalBackupRoot,
              this.maxReferenceFiles,
            ))) {
              result.usersBlocked += 1;
              result.errors.push({
                scope: "mark",
                message: "Reference tree changed before permanent deletion; deletion batch stopped",
              });
              break;
            }
            await new Promise<void>((resolve) => setTimeout(resolve, DELETE_QUIET_PERIOD_MS));
            if (!(await referenceGraphIsUnchanged(
              plans,
              this.usersRoot,
              this.quarantineRoot,
              this.globalBackupRoot,
              this.maxReferenceFiles,
            ))) {
              result.usersBlocked += 1;
              result.errors.push({
                scope: "mark",
                message: "Reference tree was not quiet before permanent deletion; deletion batch stopped",
              });
              break;
            }
            await removeVerifiedQuarantineEntry(entry.entryDirectory, this.entriesRoot);
            result.permanentlyDeleted += 1;
            result.bytesDeleted += entry.metadata.bytes;
            result.quarantineEntries = Math.max(0, result.quarantineEntries - 1);
            deleteBudget -= 1;
          } catch (error) {
            result.errors.push({
              scope: owner,
              message: `Could not delete quarantine entry ${entry.metadata.id}: ${errorMessage(error)}`,
            });
          }
        }
      }

      if (!sweepBecameStale) {
        for (const key of Object.keys(state.observations)) {
          if (!seenObservationKeys.has(key)) delete state.observations[key];
        }
      }
      await savePersistentState(this.statePath, this.quarantineRoot, state);
      this.observationCount = Object.keys(state.observations).length;
    } catch (error) {
      result.errors.push({ scope: "run", message: errorMessage(error) });
    } finally {
      clearInterval(lockHeartbeat);
      await releaseRunLock(lock);
    }

    return this.completeRun(result);
  }

  private completeRun(result: AssetCleanupRunResult): AssetCleanupRunResult {
    result.completedAt = Math.max(result.startedAt, Math.floor(this.nowProvider()));
    result.durationMs = result.completedAt - result.startedAt;
    this.runs += 1;
    if (result.errors.length || result.usersBlocked) this.failures += 1;
    this.lastResult = result;
    recordProductionDiagnostic(
      result.errors.length
        ? "file:asset-cleanup-warning"
        : "file:asset-cleanup-complete",
      {
        reason: result.reason,
        durationMs: result.durationMs,
        usersScanned: result.usersScanned,
        usersBlocked: result.usersBlocked,
        references: result.referenceFilesScanned,
        candidates: result.candidatesScanned,
        quarantined: result.quarantined,
        restored: result.restored,
        deleted: result.permanentlyDeleted,
        bytesQuarantined: result.bytesQuarantined,
        bytesDeleted: result.bytesDeleted,
        errors: result.errors.length,
      },
      {
        category: "file",
        severity: result.errors.length ? "warn" : "info",
      },
    );
    return result;
  }
}
