// @ts-nocheck
import type { Request, Response, NextFunction, RequestHandler } from "express";
import { recordProductionDiagnostic } from "./productionDiagnosticTimeline";

type QueueItem = {
  operationId: string;
  label: string;
  priority: PublicFileOperationPriority;
  enqueuedAt: number;
  start: () => void;
  reject: () => void;
  timer: NodeJS.Timeout | null;
  roomId?: string;
  appId?: string;
  scopeKey?: string;
};

type ActiveQueueItem = {
  operationId: string;
  label: string;
  priority: PublicFileOperationPriority;
  startedAt: number;
  roomId?: string;
  appId?: string;
  scopeKey?: string;
};

export type WebSocketFileOperationScope = {
  roomId?: string;
  appId?: string;
};

export type PublicFileOperationPriority = "critical" | "normal" | "background";

export type PublicFileOperationOptions = {
  priority?: PublicFileOperationPriority;
};

export type PublicFileOperationGateOptions = {
  resolvePriority?: (req: Request) => PublicFileOperationPriority | undefined;
};

const DEFAULT_CONCURRENCY = 1;
const DEFAULT_MAX_QUEUE = 256;
const DEFAULT_MAX_WAIT_MS = 120000;
const DEFAULT_MAX_ACTIVE_MS = 600000;

let active = 0;
let rejected = 0;
let completed = 0;
let timedOut = 0;
let maxObservedQueue = 0;
const queue: QueueItem[] = [];
const activeItems: ActiveQueueItem[] = [];

let wsActive = 0;
let wsRejected = 0;
let wsCompleted = 0;
let wsTimedOut = 0;
let wsMaxObservedQueue = 0;
const wsQueue: QueueItem[] = [];
const wsActiveItems: ActiveQueueItem[] = [];
const wsActiveByRoom = new Map<string, number>();
const wsActiveByScope = new Map<string, number>();
let wsLastRoom = "";
let wsLastScope = "";
let diagnosticOperationSequence = 0;

export class PublicFileOperationQueueError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message?: string) {
    super(message || code);
    this.name = "PublicFileOperationQueueError";
    this.status = status;
    this.code = code;
  }
}

function readPositiveEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function getConcurrency(): number {
  return readPositiveEnv("TSIM_PUBLIC_FILE_OP_CONCURRENCY", DEFAULT_CONCURRENCY);
}

function getCriticalConcurrency(): number {
  return readPositiveEnv("TSIM_PUBLIC_FILE_OP_CRITICAL_CONCURRENCY", 1);
}

function getMaxQueue(): number {
  return readPositiveEnv("TSIM_PUBLIC_FILE_OP_MAX_QUEUE", DEFAULT_MAX_QUEUE);
}

function getMaxWaitMs(): number {
  return readPositiveEnv("TSIM_PUBLIC_FILE_OP_MAX_WAIT_MS", DEFAULT_MAX_WAIT_MS);
}

function getMaxActiveMs(): number {
  return readPositiveEnv("TSIM_PUBLIC_FILE_OP_MAX_ACTIVE_MS", DEFAULT_MAX_ACTIVE_MS);
}

function getWsConcurrency(): number {
  return readPositiveEnv("TSIM_WS_FILE_OP_CONCURRENCY", 4);
}

function getWsMaxQueue(): number {
  return readPositiveEnv("TSIM_WS_FILE_OP_MAX_QUEUE", getMaxQueue());
}

function getWsMaxWaitMs(): number {
  return readPositiveEnv("TSIM_WS_FILE_OP_MAX_WAIT_MS", getMaxWaitMs());
}

function getWsMaxActiveMs(): number {
  return readPositiveEnv("TSIM_WS_FILE_OP_MAX_ACTIVE_MS", getMaxActiveMs());
}

function getWsMaxQueuePerRoom(): number {
  return readPositiveEnv("TSIM_WS_FILE_OP_MAX_QUEUE_PER_ROOM", 32);
}

function getWsMaxQueuePerApp(): number {
  return readPositiveEnv("TSIM_WS_FILE_OP_MAX_QUEUE_PER_APP", 16);
}

