export type ResourceClass = "maps" | "video" | "dice" | "files" | "diagnostics";

export interface ResourceScope {
  roomId?: string;
  appId?: string;
}

export interface ResourceBudgetConfig {
  messagesPerSecond: number;
  messageBurst: number;
  bytesPerSecond: number;
  byteBurst: number;
  roomMultiplier: number;
  maxQueuedPerRoom: number;
  maxQueuedPerApp: number;
  maxActivePerRoom: number;
  maxActivePerApp: number;
  outboundBufferedBytes: number;
}

export interface ResourceAdmission {
  allowed: boolean;
  code?: string;
  reason?: "room-rate" | "app-rate" | "room-queue" | "app-queue" | "room-active" | "app-active";
  retryAfterMs?: number;
  roomId: string;
  appId: string;
  scopeKey: string;
}

interface RateBucket {
  messageTokens: number;
  byteTokens: number;
  lastRefill: number;
  lastSeen: number;
}

interface UsageBucket {
  roomId: string;
  appId: string;
  queued: number;
  active: number;
  admitted: number;
  rejected: number;
  completed: number;
  cancelled: number;
  outboundDropped: number;
  outboundDroppedBytes: number;
  lastSeen: number;
}

interface ResourceTotals {
  admitted: number;
  rejected: number;
  queued: number;
  active: number;
  completed: number;
  cancelled: number;
  outboundDropped: number;
  outboundDroppedBytes: number;
}

const DEFAULT_CONFIG: Record<ResourceClass, ResourceBudgetConfig> = {
  dice: {
    messagesPerSecond: 40,
    messageBurst: 80,
    bytesPerSecond: 1024 * 1024,
    byteBurst: 4 * 1024 * 1024,
    roomMultiplier: 2,
    maxQueuedPerRoom: 32,
    maxQueuedPerApp: 24,
    maxActivePerRoom: 0,
    maxActivePerApp: 0,
    outboundBufferedBytes: 8 * 1024 * 1024,
  },
  maps: {
    messagesPerSecond: 120,
    messageBurst: 240,
    bytesPerSecond: 2 * 1024 * 1024,
    byteBurst: 4 * 1024 * 1024,
    roomMultiplier: 2,
    maxQueuedPerRoom: 0,
    maxQueuedPerApp: 0,
    maxActivePerRoom: 0,
    maxActivePerApp: 0,
    outboundBufferedBytes: 4 * 1024 * 1024,
  },
  video: {
    messagesPerSecond: 90,
    messageBurst: 180,
    bytesPerSecond: 16 * 1024 * 1024,
    byteBurst: 24 * 1024 * 1024,
    roomMultiplier: 2,
    maxQueuedPerRoom: 0,
    maxQueuedPerApp: 0,
    maxActivePerRoom: 8,
    maxActivePerApp: 4,
    outboundBufferedBytes: 2 * 1024 * 1024,
  },
  files: {
    messagesPerSecond: 120,
    messageBurst: 240,
    bytesPerSecond: 32 * 1024 * 1024,
    byteBurst: 48 * 1024 * 1024,
    roomMultiplier: 2,
    maxQueuedPerRoom: 32,
    maxQueuedPerApp: 16,
    maxActivePerRoom: 0,
    maxActivePerApp: 0,
    outboundBufferedBytes: 6 * 1024 * 1024,
  },
  diagnostics: {
    messagesPerSecond: 200,
    messageBurst: 400,
    bytesPerSecond: 4 * 1024 * 1024,
    byteBurst: 8 * 1024 * 1024,
    roomMultiplier: 1,
    maxQueuedPerRoom: 0,
    maxQueuedPerApp: 0,
    maxActivePerRoom: 2,
    maxActivePerApp: 2,
    outboundBufferedBytes: 2 * 1024 * 1024,
  },
};

const TRACKED_SCOPE_TTL_MS = 15 * 60 * 1000;
const MAX_TRACKED_KEYS = 2000;

