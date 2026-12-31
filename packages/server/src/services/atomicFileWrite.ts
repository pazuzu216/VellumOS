import fs from "fs";
import path from "path";
import { createHash } from "crypto";
import { recordProductionDiagnostic } from "./productionDiagnosticTimeline";

const TRANSACTION_DIRECTORY = ".tsim-file-transactions";
const TRANSACTION_VERSION = 2;
const LEGACY_TRANSACTION_VERSION = 1;
const DEFAULT_STORAGE_RESERVE_BYTES = 256 * 1024 * 1024;
const DEFAULT_STORAGE_EMERGENCY_RESERVE_BYTES = 32 * 1024 * 1024;
const DEFAULT_STORAGE_WRITE_OVERHEAD_BYTES = 64 * 1024;
const DEFAULT_RETRY_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_MS = 40;
const DEFAULT_STARTUP_RECOVERY_MAX_JOURNALS = 16;
const DEFAULT_ATOMIC_WRITE_CONCURRENCY = 2;

export type AtomicFileWritePriority = "critical" | "normal" | "background";
export type AtomicStorageMode = "healthy" | "degraded" | "critical" | "unknown";

type AtomicTransactionRecord = {
  version: number;
  id: string;
  targetPath: string;
  stagingPath: string;
  backupPath: string;
  expectedSize: number;
  expectedHash?: string;
  targetExisted: boolean;
  createdAt: number;
};

export interface AtomicFileWriteInput {
  targetPath: string;
  transactionRoot: string;
  buffer?: Buffer;
  sourcePath?: string;
  expectedSize?: number;
  expectedTargetSize?: number;
  expectedTargetHash?: string;
  requireAppendableReplacement?: boolean;
  consumeSource?: boolean;
  skipIfUnchanged?: boolean;
  recordDiagnostics?: boolean;
  priority?: AtomicFileWritePriority;
  integrity?: "auto" | "size" | "sha256";
}

export interface AtomicFileWriteResult {
  targetPath: string;
  fileSize: number;
  targetExisted: boolean;
  previousFileSize?: number;
  unchanged: boolean;
  strategy: "unchanged-skip" | "atomic-new" | "atomic-rename" | "atomic-backup-swap";
  retryAttempts: number;
}

export interface AtomicFileRecoveryResult {
  scanned: number;
  restored: number;
  committed: number;
  cleaned: number;
  unresolved: number;
}

export interface AtomicFileRecoveryOptions {
  maxJournalRecords?: number;
}

export class AtomicFileWriteError extends Error {
  status: number;
  code: string;
  causeCode: string;
  phase: string;
  retryable: boolean;
  retryAfterMs: number;

  constructor(
    status: number,
    code: string,
    causeCode = "",
    message?: string,
    retryable = false,
    retryAfterMs = 0,
    phase = "",
  ) {
    super(message || code);
    this.name = "AtomicFileWriteError";
    this.status = status;
    this.code = code;
    this.causeCode = causeCode;
    this.phase = phase;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface AtomicFileStorageState {
  mode: AtomicStorageMode;
  checkedAt: number;
  availableBytes: number | null;
  reserveBytes: number;
  emergencyReserveBytes: number;
  checks: number;
  degradedWrites: number;
  rejectedWrites: number;
  retryAttempts: number;
  lastFailureAt: number;
  lastFailureCode: string;
  activeWrites?: number;
  queuedWrites?: number;
  writeConcurrency?: number;
  criticalWriteConcurrency?: number;
  activeWritesByPriority?: Record<AtomicFileWritePriority, number>;
  maxObservedWriteQueue?: number;
}

const targetLocks = new Map<string, Promise<void>>();
const recoveredRoots = new Set<string>();
const createOnlyStorageRoots = new Set<string>();
const activeJournalTemporaryPaths = new Set<string>();
let diagnosticWriteSequence = 0;
let atomicWriteActive = 0;
const atomicWriteActiveByPriority: Record<AtomicFileWritePriority, number> = {
  critical: 0,
  normal: 0,
  background: 0,
};
let atomicWriteQueueSequence = 0;
let atomicWriteMaxObservedQueue = 0;
const atomicWriteQueue: Array<{
  priority: AtomicFileWritePriority;
  sequence: number;
  run: () => void;
}> = [];
const storageState: AtomicFileStorageState = {
  mode: "unknown",
  checkedAt: 0,
  availableBytes: null,
  reserveBytes: DEFAULT_STORAGE_RESERVE_BYTES,
  emergencyReserveBytes: DEFAULT_STORAGE_EMERGENCY_RESERVE_BYTES,
  checks: 0,
  degradedWrites: 0,
  rejectedWrites: 0,
  retryAttempts: 0,
  lastFailureAt: 0,
  lastFailureCode: "",
};

type RetryTracker = { count: number };

function isWithinRoot(rootPath: string, candidatePath: string): boolean {
  const relative = path.relative(path.resolve(rootPath), path.resolve(candidatePath));
  return relative === "" || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative));
}

function transactionDirectory(rootPath: string): string {
  return path.join(path.resolve(rootPath), TRANSACTION_DIRECTORY);
}

export function getAtomicFileTransactionDirectory(rootPath: string): string {
  return transactionDirectory(rootPath);
}

function errorCode(error: unknown): string {
  return String((error as NodeJS.ErrnoException | undefined)?.code || "").trim().toUpperCase();
}

function errorPhase(error: unknown): string {
  return String((error as { atomicPhase?: unknown; phase?: unknown } | undefined)?.atomicPhase
    || (error as { phase?: unknown } | undefined)?.phase
    || "").trim();
}

function tagAtomicPhase(error: unknown, phase: string): unknown {
  if (!error || typeof error !== "object" || errorPhase(error)) return error;
  try {
    (error as { atomicPhase?: string }).atomicPhase = phase;
  } catch {
    // Some third-party errors may be non-extensible. The original error is
    // still more useful than replacing its code and stack.
  }
  return error;
}

function readNonNegativeEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

export function getStorageReserveBytes(): number {
  return readNonNegativeEnv("TSIM_STORAGE_RESERVE_BYTES", DEFAULT_STORAGE_RESERVE_BYTES);
}

