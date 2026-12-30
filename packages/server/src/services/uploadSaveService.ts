// @ts-nocheck
import fs from "fs";
import os from "os";
import path from "path";
import childProcess from "child_process";
import { getCachedDiskUsage, accountStoredUpload } from "./webdavService";
import { initPermissionsForNewEntryIfNeededAsync } from "./permissionService";
import { getUserQuota } from "../routes/terningRouter";
import { AtomicFileWriteError, AtomicFileWritePriority, writeFileAtomically } from "./atomicFileWrite";
import { isPathInside, requirePortableRelativePath } from "./hostileContentPolicy";
import { mapSnapshotLookupService } from "./mapSnapshotLookupService";
import { activeUploadTempFiles, UploadSpace, UploadSpaceError } from "./uploadSpace";

const UPLOAD_TEMP_FILE_RE = /^(?:fup_|wsup_|wsmirror_)/;
const DEFAULT_UPLOAD_TEMP_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const DEFAULT_UPLOAD_TEMP_CLEANUP_INTERVAL_MS = 30 * 60 * 1000;
const DEFAULT_UPLOAD_TEMP_CLEANUP_MAX_FILES = 2000;
let uploadTempCleanupTimer: ReturnType<typeof setInterval> | null = null;

export interface UploadTempCleanupResult {
  root: string;
  matched: number;
  deleted: number;
  deletedBytes: number;
  skippedRecent: number;
  errors: number;
  truncated: boolean;
}

function boundedEnvironmentInteger(name: string, fallback: number, minimum: number, maximum: number): number {
  const value = Number(process.env[name]);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.floor(value)));
}

export async function cleanupStaleUploadTempFiles(options: {
  tempRoot?: string;
  now?: number;
  maxAgeMs?: number;
  maxFiles?: number;
} = {}): Promise<UploadTempCleanupResult> {
  const tempRoot = path.resolve(options.tempRoot || os.tmpdir());
  const now = Number.isFinite(options.now) ? Number(options.now) : Date.now();
  const maxAgeMs = Math.max(60_000, Number(options.maxAgeMs) || DEFAULT_UPLOAD_TEMP_MAX_AGE_MS);
  const maxFiles = Math.max(1, Math.min(20_000, Math.floor(Number(options.maxFiles) || DEFAULT_UPLOAD_TEMP_CLEANUP_MAX_FILES)));
  const result: UploadTempCleanupResult = {
    root: tempRoot,
    matched: 0,
    deleted: 0,
    deletedBytes: 0,
    skippedRecent: 0,
    errors: 0,
    truncated: false,
  };
  let entries: fs.Dirent[] = [];
  try {
    entries = await fs.promises.readdir(tempRoot, { withFileTypes: true });
  } catch {
    result.errors += 1;
    return result;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !UPLOAD_TEMP_FILE_RE.test(entry.name)) continue;
    if (result.matched >= maxFiles) {
      result.truncated = true;
      break;
    }
    result.matched += 1;
    const candidate = path.join(tempRoot, entry.name);
    try {
      if (activeUploadTempFiles.has(candidate)) continue;
      const stats = await fs.promises.stat(candidate);
      if (!stats.isFile()) continue;
      if (now - stats.mtimeMs < maxAgeMs) {
        result.skippedRecent += 1;
        continue;
      }
      if (activeUploadTempFiles.has(candidate)) continue;
      await fs.promises.unlink(candidate);
      result.deleted += 1;
      result.deletedBytes += stats.size;
    } catch {
      result.errors += 1;
    }
  }
  return result;
}