function normalizePart(value: unknown, fallback: string): string {
  const normalized = String(value == null ? "" : value)
    .trim()
    .toLocaleLowerCase("en-US")
    .replace(/[^a-z0-9._:/-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
  return normalized || fallback;
}

function emptyTotals(): ResourceTotals {
  return {
    admitted: 0,
    rejected: 0,
    queued: 0,
    active: 0,
    completed: 0,
    cancelled: 0,
    outboundDropped: 0,
    outboundDroppedBytes: 0,
  };
}

export class ResourceIsolationManager {
  private readonly configs: Record<ResourceClass, ResourceBudgetConfig>;
  private readonly roomRates = new Map<string, RateBucket>();
  private readonly appRates = new Map<string, RateBucket>();
  private readonly roomUsage = new Map<string, UsageBucket>();
  private readonly appUsage = new Map<string, UsageBucket>();
  private lastPruneAt = 0;
  private readonly totals: Record<ResourceClass, ResourceTotals> = {
    maps: emptyTotals(),
    video: emptyTotals(),
    dice: emptyTotals(),
    files: emptyTotals(),
    diagnostics: emptyTotals(),
  };

  constructor(overrides: Partial<Record<ResourceClass, Partial<ResourceBudgetConfig>>> = {}) {
    this.configs = Object.fromEntries(
      (Object.keys(DEFAULT_CONFIG) as ResourceClass[]).map((resource) => [
        resource,
        { ...DEFAULT_CONFIG[resource], ...(overrides[resource] || {}) },
      ]),
    ) as Record<ResourceClass, ResourceBudgetConfig>;
  }

  normalizeScope(scope: ResourceScope = {}): Required<ResourceScope> & { scopeKey: string } {
    const roomId = normalizePart(scope.roomId, "__lobby__");
    const appId = normalizePart(scope.appId, "unknown");
    return { roomId, appId, scopeKey: `${roomId}|${appId}` };
  }

  admitRealtime(
    resource: ResourceClass,
    scope: ResourceScope,
    cost: { messages?: number; bytes?: number; now?: number } = {},
  ): ResourceAdmission {
    const now = Number.isFinite(Number(cost.now)) ? Number(cost.now) : Date.now();
    const messages = Math.max(0, Number(cost.messages) || 0);
    const bytes = Math.max(0, Number(cost.bytes) || 0);
    const normalized = this.normalizeScope(scope);
    const config = this.configs[resource];
    const roomRateKey = `${resource}|${normalized.roomId}`;
    const appRateKey = `${roomRateKey}|${normalized.appId}`;
    const roomRate = this.getRateBucket(
      this.roomRates,
      roomRateKey,
      config.messageBurst * config.roomMultiplier,
      config.byteBurst * config.roomMultiplier,
      now,
    );
    const appRate = this.getRateBucket(
      this.appRates,
      appRateKey,
      config.messageBurst,
      config.byteBurst,
      now,
    );
    this.refillRateBucket(
      roomRate,
      config.messagesPerSecond * config.roomMultiplier,
      config.messageBurst * config.roomMultiplier,
      config.bytesPerSecond * config.roomMultiplier,
      config.byteBurst * config.roomMultiplier,
      now,
    );
    this.refillRateBucket(
      appRate,
      config.messagesPerSecond,
      config.messageBurst,
      config.bytesPerSecond,
      config.byteBurst,
      now,
    );

    const roomAllowed = roomRate.messageTokens >= messages && roomRate.byteTokens >= bytes;
    const appAllowed = appRate.messageTokens >= messages && appRate.byteTokens >= bytes;
    if (!roomAllowed || !appAllowed) {
      const reason = roomAllowed ? "app-rate" : "room-rate";
      const retryAfterMs = this.calculateRetryAfter(
        roomAllowed ? appRate : roomRate,
        messages,
        bytes,
        roomAllowed ? config.messagesPerSecond : config.messagesPerSecond * config.roomMultiplier,
        roomAllowed ? config.bytesPerSecond : config.bytesPerSecond * config.roomMultiplier,
      );
      this.noteRejected(resource, normalized, now);
      return {
        allowed: false,
        code: `RESOURCE_${resource.toUpperCase()}_BUDGET_EXHAUSTED`,
        reason,
        retryAfterMs,
        ...normalized,
      };
    }

    roomRate.messageTokens -= messages;
    roomRate.byteTokens -= bytes;
    appRate.messageTokens -= messages;
    appRate.byteTokens -= bytes;
    roomRate.lastSeen = now;
    appRate.lastSeen = now;
    this.noteAdmitted(resource, normalized, now);
    this.maybePrune(now);
    return { allowed: true, ...normalized };
  }

  tryEnqueue(resource: ResourceClass, scope: ResourceScope, now = Date.now()): ResourceAdmission {
    const normalized = this.normalizeScope(scope);
    const config = this.configs[resource];
    const room = this.getUsage(this.roomUsage, `${resource}|${normalized.roomId}`, normalized, now, true);
    const app = this.getUsage(this.appUsage, `${resource}|${normalized.scopeKey}`, normalized, now, false);
    if (config.maxQueuedPerRoom > 0 && room.queued >= config.maxQueuedPerRoom) {
      this.noteRejected(resource, normalized, now);
      return {
        allowed: false,
        code: `SERVER_BUSY_${resource.toUpperCase()}_ROOM_QUEUE`,
        reason: "room-queue",
        retryAfterMs: 2000,
        ...normalized,
      };
    }
    if (config.maxQueuedPerApp > 0 && app.queued >= config.maxQueuedPerApp) {
      this.noteRejected(resource, normalized, now);
      return {
        allowed: false,
        code: `SERVER_BUSY_${resource.toUpperCase()}_APP_QUEUE`,
        reason: "app-queue",
        retryAfterMs: 2000,
        ...normalized,
      };
    }
    room.queued += 1;
    app.queued += 1;
    room.lastSeen = now;
    app.lastSeen = now;
    this.totals[resource].queued += 1;
    this.maybePrune(now);
    return { allowed: true, ...normalized };
  }

  startQueued(resource: ResourceClass, scope: ResourceScope, now = Date.now()): void {
    const normalized = this.normalizeScope(scope);
    const room = this.getUsage(this.roomUsage, `${resource}|${normalized.roomId}`, normalized, now, true);
    const app = this.getUsage(this.appUsage, `${resource}|${normalized.scopeKey}`, normalized, now, false);
    room.queued = Math.max(0, room.queued - 1);
    app.queued = Math.max(0, app.queued - 1);
    room.active += 1;
    app.active += 1;
    room.lastSeen = now;
    app.lastSeen = now;
    this.totals[resource].queued = Math.max(0, this.totals[resource].queued - 1);
    this.totals[resource].active += 1;
  }

  cancelQueued(resource: ResourceClass, scope: ResourceScope, now = Date.now()): void {
    const normalized = this.normalizeScope(scope);
    const room = this.getUsage(this.roomUsage, `${resource}|${normalized.roomId}`, normalized, now, true);
    const app = this.getUsage(this.appUsage, `${resource}|${normalized.scopeKey}`, normalized, now, false);
    room.queued = Math.max(0, room.queued - 1);
    app.queued = Math.max(0, app.queued - 1);
    room.cancelled += 1;
    app.cancelled += 1;
    room.lastSeen = now;
    app.lastSeen = now;
    this.totals[resource].queued = Math.max(0, this.totals[resource].queued - 1);
    this.totals[resource].cancelled += 1;
  }

  tryStart(resource: ResourceClass, scope: ResourceScope, now = Date.now()): ResourceAdmission {
    const normalized = this.normalizeScope(scope);
    const config = this.configs[resource];
    const room = this.getUsage(this.roomUsage, `${resource}|${normalized.roomId}`, normalized, now, true);
    const app = this.getUsage(this.appUsage, `${resource}|${normalized.scopeKey}`, normalized, now, false);
    if (config.maxActivePerRoom > 0 && room.active >= config.maxActivePerRoom) {
      this.noteRejected(resource, normalized, now);
      return {
        allowed: false,
        code: `SERVER_BUSY_${resource.toUpperCase()}_ROOM_ACTIVE`,
        reason: "room-active",
        retryAfterMs: 1000,
        ...normalized,
      };
    }
    if (config.maxActivePerApp > 0 && app.active >= config.maxActivePerApp) {
      this.noteRejected(resource, normalized, now);
      return {
        allowed: false,
        code: `SERVER_BUSY_${resource.toUpperCase()}_APP_ACTIVE`,
        reason: "app-active",
        retryAfterMs: 1000,
        ...normalized,
      };
    }
    room.active += 1;
    app.active += 1;
    room.lastSeen = now;
    app.lastSeen = now;
    this.totals[resource].active += 1;
    this.noteAdmitted(resource, normalized, now);
    return { allowed: true, ...normalized };
  }

  finishActive(resource: ResourceClass, scope: ResourceScope, now = Date.now()): void {
    const normalized = this.normalizeScope(scope);
    const room = this.getUsage(this.roomUsage, `${resource}|${normalized.roomId}`, normalized, now, true);
    const app = this.getUsage(this.appUsage, `${resource}|${normalized.scopeKey}`, normalized, now, false);
    room.active = Math.max(0, room.active - 1);
    app.active = Math.max(0, app.active - 1);
    room.completed += 1;
    app.completed += 1;
    room.lastSeen = now;
    app.lastSeen = now;
    this.totals[resource].active = Math.max(0, this.totals[resource].active - 1);
    this.totals[resource].completed += 1;
  }

  getUsageForScope(resource: ResourceClass, scope: ResourceScope): { queued: number; active: number } {
    const normalized = this.normalizeScope(scope);
    const usage = this.appUsage.get(`${resource}|${normalized.scopeKey}`);
    return { queued: usage?.queued || 0, active: usage?.active || 0 };
  }

  getUsageForRoom(resource: ResourceClass, scope: ResourceScope): { queued: number; active: number } {
    const normalized = this.normalizeScope(scope);
    const usage = this.roomUsage.get(`${resource}|${normalized.roomId}`);
    return { queued: usage?.queued || 0, active: usage?.active || 0 };
  }

  getOutboundBufferedLimit(resource: ResourceClass): number {
    return Math.max(0, this.configs[resource].outboundBufferedBytes);
  }

  recordOutboundDrop(resource: ResourceClass, scope: ResourceScope, bytes: number, now = Date.now()): void {
    const normalized = this.normalizeScope(scope);
    const room = this.getUsage(this.roomUsage, `${resource}|${normalized.roomId}`, normalized, now, true);
    const app = this.getUsage(this.appUsage, `${resource}|${normalized.scopeKey}`, normalized, now, false);
    const droppedBytes = Math.max(0, Number(bytes) || 0);
    room.outboundDropped += 1;
    app.outboundDropped += 1;
    room.outboundDroppedBytes += droppedBytes;
    app.outboundDroppedBytes += droppedBytes;
    room.lastSeen = now;
    app.lastSeen = now;
    this.totals[resource].outboundDropped += 1;
    this.totals[resource].outboundDroppedBytes += droppedBytes;
  }

  getState(now = Date.now()) {
    this.prune(now);
    const resources = {} as Record<ResourceClass, unknown>;
    for (const resource of Object.keys(DEFAULT_CONFIG) as ResourceClass[]) {
      const scopes = Array.from(this.appUsage.entries())
        .filter(([key, usage]) => key.startsWith(`${resource}|`) && (
          usage.queued || usage.active || usage.rejected || usage.outboundDropped || now - usage.lastSeen < 60000
        ))
        .map(([, usage]) => ({ ...usage }))
        .sort((a, b) => (b.active + b.queued) - (a.active + a.queued) || b.lastSeen - a.lastSeen)
        .slice(0, 100);
      resources[resource] = {
        config: { ...this.configs[resource] },
        totals: { ...this.totals[resource] },
        scopes,
      };
    }
    return {
      version: 1,
      trackedRooms: this.roomUsage.size,
      trackedApps: this.appUsage.size,
      resources,
    };
  }

  private getRateBucket(
    store: Map<string, RateBucket>,
    key: string,
    messageBurst: number,
    byteBurst: number,
    now: number,
  ): RateBucket {
    let bucket = store.get(key);
    if (!bucket) {
      this.ensureTrackingCapacity(now);
      bucket = {
        messageTokens: messageBurst,
        byteTokens: byteBurst,
        lastRefill: now,
        lastSeen: now,
      };
      store.set(key, bucket);
    }
    return bucket;
  }

  private refillRateBucket(
    bucket: RateBucket,
    messagesPerSecond: number,
    messageBurst: number,
    bytesPerSecond: number,
    byteBurst: number,
    now: number,
  ): void {
    const elapsedSeconds = Math.max(0, now - bucket.lastRefill) / 1000;
    bucket.messageTokens = Math.min(messageBurst, bucket.messageTokens + elapsedSeconds * messagesPerSecond);
    bucket.byteTokens = Math.min(byteBurst, bucket.byteTokens + elapsedSeconds * bytesPerSecond);
    bucket.lastRefill = now;
    bucket.lastSeen = now;
  }

  private calculateRetryAfter(
    bucket: RateBucket,
    messages: number,
    bytes: number,
    messagesPerSecond: number,
    bytesPerSecond: number,
  ): number {
    const messageWait = messagesPerSecond > 0
      ? Math.max(0, messages - bucket.messageTokens) / messagesPerSecond
      : 1;
    const byteWait = bytesPerSecond > 0
      ? Math.max(0, bytes - bucket.byteTokens) / bytesPerSecond
      : 1;
    return Math.max(50, Math.min(5000, Math.ceil(Math.max(messageWait, byteWait) * 1000)));
  }

  private getUsage(
    store: Map<string, UsageBucket>,
    key: string,
    scope: Required<ResourceScope> & { scopeKey: string },
    now: number,
    roomAggregate: boolean,
  ): UsageBucket {
    let usage = store.get(key);
    if (!usage) {
      this.ensureTrackingCapacity(now);
      usage = {
        roomId: scope.roomId,
        appId: roomAggregate ? "*" : scope.appId,
        queued: 0,
        active: 0,
        admitted: 0,
        rejected: 0,
        completed: 0,
        cancelled: 0,
        outboundDropped: 0,
        outboundDroppedBytes: 0,
        lastSeen: now,
      };
      store.set(key, usage);
    }
    return usage;
  }

  private noteAdmitted(
    resource: ResourceClass,
    scope: Required<ResourceScope> & { scopeKey: string },
    now: number,
  ): void {
    const room = this.getUsage(this.roomUsage, `${resource}|${scope.roomId}`, scope, now, true);
    const app = this.getUsage(this.appUsage, `${resource}|${scope.scopeKey}`, scope, now, false);
    room.admitted += 1;
    app.admitted += 1;
    room.lastSeen = now;
    app.lastSeen = now;
    this.totals[resource].admitted += 1;
  }

  private noteRejected(
    resource: ResourceClass,
    scope: Required<ResourceScope> & { scopeKey: string },
    now: number,
  ): void {
    const room = this.getUsage(this.roomUsage, `${resource}|${scope.roomId}`, scope, now, true);
    const app = this.getUsage(this.appUsage, `${resource}|${scope.scopeKey}`, scope, now, false);
    room.rejected += 1;
    app.rejected += 1;
    room.lastSeen = now;
    app.lastSeen = now;
    this.totals[resource].rejected += 1;
  }

  private ensureTrackingCapacity(now: number): void {
    if (
      this.roomRates.size + this.appRates.size + this.roomUsage.size + this.appUsage.size
      < MAX_TRACKED_KEYS
    ) return;
    this.prune(now, true);
  }

  private maybePrune(now: number): void {
    if (now - this.lastPruneAt < 60000) return;
    this.prune(now);
  }

  private prune(now: number, force = false): void {
    this.lastPruneAt = now;
    const cutoff = now - TRACKED_SCOPE_TTL_MS;
    const pruneRates = (store: Map<string, RateBucket>) => {
      for (const [key, bucket] of store) {
        if (bucket.lastSeen < cutoff) store.delete(key);
      }
      if (force && store.size > MAX_TRACKED_KEYS / 4) {
        const oldest = Array.from(store.entries()).sort((a, b) => a[1].lastSeen - b[1].lastSeen);
        for (const [key] of oldest.slice(0, Math.ceil(oldest.length / 4))) store.delete(key);
      }
    };
    const pruneUsage = (store: Map<string, UsageBucket>) => {
      for (const [key, usage] of store) {
        if (!usage.active && !usage.queued && usage.lastSeen < cutoff) store.delete(key);
      }
      if (force && store.size > MAX_TRACKED_KEYS / 4) {
        const oldest = Array.from(store.entries())
          .filter(([, usage]) => !usage.active && !usage.queued)
          .sort((a, b) => a[1].lastSeen - b[1].lastSeen);
        for (const [key] of oldest.slice(0, Math.ceil(oldest.length / 4))) store.delete(key);
      }
    };
    pruneRates(this.roomRates);
    pruneRates(this.appRates);
    pruneUsage(this.roomUsage);
    pruneUsage(this.appUsage);
  }
}
