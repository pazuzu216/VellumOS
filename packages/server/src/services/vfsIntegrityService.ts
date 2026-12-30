import fs from "fs";
import os from "os";
import path from "path";
import { createHash, randomUUID } from "crypto";
import { brotliDecompress, brotliDecompressSync } from "zlib";
import { promisify } from "util";
import {
  writeFileAtomically,
} from "./atomicFileWrite";
import {
  invalidatePermissionsCache,
  PERMISSIONS_FILENAME,
} from "./permissionService";
import { recordProductionDiagnostic } from "./productionDiagnosticTimeline";

const brotliDecompressAsync = promisify(brotliDecompress);

export const VFS_INTEGRITY_STATE_SCHEMA = "tsim-vfs-integrity-state-v1";
export const VFS_INTEGRITY_BACKUP_SCHEMA = "tsim-vfs-integrity-backup-v1";
export const VFS_INTEGRITY_QUARANTINE_SCHEMA = "tsim-vfs-integrity-quarantine-v1";

const DEFAULT_INTERVAL_MS = 15 * 60 * 1000;
const DEFAULT_INITIAL_DELAY_MS = 60 * 1000;
const DEFAULT_RECENT_WRITE_GRACE_MS = 15 * 1000;
const DEFAULT_MAX_FILES_PER_RUN = 250;
const DEFAULT_MAX_SCAN_FILE_BYTES = 256 * 1024 * 1024;
const DEFAULT_MAX_BACKUP_FILE_BYTES = 128 * 1024 * 1024;
const DEFAULT_MAX_RECOVERY_STORE_BYTES = 512 * 1024 * 1024;
const DEFAULT_MAX_EXPANDED_JSON_BYTES = 256 * 1024 * 1024;
const RECOVERY_ENTRY_OVERHEAD_BYTES = 16 * 1024;
const MAX_ERROR_ENTRIES = 100;
const MAX_STALE_BACKUP_SETS_PER_RUN = 50;
const RUN_LOCK_STALE_MS = 2 * 60 * 60 * 1000;
const RUN_LOCK_HEARTBEAT_MS = 30 * 1000;

type VfsIntegrityRootKind = "data" | "users";
export type VfsIntegrityCandidateKind =
  | "json"
  | "compressed-json"
  | "permissions"
  | "checkpoint"
  | "content-hash";

interface VfsIntegrityCandidate {
  rootKind: VfsIntegrityRootKind;
  rootPath: string;
  absolutePath: string;
  relativePath: string;
  sourceKey: string;
  kind: VfsIntegrityCandidateKind;
  expectedContentHash: string;
}

interface StableValidation {
  size: number;
  mtimeMs: number;
  contentSha256: string;
  parsed?: unknown;
}

export interface VfsIntegrityBackupRecord {
  schema: typeof VFS_INTEGRITY_BACKUP_SCHEMA;
  version: 1;
  generation: number;
  sourceKey: string;
  rootKind: VfsIntegrityRootKind;
  relativePath: string;
  kind: VfsIntegrityCandidateKind;
  contentSha256: string;
  size: number;
  validatedAt: number;
}

export interface VfsIntegrityQuarantineRecord {
  schema: typeof VFS_INTEGRITY_QUARANTINE_SCHEMA;
  version: 1;
  id: string;
  sourceKey: string;
  rootKind: VfsIntegrityRootKind;
  relativePath: string;
  kind: VfsIntegrityCandidateKind;
  reason: string;
  corruptSha256: string;
  size: number;
  quarantinedAt: number;
  repairedAt: number;
  repairedFromSha256: string;
}

export interface VfsIntegrityRunResult {
  schema: typeof VFS_INTEGRITY_STATE_SCHEMA;
  version: 1;
  reason: string;
  startedAt: number;
  completedAt: number;
  durationMs: number;
  rootsScanned: number;
  directoriesScanned: number;
  candidatesFound: number;
  candidatesScanned: number;
  valid: number;
  corrupt: number;
  quarantined: number;
  repaired: number;
  unrepaired: number;
  skippedRecent: number;
  skippedOversize: number;
  skippedChanged: number;
  skippedBackupPolicy: number;
  skippedBackupBudget: number;
  skippedQuarantineBudget: number;
  backupsCreated: number;
  backupsReused: number;
  backupSetsPruned: number;
  backupBytesPruned: number;
  backupFailures: number;
  jsonVerified: number;
  permissionsVerified: number;
  checkpointsVerified: number;
  contentHashesVerified: number;
  bytesRead: number;
  bytesBackedUp: number;
  backupStoreBytes: number;
  quarantineStoreBytes: number;
  recoveryStoreBytes: number;
  bytesRestored: number;
  truncated: boolean;
  skippedDueToLock: boolean;
  deferred: boolean;
  deferredReason: string;
  errors: Array<{ source: string; message: string }>;
}

export interface VfsIntegrityServiceOptions {
  dataRoot?: string;
  usersRoot?: string;
  integrityRoot?: string;
  intervalMs?: number;
  initialDelayMs?: number;
  recentWriteGraceMs?: number;
  maxFilesPerRun?: number;
  maxScanFileBytes?: number;
  maxBackupFileBytes?: number;
  maxBackupStoreBytes?: number;
  maxRecoveryStoreBytes?: number;
  maxExpandedJsonBytes?: number;
  enabled?: boolean;
  autoStart?: boolean;
  nowProvider?: () => number;
  scheduledRunGate?: () => string | false | null | undefined;
  scheduledRetryMs?: number;
}

interface BackupSlot {
  slot: "a" | "b";
  descriptorPath: string;
  payloadPath: string;
  record: VfsIntegrityBackupRecord;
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
  const raw = String(process.env[name] || "").trim();
  if (!raw) return fallback;
  return /^(1|true|yes|on)$/i.test(raw);
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error || "unknown error")).slice(0, 500);
}