function normalizeScopePart(value: unknown, fallback: string): string {
  const normalized = String(value == null ? "" : value)
    .trim()
    .toLocaleLowerCase("en-US")
    .replace(/[^a-z0-9._:/-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
  return normalized || fallback;
}

function normalizeWebSocketScope(scope?: WebSocketFileOperationScope) {
  const roomId = normalizeScopePart(scope?.roomId, "__unscoped__");
  const appId = normalizeScopePart(scope?.appId, "files");
  return { roomId, appId, scopeKey: `${roomId}|${appId}` };
}

function bumpCount(map: Map<string, number>, key: string, delta: number): void {
  const next = Math.max(0, (map.get(key) || 0) + delta);
  if (next) map.set(key, next);
  else map.delete(key);
}

function createOperationId(lane: "http" | "public" | "websocket"): string {
  diagnosticOperationSequence += 1;
  return `${lane}-${Date.now().toString(36)}-${diagnosticOperationSequence.toString(36)}`;
}

function diagnosticErrorCode(error: unknown): string {
  return String((error as any)?.code || (error as any)?.name || "UNKNOWN").trim().slice(0, 100);
}

function recordFileQueueEvent(
  event: string,
  lane: "http" | "public" | "websocket",
  operationId: string,
  label: string,
  details: Record<string, unknown> = {},
  severity?: "info" | "warn" | "error",
): void {
  recordProductionDiagnostic(event, {
    lane,
    operationId,
    label: String(label || "unknown").slice(0, 120),
    ...details,
  }, {
    category: event.startsWith("queue:") ? "queue" : "file",
    correlationId: `file:${operationId}`,
    severity,
  });
}

function shouldTraceHttpOperation(label: string, details: Record<string, unknown>): boolean {
  if (String(label || "").toUpperCase() !== "TERNING:FDOWNLOAD") return true;
  return Boolean(details.wasQueued) ||
    Number(details.waitMs || 0) >= 25 ||
    Number(details.durationMs || 0) >= 250 ||
    Number(details.statusCode || 0) >= 400;
}

function normalizePriority(value: unknown): PublicFileOperationPriority {
  const normalized = String(Array.isArray(value) ? value[0] : value || "")
    .trim()
    .toLocaleLowerCase("en-US");
  if (normalized === "critical" || normalized === "background") return normalized;
  return "normal";
}

function readRequestPriority(req: Request): PublicFileOperationPriority {
  return normalizePriority(
    req.query?.priority ||
    (typeof req.header === "function" ? req.header("x-tsim-file-priority") : ""),
  );
}

function priorityRank(item: QueueItem, now = Date.now()): number {
  const waitedMs = Math.max(0, now - item.enqueuedAt);
  if (item.priority === "critical") return 0;
  if (item.priority === "normal") return waitedMs >= 60000 ? 0 : 1;
  if (waitedMs >= 90000) return 0;
  if (waitedMs >= 30000) return 1;
  return 2;
}

function selectNextQueueIndex(items: QueueItem[]): number {
  if (!items.length) return -1;
  const now = Date.now();
  let selectedIndex = 0;
  let selectedRank = priorityRank(items[0], now);
  for (let index = 1; index < items.length; index += 1) {
    const candidateRank = priorityRank(items[index], now);
    if (candidateRank < selectedRank) {
      selectedIndex = index;
      selectedRank = candidateRank;
    }
  }
  return selectedIndex;
}

function activePriorityCount(priority: PublicFileOperationPriority): number {
  return activeItems.reduce((count, item) => count + (item.priority === priority ? 1 : 0), 0);
}

function canStartPriority(priority: PublicFileOperationPriority): boolean {
  if (priority === "critical") {
    return activePriorityCount("critical") < getCriticalConcurrency();
  }
  return activeItems.reduce((count, item) => count + (item.priority === "critical" ? 0 : 1), 0) < getConcurrency();
}

function selectNextStartableQueueIndex(items: QueueItem[]): number {
  const startable = items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => canStartPriority(item.priority));
  if (!startable.length) return -1;
  const selected = selectNextQueueIndex(startable.map(({ item }) => item));
  return selected < 0 ? -1 : startable[selected].index;
}

function drainQueue(): void {
  while (queue.length > 0) {
    const selectedIndex = selectNextStartableQueueIndex(queue);
    if (selectedIndex < 0) return;
    const [item] = selectedIndex >= 0 ? queue.splice(selectedIndex, 1) : [];
    if (!item) return;
    if (item.timer) clearTimeout(item.timer);
    item.start();
  }
}

function removeQueued(item: QueueItem): boolean {
  const index = queue.indexOf(item);
  if (index < 0) return false;
  queue.splice(index, 1);
  return true;
}

function drainWsQueue(): void {
  while (wsActive < getWsConcurrency() && wsQueue.length > 0) {
    let selectedIndex = 0;
    for (let index = 1; index < wsQueue.length; index += 1) {
      const candidate = wsQueue[index];
      const selected = wsQueue[selectedIndex];
      const roomActiveDiff = (wsActiveByRoom.get(candidate.roomId || "__unscoped__") || 0)
        - (wsActiveByRoom.get(selected.roomId || "__unscoped__") || 0);
      if (roomActiveDiff < 0) {
        selectedIndex = index;
        continue;
      }
      if (roomActiveDiff > 0) continue;
      const candidateRoomRepeat = candidate.roomId === wsLastRoom;
      const selectedRoomRepeat = selected.roomId === wsLastRoom;
      if (selectedRoomRepeat && !candidateRoomRepeat) {
        selectedIndex = index;
        continue;
      }
      if (candidateRoomRepeat && !selectedRoomRepeat) continue;
      const scopeActiveDiff = (wsActiveByScope.get(candidate.scopeKey || "") || 0)
        - (wsActiveByScope.get(selected.scopeKey || "") || 0);
      if (scopeActiveDiff < 0) {
        selectedIndex = index;
        continue;
      }
      if (scopeActiveDiff > 0) continue;
      const candidateScopeRepeat = candidate.scopeKey === wsLastScope;
      const selectedScopeRepeat = selected.scopeKey === wsLastScope;
      if (selectedScopeRepeat && !candidateScopeRepeat) selectedIndex = index;
    }
    const [item] = wsQueue.splice(selectedIndex, 1);
    if (!item) return;
    if (item.timer) clearTimeout(item.timer);
    wsLastRoom = item.roomId || "__unscoped__";
    wsLastScope = item.scopeKey || "";
    item.start();
  }
}

function removeQueuedWs(item: QueueItem): boolean {
  const index = wsQueue.indexOf(item);
  if (index < 0) return false;
  wsQueue.splice(index, 1);
  return true;
}

function sendBusy(res: Response, message: string): void {
  if (res.headersSent) return;
  res.status(503).type("text/plain").send(message);
}

export function publicFileOperationGate(
  label: string,
  options: PublicFileOperationGateOptions = {},
): RequestHandler {
  return function publicFileOperationGateMiddleware(req: Request, res: Response, next: NextFunction) {
    const operationId = createOperationId("http");
    const enqueuedAt = Date.now();
    const priority = normalizePriority(options.resolvePriority?.(req) || readRequestPriority(req));
    let released = false;
    let started = false;
    let wasQueued = false;
    let timedOutOperation = false;
    let cancelled = false;
    let item: QueueItem | null = null;
    let activeItem: ActiveQueueItem | null = null;
    let activeTimer: NodeJS.Timeout | null = null;

    const release = () => {
      if (released || !started) return;
      released = true;
      if (activeTimer) clearTimeout(activeTimer);
      activeTimer = null;
      active = Math.max(0, active - 1);
      const activeIndex = activeItem ? activeItems.indexOf(activeItem) : -1;
      if (activeIndex >= 0) activeItems.splice(activeIndex, 1);
      completed += 1;
      const durationMs = activeItem ? Math.max(0, Date.now() - activeItem.startedAt) : 0;
      const diagnosticDetails = {
        outcome: timedOutOperation ? "timeout" : res.statusCode >= 400 ? "error" : "complete",
        priority,
        statusCode: res.statusCode,
        waitMs: activeItem ? Math.max(0, activeItem.startedAt - enqueuedAt) : 0,
        durationMs,
        wasQueued,
        active,
        queued: queue.length,
      };
      if (shouldTraceHttpOperation(label, diagnosticDetails)) {
        recordFileQueueEvent("file:operation-complete", "http", operationId, label, diagnosticDetails,
          timedOutOperation || res.statusCode >= 500 ? "error" : res.statusCode >= 400 || durationMs >= 1000 ? "warn" : "info");
      }
      drainQueue();
    };

    const cancelQueued = () => {
      if (started) { release(); return; }
      if (cancelled) return;
      cancelled = true;
      if (item) {
        removeQueued(item);
        if (item.timer) clearTimeout(item.timer);
      }
      recordFileQueueEvent("queue:file-operation-cancelled", "http", operationId, label, {
        priority, waitMs: Math.max(0, Date.now() - enqueuedAt), active, queued: queue.length,
      }, "warn");
      // Upload parsing may already have created a temporary file. Let the route clean it.
      next(new PublicFileOperationQueueError(499, "CLIENT_DISCONNECTED"));
    };
    const transportClosed = () => !!(req.aborted || res.destroyed || res.writableEnded);
    res.once("close", cancelQueued);
    req.once("aborted", cancelQueued);
    req.once("close", () => {
      // A fully received IncomingMessage closes normally while storage is still running.
      if (req.aborted || req.complete !== true) cancelQueued();
    });

    const start = () => {
      if (cancelled || transportClosed()) { cancelQueued(); return; }
      started = true;
      active += 1;
      activeItem = { operationId, label, priority, startedAt: Date.now() };
      activeItems.push(activeItem);
      const diagnosticDetails = {
        priority,
        waitMs: Math.max(0, activeItem.startedAt - enqueuedAt),
        wasQueued,
        active,
        queued: queue.length,
      };
      if (shouldTraceHttpOperation(label, diagnosticDetails)) {
        recordFileQueueEvent("file:operation-start", "http", operationId, label, diagnosticDetails);
      }
      activeTimer = setTimeout(() => {
        if (released) return;
        timedOut += 1;
        timedOutOperation = true;
        if (!res.headersSent) {
          res.status(504).type("text/plain").send("FILE_OPERATION_TIMEOUT");
        } else {
          res.destroy(new Error("FILE_OPERATION_TIMEOUT"));
        }
        req.destroy(new Error("FILE_OPERATION_TIMEOUT"));
        release();
      }, getMaxActiveMs());
      if (typeof activeTimer.unref === "function") activeTimer.unref();
      res.once("finish", release);
      res.once("close", release);
      req.once("aborted", release);
      next();
    };

    if (transportClosed()) { cancelQueued(); return; }
    if (canStartPriority(priority)) {
      start();
      return;
    }

    if (queue.length >= getMaxQueue()) {
      rejected += 1;
      recordFileQueueEvent("queue:file-operation-rejected", "http", operationId, label, {
        code: "SERVER_BUSY_FILE_QUEUE",
        priority,
        active,
        queued: queue.length,
        maxQueue: getMaxQueue(),
      }, "warn");
      sendBusy(res, "SERVER_BUSY_FILE_QUEUE");
      return;
    }

    item = {
      operationId,
      label,
      priority,
      enqueuedAt,
      start,
      reject: () => {
        rejected += 1;
        recordFileQueueEvent("queue:file-operation-expired", "http", operationId, label, {
          code: "SERVER_BUSY_FILE_QUEUE",
          priority,
          waitMs: Math.max(0, Date.now() - enqueuedAt),
          active,
          queued: queue.length,
        }, "warn");
        sendBusy(res, "SERVER_BUSY_FILE_QUEUE");
      },
      timer: null,
    };
    wasQueued = true;
    item.timer = setTimeout(() => {
      if (item && removeQueued(item)) item.reject();
    }, getMaxWaitMs());
    if (typeof item.timer.unref === "function") item.timer.unref();
    queue.push(item);
    maxObservedQueue = Math.max(maxObservedQueue, queue.length);
    recordFileQueueEvent("queue:file-operation-queued", "http", operationId, label, {
      priority,
      active,
      queued: queue.length,
      maxQueue: getMaxQueue(),
    }, queue.length >= Math.max(1, Math.floor(getMaxQueue() * 0.75)) ? "warn" : "info");

  };
}

export function runPublicFileOperation<T>(
  label: string,
  operation: () => Promise<T>,
  options: PublicFileOperationOptions = {},
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const operationId = createOperationId("public");
    const enqueuedAt = Date.now();
    const priority = normalizePriority(options.priority);
    let released = false;
    let settled = false;
    let started = false;
    let item: QueueItem | null = null;
    let activeItem: ActiveQueueItem | null = null;
    let activeTimer: NodeJS.Timeout | null = null;

    const release = () => {
      if (released || !started) return;
      released = true;
      if (activeTimer) clearTimeout(activeTimer);
      activeTimer = null;
      active = Math.max(0, active - 1);
      const activeIndex = activeItem ? activeItems.indexOf(activeItem) : -1;
      if (activeIndex >= 0) activeItems.splice(activeIndex, 1);
      completed += 1;
      drainQueue();
    };

    const fail = (err: any) => {
      if (settled) return;
      settled = true;
      const durationMs = activeItem ? Math.max(0, Date.now() - activeItem.startedAt) : 0;
      recordFileQueueEvent("file:operation-failed", "public", operationId, label, {
        code: diagnosticErrorCode(err),
        priority,
        waitMs: activeItem ? Math.max(0, activeItem.startedAt - enqueuedAt) : 0,
        durationMs,
        active,
        queued: queue.length,
      }, "error");
      release();
      reject(err);
    };

    const pass = (value: T) => {
      if (settled) return;
      settled = true;
      const durationMs = activeItem ? Math.max(0, Date.now() - activeItem.startedAt) : 0;
      recordFileQueueEvent("file:operation-complete", "public", operationId, label, {
        outcome: "complete",
        priority,
        waitMs: activeItem ? Math.max(0, activeItem.startedAt - enqueuedAt) : 0,
        durationMs,
        active,
        queued: queue.length,
      }, durationMs >= 1000 ? "warn" : "info");
      release();
      resolve(value);
    };

    const start = () => {
      started = true;
      active += 1;
      activeItem = { operationId, label, priority, startedAt: Date.now() };
      activeItems.push(activeItem);
      recordFileQueueEvent("file:operation-start", "public", operationId, label, {
        priority,
        waitMs: Math.max(0, activeItem.startedAt - enqueuedAt),
        active,
        queued: queue.length,
      });
      activeTimer = setTimeout(() => {
        timedOut += 1;
        fail(new PublicFileOperationQueueError(504, "FILE_OPERATION_TIMEOUT"));
      }, getMaxActiveMs());
      if (typeof activeTimer.unref === "function") activeTimer.unref();
      Promise.resolve()
        .then(operation)
        .then(pass)
        .catch(fail);
    };

    if (canStartPriority(priority)) {
      start();
      return;
    }

    if (queue.length >= getMaxQueue()) {
      rejected += 1;
      recordFileQueueEvent("queue:file-operation-rejected", "public", operationId, label, {
        code: "SERVER_BUSY_FILE_QUEUE",
        priority,
        active,
        queued: queue.length,
        maxQueue: getMaxQueue(),
      }, "warn");
      reject(new PublicFileOperationQueueError(503, "SERVER_BUSY_FILE_QUEUE"));
      return;
    }

    item = {
      operationId,
      label,
      priority,
      enqueuedAt,
      start,
      reject: () => {
        rejected += 1;
        recordFileQueueEvent("queue:file-operation-expired", "public", operationId, label, {
          code: "SERVER_BUSY_FILE_QUEUE",
          priority,
          waitMs: Math.max(0, Date.now() - enqueuedAt),
          active,
          queued: queue.length,
        }, "warn");
        reject(new PublicFileOperationQueueError(503, "SERVER_BUSY_FILE_QUEUE"));
      },
      timer: null,
    };
    item.timer = setTimeout(() => {
      if (item && removeQueued(item)) item.reject();
    }, getMaxWaitMs());
    if (typeof item.timer.unref === "function") item.timer.unref();
    queue.push(item);
    maxObservedQueue = Math.max(maxObservedQueue, queue.length);
    recordFileQueueEvent("queue:file-operation-queued", "public", operationId, label, {
      priority,
      active,
      queued: queue.length,
      maxQueue: getMaxQueue(),
    }, queue.length >= Math.max(1, Math.floor(getMaxQueue() * 0.75)) ? "warn" : "info");
  });
}

