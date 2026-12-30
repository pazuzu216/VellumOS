import fs from "fs";
import path from "path";
import { createHash } from "crypto";
import {
  brotliCompress,
  brotliDecompressSync,
  constants as zlibConstants,
} from "zlib";
import { promisify } from "util";
import type { ReliableRelayJournalSnapshot } from "./reliableRelayJournal";
import {
  ensureAtomicFileRecovery,
  writeFileAtomically,
} from "./atomicFileWrite";
import {
  getProductionDiagnosticTimeline,
  recordProductionDiagnostic,
} from "./productionDiagnosticTimeline";

const brotliCompressAsync = promisify(brotliCompress);

export const JOURNAL_COMPACTION_CHECKPOINT_SCHEMA = "tsim-journal-compaction-checkpoint-v1";
export const MAP_SNAPSHOT_CHECKPOINT_SCHEMA = "tsim-map-snapshot-checkpoint-v1";
export const MAP_SNAPSHOT_CHECKPOINT_FILENAME = ".tsim-map-checkpoint.json.br";

const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;
const DEFAULT_INITIAL_DELAY_MS = 2 * 60 * 1000;
const DEFAULT_MAP_SNAPSHOT_KEEP = 10;
const DEFAULT_MAP_DIRECTORIES_PER_RUN = 256;
const DEFAULT_MAP_SNAPSHOTS_PER_DIRECTORY_PER_RUN = 32;
const MAX_CHECKPOINT_COMPRESSED_BYTES = 128 * 1024 * 1024;
const MAX_CHECKPOINT_EXPANDED_BYTES = 256 * 1024 * 1024;
const MAX_MAP_SNAPSHOT_BYTES = 64 * 1024 * 1024;
const MAINTENANCE_READ_TIMEOUT_MS = 5000;
const MAP_SNAPSHOT_METADATA_CONCURRENCY = 16;
const MAP_SNAPSHOT_DELETE_CONCURRENCY = process.platform === "win32" ? 1 : 8;
const MAP_SNAPSHOT_FULL_METADATA_LIMIT = 256;
const MAP_SNAPSHOT_RETIRED_DIRECTORY = ".retired";

export interface MapSnapshotDirectoryCompactionOptions {
  maxDeleteCount?: number;
}

export interface JournalCompactionCheckpoint {
  schema: typeof JOURNAL_COMPACTION_CHECKPOINT_SCHEMA;
  version: 1;
  generation: number;
  createdAt: number;
  reason: string;
  reliableRelayJournal: ReliableRelayJournalSnapshot;
  recentRollResults: Array<Record<string, unknown>>;
  productionTimeline: ReturnType<typeof getProductionDiagnosticTimeline>;
  domains: Record<string, unknown>;
}

export interface MapSnapshotCompactionOptions {
  keepCount?: number;
  maxDirectories?: number;
  maxSnapshotsPerDirectory?: number;
  now?: number;
  scheduledRunGate?: () => string | false | null | undefined;
}

export interface MapSnapshotCompactionResult {
  scannedUsers: number;
  scannedDirectories: number;
  compactedDirectories: number;
  snapshotsDeleted: number;
  snapshotsRetired: number;
  snapshotsRetained: number;
  bytesBefore: number;
  bytesAfter: number;
  checkpointBytes: number;
  errors: number;
}

export interface JournalCompactionRunResult {
  reason: string;
  startedAt: number;
  completedAt: number;
  durationMs: number;
  generation: number;
  checkpointSaved: boolean;
  checkpointBytes: number;
  checkpointCompressedBytes: number;
  maps: MapSnapshotCompactionResult | null;
  rolls: unknown;
  diagnosticsFlushed: boolean;
  errors: Array<{ domain: string; message: string }>;
}

export interface JournalCompactionServiceOptions {
  dataRoot?: string;
  usersRoot?: string;
  checkpointPath?: string;
  intervalMs?: number;
  initialDelayMs?: number;
  mapSnapshotKeep?: number;
  mapDirectoriesPerRun?: number;
  mapSnapshotsPerDirectoryPerRun?: number;
  autoStart?: boolean;
  reliableSnapshotProvider: () => ReliableRelayJournalSnapshot;
  recentRollResultsProvider?: () => Array<Record<string, unknown>>;
  rollLogCompactionProvider?: () => Promise<unknown>;
  diagnosticsFlushProvider?: () => Promise<void>;
  scheduledRunGate?: () => string | false | null | undefined;
  scheduledRetryMs?: number;
}

