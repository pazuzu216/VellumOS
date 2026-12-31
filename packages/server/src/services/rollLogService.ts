import * as fs from "fs";
import * as path from "path";
import { createHash, randomUUID } from "crypto";
import {
  brotliCompress,
  brotliDecompressSync,
  constants as zlibConstants,
} from "zlib";
import { promisify } from "util";
import { writeFileAtomically } from "./atomicFileWrite";

const brotliCompressAsync = promisify(brotliCompress);

const ROLL_CHECKPOINT_SCHEMA = "tsim-roll-log-checkpoint-v1";
const ROLL_CHECKPOINT_SUMMARY_SCHEMA = "tsim-roll-log-checkpoint-summary-v1";
const ROLL_CHECKPOINT_DIRECTORY = ".roll-checkpoints";
const ROLL_CHECKPOINT_SUMMARY_FILENAME = "summary.json.br";

export interface RollLogEntry {
  messageId?: string;
  timestamp: number;
  username: string;
  displayName: string;
  system: string;
  expression: string;
  result: string;
  payload: string; // Full formatted payload sent to client
}

type RollLogWriteKind = "master" | "user";

interface PendingRollLogWrite {
  filePath: string;
  line: string;
  bytes: number;
  kind: RollLogWriteKind;
  retries: number;
}

export interface RollLogDiagnostics {
  mode: "async-batched";
  flushDelayMs: number;
  batchWriteLimit: number;
  queueWriteLimit: number;
  queueByteLimit: number;
  queuedWrites: number;
  queuedBytes: number;
  inFlightWrites: number;
  inFlightBytes: number;
  outstandingWrites: number;
  outstandingBytes: number;
  maxQueuedWrites: number;
  maxQueuedBytes: number;
  maxOutstandingWrites: number;
  maxOutstandingBytes: number;
  enqueuedEntries: number;
  masterEntriesPersisted: number;
  openRollSegments: number;
  userEntriesPersisted: number;
  droppedEntries: number;
  droppedWrites: number;
  retriedWrites: number;
  failedWriteAttempts: number;
  flushes: number;
  timerScheduled: boolean;
  flushInFlight: boolean;
  currentFlushDurationMs: number;
  lastFlushDurationMs: number;
  maxFlushDurationMs: number;
  lastWriteDurationMs: number;
  maxWriteDurationMs: number;
  lastSuccessAt: number;
  lastErrorAt: number;
  lastError: string;
  compactionThresholdBytes: number;
  masterRetainedEntriesPerUser: number;
  masterRetainedEntriesMaximum: number;
  userRetainedEntries: number;
  maxCheckpointsPerLog: number;
  compactionInFlight: boolean;
  compactions: number;
  filesCompacted: number;
  entriesArchived: number;
  compactionBytesBefore: number;
  compactionBytesAfter: number;
  checkpointBytes: number;
  lastCompactionAt: number;
  lastCompactionDurationMs: number;
  lastCompactionError: string;
}

export interface RollLogServiceOptions {
  segmentsOnDeniedAppend?: boolean;
  compactionThresholdBytes?: number;
  masterRetainedEntriesPerUser?: number;
  masterRetainedEntriesMaximum?: number;
  userRetainedEntries?: number;
  maxFilesPerCompaction?: number;
  maxCheckpointsPerLog?: number;
}

export interface RollLogCompactionResult {
  startedAt: number;
  completedAt: number;
  durationMs: number;
  filesScanned: number;
  filesCompacted: number;
  entriesArchived: number;
  bytesBefore: number;
  bytesAfter: number;
  checkpointBytes: number;
  errors: Array<{ file: string; message: string }>;
}

interface RollLogCheckpoint {
  schema: typeof ROLL_CHECKPOINT_SCHEMA;
  version: 1;
  createdAt: number;
  sourceFile: string;
  sourceBytes: number;
  entries: number;
  firstTimestamp: number;
  lastTimestamp: number;
  contentSha256: string;
  lines: string[];
}

interface RollLogFileCompactionResult {
  compacted: boolean;
  entriesArchived: number;
  bytesBefore: number;
  bytesAfter: number;
  checkpointBytes: number;
}

interface RollLogCheckpointSummary {
  schema: typeof ROLL_CHECKPOINT_SUMMARY_SCHEMA;
  version: 1;
  updatedAt: number;
  checkpointsAbsorbed: number;
  entries: number;
  sourceBytes: number;
  firstTimestamp: number;
  lastTimestamp: number;
  hashChain: string;
  recentHashes: string[];
  byUser: Record<string, number>;
  bySystem: Record<string, number>;
}

function clampInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.floor(parsed)));
}

function envInteger(name: string, fallback: number, minimum: number, maximum: number): number {
  return clampInteger(process.env[name], fallback, minimum, maximum);
}

function checkpointDirectoryForLog(filePath: string): string {
  return path.join(path.dirname(filePath), ROLL_CHECKPOINT_DIRECTORY);
}

const segmentName = /^segment-\d{13}-[a-f0-9-]{36}\.jsonl$/;
const segmentLimit = 8 * 1024 * 1024;

function parseRollLogLine(line: string): RollLogEntry | null {
  try {
    const parsed = JSON.parse(line);
    return parsed && typeof parsed === "object" ? parsed as RollLogEntry : null;
  } catch {
    return null;
  }
}