function getStorageEmergencyReserveBytes(): number {
  return Math.min(
    getStorageReserveBytes(),
    readNonNegativeEnv("TSIM_STORAGE_EMERGENCY_RESERVE_BYTES", DEFAULT_STORAGE_EMERGENCY_RESERVE_BYTES),
  );
}

export function getStorageWriteOverheadBytes(): number {
  return readNonNegativeEnv("TSIM_STORAGE_WRITE_OVERHEAD_BYTES", DEFAULT_STORAGE_WRITE_OVERHEAD_BYTES);
}

function getRetryAttempts(): number {
  return Math.max(1, readNonNegativeEnv("TSIM_STORAGE_RETRY_ATTEMPTS", DEFAULT_RETRY_ATTEMPTS));
}

function getRetryBaseMs(): number {
  return readNonNegativeEnv("TSIM_STORAGE_RETRY_BASE_MS", DEFAULT_RETRY_BASE_MS);
}

function getAtomicWriteConcurrency(): number {
  const value = readNonNegativeEnv("TSIM_ATOMIC_WRITE_CONCURRENCY", DEFAULT_ATOMIC_WRITE_CONCURRENCY);
  return Math.max(1, Math.min(32, value));
}

function getAtomicCriticalWriteConcurrency(): number {
  const value = readNonNegativeEnv("TSIM_ATOMIC_WRITE_CRITICAL_CONCURRENCY", 1);
  return Math.max(1, Math.min(8, value));
}

function atomicWritePriorityRank(priority: AtomicFileWritePriority): number {
  if (priority === "critical") return 0;
  if (priority === "normal") return 1;
  return 2;
}

function canStartAtomicWrite(priority: AtomicFileWritePriority): boolean {
  if (priority === "critical") {
    return atomicWriteActiveByPriority.critical < getAtomicCriticalWriteConcurrency();
  }
  return atomicWriteActiveByPriority.normal + atomicWriteActiveByPriority.background < getAtomicWriteConcurrency();
}

function selectNextAtomicWriteIndex(): number {
  let selectedIndex = -1;
  for (let index = 0; index < atomicWriteQueue.length; index += 1) {
    if (!canStartAtomicWrite(atomicWriteQueue[index].priority)) continue;
    if (selectedIndex < 0) {
      selectedIndex = index;
      continue;
    }
    const selected = atomicWriteQueue[selectedIndex];
    const candidate = atomicWriteQueue[index];
    const rankDifference = atomicWritePriorityRank(candidate.priority) - atomicWritePriorityRank(selected.priority);
    if (rankDifference < 0 || (rankDifference === 0 && candidate.sequence < selected.sequence)) {
      selectedIndex = index;
    }
  }
  return selectedIndex;
}

function drainAtomicWriteQueue(): void {
  while (atomicWriteQueue.length > 0) {
    const selectedIndex = selectNextAtomicWriteIndex();
    if (selectedIndex < 0) return;
    const [item] = atomicWriteQueue.splice(selectedIndex, 1);
    item.run();
  }
}

function withAtomicWriteSlot<T>(priority: AtomicFileWritePriority, operation: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      atomicWriteActive += 1;
      atomicWriteActiveByPriority[priority] += 1;
      operation().then(resolve, reject).finally(() => {
        atomicWriteActive = Math.max(0, atomicWriteActive - 1);
        atomicWriteActiveByPriority[priority] = Math.max(0, atomicWriteActiveByPriority[priority] - 1);
        drainAtomicWriteQueue();
      });
    };
    if (canStartAtomicWrite(priority)) {
      start();
      return;
    }
    atomicWriteQueueSequence += 1;
    atomicWriteQueue.push({ priority, sequence: atomicWriteQueueSequence, run: start });
    atomicWriteMaxObservedQueue = Math.max(atomicWriteMaxObservedQueue, atomicWriteQueue.length);
  });
}

function isTransientFileError(error: unknown): boolean {
  return new Set([
    "EAGAIN",
    "EBUSY",
    "EINTR",
    "EMFILE",
    "ENFILE",
    "ETXTBSY",
    "EPERM",
    "EACCES",
  ]).has(errorCode(error));
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sleepSync(ms: number): void {
  if (ms <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // Startup recovery can continue immediately when Atomics.wait is unavailable.
  }
}

function retryDelayMs(retryNumber: number): number {
  return Math.min(1000, getRetryBaseMs() * (2 ** Math.max(0, retryNumber - 1)));
}

async function withTransientRetry<T>(
  phase: string,
  operation: () => Promise<T>,
  tracker?: RetryTracker,
  beforeRetry?: () => Promise<void>,
): Promise<T> {
  const attempts = getRetryAttempts();
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= attempts || !isTransientFileError(error)) throw tagAtomicPhase(error, phase);
      const waitMs = retryDelayMs(attempt);
      if (tracker) tracker.count += 1;
      storageState.retryAttempts += 1;
      recordProductionDiagnostic("atomic-file:retry", {
        phase,
        code: errorCode(error),
        attempt,
        waitMs,
      }, {
        category: "file",
        severity: "warn",
      });
      if (beforeRetry) await beforeRetry();
      await delay(waitMs);
    }
  }
}

async function withArtifactVisibilityRetry<T>(
  phase: string,
  operation: () => Promise<T>,
  tracker?: RetryTracker,
): Promise<T> {
  const attempts = Math.max(6, getRetryAttempts());
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= attempts || errorCode(error) !== "ENOENT") throw tagAtomicPhase(error, phase);
      const waitMs = retryDelayMs(attempt);
      if (tracker) tracker.count += 1;
      storageState.retryAttempts += 1;
      recordProductionDiagnostic("atomic-file:retry", {
        phase,
        code: "ENOENT",
        attempt,
        waitMs,
      }, {
        category: "file",
        severity: "warn",
      });
      await delay(waitMs);
    }
  }
}

