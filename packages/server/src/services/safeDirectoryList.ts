import fs from "fs";
import path from "path";

export interface DirectoryListEntry {
  name: string;
  size: number;
  mtime: string;
  mode: string;
  owner: string;
  group: string;
  perms: string;
}

interface PermissionAdapter {
  getEntryPermissionsAsync: (dirPath: string, entryName: string, usersRoot?: string, isDir?: boolean) => Promise<any>;
  formatPermissionEntry: (entry: any, isDir: boolean) => string;
  isPermissionsFile: (entryName: string) => boolean;
}

interface ListDirectoryForClientOptions {
  dirPath: string;
  showAll?: boolean;
  usersRoot?: string;
  permSvc: PermissionAdapter;
  statConcurrency?: number;
  rootTimeoutMs?: number;
  fileStatTimeoutMs?: number;
  dirStatTimeoutMs?: number;
  timeoutPrefix?: string;
  skipRootLstat?: boolean;
}

const DEFAULT_ROOT_TIMEOUT_MS = 5000;
const DEFAULT_FILE_STAT_TIMEOUT_MS = 1000;
const DEFAULT_DIR_STAT_TIMEOUT_MS = 500;
const DEFAULT_STAT_CONCURRENCY = 16;
const DEFAULT_LIST_QUEUE_CONCURRENCY = 2;
const DEFAULT_LIST_QUEUE_MAX = 256;
const DEFAULT_LIST_QUEUE_WAIT_MS = 30000;

type ListQueueItem = {
  label: string;
  enqueuedAt: number;
  run: () => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
};

let listQueueActive = 0;
let listQueueRejected = 0;
let listQueueCompleted = 0;
let listQueueMaxObserved = 0;
const listQueue: ListQueueItem[] = [];
const activeListItems: { label: string; startedAt: number }[] = [];

function readPositiveEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function getListQueueConcurrency(): number {
  return readPositiveEnv("TSIM_FILE_LIST_CONCURRENCY", DEFAULT_LIST_QUEUE_CONCURRENCY);
}

function getListQueueMax(): number {
  return readPositiveEnv("TSIM_FILE_LIST_MAX_QUEUE", DEFAULT_LIST_QUEUE_MAX);
}

function getListQueueWaitMs(): number {
  return readPositiveEnv("TSIM_FILE_LIST_MAX_WAIT_MS", DEFAULT_LIST_QUEUE_WAIT_MS);
}

function drainListQueue(): void {
  while (listQueueActive < getListQueueConcurrency() && listQueue.length > 0) {
    const item = listQueue.shift();
    if (!item) return;
    if (item.timer) clearTimeout(item.timer);
    item.run();
  }
}

function removeListQueueItem(item: ListQueueItem): boolean {
  const index = listQueue.indexOf(item);
  if (index < 0) return false;
  listQueue.splice(index, 1);
  return true;
}

export function runDirectoryListOperation<T>(label: string, operation: () => Promise<T>): Promise<T> {
  if (listQueueActive < getListQueueConcurrency()) {
    return startDirectoryListOperation(label, operation);
  }

  if (listQueue.length >= getListQueueMax()) {
    listQueueRejected += 1;
    return Promise.reject(makeFsCodeError("SERVER_BUSY_FILE_QUEUE", "SERVER_BUSY_FILE_QUEUE"));
  }

  return new Promise<T>((resolve, reject) => {
    const item: ListQueueItem = {
      label,
      enqueuedAt: Date.now(),
      run: () => startDirectoryListOperation(label, operation).then(resolve, reject),
      reject,
      timer: null,
    };
    item.timer = setTimeout(() => {
      if (!removeListQueueItem(item)) return;
      listQueueRejected += 1;
      reject(makeFsCodeError("SERVER_BUSY_FILE_QUEUE", "SERVER_BUSY_FILE_QUEUE"));
    }, getListQueueWaitMs());
    if (typeof item.timer.unref === "function") item.timer.unref();
    listQueue.push(item);
    listQueueMaxObserved = Math.max(listQueueMaxObserved, listQueue.length);
  });
}

async function startDirectoryListOperation<T>(label: string, operation: () => Promise<T>): Promise<T> {
  listQueueActive += 1;
  const activeItem = { label, startedAt: Date.now() };
  activeListItems.push(activeItem);
  try {
    const result = await operation();
    listQueueCompleted += 1;
    return result;
  } finally {
    listQueueActive = Math.max(0, listQueueActive - 1);
    const activeIndex = activeListItems.indexOf(activeItem);
    if (activeIndex >= 0) activeListItems.splice(activeIndex, 1);
    drainListQueue();
  }
}

export function getDirectoryListQueueState() {
  return {
    active: listQueueActive,
    queued: listQueue.length,
    rejected: listQueueRejected,
    completed: listQueueCompleted,
    maxObservedQueue: listQueueMaxObserved,
    concurrency: getListQueueConcurrency(),
    maxQueue: getListQueueMax(),
    maxWaitMs: getListQueueWaitMs(),
    oldestQueuedMs: listQueue.length ? Date.now() - listQueue[0].enqueuedAt : 0,
    activeLabels: activeListItems.slice(0, 10).map((item) => item.label),
    activeAgesMs: activeListItems.slice(0, 10).map((item) => Date.now() - item.startedAt),
    labels: listQueue.slice(0, 10).map((item) => item.label),
  };
}

export function makeFsCodeError(code: string, message: string, targetPath?: string): Error {
  const err: any = new Error(message || code);
  err.code = code;
  if (targetPath) err.path = targetPath;
  return err;
}