interface MapSnapshotFile {
  name: string;
  absolutePath: string;
  revision: number;
  savedAt: number;
  bytes: number;
}

interface MapSnapshotCheckpoint {
  schema: typeof MAP_SNAPSHOT_CHECKPOINT_SCHEMA;
  version: 1;
  createdAt: number;
  mode: "draft" | "live";
  gameId: string;
  through: {
    name: string;
    revision: number;
    savedAt: number;
    sha256: string;
  };
  compactedSnapshots: number;
  compactedBytes: number;
  snapshot: unknown;
}

async function withMaintenanceReadTimeout<T>(operation: Promise<T>, label: string): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      operation,
      new Promise<T>((_resolve, reject) => {
        timeout = setTimeout(() => {
          const error = new Error(`${label} timed out after ${MAINTENANCE_READ_TIMEOUT_MS}ms`);
          (error as NodeJS.ErrnoException).code = "MAINTENANCE_READ_TIMEOUT";
          reject(error);
        }, MAINTENANCE_READ_TIMEOUT_MS);
        try { (timeout as any).unref?.(); } catch {}
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function clampInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.floor(parsed)));
}

function envInteger(name: string, fallback: number, minimum: number, maximum: number): number {
  return clampInteger(process.env[name], fallback, minimum, maximum);
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error || "unknown error")).slice(0, 500);
}