function isInside(rootPath: string, candidatePath: string): boolean {
  const relative = path.relative(path.resolve(rootPath), path.resolve(candidatePath));
  return relative === ""
    || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function portableRelative(rootPath: string, candidatePath: string): string {
  return path.relative(path.resolve(rootPath), path.resolve(candidatePath)).replace(/\\/g, "/");
}

function sha256Buffer(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function sha256File(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function sourceKey(rootKind: VfsIntegrityRootKind, relativePath: string): string {
  return sha256Buffer(`${rootKind}\0${relativePath.toLowerCase()}`);
}

function expectedHashFromFilename(filePath: string): string {
  const match = /^sha256-([a-f0-9]{64})(?:\.[^.]*)?$/i.exec(path.basename(filePath));
  return match ? match[1].toLowerCase() : "";
}

function shouldSkipDirectory(name: string): boolean {
  const normalized = String(name || "").trim().toLowerCase();
  return (
    normalized === ".tsim-file-transactions"
    || normalized === ".tsim-asset-quarantine"
    || normalized === ".tsim-vfs-integrity"
    || normalized === "vfs-integrity"
    || normalized === ".delete-pending"
    || normalized === ".trash"
    || normalized === "node_modules"
  );
}

function shouldSkipRootDirectory(
  rootKind: VfsIntegrityRootKind,
  rootPath: string,
  candidatePath: string,
): boolean {
  if (rootKind !== "data") return false;
  const relative = portableRelative(rootPath, candidatePath).toLowerCase();
  // Authentication state is volatile, already atomically persisted, and can
  // contain session material. It must never be copied into VFS recovery slots.
  return relative === "auth" || relative.startsWith("auth/");
}

function shouldSkipFile(name: string): boolean {
  const normalized = String(name || "").trim().toLowerCase();
  return normalized.includes(".conflict-local-")
    || normalized.includes(".conflict-remote-");
}

function shouldBackUpCandidate(candidate: VfsIntegrityCandidate): boolean {
  const relativePath = `/${String(candidate.relativePath || "")
    .replace(/\\/g, "/")
    .toLowerCase()}/`;
  return !(
    relativePath.includes("/ttrpg-map/")
    && relativePath.includes("/snapshots/")
  );
}

async function measureDirectoryBytes(rootPath: string): Promise<number> {
  let total = 0;
  const pending = [rootPath];
  while (pending.length) {
    const directory = pending.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    for (const entry of entries) {
      const child = path.join(directory, entry.name);
      if (entry.isDirectory()) pending.push(child);
      else if (entry.isFile()) {
        try {
          total += (await fs.promises.stat(child)).size;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
    }
    await yieldToEventLoop();
  }
  return total;
}

function classifyCandidate(filePath: string): {
  kind: VfsIntegrityCandidateKind;
  expectedContentHash: string;
} | null {
  const name = path.basename(filePath).toLowerCase();
  if (name === PERMISSIONS_FILENAME) {
    return { kind: "permissions", expectedContentHash: "" };
  }
  const expectedContentHash = expectedHashFromFilename(filePath);
  if (expectedContentHash) {
    return { kind: "content-hash", expectedContentHash };
  }
  if (name.endsWith(".json.br")) {
    const normalized = filePath.replace(/\\/g, "/").toLowerCase();
    return {
      kind: (
        normalized.includes("checkpoint")
        || name === "controlled-shutdown.json.br"
        || name === "journal-checkpoint.json.br"
      ) ? "checkpoint" : "compressed-json",
      expectedContentHash: "",
    };
  }
  if (name.endsWith(".json")) {
    return { kind: "json", expectedContentHash: "" };
  }
  return null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function validMode(value: unknown): boolean {
  return typeof value === "string" && /^0?[0-7]{3}$/.test(value.trim());
}

function validatePermissionEntry(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.owner === "string"
    && value.owner.trim().length > 0
    && typeof value.group === "string"
    && value.group.trim().length > 0
    && validMode(value.mode)
  );
}

function validatePermissions(value: unknown): void {
  if (!isPlainRecord(value) || !isPlainRecord(value.files) || !isPlainRecord(value.default)) {
    throw new Error("Permission file does not contain files and default records");
  }
  if (
    typeof value.default.owner !== "string"
    || !value.default.owner.trim()
    || typeof value.default.group !== "string"
    || !value.default.group.trim()
    || !validMode(value.default.fileMode)
    || !validMode(value.default.dirMode)
  ) {
    throw new Error("Permission file has invalid default ownership or modes");
  }
  for (const [name, entry] of Object.entries(value.files)) {
    if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
      throw new Error("Permission file contains an invalid entry name");
    }
    if (!validatePermissionEntry(entry)) {
      throw new Error(`Permission file contains an invalid entry for ${name.slice(0, 120)}`);
    }
  }
}

function validateCheckpoint(value: unknown): void {
  if (!isPlainRecord(value)) throw new Error("Checkpoint root is not an object");
  const schema = String(value.schema || "").trim();
  if (!schema) throw new Error("Checkpoint schema is missing");
  if (Number(value.version) !== 1) throw new Error("Checkpoint version is unsupported");

  if (schema === "tsim-roll-log-checkpoint-v1") {
    if (!Array.isArray(value.lines) || !/^[a-f0-9]{64}$/i.test(String(value.contentSha256 || ""))) {
      throw new Error("Roll checkpoint payload is incomplete");
    }
    const content = Buffer.from(`${value.lines.map((line) => String(line || "")).join("\n")}\n`, "utf8");
    if (sha256Buffer(content) !== String(value.contentSha256).toLowerCase()) {
      throw new Error("Roll checkpoint content hash does not match");
    }
  } else if (schema === "tsim-map-snapshot-checkpoint-v1") {
    if (!isPlainRecord(value.through) || !Object.prototype.hasOwnProperty.call(value, "snapshot")) {
      throw new Error("Map checkpoint does not contain a snapshot boundary");
    }
    if (!/^[a-f0-9]{64}$/i.test(String(value.through.sha256 || ""))) {
      throw new Error("Map checkpoint source hash is invalid");
    }
  } else if (schema === "tsim-journal-compaction-checkpoint-v1") {
    if (!isPlainRecord(value.reliableRelayJournal) || !Array.isArray(value.recentRollResults)) {
      throw new Error("Journal checkpoint payload is incomplete");
    }
  } else if (schema === "tsim-controlled-shutdown-v1") {
    if (!String(value.shutdownId || "").trim() || !isPlainRecord(value.reliableRelayJournal)) {
      throw new Error("Controlled shutdown checkpoint payload is incomplete");
    }
  } else if (schema === "tsim-roll-log-checkpoint-summary-v1") {
    if (!Array.isArray(value.recentHashes) || typeof value.hashChain !== "string") {
      throw new Error("Roll checkpoint summary is incomplete");
    }
  }
}

async function parseJsonPayload(
  raw: Buffer,
  compressed: boolean,
  maxExpandedBytes: number,
): Promise<unknown> {
  let expanded = raw;
  if (compressed) {
    expanded = await brotliDecompressAsync(raw, {
      maxOutputLength: maxExpandedBytes,
    }) as Buffer;
  }
  if (expanded.length > maxExpandedBytes) {
    throw new Error("Expanded JSON exceeds the integrity limit");
  }
  const text = expanded.toString("utf8");
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.substring(1) : text);
}

function createRunResult(reason: string, startedAt: number): VfsIntegrityRunResult {
  return {
    schema: VFS_INTEGRITY_STATE_SCHEMA,
    version: 1,
    reason,
    startedAt,
    completedAt: 0,
    durationMs: 0,
    rootsScanned: 0,
    directoriesScanned: 0,
    candidatesFound: 0,
    candidatesScanned: 0,
    valid: 0,
    corrupt: 0,
    quarantined: 0,
    repaired: 0,
    unrepaired: 0,
    skippedRecent: 0,
    skippedOversize: 0,
    skippedChanged: 0,
    skippedBackupPolicy: 0,
    skippedBackupBudget: 0,
    skippedQuarantineBudget: 0,
    backupsCreated: 0,
    backupsReused: 0,
    backupSetsPruned: 0,
    backupBytesPruned: 0,
    backupFailures: 0,
    jsonVerified: 0,
    permissionsVerified: 0,
    checkpointsVerified: 0,
    contentHashesVerified: 0,
    bytesRead: 0,
    bytesBackedUp: 0,
    backupStoreBytes: 0,
    quarantineStoreBytes: 0,
    recoveryStoreBytes: 0,
    bytesRestored: 0,
    truncated: false,
    skippedDueToLock: false,
    deferred: false,
    deferredReason: "",
    errors: [],
  };
}

function deferRun(result: VfsIntegrityRunResult, reason: string): boolean {
  const normalized = String(reason || "").trim().slice(0, 160);
  if (!normalized) return false;
  result.deferred = true;
  result.deferredReason = normalized;
  result.truncated = true;
  return true;
}

function addError(result: VfsIntegrityRunResult, source: string, error: unknown): void {
  if (result.errors.length >= MAX_ERROR_ENTRIES) return;
  result.errors.push({
    source: String(source || "unknown").slice(0, 500),
    message: errorMessage(error),
  });
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function discoverCandidates(
  roots: Array<{ rootKind: VfsIntegrityRootKind; rootPath: string }>,
  integrityRoot: string,
  hardFileLimit: number,
  result: VfsIntegrityRunResult,
  scheduledRunGate?: () => string,
): Promise<VfsIntegrityCandidate[]> {
  const candidates: VfsIntegrityCandidate[] = [];
  for (const root of roots) {
    let stats: fs.Stats;
    try {
      stats = await fs.promises.lstat(root.rootPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") addError(result, root.rootKind, error);
      continue;
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      addError(result, root.rootKind, new Error("VFS integrity root is not a safe directory"));
      continue;
    }
    result.rootsScanned += 1;
    const pending = [root.rootPath];
    while (pending.length && candidates.length < hardFileLimit) {
      if (scheduledRunGate && deferRun(result, scheduledRunGate())) {
        result.candidatesFound = candidates.length;
        return candidates;
      }
      const directory = pending.pop()!;
      result.directoriesScanned += 1;
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(directory, { withFileTypes: true });
      } catch (error) {
        addError(result, `${root.rootKind}:${portableRelative(root.rootPath, directory)}`, error);
        continue;
      }
      entries.sort((left, right) => left.name.localeCompare(right.name));
      for (const entry of entries) {
        const absolutePath = path.join(directory, entry.name);
        if (path.resolve(absolutePath) === path.resolve(integrityRoot)) continue;
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (
            !shouldSkipDirectory(entry.name)
            && !shouldSkipRootDirectory(root.rootKind, root.rootPath, absolutePath)
          ) pending.push(absolutePath);
          continue;
        }
        if (!entry.isFile()) continue;
        if (shouldSkipFile(entry.name)) continue;
        const classification = classifyCandidate(absolutePath);
        if (!classification) continue;
        const relativePath = portableRelative(root.rootPath, absolutePath);
        if (!relativePath || relativePath.startsWith("../")) continue;
        candidates.push({
          rootKind: root.rootKind,
          rootPath: root.rootPath,
          absolutePath,
          relativePath,
          sourceKey: sourceKey(root.rootKind, relativePath),
          kind: classification.kind,
          expectedContentHash: classification.expectedContentHash,
        });
        if (candidates.length >= hardFileLimit) {
          result.truncated = true;
          break;
        }
      }
      if (result.directoriesScanned % 100 === 0) await yieldToEventLoop();
    }
    if (candidates.length >= hardFileLimit) break;
  }
  candidates.sort((left, right) => (
    left.rootKind.localeCompare(right.rootKind)
    || left.relativePath.localeCompare(right.relativePath)
  ));
  result.candidatesFound = candidates.length;
  return candidates;
}

function slotPaths(integrityRoot: string, sourceKeyValue: string, slot: "a" | "b") {
  const directory = path.join(
    integrityRoot,
    "records",
    sourceKeyValue.substring(0, 2),
    sourceKeyValue,
  );
  return {
    directory,
    descriptorPath: path.join(directory, `slot-${slot}.json`),
    payloadPath: path.join(directory, `slot-${slot}.bin`),
  };
}

function parseBackupRecord(
  raw: string,
  candidate: VfsIntegrityCandidate,
): VfsIntegrityBackupRecord | null {
  try {
    const value = JSON.parse(raw) as VfsIntegrityBackupRecord;
    if (
      value?.schema !== VFS_INTEGRITY_BACKUP_SCHEMA
      || value.version !== 1
      || value.sourceKey !== candidate.sourceKey
      || value.rootKind !== candidate.rootKind
      || value.relativePath !== candidate.relativePath
      || value.kind !== candidate.kind
      || !/^[a-f0-9]{64}$/i.test(String(value.contentSha256 || ""))
      || !Number.isSafeInteger(value.size)
      || value.size < 0
      || !Number.isSafeInteger(value.generation)
      || value.generation < 1
    ) return null;
    return value;
  } catch {
    return null;
  }
}

async function loadBackupSlots(
  integrityRoot: string,
  candidate: VfsIntegrityCandidate,
): Promise<BackupSlot[]> {
  const slots: BackupSlot[] = [];
  for (const slotName of ["a", "b"] as const) {
    const paths = slotPaths(integrityRoot, candidate.sourceKey, slotName);
    try {
      const record = parseBackupRecord(
        await fs.promises.readFile(paths.descriptorPath, "utf8"),
        candidate,
      );
      if (!record) continue;
      const stats = await fs.promises.stat(paths.payloadPath);
      if (!stats.isFile() || stats.size !== record.size) continue;
      const actualHash = await sha256File(paths.payloadPath);
      if (actualHash !== record.contentSha256) continue;
      slots.push({
        slot: slotName,
        descriptorPath: paths.descriptorPath,
        payloadPath: paths.payloadPath,
        record,
      });
    } catch {
      // A damaged backup slot is ignored; the other rotating slot remains usable.
    }
  }
  return slots.sort((left, right) => right.record.generation - left.record.generation);
}

async function saveBackupSlot(
  integrityRoot: string,
  candidate: VfsIntegrityCandidate,
  validation: StableValidation,
  now: number,
): Promise<{ created: boolean; bytes: number }> {
  const validSlots = await loadBackupSlots(integrityRoot, candidate);
  if (
    validSlots[0]
    && validSlots[0].record.contentSha256 === validation.contentSha256
    && validSlots[0].record.size === validation.size
  ) {
    return { created: false, bytes: 0 };
  }
  const recordsBySlot = new Map(validSlots.map((slot) => [slot.slot, slot.record]));
  const slot: "a" | "b" = !recordsBySlot.has("a")
    ? "a"
    : !recordsBySlot.has("b")
      ? "b"
      : Number(recordsBySlot.get("a")?.generation || 0) <= Number(recordsBySlot.get("b")?.generation || 0)
        ? "a"
        : "b";
  const paths = slotPaths(integrityRoot, candidate.sourceKey, slot);
  const generation = Math.max(0, ...validSlots.map((entry) => entry.record.generation)) + 1;
  await fs.promises.mkdir(paths.directory, { recursive: true });
  await writeFileAtomically({
    targetPath: paths.payloadPath,
    transactionRoot: integrityRoot,
    sourcePath: candidate.absolutePath,
    expectedSize: validation.size,
    priority: "background",
    integrity: "sha256",
    recordDiagnostics: false,
  });
  if (await sha256File(paths.payloadPath) !== validation.contentSha256) {
    throw new Error("Backup payload changed while it was captured");
  }
  const record: VfsIntegrityBackupRecord = {
    schema: VFS_INTEGRITY_BACKUP_SCHEMA,
    version: 1,
    generation,
    sourceKey: candidate.sourceKey,
    rootKind: candidate.rootKind,
    relativePath: candidate.relativePath,
    kind: candidate.kind,
    contentSha256: validation.contentSha256,
    size: validation.size,
    validatedAt: now,
  };
  const descriptor = Buffer.from(`${JSON.stringify(record, null, 2)}\n`, "utf8");
  await writeFileAtomically({
    targetPath: paths.descriptorPath,
    transactionRoot: integrityRoot,
    buffer: descriptor,
    expectedSize: descriptor.length,
    priority: "background",
    integrity: "sha256",
    recordDiagnostics: false,
  });
  return { created: true, bytes: validation.size };
}

async function pruneStaleBackupSets(
  integrityRoot: string,
  liveSourceKeys: Set<string>,
  maximumSets = MAX_STALE_BACKUP_SETS_PER_RUN,
  result?: VfsIntegrityRunResult,
  scheduledRunGate?: () => string,
): Promise<{ sets: number; bytes: number }> {
  const recordsRoot = path.join(integrityRoot, "records");
  let prefixes: fs.Dirent[];
  try {
    prefixes = await fs.promises.readdir(recordsRoot, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { sets: 0, bytes: 0 };
    throw error;
  }

  let sets = 0;
  let bytes = 0;
  for (const prefix of prefixes) {
    if (result && scheduledRunGate && deferRun(result, scheduledRunGate())) break;
    if (sets >= maximumSets) break;
    if (!prefix.isDirectory() || !/^[a-f0-9]{2}$/i.test(prefix.name)) continue;
    const prefixPath = path.join(recordsRoot, prefix.name);
    const records = await fs.promises.readdir(prefixPath, { withFileTypes: true });
    for (const record of records) {
      if (result && scheduledRunGate && deferRun(result, scheduledRunGate())) break;
      if (sets >= maximumSets) break;
      if (!record.isDirectory() || !/^[a-f0-9]{64}$/i.test(record.name)) continue;
      if (liveSourceKeys.has(record.name.toLowerCase())) continue;

      const recordPath = path.join(prefixPath, record.name);
      if (!isInside(recordsRoot, recordPath) || path.resolve(recordPath) === path.resolve(recordsRoot)) continue;
      const files = await fs.promises.readdir(recordPath, { withFileTypes: true });
      for (const file of files) {
        if (!file.isFile()) continue;
        const filePath = path.join(recordPath, file.name);
        try {
          const stats = await fs.promises.stat(filePath);
          bytes += stats.size;
          await fs.promises.chmod(filePath, stats.mode | 0o200);
        } catch {}
      }
      await fs.promises.rm(recordPath, { recursive: true, force: true });
      sets += 1;
      if (sets % 10 === 0) await yieldToEventLoop();
    }
    try {
      if ((await fs.promises.readdir(prefixPath)).length === 0) {
        await fs.promises.rmdir(prefixPath);
      }
    } catch {}
  }
  return { sets, bytes };
}

async function validateStableCandidate(
  candidate: VfsIntegrityCandidate,
  options: {
    now: number;
    recentWriteGraceMs: number;
    maxScanFileBytes: number;
    maxExpandedJsonBytes: number;
    bypassRecent?: boolean;
  },
): Promise<
  | { status: "valid"; validation: StableValidation }
  | { status: "recent" }
  | { status: "oversize" }
  | { status: "changed" }
  | { status: "corrupt"; validation: StableValidation; reason: string }
> {
  const before = await fs.promises.stat(candidate.absolutePath);
  if (!before.isFile()) throw new Error("Candidate is no longer a file");
  if (!options.bypassRecent && options.now - before.mtimeMs < options.recentWriteGraceMs) {
    return { status: "recent" };
  }
  if (before.size > options.maxScanFileBytes) return { status: "oversize" };

  let contentSha256 = "";
  let parsed: unknown;
  let validationError = "";
  if (candidate.kind === "content-hash") {
    contentSha256 = await sha256File(candidate.absolutePath);
    if (contentSha256 !== candidate.expectedContentHash) {
      validationError = `Content hash mismatch: expected ${candidate.expectedContentHash}, got ${contentSha256}`;
    }
  } else {
    const raw = await fs.promises.readFile(candidate.absolutePath);
    contentSha256 = sha256Buffer(raw);
    try {
      parsed = await parseJsonPayload(
        raw,
        candidate.kind === "compressed-json" || candidate.kind === "checkpoint",
        options.maxExpandedJsonBytes,
      );
      if (candidate.kind === "permissions") validatePermissions(parsed);
      if (candidate.kind === "checkpoint") validateCheckpoint(parsed);
    } catch (error) {
      validationError = errorMessage(error);
    }
  }

  const after = await fs.promises.stat(candidate.absolutePath);
  if (
    !after.isFile()
    || before.size !== after.size
    || before.mtimeMs !== after.mtimeMs
  ) {
    return { status: "changed" };
  }
  const validation: StableValidation = {
    size: after.size,
    mtimeMs: after.mtimeMs,
    contentSha256,
    parsed,
  };
  return validationError
    ? { status: "corrupt", validation, reason: validationError }
    : { status: "valid", validation };
}

async function writeQuarantineRecord(
  integrityRoot: string,
  candidate: VfsIntegrityCandidate,
  validation: StableValidation,
  reason: string,
  now: number,
  maximumNewBytes = Number.POSITIVE_INFINITY,
): Promise<{
  record: VfsIntegrityQuarantineRecord | null;
  entryPath: string;
  created: boolean;
  skippedBudget: boolean;
  bytesAdded: number;
}> {
  const id = `${candidate.sourceKey}-${validation.contentSha256}`;
  const entryDirectory = path.join(
    integrityRoot,
    "quarantine",
    candidate.sourceKey.substring(0, 2),
    id,
  );
  const payloadPath = path.join(entryDirectory, "payload");
  const entryPath = path.join(entryDirectory, "entry.json");
  try {
    const existing = JSON.parse(await fs.promises.readFile(entryPath, "utf8")) as VfsIntegrityQuarantineRecord;
    if (
      existing?.schema === VFS_INTEGRITY_QUARANTINE_SCHEMA
      && existing.sourceKey === candidate.sourceKey
      && existing.corruptSha256 === validation.contentSha256
    ) {
      return {
        record: existing,
        entryPath,
        created: false,
        skippedBudget: false,
        bytesAdded: 0,
      };
    }
  } catch {
    // A missing or malformed quarantine record is rebuilt below.
  }
  const requiredBytes = validation.size + RECOVERY_ENTRY_OVERHEAD_BYTES;
  if (requiredBytes > Math.max(0, maximumNewBytes)) {
    return {
      record: null,
      entryPath,
      created: false,
      skippedBudget: true,
      bytesAdded: 0,
    };
  }
  await fs.promises.mkdir(entryDirectory, { recursive: true });
  await writeFileAtomically({
    targetPath: payloadPath,
    transactionRoot: integrityRoot,
    sourcePath: candidate.absolutePath,
    expectedSize: validation.size,
    priority: "critical",
    integrity: "sha256",
    recordDiagnostics: false,
  });
  if (await sha256File(payloadPath) !== validation.contentSha256) {
    throw new Error("Quarantine copy does not match the corrupt source");
  }
  const record: VfsIntegrityQuarantineRecord = {
    schema: VFS_INTEGRITY_QUARANTINE_SCHEMA,
    version: 1,
    id,
    sourceKey: candidate.sourceKey,
    rootKind: candidate.rootKind,
    relativePath: candidate.relativePath,
    kind: candidate.kind,
    reason: String(reason || "integrity validation failed").slice(0, 1000),
    corruptSha256: validation.contentSha256,
    size: validation.size,
    quarantinedAt: now,
    repairedAt: 0,
    repairedFromSha256: "",
  };
  const raw = Buffer.from(`${JSON.stringify(record, null, 2)}\n`, "utf8");
  await writeFileAtomically({
    targetPath: entryPath,
    transactionRoot: integrityRoot,
    buffer: raw,
    expectedSize: raw.length,
    priority: "critical",
    integrity: "sha256",
    recordDiagnostics: false,
  });
  return {
    record,
    entryPath,
    created: true,
    skippedBudget: false,
    bytesAdded: requiredBytes,
  };
}

async function updateQuarantineAfterRepair(
  integrityRoot: string,
  entryPath: string,
  record: VfsIntegrityQuarantineRecord,
  repairedAt: number,
  repairedFromSha256: string,
): Promise<void> {
  const updated: VfsIntegrityQuarantineRecord = {
    ...record,
    repairedAt,
    repairedFromSha256,
  };
  const raw = Buffer.from(`${JSON.stringify(updated, null, 2)}\n`, "utf8");
  await writeFileAtomically({
    targetPath: entryPath,
    transactionRoot: integrityRoot,
    buffer: raw,
    expectedSize: raw.length,
    priority: "critical",
    integrity: "sha256",
    recordDiagnostics: false,
  });
}

async function acquireRunLock(
  integrityRoot: string,
  now: number,
): Promise<{ acquired: boolean; token: string; lockPath: string }> {
  const lockPath = path.join(integrityRoot, "integrity-check.lock");
  const token = `${process.pid}-${randomUUID()}`;
  await fs.promises.mkdir(integrityRoot, { recursive: true });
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
    if (now - stats.mtimeMs <= RUN_LOCK_STALE_MS) {
      return { acquired: false, token, lockPath };
    }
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
      // An unreadable lock is replaceable only after the stale interval.
    }
    await fs.promises.unlink(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      return { acquired: false, token, lockPath };
    }
  }
  return { acquired: await attempt(), token, lockPath };
}

function startRunLockHeartbeat(
  lock: { token: string; lockPath: string },
): ReturnType<typeof setInterval> {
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
  }, RUN_LOCK_HEARTBEAT_MS);
  try { (timer as any).unref?.(); } catch {}
  return timer;
}