export function getFsErrorCode(error: any): string {
  const directCode = String(error?.code || "").trim().toUpperCase();
  if (directCode) return directCode;

  const message = String(error?.message || error || "").trim().toUpperCase();
  if (!message) return "";
  if (message.indexOf("ENOENT") >= 0) return "ENOENT";
  if (message.indexOf("ENOTDIR") >= 0) return "ENOTDIR";
  if (message.indexOf("EACCES") >= 0) return "EACCES";
  if (message.indexOf("EPERM") >= 0) return "EPERM";
  return "";
}

export function getDirectoryListErrorCode(error: any): string {
  const message = String(error?.message || error || "").trim();
  if (
    message === "FILE_LIST_TIMEOUT" ||
    message.indexOf("FILE_LIST_TIMEOUT:") === 0 ||
    message.indexOf("FLS_TIMEOUT:") === 0 ||
    message.indexOf("DIR_LIST_TIMEOUT:") === 0
  ) {
    return "FILE_LIST_TIMEOUT";
  }

  const fsCode = getFsErrorCode(error);
  if (fsCode === "ENOENT") return "DIR_NOT_FOUND";
  if (fsCode === "ENOTDIR") return "NOT_A_DIRECTORY";
  if (fsCode === "EACCES" || fsCode === "EPERM") return "PERMISSION_DENIED";
  if (fsCode === "SERVER_BUSY_FILE_QUEUE") return "SERVER_BUSY_FILE_QUEUE";
  return "INTERNAL_ERROR";
}

export function isExpectedDirectoryListError(error: any): boolean {
  return getDirectoryListErrorCode(error) !== "INTERNAL_ERROR";
}

export function getShortDirectoryListError(error: any): string {
  const code = getDirectoryListErrorCode(error);
  const message = String(error?.message || error || "").trim();
  return message ? `${code}: ${message}` : code;
}

export async function withFsTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
  timeoutPrefix = "DIR_LIST_TIMEOUT"
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${timeoutPrefix}:${label}`)), Math.max(1, timeoutMs));
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const cappedLimit = Math.max(1, Math.min(Math.floor(limit) || DEFAULT_STAT_CONCURRENCY, items.length || 1));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const workers = Array.from({ length: cappedLimit }, async () => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  });

  await Promise.all(workers);
  return results;
}

export async function listDirectoryForClient(options: ListDirectoryForClientOptions): Promise<DirectoryListEntry[]> {
  const dirPath = options.dirPath;
  const permSvc = options.permSvc;
  const usersRoot = options.usersRoot;
  const showAll = !!options.showAll;
  const timeoutPrefix = options.timeoutPrefix || "DIR_LIST_TIMEOUT";
  const rootTimeoutMs = Math.max(1000, Number(options.rootTimeoutMs) || DEFAULT_ROOT_TIMEOUT_MS);
  const statConcurrency = Math.max(1, Number(options.statConcurrency) || DEFAULT_STAT_CONCURRENCY);
  const fileStatTimeoutMs = Math.max(100, Number(options.fileStatTimeoutMs) || DEFAULT_FILE_STAT_TIMEOUT_MS);
  const dirStatTimeoutMs = Math.max(100, Number(options.dirStatTimeoutMs) || DEFAULT_DIR_STAT_TIMEOUT_MS);

  if (!options.skipRootLstat) {
    const targetStat = await withFsTimeout(fs.promises.lstat(dirPath), rootTimeoutMs, "root-lstat", timeoutPrefix);
    if (!targetStat.isDirectory()) {
      throw makeFsCodeError("ENOTDIR", "Not a directory", dirPath);
    }
  }

  const entries = await withFsTimeout(fs.promises.readdir(dirPath, { withFileTypes: true }), rootTimeoutMs, "root-readdir", timeoutPrefix);
  const visibleEntries = entries.filter((entry) => (showAll || !entry.name.startsWith(".")) && !permSvc.isPermissionsFile(entry.name));
  const result = await mapWithConcurrency(visibleEntries, statConcurrency, async (entry): Promise<DirectoryListEntry> => {
    const isDir = entry.isDirectory();
    const entryPerms = await permSvc.getEntryPermissionsAsync(dirPath, entry.name, usersRoot, isDir);
    let size = 0;
    let mtime = "";

    try {
      const stat = await withFsTimeout(
        fs.promises.stat(path.join(dirPath, entry.name)),
        isDir ? dirStatTimeoutMs : fileStatTimeoutMs,
        isDir ? "entry-dir-stat" : "entry-file-stat",
        timeoutPrefix
      );
      if (!isDir) {
        size = Number(stat.size || 0) || 0;
      }
      mtime = stat.mtime ? stat.mtime.toISOString() : "";
    } catch {
      // Metadata is best-effort so a slow or vanished child entry does not fail the directory listing.
    }

    return {
      name: isDir ? `${entry.name}/` : entry.name,
      size,
      mtime,
      mode: entryPerms.mode,
      owner: entryPerms.owner,
      group: entryPerms.group,
      perms: permSvc.formatPermissionEntry(entryPerms, isDir),
    };
  });

  result.sort((a, b) => {
    const aDir = a.name.endsWith("/") ? 0 : 1;
    const bDir = b.name.endsWith("/") ? 0 : 1;
    if (aDir !== bDir) return aDir - bDir;
    return a.name.localeCompare(b.name);
  });

  return result;
}