function sha256(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function checkpointPathForDataRoot(dataRoot?: string): string | undefined {
  const normalized = String(dataRoot || "").trim();
  return normalized
    ? path.join(path.resolve(normalized), "runtime", "journal-checkpoint.json.br")
    : undefined;
}

async function compressJson(value: unknown, quality = 4): Promise<{ raw: Buffer; compressed: Buffer }> {
  const raw = Buffer.from(`${JSON.stringify(value)}\n`, "utf8");
  const compressed = await brotliCompressAsync(raw, {
    params: {
      [zlibConstants.BROTLI_PARAM_QUALITY]: quality,
      [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
    },
  }) as Buffer;
  return { raw, compressed };
}

function readCompressedJson<T>(filePath: string, expectedSchema: string): T | null {
  try {
    const compressed = fs.readFileSync(filePath);
    if (!compressed.length || compressed.length > MAX_CHECKPOINT_COMPRESSED_BYTES) return null;
    const expanded = brotliDecompressSync(compressed, {
      maxOutputLength: MAX_CHECKPOINT_EXPANDED_BYTES,
    });
    const parsed = JSON.parse(expanded.toString("utf8"));
    if (!parsed || parsed.schema !== expectedSchema || parsed.version !== 1) return null;
    return parsed as T;
  } catch {
    return null;
  }
}

export function getJournalCompactionCheckpointPath(dataRoot?: string): string | undefined {
  return checkpointPathForDataRoot(dataRoot);
}

export function loadJournalCompactionCheckpoint(
  filePathValue?: string,
): JournalCompactionCheckpoint | null {
  const normalized = String(filePathValue || "").trim();
  if (!normalized) return null;
  const filePath = path.resolve(normalized);
  ensureAtomicFileRecovery(path.dirname(filePath));
  return readCompressedJson<JournalCompactionCheckpoint>(
    filePath,
    JOURNAL_COMPACTION_CHECKPOINT_SCHEMA,
  );
}

export function loadMapSnapshotCheckpoint(filePathValue: string): MapSnapshotCheckpoint | null {
  const normalized = String(filePathValue || "").trim();
  if (!normalized) return null;
  return readCompressedJson<MapSnapshotCheckpoint>(
    path.resolve(normalized),
    MAP_SNAPSHOT_CHECKPOINT_SCHEMA,
  );
}

function parseMapSnapshotName(name: string): { mode: "draft" | "live"; revision: number; savedAt: number } | null {
  const match = /^(draft|live)-r(\d+)-t(\d+)\.json$/i.exec(String(name || "").trim());
  if (!match) return null;
  const revision = Number(match[2]);
  const savedAt = Number(match[3]);
  if (!Number.isSafeInteger(revision) || !Number.isSafeInteger(savedAt)) return null;
  return {
    mode: match[1].toLowerCase() === "draft" ? "draft" : "live",
    revision,
    savedAt,
  };
}

function compareMapSnapshotsNewestFirst(left: MapSnapshotFile, right: MapSnapshotFile): number {
  return (
    right.revision - left.revision
    || right.savedAt - left.savedAt
    || right.name.localeCompare(left.name)
  );
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  mapper: (value: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let nextIndex = 0;
  const workers = Array.from(
    { length: Math.min(Math.max(1, concurrency), Math.max(1, values.length)) },
    async () => {
      while (nextIndex < values.length) {
        const index = nextIndex;
        nextIndex += 1;
        results[index] = await mapper(values[index]);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

async function retireMapSnapshot(
  candidatePath: string,
  attemptDeleteAfterRename = true,
): Promise<"deleted" | "retired" | "missing" | "failed"> {
  const retiredDirectory = path.join(path.dirname(candidatePath), MAP_SNAPSHOT_RETIRED_DIRECTORY);
  const retiredPath = path.join(retiredDirectory, path.basename(candidatePath));
  try {
    await fs.promises.mkdir(retiredDirectory, { recursive: true });
    await fs.promises.rename(candidatePath, retiredPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return "missing";
    return "failed";
  }
  if (!attemptDeleteAfterRename) return "retired";
  for (const delayMs of [0, 100, 500, 1000]) {
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    try {
      await fs.promises.unlink(retiredPath);
      return "deleted";
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") return "deleted";
      if (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY") return "retired";
      try { await fs.promises.chmod(retiredPath, 0o666); } catch {}
    }
  }
  return "retired";
}

async function removeMapSnapshot(candidatePath: string): Promise<{
  removed: boolean;
  deleted: boolean;
  retired: boolean;
}> {
  const delays = [0, 50, 200, 500, 1000];
  for (const delayMs of delays) {
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    try {
      await fs.promises.unlink(candidatePath);
      return { removed: true, deleted: true, retired: false };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") return { removed: true, deleted: true, retired: false };
      if (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY") throw error;
      try { await fs.promises.chmod(candidatePath, 0o666); } catch {}
    }
  }
  try {
    await fs.promises.rm(candidatePath, { force: true, maxRetries: 3, retryDelay: 200 });
    return { removed: true, deleted: true, retired: false };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return { removed: true, deleted: true, retired: false };
    if (code === "EPERM" || code === "EACCES" || code === "EBUSY") {
      const retiredResult = await retireMapSnapshot(candidatePath);
      return {
        removed: retiredResult !== "failed",
        deleted: retiredResult === "deleted" || retiredResult === "missing",
        retired: retiredResult === "retired",
      };
    }
    throw error;
  }
}

async function listMapSnapshotFiles(snapshotsDirectory: string): Promise<MapSnapshotFile[]> {
  const entries = await withMaintenanceReadTimeout(
    fs.promises.readdir(snapshotsDirectory, { withFileTypes: true }),
    "snapshot directory read",
  );
  const candidates = entries
    .filter((entry) => entry.isFile() && !entry.isSymbolicLink())
    .map((entry) => ({ entry, parsed: parseMapSnapshotName(entry.name) }))
    .filter((item): item is { entry: fs.Dirent; parsed: NonNullable<ReturnType<typeof parseMapSnapshotName>> } => !!item.parsed);
  if (candidates.length > MAP_SNAPSHOT_FULL_METADATA_LIMIT) {
    let estimatedBytes = 0;
    try {
      const samplePath = path.join(snapshotsDirectory, candidates[0].entry.name);
      const sample = await withMaintenanceReadTimeout(
        fs.promises.stat(samplePath),
        "snapshot sample metadata read",
      );
      if (sample.isFile() && sample.size > 0 && sample.size <= MAX_MAP_SNAPSHOT_BYTES) {
        estimatedBytes = sample.size;
      }
    } catch {
      estimatedBytes = 0;
    }
    return candidates.map((candidate) => ({
      name: candidate.entry.name,
      absolutePath: path.join(snapshotsDirectory, candidate.entry.name),
      revision: candidate.parsed.revision,
      savedAt: candidate.parsed.savedAt,
      bytes: estimatedBytes,
    })).sort(compareMapSnapshotsNewestFirst);
  }
  const files = await mapWithConcurrency(candidates, MAP_SNAPSHOT_METADATA_CONCURRENCY, async (candidate) => {
    const absolutePath = path.join(snapshotsDirectory, candidate.entry.name);
    try {
      const stats = await withMaintenanceReadTimeout(
        fs.promises.stat(absolutePath),
        "snapshot metadata read",
      );
      if (!stats.isFile() || stats.size <= 0 || stats.size > MAX_MAP_SNAPSHOT_BYTES) return null;
      return {
        name: candidate.entry.name,
        absolutePath,
        revision: candidate.parsed.revision,
        savedAt: candidate.parsed.savedAt,
        bytes: stats.size,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "MAINTENANCE_READ_TIMEOUT") throw error;
      // A concurrently replaced snapshot will be reconsidered on the next pass.
      return null;
    }
  });
  return files
    .filter((item): item is MapSnapshotFile => item !== null)
    .sort(compareMapSnapshotsNewestFirst);
}

async function writeMapSnapshotCheckpoint(
  snapshotsDirectory: string,
  mode: "draft" | "live",
  gameId: string,
  pruned: MapSnapshotFile[],
  now: number,
): Promise<{ bytes: number; compressedBytes: number }> {
  const checkpointPath = path.join(snapshotsDirectory, MAP_SNAPSHOT_CHECKPOINT_FILENAME);
  const previous = loadMapSnapshotCheckpoint(checkpointPath);
  const candidate = pruned[0];
  const previousThrough = previous?.through;
  const isNewerThanPrevious = !previousThrough
    || candidate.revision > previousThrough.revision
    || (
      candidate.revision === previousThrough.revision
      && candidate.savedAt > previousThrough.savedAt
    );
  if (previous && !isNewerThanPrevious) {
    const stats = await fs.promises.stat(checkpointPath);
    return { bytes: 0, compressedBytes: stats.size };
  }
  const rawSnapshot = await fs.promises.readFile(candidate.absolutePath);
  if (!rawSnapshot.length || rawSnapshot.length > MAX_MAP_SNAPSHOT_BYTES) {
    throw new Error("Map snapshot exceeds checkpoint limit");
  }
  const snapshot = JSON.parse(rawSnapshot.toString("utf8"));
  const newlyCompacted = isNewerThanPrevious
    ? pruned.filter((item) => (
      !previousThrough
      || item.revision > previousThrough.revision
      || (
        item.revision === previousThrough.revision
        && item.savedAt > previousThrough.savedAt
      )
    ))
    : [];
  const checkpoint: MapSnapshotCheckpoint = {
    schema: MAP_SNAPSHOT_CHECKPOINT_SCHEMA,
    version: 1,
    createdAt: now,
    mode,
    gameId,
    through: {
      name: candidate.name,
      revision: candidate.revision,
      savedAt: candidate.savedAt,
      sha256: sha256(rawSnapshot),
    },
    compactedSnapshots: Math.max(0, Number(previous?.compactedSnapshots) || 0) + newlyCompacted.length,
    compactedBytes: Math.max(0, Number(previous?.compactedBytes) || 0)
      + newlyCompacted.reduce((sum, item) => sum + item.bytes, 0),
    snapshot,
  };
  const encoded = await compressJson(checkpoint, 5);
  await writeFileAtomically({
    targetPath: checkpointPath,
    transactionRoot: snapshotsDirectory,
    buffer: encoded.compressed,
    expectedSize: encoded.compressed.length,
    skipIfUnchanged: false,
    recordDiagnostics: false,
    priority: "background",
    integrity: "sha256",
  });
  return { bytes: encoded.raw.length, compressedBytes: encoded.compressed.length };
}

export async function compactMapSnapshotDirectory(
  snapshotsDirectory: string,
  mode: "draft" | "live",
  gameId: string,
  keepCount: number,
  now: number,
  options: MapSnapshotDirectoryCompactionOptions = {},
): Promise<{
  compacted: boolean;
  deleted: number;
  retained: number;
  bytesBefore: number;
  bytesAfter: number;
  checkpointBytes: number;
  retired: number;
}> {
  const snapshots = await listMapSnapshotFiles(snapshotsDirectory);
  const bytesBefore = snapshots.reduce((sum, item) => sum + item.bytes, 0);
  if (snapshots.length <= keepCount) {
    return {
      compacted: false,
      deleted: 0,
      retained: snapshots.length,
      bytesBefore,
      bytesAfter: bytesBefore,
      checkpointBytes: 0,
      retired: 0,
    };
  }

  const allPruned = snapshots.slice(keepCount);
  const maxDeleteCount = Math.max(0, Math.floor(Number(options.maxDeleteCount) || 0));
  const pruned = maxDeleteCount > 0 && allPruned.length > maxDeleteCount
    ? allPruned.slice(-maxDeleteCount)
    : allPruned;
  const checkpoint = await writeMapSnapshotCheckpoint(
    snapshotsDirectory,
    mode,
    gameId,
    pruned,
    now,
  );
  let deletionBlocked = false;
  const removalResults = await mapWithConcurrency(pruned, MAP_SNAPSHOT_DELETE_CONCURRENCY, async (snapshot) => {
    if (deletionBlocked) {
      const retiredResult = await retireMapSnapshot(snapshot.absolutePath, false);
      return {
        snapshot,
        result: {
          removed: retiredResult !== "failed",
          deleted: retiredResult === "deleted" || retiredResult === "missing",
          retired: retiredResult === "retired",
        },
      };
    }
    const result = await removeMapSnapshot(snapshot.absolutePath);
    if (result.retired) deletionBlocked = true;
    return { snapshot, result };
  });
  const deleted = removalResults.filter((item) => item.result.deleted).length;
  const retired = removalResults.filter((item) => item.result.retired).length;
  const removed = removalResults.filter((item) => item.result.removed).length;
  const deletedBytes = removalResults.reduce(
    (sum, item) => sum + (item.result.deleted ? item.snapshot.bytes : 0),
    0,
  );
  return {
    compacted: true,
    deleted,
    retired,
    retained: Math.max(0, snapshots.length - removed),
    bytesBefore,
    bytesAfter: Math.max(0, bytesBefore - deletedBytes)
      + checkpoint.compressedBytes,
    checkpointBytes: checkpoint.compressedBytes,
  };
}

async function listChildDirectories(root: string): Promise<string[]> {
  try {
    const entries = await withMaintenanceReadTimeout(
      fs.promises.readdir(root, { withFileTypes: true }),
      "child directory read",
    );
    return entries
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .map((entry) => path.join(root, entry.name));
  } catch {
    return [];
  }
}

export async function compactMapSnapshots(
  usersRootValue: string,
  options: MapSnapshotCompactionOptions = {},
): Promise<MapSnapshotCompactionResult> {
  const usersRoot = path.resolve(String(usersRootValue || ""));
  const keepCount = clampInteger(options.keepCount, DEFAULT_MAP_SNAPSHOT_KEEP, 2, 100);
  const maxDirectories = clampInteger(
    options.maxDirectories,
    DEFAULT_MAP_DIRECTORIES_PER_RUN,
    1,
    10_000,
  );
  const now = Math.max(0, Math.floor(Number(options.now) || Date.now()));
  const maxSnapshotsPerDirectory = Math.max(
    0,
    Math.min(10_000, Math.floor(Number(options.maxSnapshotsPerDirectory) || 0)),
  );
  const scheduledRunGate = options.scheduledRunGate;
  const result: MapSnapshotCompactionResult = {
    scannedUsers: 0,
    scannedDirectories: 0,
    compactedDirectories: 0,
    snapshotsDeleted: 0,
    snapshotsRetired: 0,
    snapshotsRetained: 0,
    bytesBefore: 0,
    bytesAfter: 0,
    checkpointBytes: 0,
    errors: 0,
  };
  const userDirectories = await listChildDirectories(usersRoot);
  mapScan: for (const userDirectory of userDirectories) {
    if (scheduledRunGate?.()) break;
    if (result.scannedDirectories >= maxDirectories) break;
    result.scannedUsers += 1;
    for (const descriptor of [
      { directory: "draft-v1", mode: "draft" as const },
      { directory: "live-v3", mode: "live" as const },
    ]) {
      const modeRoot = path.join(
        userDirectory,
        "public_html",
        "ttrpg-map",
        descriptor.directory,
      );
      const gameDirectories = await listChildDirectories(modeRoot);
      for (const gameDirectory of gameDirectories) {
        if (scheduledRunGate?.()) break mapScan;
        if (result.scannedDirectories >= maxDirectories) break;
        const snapshotsDirectory = path.join(gameDirectory, "snapshots");
        let snapshotsStats: fs.Stats;
        try {
          snapshotsStats = await withMaintenanceReadTimeout(
            fs.promises.lstat(snapshotsDirectory),
            "snapshot root metadata read",
          );
          if (!snapshotsStats.isDirectory() || snapshotsStats.isSymbolicLink()) continue;
        } catch {
          continue;
        }
        result.scannedDirectories += 1;
        try {
          const compacted = await compactMapSnapshotDirectory(
            snapshotsDirectory,
            descriptor.mode,
            path.basename(gameDirectory),
            keepCount,
            now,
            { maxDeleteCount: maxSnapshotsPerDirectory },
          );
          if (compacted.compacted) result.compactedDirectories += 1;
          result.snapshotsDeleted += compacted.deleted;
          result.snapshotsRetired += compacted.retired;
          result.snapshotsRetained += compacted.retained;
          result.bytesBefore += compacted.bytesBefore;
          result.bytesAfter += compacted.bytesAfter;
          result.checkpointBytes += compacted.checkpointBytes;
        } catch {
          result.errors += 1;
        }
      }
    }
  }
  return result;
}

export class JournalCompactionService {
  private readonly dataRoot?: string;
  private readonly usersRoot?: string;
  private readonly checkpointPath?: string;
  private readonly intervalMs: number;
  private readonly initialDelayMs: number;
  private readonly mapSnapshotKeep: number;
  private readonly mapDirectoriesPerRun: number;
  private readonly mapSnapshotsPerDirectoryPerRun: number;
  private readonly reliableSnapshotProvider: () => ReliableRelayJournalSnapshot;
  private readonly recentRollResultsProvider?: () => Array<Record<string, unknown>>;
  private readonly rollLogCompactionProvider?: () => Promise<unknown>;
  private readonly diagnosticsFlushProvider?: () => Promise<void>;
  private readonly scheduledRunGate?: () => string | false | null | undefined;
  private readonly scheduledRetryMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private runPromise: Promise<JournalCompactionRunResult> | null = null;
  private stopped = false;
  private generation = 0;
  private runs = 0;
  private failures = 0;
  private deferredRuns = 0;
  private lastDeferredAt = 0;
  private lastDeferredReason = "";
  private lastResult: JournalCompactionRunResult | null = null;

  constructor(options: JournalCompactionServiceOptions) {
    this.dataRoot = options.dataRoot ? path.resolve(options.dataRoot) : undefined;
    this.usersRoot = options.usersRoot ? path.resolve(options.usersRoot) : undefined;
    this.checkpointPath = options.checkpointPath
      ? path.resolve(options.checkpointPath)
      : checkpointPathForDataRoot(this.dataRoot);
    this.intervalMs = clampInteger(
      options.intervalMs,
      envInteger("TSIM_JOURNAL_COMPACTION_INTERVAL_MS", DEFAULT_INTERVAL_MS, 30_000, 24 * 60 * 60 * 1000),
      1000,
      24 * 60 * 60 * 1000,
    );
    this.initialDelayMs = clampInteger(
      options.initialDelayMs,
      envInteger("TSIM_JOURNAL_COMPACTION_INITIAL_DELAY_MS", DEFAULT_INITIAL_DELAY_MS, 1000, 60 * 60 * 1000),
      0,
      60 * 60 * 1000,
    );
    this.mapSnapshotKeep = clampInteger(
      options.mapSnapshotKeep,
      envInteger("TSIM_MAP_SNAPSHOT_KEEP", DEFAULT_MAP_SNAPSHOT_KEEP, 2, 100),
      2,
      100,
    );
    this.mapDirectoriesPerRun = clampInteger(
      options.mapDirectoriesPerRun,
      envInteger(
        "TSIM_MAP_COMPACTION_DIRECTORIES_PER_RUN",
        DEFAULT_MAP_DIRECTORIES_PER_RUN,
        1,
        10_000,
      ),
      1,
      10_000,
    );
    this.mapSnapshotsPerDirectoryPerRun = clampInteger(
      options.mapSnapshotsPerDirectoryPerRun,
      envInteger(
        "TSIM_MAP_COMPACTION_SNAPSHOTS_PER_DIRECTORY",
        DEFAULT_MAP_SNAPSHOTS_PER_DIRECTORY_PER_RUN,
        1,
        1000,
      ),
      1,
      1000,
    );
    this.reliableSnapshotProvider = options.reliableSnapshotProvider;
    this.recentRollResultsProvider = options.recentRollResultsProvider;
    this.rollLogCompactionProvider = options.rollLogCompactionProvider;
    this.diagnosticsFlushProvider = options.diagnosticsFlushProvider;
    this.scheduledRunGate = options.scheduledRunGate;
    this.scheduledRetryMs = clampInteger(options.scheduledRetryMs, 60_000, 1_000, 60 * 60 * 1000);
    const restored = this.checkpointPath
      ? loadJournalCompactionCheckpoint(this.checkpointPath)
      : null;
    this.generation = Math.max(0, Number(restored?.generation) || 0);
    if (options.autoStart !== false && (this.checkpointPath || this.usersRoot)) {
      this.schedule(this.initialDelayMs);
    }
  }

  runNow(reason = "manual"): Promise<JournalCompactionRunResult> {
    if (this.runPromise) return this.runPromise;
    this.runPromise = this.performRun(reason).finally(() => {
      this.runPromise = null;
    });
    return this.runPromise;
  }

  getState() {
    return {
      schema: JOURNAL_COMPACTION_CHECKPOINT_SCHEMA,
      enabled: Boolean(this.checkpointPath || this.usersRoot),
      checkpointPath: this.checkpointPath || "",
      intervalMs: this.intervalMs,
      mapSnapshotKeep: this.mapSnapshotKeep,
      mapDirectoriesPerRun: this.mapDirectoriesPerRun,
      mapSnapshotsPerDirectoryPerRun: this.mapSnapshotsPerDirectoryPerRun,
      generation: this.generation,
      runs: this.runs,
      failures: this.failures,
      deferredRuns: this.deferredRuns,
      lastDeferredAt: this.lastDeferredAt,
      lastDeferredReason: this.lastDeferredReason,
      running: this.runPromise !== null,
      scheduled: this.timer !== null,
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
    await this.writeRuntimeCheckpoint("shutdown", {
      maps: null,
      rolls: null,
      diagnosticsFlushed: false,
      errors: [],
    });
  }

  private schedule(delayMs: number): void {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const deferReason = this.getScheduledDeferReason();
      if (deferReason) {
        this.deferredRuns += 1;
        this.lastDeferredAt = Date.now();
        this.lastDeferredReason = deferReason;
        recordProductionDiagnostic("runtime:journal-compaction-deferred", {
          reason: deferReason,
          retryMs: this.scheduledRetryMs,
          deferredRuns: this.deferredRuns,
        }, { category: "file", severity: "info" });
        this.schedule(this.scheduledRetryMs);
        return;
      }
      void this.runNow("scheduled").finally(() => {
        this.schedule(this.intervalMs);
      });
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

  private async performRun(reason: string): Promise<JournalCompactionRunResult> {
    const startedAt = Date.now();
    const errors: Array<{ domain: string; message: string }> = [];
    let maps: MapSnapshotCompactionResult | null = null;
    let rolls: unknown = null;
    let diagnosticsFlushed = false;

    if (this.rollLogCompactionProvider) {
      try {
        rolls = await this.rollLogCompactionProvider();
      } catch (error) {
        errors.push({ domain: "rolls", message: errorMessage(error) });
      }
    }
    if (this.usersRoot) {
      try {
        maps = await compactMapSnapshots(this.usersRoot, {
          keepCount: this.mapSnapshotKeep,
          maxDirectories: this.mapDirectoriesPerRun,
          maxSnapshotsPerDirectory: this.mapSnapshotsPerDirectoryPerRun,
          now: startedAt,
          scheduledRunGate: reason === "scheduled" ? this.scheduledRunGate : undefined,
        });
        if (maps.errors) {
          errors.push({
            domain: "maps",
            message: `${maps.errors} snapshot director${maps.errors === 1 ? "y" : "ies"} could not be compacted`,
          });
        }
      } catch (error) {
        errors.push({ domain: "maps", message: errorMessage(error) });
      }
    }
    if (this.diagnosticsFlushProvider) {
      try {
        await this.diagnosticsFlushProvider();
        diagnosticsFlushed = true;
      } catch (error) {
        errors.push({ domain: "diagnostics", message: errorMessage(error) });
      }
    }

    const checkpoint = await this.writeRuntimeCheckpoint(reason, {
      maps,
      rolls,
      diagnosticsFlushed,
      errors,
    });
    if (checkpoint.error) {
      errors.push({ domain: "checkpoint", message: checkpoint.error });
    }
    const completedAt = Date.now();
    const result: JournalCompactionRunResult = {
      reason,
      startedAt,
      completedAt,
      durationMs: completedAt - startedAt,
      generation: this.generation,
      checkpointSaved: checkpoint.saved,
      checkpointBytes: checkpoint.bytes,
      checkpointCompressedBytes: checkpoint.compressedBytes,
      maps,
      rolls,
      diagnosticsFlushed,
      errors,
    };
    this.runs += 1;
    if (errors.length) this.failures += 1;
    this.lastResult = result;
    recordProductionDiagnostic(
      errors.length ? "runtime:journal-compaction-warning" : "runtime:journal-compaction-complete",
      {
        reason,
        durationMs: result.durationMs,
        generation: result.generation,
        checkpointBytes: result.checkpointCompressedBytes,
        mapSnapshotsDeleted: maps?.snapshotsDeleted || 0,
        mapSnapshotsRetired: maps?.snapshotsRetired || 0,
        mapDirectoriesCompacted: maps?.compactedDirectories || 0,
        errors: errors.length,
      },
      { category: "file", severity: errors.length ? "warn" : "info" },
    );
    return result;
  }

  private async writeRuntimeCheckpoint(
    reason: string,
    domains: Record<string, unknown>,
  ): Promise<{ saved: boolean; bytes: number; compressedBytes: number; error?: string }> {
    if (!this.checkpointPath) {
      return { saved: false, bytes: 0, compressedBytes: 0 };
    }
    try {
      const checkpoint: JournalCompactionCheckpoint = {
        schema: JOURNAL_COMPACTION_CHECKPOINT_SCHEMA,
        version: 1,
        generation: this.generation + 1,
        createdAt: Date.now(),
        reason: String(reason || "scheduled").trim().slice(0, 120) || "scheduled",
        reliableRelayJournal: this.reliableSnapshotProvider(),
        recentRollResults: this.recentRollResultsProvider
          ? this.recentRollResultsProvider()
          : [],
        productionTimeline: getProductionDiagnosticTimeline({ limit: 1200 }),
        domains,
      };
      const encoded = await compressJson(checkpoint, 4);
      await fs.promises.mkdir(path.dirname(this.checkpointPath), { recursive: true });
      await writeFileAtomically({
        targetPath: this.checkpointPath,
        transactionRoot: path.dirname(this.checkpointPath),
        buffer: encoded.compressed,
        expectedSize: encoded.compressed.length,
        recordDiagnostics: true,
        priority: "background",
        integrity: "sha256",
      });
      this.generation = checkpoint.generation;
      return {
        saved: true,
        bytes: encoded.raw.length,
        compressedBytes: encoded.compressed.length,
      };
    } catch (error) {
      return {
        saved: false,
        bytes: 0,
        compressedBytes: 0,
        error: errorMessage(error),
      };
    }
  }
}