async function releaseRunLock(lock: Awaited<ReturnType<typeof acquireRunLock>>): Promise<void> {
  if (!lock.acquired) return;
  try {
    const parsed = JSON.parse(await fs.promises.readFile(lock.lockPath, "utf8"));
    if (String(parsed?.token || "") === lock.token) await fs.promises.unlink(lock.lockPath);
  } catch {
    // A stale or replaced lock is not owned by this process.
  }
}

export function inspectCompressedJsonCheckpoint(
  filePath: string,
  maxExpandedBytes = DEFAULT_MAX_EXPANDED_JSON_BYTES,
): unknown {
  const compressed = fs.readFileSync(filePath);
  const expanded = brotliDecompressSync(compressed, { maxOutputLength: maxExpandedBytes });
  const parsed = JSON.parse(expanded.toString("utf8"));
  validateCheckpoint(parsed);
  return parsed;
}

export class VfsIntegrityService {
  private readonly dataRoot?: string;
  private readonly usersRoot?: string;
  private readonly integrityRoot?: string;
  private readonly intervalMs: number;
  private readonly initialDelayMs: number;
  private readonly recentWriteGraceMs: number;
  private readonly maxFilesPerRun: number;
  private readonly maxScanFileBytes: number;
  private readonly maxBackupFileBytes: number;
  private readonly maxRecoveryStoreBytes: number;
  private readonly maxExpandedJsonBytes: number;
  private readonly enabled: boolean;
  private readonly nowProvider: () => number;
  private readonly scheduledRunGate?: () => string | false | null | undefined;
  private readonly scheduledRetryMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private runPromise: Promise<VfsIntegrityRunResult> | null = null;
  private stopped = false;
  private runs = 0;
  private failures = 0;
  private candidateCursor = 0;
  private deferredRuns = 0;
  private lastDeferredAt = 0;
  private lastDeferredReason = "";
  private lastResult: VfsIntegrityRunResult | null = null;