export function runWebSocketFileOperation<T>(
  label: string,
  operation: () => Promise<T>,
  scope?: WebSocketFileOperationScope,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const operationId = createOperationId("websocket");
    const enqueuedAt = Date.now();
    const priority: PublicFileOperationPriority = "normal";
    let released = false;
    let settled = false;
    let started = false;
    let item: QueueItem | null = null;
    let activeItem: ActiveQueueItem | null = null;
    let activeTimer: NodeJS.Timeout | null = null;
    const normalizedScope = normalizeWebSocketScope(scope);

    const release = () => {
      if (released || !started) return;
      released = true;
      if (activeTimer) clearTimeout(activeTimer);
      activeTimer = null;
      wsActive = Math.max(0, wsActive - 1);
      bumpCount(wsActiveByRoom, normalizedScope.roomId, -1);
      bumpCount(wsActiveByScope, normalizedScope.scopeKey, -1);
      const activeIndex = activeItem ? wsActiveItems.indexOf(activeItem) : -1;
      if (activeIndex >= 0) wsActiveItems.splice(activeIndex, 1);
      wsCompleted += 1;
      drainWsQueue();
    };

    const fail = (err: any) => {
      if (settled) return;
      settled = true;
      const durationMs = activeItem ? Math.max(0, Date.now() - activeItem.startedAt) : 0;
      recordFileQueueEvent("file:operation-failed", "websocket", operationId, label, {
        code: diagnosticErrorCode(err),
        waitMs: activeItem ? Math.max(0, activeItem.startedAt - enqueuedAt) : 0,
        durationMs,
        active: wsActive,
        queued: wsQueue.length,
      }, "error");
      release();
      reject(err);
    };

    const pass = (value: T) => {
      if (settled) return;
      settled = true;
      const durationMs = activeItem ? Math.max(0, Date.now() - activeItem.startedAt) : 0;
      recordFileQueueEvent("file:operation-complete", "websocket", operationId, label, {
        outcome: "complete",
        waitMs: activeItem ? Math.max(0, activeItem.startedAt - enqueuedAt) : 0,
        durationMs,
        active: wsActive,
        queued: wsQueue.length,
      }, durationMs >= 1000 ? "warn" : "info");
      release();
      resolve(value);
    };

    const start = () => {
      started = true;
      wsActive += 1;
      bumpCount(wsActiveByRoom, normalizedScope.roomId, 1);
      bumpCount(wsActiveByScope, normalizedScope.scopeKey, 1);
      wsLastRoom = normalizedScope.roomId;
      wsLastScope = normalizedScope.scopeKey;
      activeItem = { operationId, label, priority, startedAt: Date.now(), ...normalizedScope };
      wsActiveItems.push(activeItem);
      recordFileQueueEvent("file:operation-start", "websocket", operationId, label, {
        waitMs: Math.max(0, activeItem.startedAt - enqueuedAt),
        active: wsActive,
        queued: wsQueue.length,
        roomId: normalizedScope.roomId,
        appId: normalizedScope.appId,
      });
      activeTimer = setTimeout(() => {
        wsTimedOut += 1;
        fail(new PublicFileOperationQueueError(504, "FILE_OPERATION_TIMEOUT"));
      }, getWsMaxActiveMs());
      if (typeof activeTimer.unref === "function") activeTimer.unref();
      Promise.resolve()
        .then(operation)
        .then(pass)
        .catch(fail);
    };

    if (wsActive < getWsConcurrency()) {
      start();
      return;
    }

    if (wsQueue.length >= getWsMaxQueue()) {
      wsRejected += 1;
      recordFileQueueEvent("queue:file-operation-rejected", "websocket", operationId, label, {
        code: "SERVER_BUSY_FILE_QUEUE",
        active: wsActive,
        queued: wsQueue.length,
        maxQueue: getWsMaxQueue(),
      }, "warn");
      reject(new PublicFileOperationQueueError(503, "SERVER_BUSY_FILE_QUEUE"));
      return;
    }

    const queuedForRoom = wsQueue.filter((queuedItem) => queuedItem.roomId === normalizedScope.roomId).length;
    const queuedForScope = wsQueue.filter((queuedItem) => queuedItem.scopeKey === normalizedScope.scopeKey).length;
    if (queuedForRoom >= getWsMaxQueuePerRoom() || queuedForScope >= getWsMaxQueuePerApp()) {
      wsRejected += 1;
      const code = queuedForScope >= getWsMaxQueuePerApp()
        ? "SERVER_BUSY_FILES_APP_QUEUE"
        : "SERVER_BUSY_FILES_ROOM_QUEUE";
      recordFileQueueEvent("queue:file-operation-rejected", "websocket", operationId, label, {
        code,
        active: wsActive,
        queued: wsQueue.length,
        queuedForRoom,
        queuedForScope,
        roomId: normalizedScope.roomId,
        appId: normalizedScope.appId,
      }, "warn");
      reject(new PublicFileOperationQueueError(503, code));
      return;
    }

    item = {
      operationId,
      label,
      priority,
      enqueuedAt,
      start,
      reject: () => {
        wsRejected += 1;
        recordFileQueueEvent("queue:file-operation-expired", "websocket", operationId, label, {
          code: "SERVER_BUSY_FILE_QUEUE",
          waitMs: Math.max(0, Date.now() - enqueuedAt),
          active: wsActive,
          queued: wsQueue.length,
        }, "warn");
        reject(new PublicFileOperationQueueError(503, "SERVER_BUSY_FILE_QUEUE"));
      },
      timer: null,
      ...normalizedScope,
    };
    item.timer = setTimeout(() => {
      if (item && removeQueuedWs(item)) item.reject();
    }, getWsMaxWaitMs());
    if (typeof item.timer.unref === "function") item.timer.unref();
    wsQueue.push(item);
    wsMaxObservedQueue = Math.max(wsMaxObservedQueue, wsQueue.length);
    recordFileQueueEvent("queue:file-operation-queued", "websocket", operationId, label, {
      active: wsActive,
      queued: wsQueue.length,
      maxQueue: getWsMaxQueue(),
      roomId: normalizedScope.roomId,
      appId: normalizedScope.appId,
    }, wsQueue.length >= Math.max(1, Math.floor(getWsMaxQueue() * 0.75)) ? "warn" : "info");
  });
}