export class RollLogService {
  private static readonly FLUSH_DELAY_MS = 100;
  private static readonly RETRY_DELAY_MS = 500;
  private static readonly BATCH_WRITE_LIMIT = 1000;
  private static readonly MAX_PENDING_WRITES = 10000;
  private static readonly MAX_PENDING_BYTES = 16 * 1024 * 1024;
  private static readonly MAX_RETRIES = 3;
  private static readonly DEFAULT_COMPACTION_THRESHOLD_BYTES = 8 * 1024 * 1024;
  private static readonly DEFAULT_MASTER_RETAINED_PER_USER = 500;
  private static readonly DEFAULT_MASTER_RETAINED_MAXIMUM = 20000;
  private static readonly DEFAULT_USER_RETAINED = 2000;
  private static readonly DEFAULT_MAX_FILES_PER_COMPACTION = 128;
  private static readonly DEFAULT_MAX_CHECKPOINTS_PER_LOG = 24;

  private readonly usersRoot: string;
  private readonly masterLogFile: string;
  private readonly compactionThresholdBytes: number;
  private readonly masterRetainedEntriesPerUser: number;
  private readonly masterRetainedEntriesMaximum: number;
  private readonly userRetainedEntries: number;
  private readonly maxFilesPerCompaction: number;
  private readonly maxCheckpointsPerLog: number;
  private readonly pendingWrites: PendingRollLogWrite[] = [];
  private readonly ensuredDirectories = new Set<string>();
  private readonly segmentsOnDeniedAppend: boolean;
  private readonly segments = new Map<string, fs.promises.FileHandle>();
  private readonly segmentBytes = new Map<string, number>();
  private readonly loadedSessionStores = new WeakSet<object>();
  private fileMutationTail: Promise<void> = Promise.resolve();
  private compactionPromise: Promise<RollLogCompactionResult> | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushPromise: Promise<void> | null = null;
  private pendingBytes = 0;
  private inFlightWrites = 0;
  private inFlightBytes = 0;
  private outstandingWrites = 0;
  private outstandingBytes = 0;
  private maxQueuedWrites = 0;
  private maxQueuedBytes = 0;
  private maxOutstandingWrites = 0;
  private maxOutstandingBytes = 0;
  private enqueuedEntries = 0;
  private masterEntriesPersisted = 0;
  private userEntriesPersisted = 0;
  private droppedEntries = 0;
  private droppedWrites = 0;
  private retriedWrites = 0;
  private failedWriteAttempts = 0;
  private flushes = 0;
  private flushStartedAt = 0;
  private lastFlushDurationMs = 0;
  private maxFlushDurationMs = 0;
  private lastWriteDurationMs = 0;
  private maxWriteDurationMs = 0;
  private lastSuccessAt = 0;
  private lastErrorAt = 0;
  private lastError = "";
  private lastWarningAt = 0;
  private compactions = 0;
  private filesCompacted = 0;
  private entriesArchived = 0;
  private compactionBytesBefore = 0;
  private compactionBytesAfter = 0;
  private checkpointBytes = 0;
  private lastCompactionAt = 0;
  private lastCompactionDurationMs = 0;
  private lastCompactionError = "";

  constructor(usersRoot: string, options: RollLogServiceOptions = {}) {
    this.usersRoot = usersRoot;
    this.segmentsOnDeniedAppend = options.segmentsOnDeniedAppend === true;
    // Master log in SL's logs folder
    const slDir = path.join(usersRoot, "SL");
    const slLogs = path.join(slDir, "logs");
    this.masterLogFile = path.join(slLogs, "rolls.log");
    this.compactionThresholdBytes = clampInteger(
      options.compactionThresholdBytes,
      envInteger(
        "TSIM_ROLL_LOG_COMPACTION_BYTES",
        RollLogService.DEFAULT_COMPACTION_THRESHOLD_BYTES,
        64 * 1024,
        1024 * 1024 * 1024,
      ),
      1,
      1024 * 1024 * 1024,
    );
    this.masterRetainedEntriesPerUser = clampInteger(
      options.masterRetainedEntriesPerUser,
      RollLogService.DEFAULT_MASTER_RETAINED_PER_USER,
      1,
      10000,
    );
    this.masterRetainedEntriesMaximum = clampInteger(
      options.masterRetainedEntriesMaximum,
      RollLogService.DEFAULT_MASTER_RETAINED_MAXIMUM,
      this.masterRetainedEntriesPerUser,
      100000,
    );
    this.userRetainedEntries = clampInteger(
      options.userRetainedEntries,
      RollLogService.DEFAULT_USER_RETAINED,
      1,
      100000,
    );
    this.maxFilesPerCompaction = clampInteger(
      options.maxFilesPerCompaction,
      RollLogService.DEFAULT_MAX_FILES_PER_COMPACTION,
      1,
      10000,
    );
    this.maxCheckpointsPerLog = clampInteger(
      options.maxCheckpointsPerLog,
      envInteger(
        "TSIM_ROLL_LOG_MAX_CHECKPOINTS",
        RollLogService.DEFAULT_MAX_CHECKPOINTS_PER_LOG,
        2,
        256,
      ),
      2,
      256,
    );
  }