function withTransientRetrySync<T>(phase: string, operation: () => T): T {
  const attempts = getRetryAttempts();
  for (let attempt = 1; ; attempt += 1) {
    try {
      return operation();
    } catch (error) {
      if (attempt >= attempts || !isTransientFileError(error)) throw error;
      const waitMs = retryDelayMs(attempt);
      storageState.retryAttempts += 1;
      recordProductionDiagnostic("atomic-file:recovery-retry", {
        phase,
        code: errorCode(error),
        attempt,
        waitMs,
      }, {
        category: "file",
        severity: "warn",
      });
      sleepSync(waitMs);
    }
  }
}

function bigintValue(value: number | bigint | undefined): bigint {
  if (typeof value === "bigint") return value;
  return BigInt(Math.max(0, Math.floor(Number(value) || 0)));
}

function statFsAvailableBytes(stat: fs.StatsFs | fs.BigIntStatsFs): number {
  const available = bigintValue(stat.bavail) * bigintValue(stat.bsize);
  return available > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(available);
}

function storageMode(availableBytes: number, reserveBytes: number, emergencyReserveBytes: number): AtomicStorageMode {
  if (availableBytes >= reserveBytes) return "healthy";
  if (availableBytes >= emergencyReserveBytes) return "degraded";
  return "critical";
}

async function enforceStorageReserve(
  rootPath: string,
  expectedSize: number,
  priority: AtomicFileWritePriority,
  tracker: RetryTracker,
): Promise<void> {
  const reserveBytes = getStorageReserveBytes();
  const emergencyReserveBytes = getStorageEmergencyReserveBytes();
  storageState.reserveBytes = reserveBytes;
  storageState.emergencyReserveBytes = emergencyReserveBytes;
  storageState.checks += 1;
  storageState.checkedAt = Date.now();

  if (typeof fs.promises.statfs !== "function") {
    storageState.mode = "unknown";
    storageState.availableBytes = null;
    return;
  }

  let availableBytes: number;
  try {
    const stat = await withTransientRetry(
      "space-probe",
      () => fs.promises.statfs(rootPath, { bigint: true }),
      tracker,
    );
    availableBytes = statFsAvailableBytes(stat);
  } catch (error) {
    storageState.mode = "unknown";
    storageState.availableBytes = null;
    recordProductionDiagnostic("atomic-file:space-probe-failed", {
      code: errorCode(error),
    }, {
      category: "file",
      severity: "warn",
    });
    return;
  }

  storageState.availableBytes = availableBytes;
  const requiredBytes = Math.max(0, expectedSize) + getStorageWriteOverheadBytes();
  const remainingBytes = availableBytes - requiredBytes;
  storageState.mode = storageMode(Math.max(0, remainingBytes), reserveBytes, emergencyReserveBytes);
  const minimumRemainingBytes = priority === "critical" ? emergencyReserveBytes : reserveBytes;
  if (remainingBytes >= minimumRemainingBytes) {
    if (storageState.mode === "degraded") storageState.degradedWrites += 1;
    return;
  }

  const code = priority === "critical" ? "INSUFFICIENT_STORAGE" : "STORAGE_LOW_SPACE";
  storageState.rejectedWrites += 1;
  storageState.lastFailureAt = Date.now();
  storageState.lastFailureCode = code;
  recordProductionDiagnostic("atomic-file:low-space", {
    code,
    priority,
    availableBytes,
    requiredBytes,
    minimumRemainingBytes,
  }, {
    category: "file",
    severity: priority === "critical" ? "error" : "warn",
  });
  throw new AtomicFileWriteError(
    507,
    code,
    "LOW_SPACE",
    priority === "critical"
      ? "Insufficient storage; the previous file was preserved."
      : "Storage is in low-space protection mode; the previous file was preserved.",
    priority !== "critical",
    priority !== "critical" ? 30_000 : 0,
  );
}

export function getAtomicFileStorageState(): AtomicFileStorageState {
  return {
    ...storageState,
    activeWrites: atomicWriteActive,
    queuedWrites: atomicWriteQueue.length,
    writeConcurrency: getAtomicWriteConcurrency(),
    criticalWriteConcurrency: getAtomicCriticalWriteConcurrency(),
    activeWritesByPriority: { ...atomicWriteActiveByPriority },
    maxObservedWriteQueue: atomicWriteMaxObservedQueue,
  };
}

function wrapAtomicError(error: unknown): AtomicFileWriteError {
  const phase = errorPhase(error);
  if (error instanceof AtomicFileWriteError) {
    if (!error.phase && phase) error.phase = phase;
    return error;
  }
  const causeCode = errorCode(error);
  if (causeCode === "ENOSPC" || causeCode === "EDQUOT") {
    storageState.mode = "critical";
    storageState.rejectedWrites += 1;
    storageState.lastFailureAt = Date.now();
    storageState.lastFailureCode = "INSUFFICIENT_STORAGE";
    return new AtomicFileWriteError(
      507,
      "INSUFFICIENT_STORAGE",
      causeCode,
      "Insufficient storage; the previous file was preserved.",
      false,
      0,
      phase,
    );
  }
  if (isTransientFileError(error)) {
    storageState.lastFailureAt = Date.now();
    storageState.lastFailureCode = "STORAGE_TEMPORARILY_UNAVAILABLE";
    return new AtomicFileWriteError(
      503,
      "STORAGE_TEMPORARILY_UNAVAILABLE",
      causeCode,
      "Storage is temporarily unavailable after retrying; the previous file was preserved.",
      true,
      1000,
      phase,
    );
  }
  return new AtomicFileWriteError(
    500,
    "ATOMIC_WRITE_FAILED",
    causeCode || "UNKNOWN",
    "The file could not be committed; the previous file was preserved.",
    false,
    0,
    phase,
  );
}