export function getPublicFileOperationQueueState() {
  const queuedByPriority = queue.reduce((counts, item) => {
    counts[item.priority] = (counts[item.priority] || 0) + 1;
    return counts;
  }, {} as Record<PublicFileOperationPriority, number>);
  return {
    active,
    queued: queue.length,
    rejected,
    completed,
    timedOut,
    maxObservedQueue,
    concurrency: getConcurrency(),
    criticalConcurrency: getCriticalConcurrency(),
    maxQueue: getMaxQueue(),
    maxWaitMs: getMaxWaitMs(),
    maxActiveMs: getMaxActiveMs(),
    oldestQueuedMs: queue.length ? Date.now() - queue[0].enqueuedAt : 0,
    activeLabels: activeItems.slice(0, 10).map((item) => item.label),
    activePriorities: activeItems.slice(0, 10).map((item) => item.priority),
    activeAgesMs: activeItems.slice(0, 10).map((item) => Date.now() - item.startedAt),
    labels: queue.slice(0, 10).map((item) => item.label),
    priorities: queue.slice(0, 10).map((item) => item.priority),
    queuedByPriority,
  };
}

export function getWebSocketFileOperationQueueState() {
  const queuedByRoom: Record<string, number> = {};
  const queuedByScope: Record<string, number> = {};
  for (const item of wsQueue) {
    const roomId = item.roomId || "__unscoped__";
    const scopeKey = item.scopeKey || `${roomId}|files`;
    queuedByRoom[roomId] = (queuedByRoom[roomId] || 0) + 1;
    queuedByScope[scopeKey] = (queuedByScope[scopeKey] || 0) + 1;
  }
  return {
    active: wsActive,
    queued: wsQueue.length,
    rejected: wsRejected,
    completed: wsCompleted,
    timedOut: wsTimedOut,
    maxObservedQueue: wsMaxObservedQueue,
    concurrency: getWsConcurrency(),
    maxQueue: getWsMaxQueue(),
    maxQueuePerRoom: getWsMaxQueuePerRoom(),
    maxQueuePerApp: getWsMaxQueuePerApp(),
    maxWaitMs: getWsMaxWaitMs(),
    maxActiveMs: getWsMaxActiveMs(),
    oldestQueuedMs: wsQueue.length ? Date.now() - wsQueue[0].enqueuedAt : 0,
    activeLabels: wsActiveItems.slice(0, 10).map((item) => item.label),
    activeAgesMs: wsActiveItems.slice(0, 10).map((item) => Date.now() - item.startedAt),
    labels: wsQueue.slice(0, 10).map((item) => item.label),
    activeByRoom: Object.fromEntries(wsActiveByRoom.entries()),
    activeByScope: Object.fromEntries(wsActiveByScope.entries()),
    queuedByRoom,
    queuedByScope,
  };
}
