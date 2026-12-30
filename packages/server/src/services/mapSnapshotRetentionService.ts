import path from "path";
import { getAtomicFileStorageState } from "./atomicFileWrite";
import { compactMapSnapshotDirectory } from "./journalCompactionService";
import { recordProductionDiagnostic } from "./productionDiagnosticTimeline";

const DEFAULT_KEEP_COUNT = 10;
const DEFAULT_DELAY_MS = 1000;
const CRITICAL_IDLE_WAIT_MS = 15_000;
const RETENTION_DELETE_BATCH = 16;
const RETENTION_CONTINUATION_DELAY_MS = 15_000;

export function getMapSnapshotRetentionCapabilities() {
  return { version: 1, managedByServer: true, keepCount: DEFAULT_KEEP_COUNT, uploadBatchLimit: RETENTION_DELETE_BATCH };
}

export type MapSnapshotRetentionTarget = {
  mode: "draft" | "live";
  gameId: string;
  snapshotsDirectory: string;
};

export type MapSnapshotRetentionOptions = {
  keepCount?: number;
  delayMs?: number;
};

const pendingRetention = new Map<string, Promise<unknown>>();
const rerunRequested = new Set<string>();
let retentionTail: Promise<unknown> = Promise.resolve();

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, ms));
    try { (timer as any).unref?.(); } catch {}
  });
}

function activeCriticalWrites(): number {
  const priorities = getAtomicFileStorageState().activeWritesByPriority;
  return Math.max(0, Number(priorities?.critical) || 0);
}

async function waitForCriticalWrites(): Promise<void> {
  const deadline = Date.now() + CRITICAL_IDLE_WAIT_MS;
  while (activeCriticalWrites() > 0 && Date.now() < deadline) {
    await delay(250);
  }
}

export function resolveMapSnapshotRetentionTarget(
  relDirValue: unknown,
  filenameValue: unknown,
  targetDirectoryValue: unknown,
): MapSnapshotRetentionTarget | null {
  const relDir = String(relDirValue || "")
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/{2,}/g, "/");
  const filename = String(filenameValue || "").trim();
  const targetDirectory = String(targetDirectoryValue || "").trim();
  const match = /^public_html\/ttrpg-map\/(draft-v1|live-v3)\/([^/]+)\/snapshots$/i.exec(relDir);
  if (!match || !targetDirectory) return null;
  const mode = match[1].toLowerCase() === "draft-v1" ? "draft" : "live";
  const expectedFilename = mode === "draft"
    ? /^draft-r\d+-t\d+\.json$/i
    : /^live-r\d+-t\d+\.json$/i;
  if (!expectedFilename.test(filename)) return null;
  return {
    mode,
    gameId: match[2],
    snapshotsDirectory: path.resolve(targetDirectory),
  };
}

export function scheduleMapSnapshotRetention(
  target: MapSnapshotRetentionTarget,
  options: MapSnapshotRetentionOptions = {},
): Promise<unknown> {
  const key = path.resolve(target.snapshotsDirectory).toLowerCase();
  const existing = pendingRetention.get(key);
  if (existing) {
    rerunRequested.add(key);
    return existing;
  }
  const keepCount = Math.max(2, Math.min(100, Math.floor(Number(options.keepCount) || DEFAULT_KEEP_COUNT)));
  const requestedDelayMs = Number(options.delayMs);
  const delayMs = Math.max(0, Math.min(
    30_000,
    Math.floor(Number.isFinite(requestedDelayMs) ? requestedDelayMs : DEFAULT_DELAY_MS),
  ));
  const scheduled = delay(delayMs).then(() => {
    const run = retentionTail.catch(() => undefined).then(async () => {
      rerunRequested.delete(key);
      await waitForCriticalWrites();
      const result = await compactMapSnapshotDirectory(
        target.snapshotsDirectory,
        target.mode,
        target.gameId,
        keepCount,
        Date.now(),
        { maxDeleteCount: RETENTION_DELETE_BATCH },
      );
      const passes = 1;
      const deleted = result.deleted;
      const retired = result.retired;
      const retained = result.retained;
      const bytesBefore = result.bytesBefore;
      const bytesAfter = result.bytesAfter;
      if (deleted > 0 || retired > 0) {
        recordProductionDiagnostic("maps:snapshot-retention-complete", {
          mode: target.mode,
          gameId: target.gameId,
          passes,
          deleted,
          retired,
          retained,
          bytesBefore,
          bytesAfter,
        }, { category: "file", severity: "info" });
      }
      return { passes, deleted, retired, retained, bytesBefore, bytesAfter };
    });
    retentionTail = run.catch(() => undefined);
    return run;
  }).catch((error) => {
    recordProductionDiagnostic("maps:snapshot-retention-failed", {
      mode: target.mode,
      gameId: target.gameId,
      code: String((error as NodeJS.ErrnoException)?.code || "SNAPSHOT_RETENTION_FAILED"),
      message: String(error instanceof Error ? error.message : error || "unknown error").slice(0, 300),
    }, { category: "file", severity: "warn" });
    throw error;
  }).finally(() => {
    const shouldContinue = rerunRequested.delete(key);
    pendingRetention.delete(key);
    if (shouldContinue) {
      void scheduleMapSnapshotRetention(target, {
        keepCount,
        delayMs: Math.max(delayMs, RETENTION_CONTINUATION_DELAY_MS),
      }).catch(() => undefined);
    }
  });
  pendingRetention.set(key, scheduled);
  return scheduled;
}

export function scheduleMapSnapshotRetentionForUpload(
  relDir: unknown,
  filename: unknown,
  targetDirectory: unknown,
): Promise<unknown> | null {
  const target = resolveMapSnapshotRetentionTarget(relDir, filename, targetDirectory);
  return target ? scheduleMapSnapshotRetention(target) : null;
}