function makeTransactionId(): string {
  return `${Date.now().toString(36)}-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
}

function artifactPath(targetPath: string, kind: "stage" | "backup", id: string): string {
  // The transaction journal already records the target. Repeating a long
  // content-addressed filename here can cross the Windows/HGFS 260-character
  // boundary even when the final target itself is valid.
  return path.join(path.dirname(targetPath), `.tsim-${kind}-${id}`);
}

async function exists(candidatePath: string): Promise<boolean> {
  try {
    await fs.promises.access(candidatePath);
    return true;
  } catch {
    return false;
  }
}

function existsSync(candidatePath: string): boolean {
  try {
    fs.accessSync(candidatePath);
    return true;
  } catch {
    return false;
  }
}

async function detectCreateOnlyStorage(rootPathInput: string): Promise<boolean> {
  const rootPath = path.resolve(rootPathInput);
  if (createOnlyStorageRoots.has(rootPath)) return true;
  const journalDir = transactionDirectory(rootPath);
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(journalDir, { withFileTypes: true });
  } catch {
    return false;
  }
  const candidates = entries
    .filter((entry) => {
      if (!entry.isFile() || !entry.name.includes(".tmp-")) return false;
      const candidateKey = path.resolve(journalDir, entry.name).toLowerCase();
      return !activeJournalTemporaryPaths.has(candidateKey);
    })
    .slice(0, 16);
  for (const entry of candidates) {
    const candidatePath = path.join(journalDir, entry.name);
    let writableHandle: Awaited<ReturnType<typeof fs.promises.open>> | null = null;
    try {
      writableHandle = await fs.promises.open(candidatePath, "r+");
      await writableHandle.close();
      return false;
    } catch (error) {
      if (writableHandle !== null) {
        try { await writableHandle.close(); } catch { /* ignore */ }
      }
      const code = errorCode(error);
      if (code !== "EPERM" && code !== "EACCES") continue;
      let readableHandle: Awaited<ReturnType<typeof fs.promises.open>> | null = null;
      try {
        readableHandle = await fs.promises.open(candidatePath, "r");
        await readableHandle.close();
        createOnlyStorageRoots.add(rootPath);
        recordProductionDiagnostic("atomic-file:create-only-storage", {
          root: path.basename(rootPath) || path.parse(rootPath).root,
          causeCode: code,
        }, {
          category: "file",
          severity: "warn",
        });
        return true;
      } catch {
        if (readableHandle !== null) {
          try { await readableHandle.close(); } catch { /* ignore */ }
        }
      }
    }
  }
  return false;
}

async function safeUnlink(candidatePath: string): Promise<boolean> {
  if (!candidatePath) return true;
  try {
    await withTransientRetry("cleanup", () => fs.promises.unlink(candidatePath));
    return true;
  } catch (error) {
    return errorCode(error) === "ENOENT";
  }
}

function safeUnlinkSync(candidatePath: string): boolean {
  if (!candidatePath) return true;
  try {
    withTransientRetrySync("cleanup", () => fs.unlinkSync(candidatePath));
    return true;
  } catch (error) {
    return errorCode(error) === "ENOENT";
  }
}

function safeUnlinkSyncOnce(candidatePath: string): boolean {
  if (!candidatePath) return true;
  try {
    fs.unlinkSync(candidatePath);
    return true;
  } catch (error) {
    return errorCode(error) === "ENOENT";
  }
}

function syncFileSync(candidatePath: string): void {
  try {
    const handle = fs.openSync(candidatePath, "r+");
    try {
      fs.fsyncSync(handle);
    } finally {
      fs.closeSync(handle);
    }
  } catch (error) {
    const code = errorCode(error);
    if (code !== "EINVAL" && code !== "ENOTSUP" && code !== "EPERM" && code !== "EACCES") throw error;
  }
}

function syncDirectorySyncBestEffort(directoryPath: string): void {
  try {
    const handle = fs.openSync(directoryPath, "r");
    try {
      fs.fsyncSync(handle);
    } finally {
      fs.closeSync(handle);
    }
  } catch (error) {
    const code = errorCode(error);
    if (code !== "EINVAL" && code !== "ENOTSUP" && code !== "EISDIR" && code !== "EPERM" && code !== "EACCES") {
      throw error;
    }
  }
}

function syncRecoveredTarget(targetPath: string): void {
  syncFileSync(targetPath);
  syncDirectorySyncBestEffort(path.dirname(targetPath));
}

async function syncFile(candidatePath: string, tracker?: RetryTracker): Promise<void> {
  const syncOnce = async () => {
    let handle: fs.promises.FileHandle | null = null;
    try {
      handle = await fs.promises.open(candidatePath, "r+");
      await handle.sync();
    } finally {
      if (handle) await handle.close();
    }
  };
  try {
    await withArtifactVisibilityRetry("file-sync-visible", syncOnce, tracker);
  } catch (error) {
    const code = errorCode(error);
    if (code === "EINVAL" || code === "ENOTSUP" || code === "EPERM" || code === "EACCES") return;
    await withTransientRetry("file-sync", syncOnce, tracker);
  }
}

async function syncDirectoryBestEffort(directoryPath: string, tracker?: RetryTracker): Promise<void> {
  const syncOnce = async () => {
    let handle: fs.promises.FileHandle | null = null;
    try {
      handle = await fs.promises.open(directoryPath, "r");
      await handle.sync();
    } finally {
      if (handle) await handle.close();
    }
  };
  try {
    await syncOnce();
  } catch (error) {
    const code = errorCode(error);
    if (code === "EINVAL" || code === "ENOTSUP" || code === "EISDIR" || code === "EPERM" || code === "EACCES") return;
    if (!isTransientFileError(error)) throw error;
    await withTransientRetry("directory-sync", syncOnce, tracker);
  }
}

async function writeJournal(
  journalPath: string,
  record: AtomicTransactionRecord,
  tracker: RetryTracker,
): Promise<void> {
  await withTransientRetry("journal-mkdir", () => fs.promises.mkdir(path.dirname(journalPath), { recursive: true }), tracker);
  const temporaryPath = `${journalPath}.tmp-${record.id}`;
  const temporaryKey = path.resolve(temporaryPath).toLowerCase();
  activeJournalTemporaryPaths.add(temporaryKey);
  try {
    try {
      await withTransientRetry(
        "journal-write",
        () => fs.promises.writeFile(temporaryPath, `${JSON.stringify(record)}\n`, { encoding: "utf8", flag: "wx" }),
        tracker,
        async () => { await safeUnlink(temporaryPath); },
      );
      await syncFile(temporaryPath, tracker);
      await withTransientRetry(
        "journal-commit",
        () => withArtifactVisibilityRetry(
          "journal-commit-visible",
          () => fs.promises.rename(temporaryPath, journalPath),
          tracker,
        ),
        tracker,
      );
      await syncDirectoryBestEffort(path.dirname(journalPath), tracker);
    } catch (error) {
      await safeUnlink(temporaryPath);
      throw error;
    }
  } finally {
    activeJournalTemporaryPaths.delete(temporaryKey);
  }
}

function shouldHashContent(input: AtomicFileWriteInput, targetPath: string): boolean {
  const integrity = input.integrity || "auto";
  if (integrity === "sha256") return true;
  if (integrity === "size") return false;
  return /\.json(?:\.br)?$/i.test(targetPath);
}

function hashBuffer(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

async function hashFile(candidatePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = fs.createReadStream(candidatePath);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function hashFileSync(candidatePath: string): string {
  const hash = createHash("sha256");
  const handle = fs.openSync(candidatePath, "r");
  const buffer = Buffer.allocUnsafe(64 * 1024);
  try {
    for (;;) {
      const bytesRead = fs.readSync(handle, buffer, 0, buffer.length, null);
      if (bytesRead <= 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(handle);
  }
  return hash.digest("hex");
}

async function determineExpectedHash(input: AtomicFileWriteInput, targetPath: string): Promise<string> {
  if (!shouldHashContent(input, targetPath)) return "";
  if (Buffer.isBuffer(input.buffer)) return hashBuffer(input.buffer);
  return hashFile(String(input.sourcePath || ""));
}

async function contentMatches(input: AtomicFileWriteInput, targetPath: string, expectedSize: number): Promise<boolean> {
  let targetStat: fs.Stats;
  try {
    targetStat = await fs.promises.stat(targetPath);
  } catch {
    return false;
  }
  if (!targetStat.isFile() || targetStat.size !== expectedSize) return false;
  const target = await fs.promises.readFile(targetPath);
  const incoming = Buffer.isBuffer(input.buffer)
    ? input.buffer
    : await fs.promises.readFile(String(input.sourcePath || ""));
  return target.equals(incoming);
}

async function determineExpectedSize(input: AtomicFileWriteInput): Promise<number> {
  if (Number.isFinite(input.expectedSize) && Number(input.expectedSize) >= 0) {
    return Math.floor(Number(input.expectedSize));
  }
  if (Buffer.isBuffer(input.buffer)) return input.buffer.length;
  if (input.sourcePath) return (await fs.promises.stat(input.sourcePath)).size;
  throw new AtomicFileWriteError(400, "MISSING_CONTENT", "", "Atomic file write needs a buffer or source path.");
}

async function writeStagingFile(
  input: AtomicFileWriteInput,
  stagingPath: string,
  expectedSize: number,
  expectedHash: string,
  tracker: RetryTracker,
  skipFileSync = false,
): Promise<void> {
  await withTransientRetry("stage-write", async () => {
    if (Buffer.isBuffer(input.buffer)) {
      await fs.promises.writeFile(stagingPath, input.buffer, { flag: "wx" });
    } else if (input.sourcePath) {
      await fs.promises.copyFile(input.sourcePath, stagingPath, fs.constants.COPYFILE_EXCL);
    } else {
      throw new AtomicFileWriteError(400, "MISSING_CONTENT");
    }
    if (!skipFileSync) await syncFile(stagingPath, tracker);
  }, tracker, async () => { await safeUnlink(stagingPath); });

  const stagingStat = await withArtifactVisibilityRetry("stage-stat", () => fs.promises.stat(stagingPath), tracker);
  if (!stagingStat.isFile() || stagingStat.size !== expectedSize) {
    throw new AtomicFileWriteError(500, "STAGED_SIZE_MISMATCH");
  }
  if (expectedHash && await withArtifactVisibilityRetry("stage-hash", () => hashFile(stagingPath), tracker) !== expectedHash) {
    throw new AtomicFileWriteError(500, "STAGED_HASH_MISMATCH");
  }
}

async function writeNewFileOnCreateOnlyStorage(
  input: AtomicFileWriteInput,
  rootPath: string,
  targetPath: string,
  expectedSize: number,
  expectedHash: string,
  tracker: RetryTracker,
): Promise<AtomicFileWriteResult> {
  const id = makeTransactionId();
  const stagingPath = artifactPath(targetPath, "stage", id);
  try {
    await writeStagingFile(input, stagingPath, expectedSize, expectedHash, tracker, true);
    if (await exists(targetPath)) {
      throw new AtomicFileWriteError(409, "TARGET_CREATED_DURING_WRITE");
    }
    await withArtifactVisibilityRetry("commit-create-only", () => fs.promises.rename(stagingPath, targetPath), tracker);
    const committedStat = await withArtifactVisibilityRetry("commit-stat", () => fs.promises.stat(targetPath), tracker);
    if (!committedStat.isFile() || committedStat.size !== expectedSize) {
      throw new AtomicFileWriteError(500, "COMMITTED_SIZE_MISMATCH");
    }
    if (expectedHash && await withArtifactVisibilityRetry("commit-hash", () => hashFile(targetPath), tracker) !== expectedHash) {
      throw new AtomicFileWriteError(500, "COMMITTED_HASH_MISMATCH");
    }
    if (input.consumeSource && input.sourcePath) await safeUnlink(input.sourcePath);
    recordProductionDiagnostic("atomic-file:create-only-commit", {
      root: path.basename(rootPath) || path.parse(rootPath).root,
      fileSize: expectedSize,
    }, {
      category: "file",
      severity: "warn",
    });
    return {
      targetPath,
      fileSize: expectedSize,
      targetExisted: false,
      unchanged: false,
      strategy: "atomic-new",
      retryAttempts: tracker.count,
    };
  } catch (error) {
    await safeUnlink(stagingPath);
    throw error;
  }
}

function isReplaceBlocked(error: unknown): boolean {
  const code = errorCode(error);
  return code === "EPERM" || code === "EACCES" || code === "EEXIST" || code === "ENOTEMPTY";
}

async function replaceStagedFile(
  targetPath: string,
  stagingPath: string,
  backupPath: string,
  targetExisted: boolean,
  tracker: RetryTracker,
): Promise<"atomic-new" | "atomic-rename" | "atomic-backup-swap"> {
  if (!targetExisted) {
    await withTransientRetry(
      "commit-new",
      () => withArtifactVisibilityRetry(
        "commit-new-visible",
        () => fs.promises.rename(stagingPath, targetPath),
        tracker,
      ),
      tracker,
    );
    return "atomic-new";
  }

  try {
    await withTransientRetry(
      "commit-replace",
      () => withArtifactVisibilityRetry(
        "commit-replace-visible",
        () => fs.promises.rename(stagingPath, targetPath),
        tracker,
      ),
      tracker,
    );
    return "atomic-rename";
  } catch (error) {
    if (!isReplaceBlocked(error)) throw error;
  }

  try {
    await fs.promises.chmod(targetPath, 0o666);
  } catch {
    // The subsequent rename reports the authoritative failure.
  }

  try {
    await withTransientRetry(
      "commit-replace-writable",
      () => withArtifactVisibilityRetry(
        "commit-replace-writable-visible",
        () => fs.promises.rename(stagingPath, targetPath),
        tracker,
      ),
      tracker,
    );
    return "atomic-rename";
  } catch (error) {
    if (!isReplaceBlocked(error)) throw error;
  }

  await withTransientRetry("backup-old", () => fs.promises.rename(targetPath, backupPath), tracker);
  try {
    await withTransientRetry("commit-backup-swap", () => fs.promises.rename(stagingPath, targetPath), tracker);
    return "atomic-backup-swap";
  } catch (error) {
    try {
      if (!(await exists(targetPath)) && await exists(backupPath)) {
        await withTransientRetry("restore-backup", () => fs.promises.rename(backupPath, targetPath), tracker);
      }
    } catch {
      // Leave the journal and backup for startup recovery.
    }
    throw error;
  }
}

async function withTargetLock<T>(targetPath: string, operation: () => Promise<T>): Promise<T> {
  const key = path.resolve(targetPath).toLowerCase();
  const previous = targetLocks.get(key) || Promise.resolve();
  const run = previous.catch(() => undefined).then(operation);
  const tail = run.then(() => undefined, () => undefined);
  targetLocks.set(key, tail);
  try {
    return await run;
  } finally {
    if (targetLocks.get(key) === tail) targetLocks.delete(key);
  }
}

async function writeFileLocked(input: AtomicFileWriteInput): Promise<AtomicFileWriteResult> {
  if (!String(input.transactionRoot || "").trim() || !String(input.targetPath || "").trim()) {
    throw new AtomicFileWriteError(400, "INVALID_ATOMIC_WRITE_PATH");
  }
  const rootPath = path.resolve(input.transactionRoot || "");
  const targetPath = path.resolve(input.targetPath || "");
  if (!rootPath || !targetPath || !isWithinRoot(rootPath, targetPath) || targetPath === rootPath) {
    throw new AtomicFileWriteError(400, "INVALID_ATOMIC_WRITE_PATH");
  }
  if (!Buffer.isBuffer(input.buffer) && !input.sourcePath) {
    throw new AtomicFileWriteError(400, "MISSING_CONTENT");
  }

  ensureAtomicFileRecovery(rootPath);
  const expectedSize = await determineExpectedSize(input);
  const retryTracker: RetryTracker = { count: 0 };
  const priority: AtomicFileWritePriority = input.priority || "normal";
  await withTransientRetry(
    "target-mkdir",
    () => fs.promises.mkdir(path.dirname(targetPath), { recursive: true }),
    retryTracker,
  );
  let targetExisted = await exists(targetPath);
  let previousFileSize = 0;
  if (targetExisted) {
    const targetStat = await withTransientRetry("target-stat", () => fs.promises.stat(targetPath), retryTracker);
    if (!targetStat.isFile()) throw new AtomicFileWriteError(400, "TARGET_IS_NOT_FILE");
    previousFileSize = targetStat.size;
  }

  if (targetExisted && input.skipIfUnchanged && await contentMatches(input, targetPath, expectedSize)) {
    if (input.consumeSource && input.sourcePath) await safeUnlink(input.sourcePath);
    return {
      targetPath,
      fileSize: expectedSize,
      targetExisted: true,
      previousFileSize,
      unchanged: true,
      strategy: "unchanged-skip",
      retryAttempts: retryTracker.count,
    };
  }

  await enforceStorageReserve(rootPath, expectedSize, priority, retryTracker);
  const expectedHash = await determineExpectedHash(input, targetPath);
  if (!targetExisted && await detectCreateOnlyStorage(rootPath)) {
    return writeNewFileOnCreateOnlyStorage(
      input,
      rootPath,
      targetPath,
      expectedSize,
      expectedHash,
      retryTracker,
    );
  }

  const id = makeTransactionId();
  const stagingPath = artifactPath(targetPath, "stage", id);
  const backupPath = artifactPath(targetPath, "backup", id);
  const journalPath = path.join(transactionDirectory(rootPath), `${id}.json`);
  let journalCreated = false;
  let strategy: AtomicFileWriteResult["strategy"] = targetExisted ? "atomic-rename" : "atomic-new";

  try {
    const record: AtomicTransactionRecord = {
      version: TRANSACTION_VERSION,
      id,
      targetPath,
      stagingPath,
      backupPath,
      expectedSize,
      expectedHash: expectedHash || undefined,
      targetExisted,
      createdAt: Date.now(),
    };
    await writeJournal(journalPath, record, retryTracker);
    journalCreated = true;
    await writeStagingFile(input, stagingPath, expectedSize, expectedHash, retryTracker);
    if (input.requireAppendableReplacement) {
      // Some shares accept the initial write but deny reopening the new file.
      const handle = await fs.promises.open(stagingPath, fs.constants.O_WRONLY | fs.constants.O_APPEND);
      await handle.close();
    }

    // Re-check after staging because another process may have created the target.
    targetExisted = await exists(targetPath);
    if (input.expectedTargetHash || Number.isFinite(input.expectedTargetSize)) {
      if (!targetExisted) {
        throw new AtomicFileWriteError(
          409,
          "TARGET_CHANGED_DURING_WRITE",
          "",
          "The target changed while the replacement was being prepared.",
        );
      }
      const currentStats = await fs.promises.stat(targetPath);
      const expectedTargetSize = Number(input.expectedTargetSize);
      if (
        (Number.isFinite(expectedTargetSize) && currentStats.size !== expectedTargetSize)
        || (
          input.expectedTargetHash
          && await hashFile(targetPath) !== String(input.expectedTargetHash).trim().toLowerCase()
        )
      ) {
        throw new AtomicFileWriteError(
          409,
          "TARGET_CHANGED_DURING_WRITE",
          "",
          "The target changed while the replacement was being prepared.",
        );
      }
    }
    strategy = await replaceStagedFile(targetPath, stagingPath, backupPath, targetExisted, retryTracker);
    const committedStat = await withArtifactVisibilityRetry(
      "commit-stat",
      () => fs.promises.stat(targetPath),
      retryTracker,
    );
    if (!committedStat.isFile() || committedStat.size !== expectedSize) {
      throw new AtomicFileWriteError(500, "COMMITTED_SIZE_MISMATCH");
    }
    try {
      await syncDirectoryBestEffort(path.dirname(targetPath), retryTracker);
    } catch {
      // The target is already complete and atomically visible.
    }

    const backupCleaned = await safeUnlink(backupPath);
    if (backupCleaned) await safeUnlink(journalPath);
    if (input.consumeSource && input.sourcePath) await safeUnlink(input.sourcePath);
    return {
      targetPath,
      fileSize: expectedSize,
      targetExisted,
      previousFileSize,
      unchanged: false,
      strategy,
      retryAttempts: retryTracker.count,
    };
  } catch (error) {
    const targetPresent = await exists(targetPath);
    const backupPresent = await exists(backupPath);
    if (!targetPresent && backupPresent) {
      try {
        await withTransientRetry("failure-restore", () => fs.promises.rename(backupPath, targetPath), retryTracker);
      } catch {
        throw wrapAtomicError(error);
      }
    }
    if (await exists(targetPath)) {
      await safeUnlink(stagingPath);
      await safeUnlink(backupPath);
      if (journalCreated) await safeUnlink(journalPath);
    } else if (!targetExisted && !backupPresent) {
      await safeUnlink(stagingPath);
      if (journalCreated) await safeUnlink(journalPath);
    } else if (!journalCreated) {
      await safeUnlink(stagingPath);
    }
    throw wrapAtomicError(error);
  }
}

export function writeFileAtomically(input: AtomicFileWriteInput): Promise<AtomicFileWriteResult> {
  const startedAt = Date.now();
  const operationId = `atomic-${startedAt.toString(36)}-${(++diagnosticWriteSequence).toString(36)}`;
  const diagnosticsEnabled = input.recordDiagnostics !== false;
  const rootPath = path.resolve(String(input.transactionRoot || "."));
  const targetPath = path.resolve(String(input.targetPath || "."));
  const target = isWithinRoot(rootPath, targetPath)
    ? path.relative(rootPath, targetPath).replace(/\\/g, "/")
    : path.basename(targetPath);
  if (diagnosticsEnabled) {
    recordProductionDiagnostic("atomic-file:write-start", {
      operationId,
      target,
      source: input.sourcePath ? "file" : "buffer",
      expectedSize: input.expectedSize,
      priority: input.priority || "normal",
    }, {
      category: "file",
      correlationId: `file:${operationId}`,
    });
  }
  return withTargetLock(input.targetPath, () => withAtomicWriteSlot(
    input.priority || "normal",
    () => writeFileLocked(input),
  )).then((result) => {
    if (diagnosticsEnabled) {
      recordProductionDiagnostic("atomic-file:write-complete", {
        operationId,
        target,
        durationMs: Math.max(0, Date.now() - startedAt),
        fileSize: result.fileSize,
        strategy: result.strategy,
        targetExisted: result.targetExisted,
        unchanged: result.unchanged,
        retryAttempts: result.retryAttempts,
      }, {
        category: "file",
        correlationId: `file:${operationId}`,
        severity: result.strategy === "atomic-backup-swap" ? "warn" : "info",
      });
    }
    return result;
  }, (error) => {
    const wrapped = wrapAtomicError(error);
    if (diagnosticsEnabled) {
      recordProductionDiagnostic("atomic-file:write-failed", {
        operationId,
        target,
        durationMs: Math.max(0, Date.now() - startedAt),
        code: wrapped.code,
        causeCode: wrapped.causeCode,
        phase: wrapped.phase,
        status: wrapped.status,
        retryable: wrapped.retryable,
      }, {
        category: "file",
        correlationId: `file:${operationId}`,
        severity: "error",
      });
    }
    throw wrapped;
  });
}

function readRecoveryRecord(rootPath: string, journalPath: string): AtomicTransactionRecord | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(journalPath, "utf8"));
    if (!parsed || (parsed.version !== TRANSACTION_VERSION && parsed.version !== LEGACY_TRANSACTION_VERSION)) return null;
    const expectedHash = String(parsed.expectedHash || "").trim().toLowerCase();
    if (parsed.version === TRANSACTION_VERSION && expectedHash && !/^[a-f0-9]{64}$/.test(expectedHash)) return null;
    const record: AtomicTransactionRecord = {
      version: Number(parsed.version),
      id: String(parsed.id || ""),
      targetPath: path.resolve(String(parsed.targetPath || "")),
      stagingPath: path.resolve(String(parsed.stagingPath || "")),
      backupPath: path.resolve(String(parsed.backupPath || "")),
      expectedSize: Math.max(0, Math.floor(Number(parsed.expectedSize) || 0)),
      expectedHash: expectedHash || undefined,
      targetExisted: parsed.targetExisted === true,
      createdAt: Math.max(0, Number(parsed.createdAt) || 0),
    };
    if (!record.id || !isWithinRoot(rootPath, record.targetPath)) return null;
    if (path.dirname(record.stagingPath) !== path.dirname(record.targetPath)) return null;
    if (path.dirname(record.backupPath) !== path.dirname(record.targetPath)) return null;
    if (!path.basename(record.stagingPath).includes(".tsim-stage-")) return null;
    if (!path.basename(record.backupPath).includes(".tsim-backup-")) return null;
    return record;
  } catch {
    return null;
  }
}

function recoveryFileMatches(candidatePath: string, record: AtomicTransactionRecord): boolean {
  try {
    const stat = fs.statSync(candidatePath);
    if (!stat.isFile() || stat.size !== record.expectedSize) return false;
    return !record.expectedHash || hashFileSync(candidatePath) === record.expectedHash;
  } catch {
    return false;
  }
}

export function recoverAtomicFileTransactionsSync(
  rootPathInput: string,
  options: AtomicFileRecoveryOptions = {},
): AtomicFileRecoveryResult {
  const result: AtomicFileRecoveryResult = {
    scanned: 0,
    restored: 0,
    committed: 0,
    cleaned: 0,
    unresolved: 0,
  };
  const rootPath = path.resolve(rootPathInput || "");
  const journalDir = transactionDirectory(rootPath);
  if (!rootPathInput || !existsSync(journalDir)) return result;

  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(journalDir, { withFileTypes: true });
  } catch {
    result.unresolved += 1;
    return result;
  }

  let temporaryCleanupBudget = 32;
  const maximumJournalRecords = Number.isFinite(options.maxJournalRecords)
    ? Math.max(0, Math.floor(Number(options.maxJournalRecords)))
    : Number.POSITIVE_INFINITY;
  let journalRecordsProcessed = 0;
  for (const entry of entries) {
    const journalPath = path.join(journalDir, entry.name);
    if (!entry.isFile()) continue;
    if (entry.name.includes(".tmp-")) {
      // These files were never committed as transaction journals. Cleanup must
      // not delay HTTP startup when a network share contains many read-only
      // remnants, so only a small batch gets one non-blocking delete attempt.
      if (temporaryCleanupBudget > 0) {
        temporaryCleanupBudget -= 1;
        if (safeUnlinkSyncOnce(journalPath)) result.cleaned += 1;
      }
      continue;
    }
    if (!entry.name.endsWith(".json")) continue;
    if (journalRecordsProcessed >= maximumJournalRecords) continue;
    journalRecordsProcessed += 1;
    result.scanned += 1;
    const record = readRecoveryRecord(rootPath, journalPath);
    if (!record) {
      // Retain an unreadable committed journal and its artifacts for manual or
      // future recovery. Deleting it can make a recoverable backup anonymous.
      result.unresolved += 1;
      continue;
    }

    try {
      if (existsSync(record.targetPath)) {
        if (existsSync(record.backupPath) && !recoveryFileMatches(record.targetPath, record)) {
          safeUnlinkSync(record.targetPath);
          withTransientRetrySync("recover-invalid-commit", () => fs.renameSync(record.backupPath, record.targetPath));
          syncRecoveredTarget(record.targetPath);
          safeUnlinkSync(record.stagingPath);
          safeUnlinkSync(journalPath);
          result.restored += 1;
          continue;
        }
        safeUnlinkSync(record.stagingPath);
        safeUnlinkSync(record.backupPath);
        safeUnlinkSync(journalPath);
        result.cleaned += 1;
        continue;
      }
      if (existsSync(record.backupPath)) {
        fs.mkdirSync(path.dirname(record.targetPath), { recursive: true });
        withTransientRetrySync("recover-backup", () => fs.renameSync(record.backupPath, record.targetPath));
        syncRecoveredTarget(record.targetPath);
        safeUnlinkSync(record.stagingPath);
        safeUnlinkSync(journalPath);
        result.restored += 1;
        continue;
      }
      if (!record.targetExisted && existsSync(record.stagingPath)) {
        if (recoveryFileMatches(record.stagingPath, record)) {
          fs.mkdirSync(path.dirname(record.targetPath), { recursive: true });
          withTransientRetrySync("recover-new", () => fs.renameSync(record.stagingPath, record.targetPath));
          syncRecoveredTarget(record.targetPath);
          safeUnlinkSync(journalPath);
          result.committed += 1;
          continue;
        }
      }
      if (!record.targetExisted) {
        safeUnlinkSync(record.stagingPath);
        safeUnlinkSync(journalPath);
        result.cleaned += 1;
      } else {
        result.unresolved += 1;
      }
    } catch {
      result.unresolved += 1;
    }
  }

  try {
    syncDirectorySyncBestEffort(journalDir);
    if (fs.readdirSync(journalDir).length === 0) {
      fs.rmdirSync(journalDir);
      syncDirectorySyncBestEffort(path.dirname(journalDir));
    }
  } catch {
    // A non-empty journal is retained for the next restart.
  }
  return result;
}

export function ensureAtomicFileRecovery(rootPathInput: string): AtomicFileRecoveryResult {
  const rootPath = path.resolve(rootPathInput || "");
  if (!rootPathInput || recoveredRoots.has(rootPath)) {
    return { scanned: 0, restored: 0, committed: 0, cleaned: 0, unresolved: 0 };
  }
  const maximumJournalRecords = Math.max(
    1,
    Math.min(
      1024,
      readNonNegativeEnv("TSIM_ATOMIC_RECOVERY_MAX_JOURNALS", DEFAULT_STARTUP_RECOVERY_MAX_JOURNALS),
    ),
  );
  const result = recoverAtomicFileTransactionsSync(rootPath, {
    maxJournalRecords: maximumJournalRecords,
  });
  recoveredRoots.add(rootPath);
  if (result.scanned || result.unresolved) {
    recordProductionDiagnostic("atomic-file:recovery", { ...result }, {
      category: "file",
      severity: result.unresolved ? "error" : "warn",
    });
  }
  return result;
}