  /**
   * Log a roll to both master and per-user log files
   * Master: {usersRoot}/SL/logs/rolls.log (for startup loading)
   * Per-user: {usersRoot}/{username}/logs/rolls.log (for archival)
   */
  logRoll(entry: RollLogEntry): void {
    try {
      const logLine = JSON.stringify({
        messageId: String(entry.messageId || "").trim() || undefined,
        timestamp: entry.timestamp,
        iso: new Date(entry.timestamp).toISOString(),
        username: entry.username,
        displayName: entry.displayName,
        system: entry.system,
        expression: entry.expression,
        result: entry.result,
        payload: entry.payload,
      }) + "\n";
      const safeName = entry.username.replace(/[^a-zA-Z0-9._-]/g, "_");
      const userLogFile = path.join(this.usersRoot, safeName, "logs", "rolls.log");
      const bytes = Buffer.byteLength(logLine, "utf8");
      // SL's own archive is the master log, including Windows case aliases.
      const separateArchive = path.relative(this.masterLogFile, userLogFile) !== "";
      const requiredWrites = separateArchive ? 2 : 1;
      const requiredBytes = bytes * requiredWrites;

      this.enqueuedEntries += 1;
      if (
        this.outstandingWrites + requiredWrites > RollLogService.MAX_PENDING_WRITES
        || this.outstandingBytes + requiredBytes > RollLogService.MAX_PENDING_BYTES
      ) {
        this.droppedEntries += 1;
        this.droppedWrites += requiredWrites;
        this.warnThrottled(
          `[roll-log] Async log queue is full; dropped roll history for ${entry.username}`
        );
        return;
      }

      this.enqueueWrite({
        filePath: this.masterLogFile,
        line: logLine,
        bytes,
        kind: "master",
        retries: 0,
      });
      if (separateArchive) {
        this.enqueueWrite({
          filePath: userLogFile,
          line: logLine,
          bytes,
          kind: "user",
          retries: 0,
        });
      }
      this.scheduleFlush();
    } catch (err) {
      console.error(`[roll-log] Failed to log roll for ${entry.username}:`, err);
    }
  }

  private enqueueWrite(write: PendingRollLogWrite): void {
    this.pendingWrites.push(write);
    this.pendingBytes += write.bytes;
    this.outstandingWrites += 1;
    this.outstandingBytes += write.bytes;
    this.updateQueueHighWatermarks();
  }

  private updateQueueHighWatermarks(): void {
    this.maxQueuedWrites = Math.max(this.maxQueuedWrites, this.pendingWrites.length);
    this.maxQueuedBytes = Math.max(this.maxQueuedBytes, this.pendingBytes);
    this.maxOutstandingWrites = Math.max(this.maxOutstandingWrites, this.outstandingWrites);
    this.maxOutstandingBytes = Math.max(this.maxOutstandingBytes, this.outstandingBytes);
  }