export function startUploadTempCleanup(): void {
  if (uploadTempCleanupTimer) return;
  const maxAgeMs = boundedEnvironmentInteger(
    "TSIM_UPLOAD_TEMP_MAX_AGE_MS",
    DEFAULT_UPLOAD_TEMP_MAX_AGE_MS,
    60_000,
    7 * 24 * 60 * 60 * 1000,
  );
  const intervalMs = boundedEnvironmentInteger(
    "TSIM_UPLOAD_TEMP_CLEANUP_INTERVAL_MS",
    DEFAULT_UPLOAD_TEMP_CLEANUP_INTERVAL_MS,
    60_000,
    24 * 60 * 60 * 1000,
  );
  const run = () => {
    void cleanupStaleUploadTempFiles({ maxAgeMs }).then((result) => {
      if (result.deleted || result.errors) {
        console.log(`[upload-temp] deleted=${result.deleted} bytes=${result.deletedBytes} errors=${result.errors} truncated=${result.truncated ? 1 : 0}`);
      }
    }).catch((error) => {
      console.warn(`[upload-temp] cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  };
  run();
  uploadTempCleanupTimer = setInterval(run, intervalMs);
  try { (uploadTempCleanupTimer as any).unref?.(); } catch {}
}

export class UploadSaveError extends Error {
  status: number;
  code: string;
  retryable: boolean;
  retryAfterMs: number;

  constructor(status: number, message: string, code?: string, retryable = false, retryAfterMs = 0) {
    super(message);
    this.name = "UploadSaveError";
    this.status = status;
    this.code = code || "UPLOAD_SAVE_ERROR";
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface SaveUploadedFileInput {
  usersRoot?: string;
  username: string;
  originalFilename: string;
  relDir?: string;
  compressed?: boolean;
  tempFilePath?: string;
  buffer?: Buffer;
  fileSize?: number;
  priority?: AtomicFileWritePriority;
}

export interface SaveUploadedFileResult {
  userHome: string;
  targetDir: string;
  targetPath: string;
  safeDir: string;
  safeFilename: string;
  displayPath: string;
  fileSize: number;
  targetAlreadyExisted: boolean;
  writeStrategy: string;
  totalMs: number;
  timings: Record<string, number>;
}

function tryForceDeleteWindowsFile(targetPath: string): boolean {
  if (process.platform !== "win32") return false;
  try {
    childProcess.spawnSync("attrib", ["-R", targetPath], { windowsHide: true, stdio: "ignore" });
  } catch {
    // ignore
  }
  try {
    fs.chmodSync(targetPath, 0o666);
  } catch {
    // ignore
  }
  try {
    fs.unlinkSync(targetPath);
    return !fs.existsSync(targetPath);
  } catch {
    // ignore
  }
  try {
    const comspec = process.env.ComSpec || "cmd.exe";
    const escaped = String(targetPath || "").replace(/"/g, '""');
    childProcess.spawnSync(comspec, ["/d", "/s", "/c", `del /f /q "${escaped}"`], {
      windowsHide: true,
      stdio: "ignore"
    });
  } catch {
    // ignore
  }
  return !fs.existsSync(targetPath);
}

function tryMakeWritable(targetPath: string, forceAttrib = false): void {
  if (forceAttrib && process.platform === "win32") {
    try {
      childProcess.spawnSync("attrib", ["-R", targetPath], { windowsHide: true, stdio: "ignore" });
    } catch {
      // ignore
    }
  }
  try {
    fs.chmodSync(targetPath, 0o666);
  } catch {
    // ignore
  }
}

async function tryMakeWritableAsync(targetPath: string, forceAttrib = false): Promise<void> {
  if (forceAttrib && process.platform === "win32") {
    try {
      childProcess.spawnSync("attrib", ["-R", targetPath], { windowsHide: true, stdio: "ignore" });
    } catch {
      // ignore
    }
  }
  if (process.platform === "win32" && !forceAttrib) {
    return;
  }
  try {
    await fs.promises.chmod(targetPath, 0o666);
  } catch {
    // ignore
  }
}

function isPermissionError(err: any): boolean {
  const code = String((err && err.code) || "");
  const message = String((err && err.message) || err || "");
  return code === "EPERM" || code === "EACCES" || /\b(?:EPERM|EACCES)\b/i.test(message);
}

function sleepSync(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, ms));
  } catch {
    // ignore; retry immediately if Atomics.wait is unavailable
  }
}

function runWithWritableRetry(targetPath: string, operation: () => void): void {
  try {
    operation();
    return;
  } catch (err: any) {
    if (!isPermissionError(err)) throw err;
    tryMakeWritable(targetPath, true);
    sleepSync(125);
    try {
      operation();
      return;
    } catch (retryErr: any) {
      if (!isPermissionError(retryErr)) throw retryErr;
      tryMakeWritable(targetPath, true);
      sleepSync(350);
      operation();
    }
  }
}

async function runWithWritableRetryAsync(targetPath: string, operation: () => Promise<void>): Promise<void> {
  try {
    await operation();
    return;
  } catch (err: any) {
    if (!isPermissionError(err)) throw err;
    await tryMakeWritableAsync(targetPath, true);
    await new Promise((resolve) => setTimeout(resolve, 125));
    try {
      await operation();
      return;
    } catch (retryErr: any) {
      if (!isPermissionError(retryErr)) throw retryErr;
      await tryMakeWritableAsync(targetPath, true);
      await new Promise((resolve) => setTimeout(resolve, 350));
      await operation();
    }
  }
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.promises.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function shouldSkipUnchangedUpload(safeDir: string, safeFilename: string, fileSize: number): boolean {
  const name = String(safeFilename || "").trim().toLowerCase();
  const dir = String(safeDir || "").replace(/\\/g, "/").toLowerCase();
  const size = Math.max(0, Number(fileSize) || 0);
  if (name === ".access" && size <= 16 * 1024) return true;
  if (size > 256 * 1024) return false;
  const isSmallStructuredFile =
    name.endsWith(".json") ||
    name.endsWith(".json.br") ||
    name.endsWith(".br") ||
    name.endsWith(".txt");
  if (!isSmallStructuredFile) return false;
  return (
    dir.includes("sheet-sync") ||
    dir.includes("room-sync__") ||
    dir.includes("/.config") ||
    dir.startsWith(".config/") ||
    dir === ".config" ||
    dir.includes("backups")
  );
}

const ROOM_SYNC_UPLOAD_MAX_BYTES = 768 * 1024;

function isRoomSyncUpload(safeDir: string, safeFilename: string): boolean {
  const dir = String(safeDir || "").replace(/\\/g, "/").toLowerCase();
  const name = String(safeFilename || "").trim().toLowerCase();
  return dir.includes("room-sync__") && name.endsWith(".json");
}

function isCriticalStructuredUpload(safeDir: string, safeFilename: string, fileSize: number): boolean {
  if (Math.max(0, Number(fileSize) || 0) > 4 * 1024 * 1024) return false;
  const name = String(safeFilename || "").trim().toLowerCase();
  const dir = String(safeDir || "").replace(/\\/g, "/").toLowerCase();
  if (!/\.(?:json|json\.br|txt|br)$/.test(name)) return false;
  return (
    dir.includes("sheet-sync") ||
    dir.includes("room-sync__") ||
    dir.includes("/.config") ||
    dir === ".config" ||
    dir.includes("backups")
  );
}

async function uploadContentMatchesTarget(input: SaveUploadedFileInput, targetPath: string, fileSize: number): Promise<boolean> {
  const target = await fs.promises.readFile(targetPath);
  if (target.length !== fileSize) return false;
  const incoming = input.tempFilePath
    ? await fs.promises.readFile(String(input.tempFilePath))
    : input.buffer;
  return Buffer.isBuffer(incoming) && incoming.length === target.length && target.equals(incoming);
}

function hideWindowsPath(targetPath: string): void {
  if (process.platform !== "win32") return;
  try {
    childProcess.spawnSync("attrib", ["+H", targetPath], { windowsHide: true, stdio: "ignore" });
  } catch {
    // ignore
  }
}

function getDeletePendingDir(targetPath: string, userHome?: string): string {
  const baseDir = userHome && isPathInside(userHome, targetPath)
    ? userHome
    : path.dirname(targetPath);
  return path.join(baseDir, ".delete-pending");
}

function tryMoveLockedFileAside(targetPath: string, userHome?: string): boolean {
  if (!fs.existsSync(targetPath)) return true;
  const pendingDir = getDeletePendingDir(targetPath, userHome);
  try {
    fs.mkdirSync(pendingDir, { recursive: true });
    hideWindowsPath(pendingDir);
  } catch {
    return false;
  }
  const safeBase = (path.basename(targetPath) || "file")
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "_")
    .slice(0, 96) || "file";
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const pendingPath = path.join(pendingDir, `${Date.now()}-${process.pid}-${attempt}-${safeBase}`);
    try {
      fs.renameSync(targetPath, pendingPath);
      return !fs.existsSync(targetPath);
    } catch {
      if (!fs.existsSync(targetPath)) return true;
    }
  }
  return false;
}

async function tryMoveLockedFileAsideAsync(targetPath: string, userHome?: string): Promise<boolean> {
  if (!(await pathExists(targetPath))) return true;
  const pendingDir = getDeletePendingDir(targetPath, userHome);
  try {
    await fs.promises.mkdir(pendingDir, { recursive: true });
    hideWindowsPath(pendingDir);
  } catch {
    return false;
  }
  const safeBase = (path.basename(targetPath) || "file")
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "_")
    .slice(0, 96) || "file";
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const pendingPath = path.join(pendingDir, `${Date.now()}-${process.pid}-${attempt}-${safeBase}`);
    try {
      await fs.promises.rename(targetPath, pendingPath);
      return !(await pathExists(targetPath));
    } catch {
      if (!(await pathExists(targetPath))) return true;
    }
  }
  return false;
}

function normalizeSafeUploadFilename(filename: string, compressed?: boolean): string {
  let safeFilename = String(filename || "").trim().replace(/[^a-zA-Z0-9._-]/g, "_");
  safeFilename = safeFilename
    .replace(/(?:\.json\.br)+$/gi, ".json.br")
    .replace(/(?:\.br)+$/gi, ".br");
  if (compressed && !safeFilename.toLowerCase().endsWith(".br")) {
    safeFilename += ".br";
  }
  return safeFilename
    .replace(/(?:\.json\.br)+$/gi, ".json.br")
    .replace(/(?:\.br)+$/gi, ".br");
}

function sanitizeUploadTarget(input: SaveUploadedFileInput) {
  if (!input.usersRoot) {
    throw new UploadSaveError(500, "Storage not configured", "STORAGE_NOT_CONFIGURED");
  }
  if (!input.username) {
    throw new UploadSaveError(401, "Login required", "NOT_LOGGED_IN");
  }
  if (!input.originalFilename) {
    throw new UploadSaveError(400, "Missing filename", "MISSING_FILENAME");
  }

  const safeName = String(input.username).replace(/[^a-zA-Z0-9._-]/g, "_");
  const userHome = path.resolve(input.usersRoot, safeName);
  let safeDir = "";
  try {
    safeDir = input.relDir ? requirePortableRelativePath(input.relDir) : "";
  } catch {
    throw new UploadSaveError(400, "Invalid path", "INVALID_PATH");
  }
  const targetDir = path.resolve(userHome, safeDir);
  if (!isPathInside(userHome, targetDir)) {
    throw new UploadSaveError(400, "Invalid path", "INVALID_PATH");
  }

  const rawFilename = String(input.originalFilename || "").trim();
  if (
    !rawFilename ||
    /[\/\\\u0000-\u001f\u007f]/.test(rawFilename) ||
    rawFilename === "." ||
    rawFilename === ".."
  ) {
    throw new UploadSaveError(400, "Invalid filename", "INVALID_FILENAME");
  }
  let safeFilename = normalizeSafeUploadFilename(String(input.originalFilename), !!input.compressed);
  if (!safeFilename || safeFilename === "." || safeFilename === "..") {
    throw new UploadSaveError(400, "Invalid filename", "INVALID_FILENAME");
  }

  const targetPath = path.resolve(targetDir, safeFilename);
  if (!isPathInside(userHome, targetPath, false)) {
    throw new UploadSaveError(400, "Invalid path", "INVALID_PATH");
  }

  return {
    safeName,
    userHome,
    safeDir,
    safeFilename,
    targetDir,
    targetPath,
  };
}

async function measureUploadPhase<T>(timings: Record<string, number>, label: string, operation: () => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  try {
    return await operation();
  } finally {
    timings[label] = (timings[label] || 0) + Math.max(0, Date.now() - startedAt);
  }
}

function getUploadTimingWarnMs(): number {
  const value = Number(process.env.TSIM_UPLOAD_TIMING_WARN_MS);
  return Number.isFinite(value) && value >= 0 ? value : 750;
}

export async function openUploadSpace(usersRoot: string, username: string, tempRoot?: string) {
  if (!usersRoot) throw new UploadSaveError(500, "Storage not configured", "STORAGE_NOT_CONFIGURED");
  const safeName = username.replace(/[^a-zA-Z0-9._-]/g, "_");
  // A cold home inventory can take minutes on a network share. Start the
  // refresh without delaying multipart intake, as with quota and file listing.
  getCachedDiskUsage(usersRoot, safeName);
  return UploadSpace.open(usersRoot, tempRoot, {
    key: path.resolve(usersRoot) + "|" + safeName,
    remaining: () => getUserQuota(safeName) - getCachedDiskUsage(usersRoot, safeName, { refresh: false }),
  });
}

export async function saveUploadedFile(input: SaveUploadedFileInput, reservation?: UploadSpace): Promise<SaveUploadedFileResult> {
  let space = reservation;
  try {
    space ||= await openUploadSpace(input.usersRoot, input.username);
    return await commitUploadedFile(input, space);
  } catch (error) {
    if (error instanceof UploadSpaceError) throw new UploadSaveError(507, error.message, error.code);
    throw error;
  } finally {
    if (!reservation) space?.release();
  }
}

async function commitUploadedFile(input: SaveUploadedFileInput, reservation: UploadSpace): Promise<SaveUploadedFileResult> {
  const totalStartedAt = Date.now();
  const timings: Record<string, number> = {};
  const target = sanitizeUploadTarget(input);
  const hasTempFile = !!input.tempFilePath;
  const hasBuffer = Buffer.isBuffer(input.buffer);
  if (!hasTempFile && !hasBuffer) {
    throw new UploadSaveError(400, "Missing content", "MISSING_CONTENT");
  }

  let fileSize = Number(input.fileSize || 0);
  if (!fileSize && hasTempFile) {
    fileSize = (await measureUploadPhase(timings, "sourceStat", () => fs.promises.stat(String(input.tempFilePath)))).size;
  } else if (!fileSize && hasBuffer) {
    fileSize = input.buffer!.length;
  }

  if (isRoomSyncUpload(target.safeDir, target.safeFilename) && fileSize > ROOM_SYNC_UPLOAD_MAX_BYTES) {
    throw new UploadSaveError(
      413,
      "Room sync payload exceeds the persistence limit.",
      "ROOM_SYNC_PAYLOAD_TOO_LARGE"
    );
  }

  await measureUploadPhase(timings, "quota", () => reservation.ensure(fileSize));

  await measureUploadPhase(timings, "mkdirTarget", () => fs.promises.mkdir(target.targetDir, { recursive: true }));

  let targetAlreadyExisted = false;
  let writeStrategy = "";

  try {
    const atomicResult = await measureUploadPhase(timings, "atomicWrite", () => writeFileAtomically({
      targetPath: target.targetPath,
      transactionRoot: String(input.usersRoot),
      sourcePath: hasTempFile ? String(input.tempFilePath) : undefined,
      buffer: hasBuffer ? input.buffer : undefined,
      expectedSize: fileSize,
      consumeSource: hasTempFile,
      skipIfUnchanged: shouldSkipUnchangedUpload(target.safeDir, target.safeFilename, fileSize),
      priority: isCriticalStructuredUpload(target.safeDir, target.safeFilename, fileSize)
        ? "critical"
        : input.priority || "normal",
    }));
    targetAlreadyExisted = atomicResult.targetExisted;
    writeStrategy = atomicResult.strategy;
    if (!atomicResult.unchanged) {
      accountStoredUpload(target.safeName, fileSize - (atomicResult.previousFileSize || 0));
    }
    if (targetAlreadyExisted && writeStrategy !== "unchanged-skip") {
      await measureUploadPhase(timings, "makeWritableFinal", () => tryMakeWritableAsync(target.targetPath));
    }
  } catch (err: any) {
    const displayPath = target.safeDir ? `${target.safeDir}/${target.safeFilename}` : target.safeFilename;
    if (err instanceof AtomicFileWriteError) {
      const message = err.status === 507
        ? `Insufficient storage while saving ${displayPath}; the previous file was preserved.`
        : `Error committing ${displayPath}; the previous file was preserved (${err.causeCode || err.code}).`;
      throw new UploadSaveError(err.status, message, err.code, err.retryable, err.retryAfterMs);
    }
    throw new UploadSaveError(
      500,
      `Error committing ${displayPath}; the previous file was preserved.`,
      "WRITE_ERROR"
    );
  }

  try {
    await measureUploadPhase(timings, "snapshotIndex", () => mapSnapshotLookupService.noteStoredAndPrime(target.targetPath));
  } catch (error) {
    // A cache failure must not misreport an already committed file as unsaved.
    console.warn('[upload] Snapshot index refresh failed:', String((error as any)?.code || 'SNAPSHOT_INDEX_UNAVAILABLE'));
  }

  if (!targetAlreadyExisted) {
    await measureUploadPhase(timings, "permissions", () => initPermissionsForNewEntryIfNeededAsync(
      target.targetDir,
      target.safeFilename,
      false,
      target.safeName,
      "users",
      String(input.usersRoot)
    ));
  }

  const totalMs = Math.max(0, Date.now() - totalStartedAt);
  const timingWarnMs = getUploadTimingWarnMs();
  if (timingWarnMs > 0 && totalMs >= timingWarnMs) {
    console.warn(`[upload:timing] ${target.safeName}:${target.safeDir ? `${target.safeDir}/` : ""}${target.safeFilename} ${fileSize} bytes total=${totalMs}ms strategy=${writeStrategy || "none"} phases=${JSON.stringify(timings)}`);
  }

  return {
    userHome: target.userHome,
    targetDir: target.targetDir,
    targetPath: target.targetPath,
    safeDir: target.safeDir,
    safeFilename: target.safeFilename,
    displayPath: target.safeDir ? `${target.safeDir}/${target.safeFilename}` : target.safeFilename,
    fileSize,
    targetAlreadyExisted,
    writeStrategy: writeStrategy || "none",
    totalMs,
    timings,
  };
}