  constructor(options: VfsIntegrityServiceOptions = {}) {
    this.dataRoot = options.dataRoot ? path.resolve(options.dataRoot) : undefined;
    this.usersRoot = options.usersRoot ? path.resolve(options.usersRoot) : undefined;
    const defaultIntegrityRoot = this.dataRoot
      ? path.join(this.dataRoot, "vfs-integrity")
      : this.usersRoot
        ? path.join(this.usersRoot, ".tsim-vfs-integrity")
        : undefined;
    this.integrityRoot = options.integrityRoot
      ? path.resolve(options.integrityRoot)
      : defaultIntegrityRoot;
    this.intervalMs = clampInteger(
      options.intervalMs,
      envInteger("TSIM_VFS_INTEGRITY_INTERVAL_MS", DEFAULT_INTERVAL_MS, 60_000, 7 * 24 * 60 * 60 * 1000),
      1000,
      7 * 24 * 60 * 60 * 1000,
    );
    this.initialDelayMs = clampInteger(
      options.initialDelayMs,
      envInteger("TSIM_VFS_INTEGRITY_INITIAL_DELAY_MS", DEFAULT_INITIAL_DELAY_MS, 1000, 24 * 60 * 60 * 1000),
      0,
      24 * 60 * 60 * 1000,
    );
    this.recentWriteGraceMs = clampInteger(
      options.recentWriteGraceMs,
      envInteger("TSIM_VFS_INTEGRITY_WRITE_GRACE_MS", DEFAULT_RECENT_WRITE_GRACE_MS, 0, 60 * 60 * 1000),
      0,
      60 * 60 * 1000,
    );
    this.maxFilesPerRun = clampInteger(
      options.maxFilesPerRun,
      envInteger("TSIM_VFS_INTEGRITY_MAX_FILES_PER_RUN", DEFAULT_MAX_FILES_PER_RUN, 1, 1_000_000),
      1,
      1_000_000,
    );
    this.maxScanFileBytes = clampInteger(
      options.maxScanFileBytes,
      envInteger("TSIM_VFS_INTEGRITY_MAX_SCAN_FILE_BYTES", DEFAULT_MAX_SCAN_FILE_BYTES, 1024, 2 * 1024 * 1024 * 1024),
      1024,
      2 * 1024 * 1024 * 1024,
    );
    this.maxBackupFileBytes = clampInteger(
      options.maxBackupFileBytes,
      envInteger("TSIM_VFS_INTEGRITY_MAX_BACKUP_FILE_BYTES", DEFAULT_MAX_BACKUP_FILE_BYTES, 1024, 2 * 1024 * 1024 * 1024),
      1024,
      2 * 1024 * 1024 * 1024,
    );
    const legacyRecoveryStoreBytes = envInteger(
      "TSIM_VFS_INTEGRITY_MAX_BACKUP_STORE_BYTES",
      DEFAULT_MAX_RECOVERY_STORE_BYTES,
      1024 * 1024,
      1024 * 1024 * 1024 * 1024,
    );
    this.maxRecoveryStoreBytes = clampInteger(
      options.maxRecoveryStoreBytes ?? options.maxBackupStoreBytes,
      envInteger(
        "TSIM_VFS_INTEGRITY_MAX_RECOVERY_STORE_BYTES",
        legacyRecoveryStoreBytes,
        1024 * 1024,
        1024 * 1024 * 1024 * 1024,
      ),
      1024 * 1024,
      1024 * 1024 * 1024 * 1024,
    );
    this.maxExpandedJsonBytes = clampInteger(
      options.maxExpandedJsonBytes,
      envInteger("TSIM_VFS_INTEGRITY_MAX_EXPANDED_JSON_BYTES", DEFAULT_MAX_EXPANDED_JSON_BYTES, 1024, 2 * 1024 * 1024 * 1024),
      1024,
      2 * 1024 * 1024 * 1024,
    );
    this.enabled = Boolean(
      this.integrityRoot
      && (this.dataRoot || this.usersRoot)
      && (options.enabled ?? envEnabled("TSIM_VFS_INTEGRITY_ENABLED", true))
    );
    this.nowProvider = options.nowProvider || (() => Date.now());
    this.scheduledRunGate = options.scheduledRunGate;
    this.scheduledRetryMs = clampInteger(options.scheduledRetryMs, 60_000, 1_000, 60 * 60 * 1000);
    if (this.enabled && options.autoStart !== false) this.schedule(this.initialDelayMs);
  }