  private scheduleFlush(delayMs = RollLogService.FLUSH_DELAY_MS): void {
    if (this.flushTimer || this.flushPromise || this.pendingWrites.length === 0) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.startFlush();
    }, delayMs);
    try { (this.flushTimer as any).unref?.(); } catch {}
  }

  private startFlush(): Promise<void> {
    if (this.flushPromise) return this.flushPromise;
    if (this.pendingWrites.length === 0) return Promise.resolve();

    const promise = this.flushBatch();
    this.flushPromise = promise;
    void promise.finally(() => {
      this.flushPromise = null;
      if (this.pendingWrites.length > 0) {
        this.scheduleFlush(this.lastErrorAt > this.lastSuccessAt
          ? RollLogService.RETRY_DELAY_MS
          : RollLogService.FLUSH_DELAY_MS);
      }
    });
    return promise;
  }

  private async flushBatch(): Promise<void> {
    const batch = this.pendingWrites.splice(0, RollLogService.BATCH_WRITE_LIMIT);
    if (batch.length === 0) return;

    const batchBytes = batch.reduce((sum, write) => sum + write.bytes, 0);
    this.pendingBytes = Math.max(0, this.pendingBytes - batchBytes);
    this.inFlightWrites = batch.length;
    this.inFlightBytes = batchBytes;
    this.flushes += 1;
    const flushStartedAt = Date.now();
    this.flushStartedAt = flushStartedAt;

    const writesByPath = new Map<string, PendingRollLogWrite[]>();
    for (const write of batch) {
      const group = writesByPath.get(write.filePath);
      if (group) group.push(write);
      else writesByPath.set(write.filePath, [write]);
    }

    const results = await this.enqueueFileMutation(() => Promise.all(
      Array.from(writesByPath.entries()).map(
        ([filePath, writes]) => this.persistWriteGroup(filePath, writes)
      )
    ));
    const retryWrites: PendingRollLogWrite[] = [];

    for (const result of results) {
      if (result.error) {
        this.lastErrorAt = Date.now();
        this.lastError = result.error instanceof Error
          ? result.error.message
          : String(result.error);
        this.failedWriteAttempts += result.writes.length;
        for (const write of result.writes) {
          if (write.retries < RollLogService.MAX_RETRIES) {
            write.retries += 1;
            this.retriedWrites += 1;
            retryWrites.push(write);
          } else {
            this.droppedWrites += 1;
            this.completeOutstandingWrite(write);
          }
        }
        this.warnThrottled(`[roll-log] Async history write failed: ${this.lastError}`);
        continue;
      }

      this.lastSuccessAt = Date.now();
      for (const write of result.writes) {
        if (write.kind === "master") this.masterEntriesPersisted += 1;
        else this.userEntriesPersisted += 1;
        this.completeOutstandingWrite(write);
      }
    }

    if (retryWrites.length > 0) {
      this.pendingWrites.unshift(...retryWrites);
      this.pendingBytes += retryWrites.reduce((sum, write) => sum + write.bytes, 0);
      this.updateQueueHighWatermarks();
    }

    this.inFlightWrites = 0;
    this.inFlightBytes = 0;
    this.lastFlushDurationMs = Date.now() - flushStartedAt;
    this.maxFlushDurationMs = Math.max(this.maxFlushDurationMs, this.lastFlushDurationMs);
    this.flushStartedAt = 0;
  }

  private async persistWriteGroup(
    filePath: string,
    writes: PendingRollLogWrite[]
  ): Promise<{ writes: PendingRollLogWrite[]; error?: unknown }> {
    const startedAt = Date.now();
    try {
      const directory = path.dirname(filePath);
      if (!this.ensuredDirectories.has(directory)) {
        await fs.promises.mkdir(directory, { recursive: true });
        this.ensuredDirectories.add(directory);
      }
      const text = writes.map((write) => write.line).join("");
      const segment = this.segments.get(filePath);
      if (segment) {
        await this.appendSegment(filePath, segment, text);
      } else {
        try {
          await fs.promises.appendFile(filePath, text, "utf8");
        } catch (error) {
          const { code, syscall } = error as NodeJS.ErrnoException;
          // Only a failed open guarantees none of the batch was already written.
          if (!this.segmentsOnDeniedAppend || syscall !== "open"
              || (code !== "EPERM" && code !== "EACCES")) throw error;
          if (!(await fs.promises.lstat(filePath)).isFile()) throw error;
          const original = await fs.promises.open(filePath, "r");
          await original.close();
          const dir = checkpointDirectoryForLog(filePath);
          await fs.promises.mkdir(dir, { recursive: true });
          if (!(await fs.promises.lstat(dir)).isDirectory()) throw error;
          const name = "segment-" + Date.now() + "-" + randomUUID() + ".jsonl";
          const handle = await fs.promises.open(path.join(dir, name), "ax", 0o600);
          this.segments.set(filePath, handle);
          await this.appendSegment(filePath, handle, text);
          this.warnThrottled("[roll-log] Append denied; continuing in a new session segment");
        }
      }
      return { writes };
    } catch (error) {
      this.ensuredDirectories.delete(path.dirname(filePath));
      return { writes, error };
    } finally {
      this.lastWriteDurationMs = Date.now() - startedAt;
      this.maxWriteDurationMs = Math.max(this.maxWriteDurationMs, this.lastWriteDurationMs);
    }
  }

  private async appendSegment(file: string, handle: fs.promises.FileHandle, text: string): Promise<void> {
    try {
      await handle.appendFile(text);
      await handle.sync();
      const size = (this.segmentBytes.get(file) || 0) + Buffer.byteLength(text);
      if (size >= segmentLimit) {
        this.segments.delete(file);
        this.segmentBytes.delete(file);
        await handle.close();
      } else {
        this.segmentBytes.set(file, size);
      }
    } catch (error) {
      this.segments.delete(file);
      this.segmentBytes.delete(file);
      await handle.close().catch(() => undefined);
      throw error;
    }
  }

  async shutdown(): Promise<void> {
    await this.flush();
    await this.enqueueFileMutation(async () => {
      const handles = [...this.segments.values()];
      this.segments.clear();
      this.segmentBytes.clear();
      await Promise.all(handles.map((handle) => handle.close()));
    });
  }

  private enqueueFileMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.fileMutationTail.then(operation, operation);
    this.fileMutationTail = result.then(() => undefined, () => undefined);
    return result;
  }

  private completeOutstandingWrite(write: PendingRollLogWrite): void {
    this.outstandingWrites = Math.max(0, this.outstandingWrites - 1);
    this.outstandingBytes = Math.max(0, this.outstandingBytes - write.bytes);
  }

  private warnThrottled(message: string): void {
    const now = Date.now();
    if (now - this.lastWarningAt < 30000) return;
    this.lastWarningAt = now;
    console.warn(message);
  }

  async flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    while (this.pendingWrites.length > 0 || this.flushPromise) {
      if (this.flushPromise) await this.flushPromise;
      else await this.startFlush();
    }
  }

  getDiagnostics(): RollLogDiagnostics {
    return {
      mode: "async-batched",
      flushDelayMs: RollLogService.FLUSH_DELAY_MS,
      batchWriteLimit: RollLogService.BATCH_WRITE_LIMIT,
      queueWriteLimit: RollLogService.MAX_PENDING_WRITES,
      queueByteLimit: RollLogService.MAX_PENDING_BYTES,
      queuedWrites: this.pendingWrites.length,
      queuedBytes: this.pendingBytes,
      inFlightWrites: this.inFlightWrites,
      inFlightBytes: this.inFlightBytes,
      outstandingWrites: this.outstandingWrites,
      outstandingBytes: this.outstandingBytes,
      maxQueuedWrites: this.maxQueuedWrites,
      maxQueuedBytes: this.maxQueuedBytes,
      maxOutstandingWrites: this.maxOutstandingWrites,
      maxOutstandingBytes: this.maxOutstandingBytes,
      enqueuedEntries: this.enqueuedEntries,
      masterEntriesPersisted: this.masterEntriesPersisted,
      openRollSegments: this.segments.size,
      userEntriesPersisted: this.userEntriesPersisted,
      droppedEntries: this.droppedEntries,
      droppedWrites: this.droppedWrites,
      retriedWrites: this.retriedWrites,
      failedWriteAttempts: this.failedWriteAttempts,
      flushes: this.flushes,
      timerScheduled: this.flushTimer !== null,
      flushInFlight: this.flushPromise !== null,
      currentFlushDurationMs: this.flushStartedAt > 0 ? Date.now() - this.flushStartedAt : 0,
      lastFlushDurationMs: this.lastFlushDurationMs,
      maxFlushDurationMs: this.maxFlushDurationMs,
      lastWriteDurationMs: this.lastWriteDurationMs,
      maxWriteDurationMs: this.maxWriteDurationMs,
      lastSuccessAt: this.lastSuccessAt,
      lastErrorAt: this.lastErrorAt,
      lastError: this.lastError,
      compactionThresholdBytes: this.compactionThresholdBytes,
      masterRetainedEntriesPerUser: this.masterRetainedEntriesPerUser,
      masterRetainedEntriesMaximum: this.masterRetainedEntriesMaximum,
      userRetainedEntries: this.userRetainedEntries,
      maxCheckpointsPerLog: this.maxCheckpointsPerLog,
      compactionInFlight: this.compactionPromise !== null,
      compactions: this.compactions,
      filesCompacted: this.filesCompacted,
      entriesArchived: this.entriesArchived,
      compactionBytesBefore: this.compactionBytesBefore,
      compactionBytesAfter: this.compactionBytesAfter,
      checkpointBytes: this.checkpointBytes,
      lastCompactionAt: this.lastCompactionAt,
      lastCompactionDurationMs: this.lastCompactionDurationMs,
      lastCompactionError: this.lastCompactionError,
    };
  }

  compact(): Promise<RollLogCompactionResult> {
    if (this.compactionPromise) return this.compactionPromise;
    const operation = (async () => {
      await this.flush();
      return this.enqueueFileMutation(() => this.compactLogFiles());
    })();
    this.compactionPromise = operation.finally(() => {
      this.compactionPromise = null;
    });
    return this.compactionPromise;
  }

  private async discoverRollLogFiles(): Promise<string[]> {
    const discovered = new Set<string>([this.masterLogFile]);
    let entries: fs.Dirent[] = [];
    try {
      entries = await fs.promises.readdir(this.usersRoot, { withFileTypes: true });
    } catch {
      return Array.from(discovered);
    }
    for (const entry of entries) {
      if (discovered.size >= this.maxFilesPerCompaction) break;
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const candidate = path.join(this.usersRoot, entry.name, "logs", "rolls.log");
      try {
        const stats = await fs.promises.lstat(candidate);
        if (stats.isFile() && !stats.isSymbolicLink()) discovered.add(candidate);
      } catch {
        // Missing per-user logs are normal.
      }
    }
    return Array.from(discovered).slice(0, this.maxFilesPerCompaction);
  }

  private async compactLogFiles(): Promise<RollLogCompactionResult> {
    const startedAt = Date.now();
    this.lastCompactionError = "";
    const result: RollLogCompactionResult = {
      startedAt,
      completedAt: 0,
      durationMs: 0,
      filesScanned: 0,
      filesCompacted: 0,
      entriesArchived: 0,
      bytesBefore: 0,
      bytesAfter: 0,
      checkpointBytes: 0,
      errors: [],
    };
    const files = await this.discoverRollLogFiles();
    for (const filePath of files) {
      result.filesScanned += 1;
      try {
        const compacted = await this.compactLogFile(
          filePath,
          path.resolve(filePath) === path.resolve(this.masterLogFile),
        );
        if (!compacted.compacted) continue;
        result.filesCompacted += 1;
        result.entriesArchived += compacted.entriesArchived;
        result.bytesBefore += compacted.bytesBefore;
        result.bytesAfter += compacted.bytesAfter;
        result.checkpointBytes += compacted.checkpointBytes;
      } catch (error) {
        result.errors.push({
          file: path.relative(this.usersRoot, filePath),
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    result.completedAt = Date.now();
    result.durationMs = result.completedAt - startedAt;
    this.compactions += 1;
    this.filesCompacted += result.filesCompacted;
    this.entriesArchived += result.entriesArchived;
    this.compactionBytesBefore += result.bytesBefore;
    this.compactionBytesAfter += result.bytesAfter;
    this.checkpointBytes += result.checkpointBytes;
    this.lastCompactionAt = result.completedAt;
    this.lastCompactionDurationMs = result.durationMs;
    const fileErrors = result.errors.map((item) => `${item.file}: ${item.message}`).join("; ");
    this.lastCompactionError = [this.lastCompactionError, fileErrors]
      .filter(Boolean)
      .join("; ")
      .slice(0, 500);
    return result;
  }

  private selectRetainedLineIndexes(lines: string[], master: boolean): Set<number> {
    const retained = new Set<number>();
    if (!master) {
      const firstRetained = Math.max(0, lines.length - this.userRetainedEntries);
      for (let index = firstRetained; index < lines.length; index += 1) retained.add(index);
      return retained;
    }

    const retainedPerUser = new Map<string, number>();
    let retainedValid = 0;
    let retainedInvalid = 0;
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const parsed = parseRollLogLine(lines[index]);
      if (!parsed) {
        if (retainedInvalid < 100) {
          retained.add(index);
          retainedInvalid += 1;
        }
        continue;
      }
      const identity = String(parsed.username || parsed.displayName || "").trim().toLowerCase();
      const current = Number(retainedPerUser.get(identity) || 0);
      if (
        current >= this.masterRetainedEntriesPerUser
        || retainedValid >= this.masterRetainedEntriesMaximum
      ) {
        continue;
      }
      retained.add(index);
      retainedPerUser.set(identity, current + 1);
      retainedValid += 1;
    }
    return retained;
  }

  private async compactLogFile(
    filePath: string,
    master: boolean,
  ): Promise<RollLogFileCompactionResult> {
    let stats: fs.Stats;
    try {
      stats = await fs.promises.stat(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        return {
          compacted: false,
          entriesArchived: 0,
          bytesBefore: 0,
          bytesAfter: 0,
          checkpointBytes: 0,
        };
      }
      throw error;
    }
    if (!stats.isFile() || stats.size < this.compactionThresholdBytes) {
      return {
        compacted: false,
        entriesArchived: 0,
        bytesBefore: stats.size,
        bytesAfter: stats.size,
        checkpointBytes: 0,
      };
    }

    const source = await fs.promises.readFile(filePath, "utf8");
    const lines = source.split(/\r?\n/).filter((line) => line.trim().length > 0);
    const retainedIndexes = this.selectRetainedLineIndexes(lines, master);
    const retainedLines: string[] = [];
    const archivedLines: string[] = [];
    for (let index = 0; index < lines.length; index += 1) {
      (retainedIndexes.has(index) ? retainedLines : archivedLines).push(lines[index]);
    }
    if (!archivedLines.length) {
      return {
        compacted: false,
        entriesArchived: 0,
        bytesBefore: stats.size,
        bytesAfter: stats.size,
        checkpointBytes: 0,
      };
    }

    let firstTimestamp = 0;
    let lastTimestamp = 0;
    for (const line of archivedLines) {
      const timestamp = Number(parseRollLogLine(line)?.timestamp) || 0;
      if (timestamp <= 0) continue;
      firstTimestamp = firstTimestamp ? Math.min(firstTimestamp, timestamp) : timestamp;
      lastTimestamp = Math.max(lastTimestamp, timestamp);
    }
    const content = Buffer.from(`${archivedLines.join("\n")}\n`, "utf8");
    const contentHash = createHash("sha256").update(content).digest("hex");
    const checkpoint: RollLogCheckpoint = {
      schema: ROLL_CHECKPOINT_SCHEMA,
      version: 1,
      createdAt: Date.now(),
      sourceFile: path.basename(filePath),
      sourceBytes: content.length,
      entries: archivedLines.length,
      firstTimestamp,
      lastTimestamp,
      contentSha256: contentHash,
      lines: archivedLines,
    };
    const rawCheckpoint = Buffer.from(`${JSON.stringify(checkpoint)}\n`, "utf8");
    const compressedCheckpoint = await brotliCompressAsync(rawCheckpoint, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
        [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
      },
    }) as Buffer;
    const checkpointDirectory = checkpointDirectoryForLog(filePath);
    await fs.promises.mkdir(checkpointDirectory, { recursive: true });
    const checkpointName = [
      "rolls",
      checkpoint.firstTimestamp || checkpoint.createdAt,
      checkpoint.lastTimestamp || checkpoint.createdAt,
      contentHash.slice(0, 16),
    ].join("-") + ".json.br";
    const checkpointPath = path.join(checkpointDirectory, checkpointName);
    await writeFileAtomically({
      targetPath: checkpointPath,
      transactionRoot: checkpointDirectory,
      buffer: compressedCheckpoint,
      expectedSize: compressedCheckpoint.length,
      skipIfUnchanged: true,
      recordDiagnostics: false,
      priority: "background",
      integrity: "sha256",
    });

    const active = Buffer.from(retainedLines.length ? `${retainedLines.join("\n")}\n` : "", "utf8");
    await writeFileAtomically({
      targetPath: filePath,
      transactionRoot: path.dirname(filePath),
      buffer: active,
      expectedSize: active.length,
      requireAppendableReplacement: true,
      expectedTargetSize: stats.size,
      expectedTargetHash: createHash("sha256").update(source, "utf8").digest("hex"),
      recordDiagnostics: true,
      priority: "background",
      integrity: "sha256",
    });
    try {
      await this.consolidateRollCheckpoints(checkpointDirectory);
    } catch (error) {
      this.lastCompactionError = `checkpoint retention: ${
        error instanceof Error ? error.message : String(error)
      }`.slice(0, 500);
    }
    return {
      compacted: true,
      entriesArchived: archivedLines.length,
      bytesBefore: stats.size,
      bytesAfter: active.length + compressedCheckpoint.length,
      checkpointBytes: compressedCheckpoint.length,
    };
  }

  private async readRollCheckpoint(filePath: string): Promise<RollLogCheckpoint | null> {
    try {
      const compressed = await fs.promises.readFile(filePath);
      const expanded = brotliDecompressSync(compressed, {
        maxOutputLength: 256 * 1024 * 1024,
      });
      const checkpoint = JSON.parse(expanded.toString("utf8")) as RollLogCheckpoint;
      if (
        checkpoint?.schema !== ROLL_CHECKPOINT_SCHEMA
        || checkpoint.version !== 1
        || !Array.isArray(checkpoint.lines)
      ) {
        return null;
      }
      const content = Buffer.from(`${checkpoint.lines.join("\n")}\n`, "utf8");
      if (createHash("sha256").update(content).digest("hex") !== checkpoint.contentSha256) {
        return null;
      }
      return checkpoint;
    } catch {
      return null;
    }
  }

  private async readRollCheckpointSummary(
    summaryPath: string,
  ): Promise<RollLogCheckpointSummary | null> {
    try {
      const compressed = await fs.promises.readFile(summaryPath);
      const expanded = brotliDecompressSync(compressed, {
        maxOutputLength: 8 * 1024 * 1024,
      });
      const summary = JSON.parse(expanded.toString("utf8")) as RollLogCheckpointSummary;
      return summary?.schema === ROLL_CHECKPOINT_SUMMARY_SCHEMA && summary.version === 1
        ? summary
        : null;
    } catch {
      return null;
    }
  }

  private addSummaryBucket(
    buckets: Record<string, number>,
    rawKey: unknown,
    maximumKeys = 500,
  ): void {
    const normalized = String(rawKey || "unknown").trim().slice(0, 120) || "unknown";
    const key = Object.prototype.hasOwnProperty.call(buckets, normalized)
      || Object.keys(buckets).length < maximumKeys
      ? normalized
      : "__other__";
    buckets[key] = Number(buckets[key] || 0) + 1;
  }

  private async consolidateRollCheckpoints(checkpointDirectory: string): Promise<void> {
    const entries = (await fs.promises.readdir(checkpointDirectory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && /^rolls-\d+-\d+-[a-f0-9]{16}\.json\.br$/i.test(entry.name))
      .sort((left, right) => left.name.localeCompare(right.name));
    const overflow = entries.length - this.maxCheckpointsPerLog;
    if (overflow <= 0) return;

    const summaryPath = path.join(checkpointDirectory, ROLL_CHECKPOINT_SUMMARY_FILENAME);
    const previous = await this.readRollCheckpointSummary(summaryPath);
    const summary: RollLogCheckpointSummary = previous || {
      schema: ROLL_CHECKPOINT_SUMMARY_SCHEMA,
      version: 1,
      updatedAt: 0,
      checkpointsAbsorbed: 0,
      entries: 0,
      sourceBytes: 0,
      firstTimestamp: 0,
      lastTimestamp: 0,
      hashChain: "",
      recentHashes: [],
      byUser: {},
      bySystem: {},
    };
    const recentHashes = new Set(summary.recentHashes || []);
    const safeToDelete: string[] = [];
    let changed = false;
    for (const entry of entries.slice(0, overflow)) {
      const filePath = path.join(checkpointDirectory, entry.name);
      const checkpoint = await this.readRollCheckpoint(filePath);
      if (!checkpoint) continue;
      safeToDelete.push(filePath);
      if (recentHashes.has(checkpoint.contentSha256)) continue;
      summary.checkpointsAbsorbed += 1;
      summary.entries += Math.max(0, Number(checkpoint.entries) || checkpoint.lines.length);
      summary.sourceBytes += Math.max(0, Number(checkpoint.sourceBytes) || 0);
      if (checkpoint.firstTimestamp > 0) {
        summary.firstTimestamp = summary.firstTimestamp
          ? Math.min(summary.firstTimestamp, checkpoint.firstTimestamp)
          : checkpoint.firstTimestamp;
      }
      summary.lastTimestamp = Math.max(summary.lastTimestamp, checkpoint.lastTimestamp || 0);
      summary.hashChain = createHash("sha256")
        .update(`${summary.hashChain}\n${checkpoint.contentSha256}`, "utf8")
        .digest("hex");
      for (const line of checkpoint.lines) {
        const roll = parseRollLogLine(line);
        this.addSummaryBucket(summary.byUser, roll?.username || roll?.displayName);
        this.addSummaryBucket(summary.bySystem, roll?.system);
      }
      summary.recentHashes.push(checkpoint.contentSha256);
      while (summary.recentHashes.length > 128) summary.recentHashes.shift();
      recentHashes.add(checkpoint.contentSha256);
      changed = true;
    }
    if (!safeToDelete.length) return;
    if (changed || !previous) {
      summary.updatedAt = Date.now();
      const raw = Buffer.from(`${JSON.stringify(summary)}\n`, "utf8");
      const compressed = await brotliCompressAsync(raw, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
          [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
        },
      }) as Buffer;
      await writeFileAtomically({
        targetPath: summaryPath,
        transactionRoot: checkpointDirectory,
        buffer: compressed,
        expectedSize: compressed.length,
        recordDiagnostics: false,
        priority: "background",
        integrity: "sha256",
      });
    }
    for (const filePath of safeToDelete) {
      try {
        await fs.promises.unlink(filePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
      }
    }
  }

  private masterSegments(): string[] {
    const dir = checkpointDirectoryForLog(this.masterLogFile);
    try {
      return fs.readdirSync(dir, { withFileTypes: true })
        .filter(entry => entry.isFile() && segmentName.test(entry.name))
        .map(entry => path.join(dir, entry.name)).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.warn("[roll-log] Cannot enumerate session segments", error);
      }
      return [];
    }
  }

  private readActiveLines(startupDeadline?: number): string[] {
    const files = [this.masterLogFile, ...this.masterSegments().reverse()];
    const lines: string[] = [];
    let remaining = 4 * segmentLimit;
    for (const file of files) {
      try {
        if (startupDeadline && file !== this.masterLogFile) {
          if (Date.now() >= startupDeadline || remaining <= 0) break;
          const bytes = fs.statSync(file).size;
          if (bytes > remaining) break;
          remaining -= bytes;
        }
        for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
          if (line) lines.push(line);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          console.warn("[roll-log] Cannot read history file", error);
        }
      }
    }
    if (files.length === 1) return [...new Set(lines)];
    // The original may become writable again between sessions.
    return [...new Set(lines)].map(line => ({ line, time: Number(parseRollLogLine(line)?.timestamp) || 0 }))
      .sort((a, b) => a.time - b.time).map(item => item.line);
  }

  /**
   * Read roll history for a user from master log
   * Returns last N entries (default: all)
   */
  readRollHistory(username: string, limit?: number): RollLogEntry[] {
    try {
      const activeLines = this.readActiveLines();
      const matchingActive = activeLines
        .map((line) => ({ line, entry: parseRollLogLine(line) }))
        .filter((item): item is { line: string; entry: RollLogEntry } => (
          !!item.entry && item.entry.username === username
        ));
      if (limit && limit > 0 && matchingActive.length >= limit) {
        return matchingActive.slice(-limit).map((item) => item.entry);
      }

      const allLines = [...this.readCheckpointLines(this.masterLogFile), ...activeLines];
      const seenLines = new Set<string>();
      const entries: RollLogEntry[] = [];
      for (const line of allLines) {
        if (seenLines.has(line)) continue;
        seenLines.add(line);
        const parsed = parseRollLogLine(line);
        if (parsed?.username === username) entries.push(parsed);
      }
      entries.sort((left, right) => Number(left.timestamp || 0) - Number(right.timestamp || 0));

      if (limit && limit > 0) {
        return entries.slice(-limit);
      }

      return entries;
    } catch (err) {
      console.error(`[roll-log] Failed to read roll history for ${username}:`, err);
      return [];
    }
  }

  private readCheckpointLines(filePath: string): string[] {
    const checkpointDirectory = checkpointDirectoryForLog(filePath);
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(checkpointDirectory, { withFileTypes: true });
    } catch {
      return [];
    }
    const lines: string[] = [];
    for (const entry of entries
      .filter((item) => item.isFile() && /^rolls-\d+-\d+-[a-f0-9]{16}\.json\.br$/i.test(item.name))
      .sort((left, right) => left.name.localeCompare(right.name))) {
      try {
        const compressed = fs.readFileSync(path.join(checkpointDirectory, entry.name));
        const expanded = brotliDecompressSync(compressed, {
          maxOutputLength: 256 * 1024 * 1024,
        });
        const checkpoint = JSON.parse(expanded.toString("utf8")) as RollLogCheckpoint;
        if (
          checkpoint?.schema !== ROLL_CHECKPOINT_SCHEMA
          || checkpoint.version !== 1
          || !Array.isArray(checkpoint.lines)
        ) {
          continue;
        }
        const content = Buffer.from(`${checkpoint.lines.join("\n")}\n`, "utf8");
        if (createHash("sha256").update(content).digest("hex") !== checkpoint.contentSha256) continue;
        lines.push(...checkpoint.lines.map((line) => String(line || "")).filter(Boolean));
      } catch {
        // A damaged archive is isolated; active history remains readable.
      }
    }
    return lines;
  }

  /**
   * Load recent roll history into SessionStore on startup
   * Loads up to 250 most recent entries per receiving login.
   * Timeout after maxSeconds (default: 10)
   */
  loadRecentHistory(
    sessionStore: any,
    maxEntriesPerUser: number = 250,
    maxSeconds: number = 10
  ): { usersLoaded: number; entriesLoaded: number; timeMs: number } {
    const startTime = Date.now();
    const deadline = startTime + maxSeconds * 1000;

    if (sessionStore && typeof sessionStore === "object") {
      if (this.loadedSessionStores.has(sessionStore)) {
        return { usersLoaded: 0, entriesLoaded: 0, timeMs: 0 };
      }
      this.loadedSessionStores.add(sessionStore);
    }

    console.log("[roll-log] Loading recent history");

    try {
      const lines = this.readActiveLines(startTime + maxSeconds * 500).reverse();
      if (!lines.length) {
        console.log(`[roll-log] No master log file found, skipping history load`);
        return { usersLoaded: 0, entriesLoaded: 0, timeMs: 0 };
      }
      // username is the recipient whose queue originally contained the entry.
      // displayName identifies the actor shown in the formatted roll payload.
      const recipientEntries = new Map<string, RollLogEntry[]>();

      for (const line of lines) {
        // Check timeout
        if (Date.now() >= deadline) {
          console.log(`[roll-log] Timeout reached after ${maxSeconds}s, stopping load`);
          break;
        }

        try {
          const parsed = JSON.parse(line);
          const recipient = String(parsed.username || parsed.displayName || "").trim();
          if (!recipient) continue;

          if (!recipientEntries.has(recipient)) {
            recipientEntries.set(recipient, []);
          }

          // Older lines may still belong to recipients not seen yet.
          const entries = recipientEntries.get(recipient)!;
          if (entries.length < maxEntriesPerUser) {
            entries.push(parsed);
          }
        } catch (parseErr) {
          console.warn(`[roll-log] Failed to parse log line during startup load:`, parseErr);
        }
      }

      // Restore each receiving login's queue in chronological order.
      let entriesLoaded = 0;
      for (const [recipient, entries] of recipientEntries.entries()) {
        entries.reverse(); // Reverse back to chronological order
        for (const entry of entries) {
          try {
            // Use enqueueWithoutLogging to avoid re-logging during startup
            sessionStore.enqueueWithoutLogging(recipient, entry.payload, entry.timestamp, entry.messageId);
            entriesLoaded++;
          } catch (err) {
            console.error(`[roll-log] Failed to enqueue entry for ${recipient}:`, err);
          }
        }
      }

      const timeMs = Date.now() - startTime;
      console.log(
        `[roll-log] Loaded ${entriesLoaded} entries for ${recipientEntries.size} recipients in ${timeMs}ms`
      );
      return { usersLoaded: recipientEntries.size, entriesLoaded, timeMs };
    } catch (err) {
      console.error(`[roll-log] Failed to load recent history:`, err);
      return { usersLoaded: 0, entriesLoaded: 0, timeMs: Date.now() - startTime };
    }
  }

  /**
   * Clear master roll history (SL only)
   */
  clearRollHistory(): void {
    try {
      if (fs.existsSync(this.masterLogFile)) {
        fs.unlinkSync(this.masterLogFile);
      }
      const checkpointDirectory = checkpointDirectoryForLog(this.masterLogFile);
      if (fs.existsSync(checkpointDirectory)) {
        fs.rmSync(checkpointDirectory, { recursive: true, force: true });
      }
      console.log(`[roll-log] Cleared master roll history`);
    } catch (err) {
      console.error(`[roll-log] Failed to clear roll history:`, err);
    }
  }

  /**
   * Get master roll history file size
   */
  getRollHistorySize(): number {
    try {
      let bytes = fs.existsSync(this.masterLogFile)
        ? fs.statSync(this.masterLogFile).size
        : 0;
      const checkpointDirectory = checkpointDirectoryForLog(this.masterLogFile);
      if (fs.existsSync(checkpointDirectory)) {
        for (const entry of fs.readdirSync(checkpointDirectory, { withFileTypes: true })) {
          if (!entry.isFile() || (!entry.name.endsWith(".json.br") && !segmentName.test(entry.name))) continue;
          try {
            bytes += fs.statSync(path.join(checkpointDirectory, entry.name)).size;
          } catch {
            // A concurrently created checkpoint is counted next time.
          }
        }
      }
      return bytes;
    } catch (err) {
      console.error(`[roll-log] Failed to get roll history size:`, err);
      return 0;
    }
  }
}