  runNow(reason = "manual"): Promise<VfsIntegrityRunResult> {
    if (this.runPromise) return this.runPromise;
    this.runPromise = this.performRun(reason).finally(() => {
      this.runPromise = null;
    });
    return this.runPromise;
  }

  getState() {
    return {
      schema: VFS_INTEGRITY_STATE_SCHEMA,
      version: 1,
      enabled: this.enabled,
      running: this.runPromise !== null,
      scheduled: this.timer !== null,
      intervalMs: this.intervalMs,
      initialDelayMs: this.initialDelayMs,
      recentWriteGraceMs: this.recentWriteGraceMs,
      maxFilesPerRun: this.maxFilesPerRun,
      maxScanFileBytes: this.maxScanFileBytes,
      maxBackupFileBytes: this.maxBackupFileBytes,
      maxBackupStoreBytes: this.maxRecoveryStoreBytes,
      maxRecoveryStoreBytes: this.maxRecoveryStoreBytes,
      integrityRoot: this.integrityRoot || "",
      runs: this.runs,
      failures: this.failures,
      candidateCursor: this.candidateCursor,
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
        recordProductionDiagnostic("vfs-integrity:deferred", {
          reason: deferReason,
          retryMs: this.scheduledRetryMs,
          deferredRuns: this.deferredRuns,
        }, { category: "file", severity: "info" });
        this.schedule(this.scheduledRetryMs);
        return;
      }
      void this.runNow("scheduled")
        .then((result) => result.deferred ? this.scheduledRetryMs : this.intervalMs)
        .catch(() => this.intervalMs)
        .then((nextDelayMs) => this.schedule(nextDelayMs));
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

  private complete(result: VfsIntegrityRunResult): VfsIntegrityRunResult {
    result.completedAt = Math.max(result.startedAt, Math.floor(this.nowProvider()));
    result.durationMs = result.completedAt - result.startedAt;
    this.runs += 1;
    if (result.errors.length || result.unrepaired) this.failures += 1;
    this.lastResult = result;
    recordProductionDiagnostic("vfs-integrity:run", {
      reason: result.reason,
      durationMs: result.durationMs,
      candidatesScanned: result.candidatesScanned,
      corrupt: result.corrupt,
      quarantined: result.quarantined,
      repaired: result.repaired,
      unrepaired: result.unrepaired,
      errors: result.errors.length,
      truncated: result.truncated,
      deferred: result.deferred,
      deferredReason: result.deferredReason,
      skippedBackupBudget: result.skippedBackupBudget,
      skippedQuarantineBudget: result.skippedQuarantineBudget,
      recoveryStoreBytes: result.recoveryStoreBytes,
    }, {
      category: "file",
      severity: result.unrepaired || result.errors.length ? "warn" : "info",
    });
    return result;
  }

  private async performRun(reasonValue: string): Promise<VfsIntegrityRunResult> {
    const startedAt = Math.max(0, Math.floor(this.nowProvider()));
    const reason = String(reasonValue || "manual").trim().slice(0, 120) || "manual";
    const result = createRunResult(reason, startedAt);
    if (!this.enabled || !this.integrityRoot) return this.complete(result);
    const scheduledRunGate = reason === "scheduled"
      ? () => this.getScheduledDeferReason()
      : undefined;

    let lock: Awaited<ReturnType<typeof acquireRunLock>>;
    try {
      lock = await acquireRunLock(this.integrityRoot, startedAt);
    } catch (error) {
      addError(result, "lock", error);
      return this.complete(result);
    }
    if (!lock.acquired) {
      result.skippedDueToLock = true;
      return this.complete(result);
    }
    const lockHeartbeat = startRunLockHeartbeat(lock);

    try {
      const roots: Array<{ rootKind: VfsIntegrityRootKind; rootPath: string }> = [];
      if (this.dataRoot) roots.push({ rootKind: "data", rootPath: this.dataRoot });
      if (this.usersRoot && path.resolve(this.usersRoot) !== path.resolve(this.dataRoot || "")) {
        roots.push({ rootKind: "users", rootPath: this.usersRoot });
      }
      const discoveredCandidates = await discoverCandidates(
        roots,
        this.integrityRoot,
        1_000_000,
        result,
        scheduledRunGate,
      );
      if (!result.deferred && !result.truncated && result.rootsScanned === roots.length) {
        try {
          const pruned = await pruneStaleBackupSets(
            this.integrityRoot,
            new Set(discoveredCandidates.map((candidate) => candidate.sourceKey)),
            MAX_STALE_BACKUP_SETS_PER_RUN,
            result,
            scheduledRunGate,
          );
          result.backupSetsPruned = pruned.sets;
          result.backupBytesPruned = pruned.bytes;
        } catch (error) {
          addError(result, "records:prune", error);
        }
      }
      let backupStoreBytes = await measureDirectoryBytes(
        path.join(this.integrityRoot, "records"),
      );
      let quarantineStoreBytes = await measureDirectoryBytes(
        path.join(this.integrityRoot, "quarantine"),
      );
      let recoveryStoreBytes = backupStoreBytes + quarantineStoreBytes;
      result.backupStoreBytes = backupStoreBytes;
      result.quarantineStoreBytes = quarantineStoreBytes;
      result.recoveryStoreBytes = recoveryStoreBytes;
      let candidates = discoveredCandidates;
      if (result.deferred) {
        candidates = [];
      } else if (discoveredCandidates.length > this.maxFilesPerRun) {
        const start = this.candidateCursor % discoveredCandidates.length;
        candidates = Array.from({ length: this.maxFilesPerRun }, (_, offset) => (
          discoveredCandidates[(start + offset) % discoveredCandidates.length]
        ));
        this.candidateCursor = (start + candidates.length) % discoveredCandidates.length;
        result.truncated = true;
      } else {
        this.candidateCursor = 0;
      }
      for (let index = 0; index < candidates.length; index += 1) {
        if (scheduledRunGate && deferRun(result, scheduledRunGate())) break;
        await yieldToEventLoop();
        const candidate = candidates[index];
        result.candidatesScanned += 1;
        let checked: Awaited<ReturnType<typeof validateStableCandidate>>;
        try {
          checked = await validateStableCandidate(candidate, {
            now: startedAt,
            recentWriteGraceMs: this.recentWriteGraceMs,
            maxScanFileBytes: this.maxScanFileBytes,
            maxExpandedJsonBytes: this.maxExpandedJsonBytes,
          });
        } catch (error) {
          addError(result, `${candidate.rootKind}:${candidate.relativePath}`, error);
          continue;
        }
        if (checked.status === "recent") {
          result.skippedRecent += 1;
          continue;
        }
        if (checked.status === "oversize") {
          result.skippedOversize += 1;
          continue;
        }
        if (checked.status === "changed") {
          result.skippedChanged += 1;
          continue;
        }

        result.bytesRead += checked.validation.size;
        if (checked.status === "valid") {
          result.valid += 1;
          if (candidate.kind === "permissions") result.permissionsVerified += 1;
          else if (candidate.kind === "checkpoint") result.checkpointsVerified += 1;
          else if (candidate.kind === "content-hash") result.contentHashesVerified += 1;
          else result.jsonVerified += 1;

          if (!shouldBackUpCandidate(candidate)) {
            result.skippedBackupPolicy += 1;
          } else if (checked.validation.size <= this.maxBackupFileBytes) {
            const requiredBytes = checked.validation.size + RECOVERY_ENTRY_OVERHEAD_BYTES;
            if (recoveryStoreBytes + requiredBytes > this.maxRecoveryStoreBytes) {
              result.skippedBackupBudget += 1;
              continue;
            }
            try {
              const backup = await saveBackupSlot(
                this.integrityRoot,
                candidate,
                checked.validation,
                startedAt,
              );
              if (backup.created) {
                result.backupsCreated += 1;
                result.bytesBackedUp += backup.bytes;
                backupStoreBytes += requiredBytes;
                recoveryStoreBytes += requiredBytes;
                result.backupStoreBytes = backupStoreBytes;
                result.recoveryStoreBytes = recoveryStoreBytes;
              } else {
                result.backupsReused += 1;
              }
            } catch (error) {
              result.backupFailures += 1;
              addError(result, `${candidate.rootKind}:${candidate.relativePath}:backup`, error);
            }
          }
          continue;
        }

        result.corrupt += 1;
        let quarantine: Awaited<ReturnType<typeof writeQuarantineRecord>>;
        try {
          quarantine = await writeQuarantineRecord(
            this.integrityRoot,
            candidate,
            checked.validation,
            checked.reason,
            startedAt,
            this.maxRecoveryStoreBytes - recoveryStoreBytes,
          );
          if (quarantine.skippedBudget || !quarantine.record) {
            result.skippedQuarantineBudget += 1;
            result.unrepaired += 1;
            addError(
              result,
              `${candidate.rootKind}:${candidate.relativePath}:quarantine`,
              new Error("Recovery store budget is exhausted; corrupt source was left untouched"),
            );
            continue;
          }
          if (quarantine.created) {
            result.quarantined += 1;
            quarantineStoreBytes += quarantine.bytesAdded;
            recoveryStoreBytes += quarantine.bytesAdded;
            result.quarantineStoreBytes = quarantineStoreBytes;
            result.recoveryStoreBytes = recoveryStoreBytes;
          }
        } catch (error) {
          result.unrepaired += 1;
          addError(result, `${candidate.rootKind}:${candidate.relativePath}:quarantine`, error);
          continue;
        }

        try {
          const backupSlots = await loadBackupSlots(this.integrityRoot, candidate);
          const selected = backupSlots.find((slot) => (
            !candidate.expectedContentHash
            || slot.record.contentSha256 === candidate.expectedContentHash
          ));
          if (!selected) {
            result.unrepaired += 1;
            addError(
              result,
              `${candidate.rootKind}:${candidate.relativePath}`,
              new Error("No validated backup is available; corrupt source was preserved in quarantine"),
            );
            continue;
          }
          const currentStats = await fs.promises.stat(candidate.absolutePath);
          const currentHash = currentStats.isFile()
            ? await sha256File(candidate.absolutePath)
            : "";
          if (
            !currentStats.isFile()
            || currentStats.size !== checked.validation.size
            || currentHash !== checked.validation.contentSha256
          ) {
            result.skippedChanged += 1;
            continue;
          }
          await writeFileAtomically({
            targetPath: candidate.absolutePath,
            transactionRoot: candidate.rootPath,
            sourcePath: selected.payloadPath,
            expectedSize: selected.record.size,
            expectedTargetSize: checked.validation.size,
            expectedTargetHash: checked.validation.contentSha256,
            priority: candidate.kind === "permissions" ? "critical" : "normal",
            integrity: "sha256",
            recordDiagnostics: true,
          });
          const restored = await validateStableCandidate(candidate, {
            now: startedAt,
            recentWriteGraceMs: 0,
            maxScanFileBytes: this.maxScanFileBytes,
            maxExpandedJsonBytes: this.maxExpandedJsonBytes,
            bypassRecent: true,
          });
          if (restored.status !== "valid") {
            throw new Error(`Restored file failed validation (${restored.status})`);
          }
          if (candidate.kind === "permissions") {
            invalidatePermissionsCache(path.dirname(candidate.absolutePath));
          }
          await updateQuarantineAfterRepair(
            this.integrityRoot,
            quarantine.entryPath,
            quarantine.record,
            startedAt,
            selected.record.contentSha256,
          );
          result.repaired += 1;
          result.bytesRestored += selected.record.size;
          recordProductionDiagnostic("vfs-integrity:repaired", {
            root: candidate.rootKind,
            path: candidate.relativePath,
            kind: candidate.kind,
            corruptSha256: checked.validation.contentSha256,
            restoredSha256: selected.record.contentSha256,
          }, {
            category: "file",
            severity: "warn",
          });
        } catch (error) {
          result.unrepaired += 1;
          addError(result, `${candidate.rootKind}:${candidate.relativePath}:repair`, error);
        }
      }
    } catch (error) {
      addError(result, "run", error);
    } finally {
      clearInterval(lockHeartbeat);
      await releaseRunLock(lock);
    }
    if (result.deferred) {
      this.deferredRuns += 1;
      this.lastDeferredAt = Math.max(0, Math.floor(this.nowProvider()));
      this.lastDeferredReason = result.deferredReason;
      recordProductionDiagnostic("vfs-integrity:deferred", {
        reason: result.deferredReason,
        phase: "in-progress",
        retryMs: this.scheduledRetryMs,
        deferredRuns: this.deferredRuns,
      }, { category: "file", severity: "info" });
    }
    return this.complete(result);
  }
}
