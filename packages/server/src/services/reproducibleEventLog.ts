import fs from "fs";
import path from "path";
import { createHash } from "crypto";
import { brotliCompress, brotliDecompressSync, constants as zlibConstants } from "zlib";
import { promisify } from "util";
import { writeFileAtomically } from "./atomicFileWrite";
import { serverMonotonicTime } from "./monotonicTimebase";

const brotliCompressAsync = promisify(brotliCompress);

export const REPRODUCIBLE_EVENT_LOG_SCHEMA = "tsim-reproducible-event-log-v1";
const STORE_SCHEMA = "tsim-reproducible-event-log-store-v1";
const DEFAULT_RETENTION_MS = 15 * 60 * 1000;
const DEFAULT_EXPORT_MINUTES = 10;
const DEFAULT_MAX_EVENTS = 6000;
const DEFAULT_MAX_BYTES = 12 * 1024 * 1024;
const DEFAULT_MAX_EVENT_BYTES = 256 * 1024;
const DEFAULT_FLUSH_MS = 15_000;
const MAX_EXPORT_MINUTES = 30;
const MAX_DEPTH = 7;
const MAX_OBJECT_KEYS = 160;
const MAX_ARRAY_ITEMS = 2048;
const MAX_SAFE_STRING = 120;

export type ReproducibleEventKind = "connection" | "message" | "state" | "traffic" | "diagnostic";
export type ReproducibleEventDirection = "inbound" | "outbound" | "internal";

export interface ReproducibleIdentity {
  username?: unknown;
  userId?: unknown;
  connectionId?: unknown;
  browsertag?: unknown;
  roomId?: unknown;
  isGM?: boolean;
  port?: unknown;
}

export interface ReproducibleEvent {
  sequence: number;
  id: string;
  at: number;
  acceptedAt: number;
  timebaseBootId: string;
  timebaseSequence: number;
  offsetMs?: number;
  kind: ReproducibleEventKind;
  direction: ReproducibleEventDirection;
  event: string;
  actor: string;
  recipient: string;
  connection: string;
  room: string;
  messageType: string;
  appId: string;
  channel: string;
  outcome: string;
  bytes: number;
  count: number;
  data: Record<string, unknown>;
}

export interface ReproducibleEventRecording {
  schema: typeof REPRODUCIBLE_EVENT_LOG_SCHEMA;
  version: 1;
  generatedAt: number;
  sanitized: true;
  window: {
    from: number;
    to: number;
    minutes: number;
  };
  privacy: {
    identities: "ephemeral-pseudonyms";
    freeText: "redacted-with-length-and-hash";
    secrets: "omitted";
    binaryContent: "metadata-only";
  };
  stats: {
    events: number;
    retained: number;
    retainedBytes: number;
    dropped: number;
    restored: number;
  };
  contentHash: string;
  events: ReproducibleEvent[];
}

export interface ReproducibleEventLogOptions {
  storagePath?: string;
  retentionMs?: number;
  maxEvents?: number;
  maxBytes?: number;
  maxEventBytes?: number;
  flushMs?: number;
  now?: () => number;
}

export interface RecordEventInput {
  kind: ReproducibleEventKind;
  direction?: ReproducibleEventDirection;
  event: unknown;
  identity?: ReproducibleIdentity;
  recipient?: unknown;
  messageType?: unknown;
  appId?: unknown;
  channel?: unknown;
  outcome?: unknown;
  bytes?: unknown;
  count?: unknown;
  data?: Record<string, unknown>;
  at?: number;
}

export interface RelayRecordInput {
  reliable: boolean;
  recipient?: unknown;
  payload?: Record<string, unknown> | null;
  appId?: unknown;
  channel?: unknown;
  payloadType?: unknown;
  messageId?: unknown;
  sequence?: unknown;
  delivered?: unknown;
  duplicate?: boolean;
  outcome?: unknown;
  bytes?: unknown;
}

export interface ReproducibleReplayResult {
  validHash: boolean;
  eventsApplied: number;
  stateEvents: number;
  finalState: Record<string, unknown>;
  finalStateHash: string;
  frames: Array<{
    sequence: number;
    offsetMs: number;
    event: string;
    stateHash: string;
  }>;
}

type AliasKind = "user" | "connection" | "tab" | "room" | "entity" | "message";

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

function compact(value: unknown, limit = MAX_SAFE_STRING): string {
  return String(value == null ? "" : value)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

function byteLength(value: unknown): number {
  return Buffer.byteLength(String(value == null ? "" : value), "utf8");
}

function shortHash(value: unknown, length = 16): string {
  return createHash("sha256").update(String(value == null ? "" : value)).digest("hex").slice(0, length);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => (
    `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`
  )).join(",")}}`;
}

function contentHash(events: ReproducibleEvent[]): string {
  return `sha256:${createHash("sha256").update(canonicalJson(events)).digest("hex")}`;
}

function stateHash(state: Record<string, unknown>): string {
  return `sha256:${createHash("sha256").update(canonicalJson(state)).digest("hex")}`;
}

function isSensitiveKey(key: string): boolean {
  return /(password|passord|secret|cookie|authorization|credential|session(?:id|cookie|token)?|refresh.?token|recovery.?token|api.?key|private.?key|csrf)/i.test(key);
}

function isIdentityKey(key: string): boolean {
  return /(^|_)(username|user|userid|user_id|login|owner|ownerlogin|actor|actorlogin|fromlogin|sender|senderlogin|recipient|targetuser|targetlogin|navn|name|charactername|displayname)$/i.test(key);
}

function isConnectionKey(key: string): boolean {
  return /(connectionid|connection_id|socketid|socket_id)$/i.test(key);
}

function isTabKey(key: string): boolean {
  return /(browsertag|tabid|tab_id|instanceid|instance_id)$/i.test(key);
}

function isRoomKey(key: string): boolean {
  return /(room|roomid|room_id|game|gamename|scopeid|scope_id)$/i.test(key);
}

function isEntityKey(key: string): boolean {
  return /(^|_)(id|tokenid|token_id|objectid|object_id|entityid|entity_id|overlayid|overlay_id|markerid|marker_id|characterid|character_id)$/i.test(key);
}

function isMessageIdKey(key: string): boolean {
  return /(messageid|message_id|requestid|request_id|rollid|roll_id|eventid|event_id|correlationid|correlation_id)$/i.test(key);
}

function isRedactedContentKey(key: string): boolean {
  return /(text|content|html|markdown|chat|note|description|expression|formula|filename|filepath|path|url|uri|image|avatar|base64|blob|binary|document|report|stack|errorstack|raw|dataurl|filedata|imagedata|binarydata)$/i.test(key);
}

function isSafeStringKey(key: string): boolean {
  return /^(type|kind|action|mode|status|phase|event|eventtype|messagetype|payloadtype|app|appid|channel|protocol|role|port|reason|code|outcome|resource|priority|version|schema|color|variant|operation)$/i.test(key);
}

function isDynamicIdentityMap(key: string): boolean {
  return /^(players|users|members|participants|bysender|byrecipient|byusername|owners)$/i.test(key);
}

function isDynamicEntityMap(key: string): boolean {
  return /^(entities|tokens|objects|overlays|markers|characters|items|states|byid)$/i.test(key);
}

function protocolLabel(value: unknown, prefix: string): string {
  const normalized = compact(value, 160);
  if (!normalized) return "";
  if (/^[a-z0-9][a-z0-9._:-]{0,99}$/i.test(normalized)) return normalized;
  return `${prefix}-${shortHash(normalized, 16)}`;
}

function redactedContent(value: unknown): Record<string, unknown> {
  const source = typeof value === "string" || Buffer.isBuffer(value)
    ? value
    : canonicalJson(value);
  return {
    redacted: true,
    bytes: Buffer.isBuffer(source) ? source.length : byteLength(source),
    sha256: shortHash(source, 24),
  };
}

function cloneRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function stableDeepMerge(
  targetValue: Record<string, unknown>,
  patchValue: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...targetValue };
  for (const key of Object.keys(patchValue).sort()) {
    const value = patchValue[key];
    if (
      value && typeof value === "object" && !Array.isArray(value) &&
      result[key] && typeof result[key] === "object" && !Array.isArray(result[key])
    ) {
      result[key] = stableDeepMerge(
        result[key] as Record<string, unknown>,
        value as Record<string, unknown>,
      );
    } else {
      result[key] = value;
    }
  }
  return result;
}

export class ReproducibleEventLog {
  private readonly events: ReproducibleEvent[] = [];
  private readonly aliases = new Map<string, string>();
  private readonly aliasCounts = new Map<string, number>();
  private readonly trafficBuckets = new Map<string, ReproducibleEvent>();
  private readonly storagePath?: string;
  private readonly retentionMs: number;
  private readonly maxEvents: number;
  private readonly maxBytes: number;
  private readonly maxEventBytes: number;
  private readonly now: () => number;
  private readonly useSharedTimebase: boolean;
  private readonly flushTimer: ReturnType<typeof setInterval> | null;
  private sequence = 0;
  private lastAcceptedAt = 0;
  private eventStart = 0;
  private lastTrafficCleanupSecond = 0;
  private retainedBytes = 0;
  private dropped = 0;
  private restored = 0;
  private dirty = false;
  private mutationVersion = 0;
  private flushPromise: Promise<void> | null = null;
  private lastPersistedAt = 0;
  private lastPersistedEventCount = 0;
  private lastPersistedJsonBytes = 0;
  private lastPersistedCompressedBytes = 0;
  private lastPersistenceError = "";

  constructor(options: ReproducibleEventLogOptions = {}) {
    this.storagePath = options.storagePath ? path.resolve(options.storagePath) : undefined;
    this.retentionMs = clampInteger(options.retentionMs, DEFAULT_RETENTION_MS, 60_000, 60 * 60 * 1000);
    this.maxEvents = clampInteger(options.maxEvents, DEFAULT_MAX_EVENTS, 100, 100_000);
    this.maxBytes = clampInteger(options.maxBytes, DEFAULT_MAX_BYTES, 512 * 1024, 128 * 1024 * 1024);
    this.maxEventBytes = clampInteger(options.maxEventBytes, DEFAULT_MAX_EVENT_BYTES, 4096, 2 * 1024 * 1024);
    this.useSharedTimebase = !options.now;
    this.now = options.now || (() => serverMonotonicTime.nowMs());
    this.restore();
    if (this.storagePath) {
      const flushMs = clampInteger(options.flushMs, DEFAULT_FLUSH_MS, 1000, 5 * 60 * 1000);
      this.flushTimer = setInterval(() => {
        void this.flush();
      }, flushMs);
      try { (this.flushTimer as any).unref?.(); } catch {}
    } else {
      this.flushTimer = null;
    }
  }

  record(input: RecordEventInput): ReproducibleEvent | null {
    const eventName = compact(input.event, 120);
    if (!eventName) return null;
    const identity = input.identity || {};
    const accepted = this.acceptedStamp();
    const at = Number.isFinite(Number(input.at)) ? Math.floor(Number(input.at)) : accepted.timeMs;
    const event: ReproducibleEvent = {
      sequence: ++this.sequence,
      id: `repro-${this.sequence.toString(36)}`,
      at,
      acceptedAt: accepted.timeMs,
      timebaseBootId: accepted.bootId,
      timebaseSequence: accepted.sequence,
      kind: input.kind,
      direction: input.direction || "internal",
      event: eventName,
      actor: this.alias("user", identity.username || identity.userId, identity.isGM ? "gm" : "player"),
      recipient: this.aliasRecipient(input.recipient),
      connection: this.alias("connection", identity.connectionId),
      room: this.alias("room", identity.roomId),
      messageType: protocolLabel(input.messageType, "message-type"),
      appId: protocolLabel(input.appId, "app"),
      channel: input.channel ? `channel-${shortHash(input.channel, 16)}` : "",
      outcome: protocolLabel(input.outcome, "outcome"),
      bytes: Math.max(0, Math.floor(Number(input.bytes) || 0)),
      count: Math.max(1, Math.floor(Number(input.count) || 1)),
      data: this.sanitizeRecord(input.data || {}),
    };
    const serializedBytes = Buffer.byteLength(JSON.stringify(event), "utf8");
    if (serializedBytes > this.maxEventBytes) {
      event.data = {
        redacted: true,
        reason: "event-too-large",
        originalBytes: serializedBytes,
        sha256: shortHash(canonicalJson(event.data), 24),
      };
    }
    const retainedSize = Buffer.byteLength(JSON.stringify(event), "utf8");
    this.events.push(event);
    this.retainedBytes += retainedSize;
    this.markDirty();
    this.trim(accepted.timeMs);
    return { ...event, data: { ...event.data } };
  }

  recordConnection(action: "open" | "subscribe" | "close" | "reconnect", identity: ReproducibleIdentity, details: Record<string, unknown> = {}) {
    return this.record({
      kind: "connection",
      direction: "internal",
      event: `connection:${action}`,
      identity,
      messageType: "connection",
      outcome: action,
      data: details,
    });
  }

  recordMessage(
    direction: "inbound" | "outbound",
    identity: ReproducibleIdentity,
    message: Record<string, unknown>,
    options: Partial<RecordEventInput> = {},
  ) {
    const messageType = compact(message.type || options.messageType || "unknown", 100);
    return this.record({
      kind: "message",
      direction,
      event: compact(options.event || `message:${direction}`, 120),
      identity,
      recipient: options.recipient,
      messageType,
      appId: options.appId,
      channel: options.channel,
      outcome: options.outcome || "accepted",
      bytes: options.bytes || Buffer.byteLength(JSON.stringify(message), "utf8"),
      data: { message },
    });
  }

  recordRelay(identity: ReproducibleIdentity, input: RelayRecordInput) {
    const reliable = input.reliable === true;
    return this.record({
      kind: reliable ? "state" : "message",
      direction: "inbound",
      event: reliable ? "relay:state" : "relay:transient",
      identity,
      recipient: input.recipient,
      messageType: input.payloadType || "unknown",
      appId: input.appId,
      channel: input.channel,
      outcome: input.outcome || (input.duplicate ? "duplicate" : "delivered"),
      bytes: input.bytes,
      data: {
        reliable,
        messageId: input.messageId,
        relaySequence: input.sequence,
        delivered: Math.max(0, Math.floor(Number(input.delivered) || 0)),
        duplicate: input.duplicate === true,
        payload: input.payload || {},
      },
    });
  }

  recordTraffic(
    direction: "inbound" | "outbound",
    identity: ReproducibleIdentity,
    messageType: unknown,
    bytes: unknown,
    count = 1,
  ) {
    const now = this.clockNow();
    this.trim(now);
    const rawType = compact(messageType || "binary", 120);
    const normalizedType = /(?:stream|video|frame)/i.test(rawType)
      ? "video-frame"
      : (/(?:file|mirror|chunk)/i.test(rawType)
        ? "file-chunk"
        : (/(?:diagnostic|echo|asymmetric|directional)/i.test(rawType)
          ? "diagnostic-traffic"
          : protocolLabel(rawType, "traffic")));
    const connection = this.alias("connection", identity.connectionId);
    const second = Math.floor(now / 1000);
    const bucketKey = `${second}|${direction}|${connection}|${normalizedType}`;
    const existing = this.trafficBuckets.get(bucketKey);
    if (existing) {
      existing.bytes += Math.max(0, Math.floor(Number(bytes) || 0));
      existing.count += Math.max(1, Math.floor(Number(count) || 1));
      this.markDirty();
      return { ...existing, data: { ...existing.data } };
    }
    const recorded = this.record({
      kind: "traffic",
      direction,
      event: "traffic:binary",
      identity,
      messageType: normalizedType,
      bytes,
      count,
      data: {},
    });
    const retained = this.events[this.events.length - 1];
    if (recorded && retained) this.trafficBuckets.set(bucketKey, retained);
    if (second - this.lastTrafficCleanupSecond >= 5) {
      this.lastTrafficCleanupSecond = second;
      for (const key of this.trafficBuckets.keys()) {
        const bucketSecond = Number(key.split("|", 1)[0]);
        if (bucketSecond < second - 2) this.trafficBuckets.delete(key);
      }
    }
    return recorded;
  }

  recordDiagnostic(event: unknown, details: Record<string, unknown> = {}) {
    const eventName = compact(event, 120);
    const identity: ReproducibleIdentity = {
      username: details.username || details.userId,
      connectionId: details.connectionId,
      browsertag: details.browsertag,
      roomId: details.roomId || details.scopeId || details.game,
      isGM: details.isGM === true,
      port: details.port,
    };
    if (/(fileQueue:(queued|start|done)|rollQueue:(queued|start|done)|transfer:wait|queue:(push|ack|retry)|fileList:done|relay:state-consistency-repair)/i.test(eventName)) {
      const now = this.clockNow();
      const actor = this.alias("user", identity.username || identity.userId, identity.isGM ? "gm" : "player");
      for (let index = this.events.length - 1, checked = 0; index >= this.eventStart && checked < 32; index -= 1, checked += 1) {
        const candidate = this.events[index];
        if (now - candidate.acceptedAt > 1000) break;
        if (candidate.kind !== "diagnostic" || candidate.event !== eventName || candidate.actor !== actor) continue;
        this.retainedBytes -= Buffer.byteLength(JSON.stringify(candidate), "utf8");
        candidate.count += 1;
        candidate.data = {
          ...candidate.data,
          coalesced: candidate.count,
          latest: this.sanitizeRecord(details),
        };
        this.retainedBytes += Buffer.byteLength(JSON.stringify(candidate), "utf8");
        this.markDirty();
        return { ...candidate, data: { ...candidate.data } };
      }
    }
    return this.record({
      kind: "diagnostic",
      event: eventName,
      identity,
      messageType: eventName.split(":")[0] || "diagnostic",
      outcome: /(?:failed|error|reject|timeout|close|stall|pressure)/i.test(eventName) ? "warning" : "observed",
      data: details,
    });
  }

  export(minutes = DEFAULT_EXPORT_MINUTES): ReproducibleEventRecording {
    const normalizedMinutes = clampInteger(minutes, DEFAULT_EXPORT_MINUTES, 1, MAX_EXPORT_MINUTES);
    const to = this.clockNow();
    const requestedFrom = to - normalizedMinutes * 60 * 1000;
    this.trim(to);
    const selected = this.events
      .slice(this.eventStart)
      .filter((event) => event.acceptedAt >= requestedFrom && event.acceptedAt <= to + 60_000)
      .sort((left, right) => left.sequence - right.sequence)
      .map((event) => ({ ...event, data: { ...event.data } }));
    const from = selected.length ? selected[0].acceptedAt : requestedFrom;
    const events = selected.map((event) => ({
      ...event,
      offsetMs: Math.max(0, event.acceptedAt - from),
    }));
    return {
      schema: REPRODUCIBLE_EVENT_LOG_SCHEMA,
      version: 1,
      generatedAt: to,
      sanitized: true,
      window: { from, to, minutes: normalizedMinutes },
      privacy: {
        identities: "ephemeral-pseudonyms",
        freeText: "redacted-with-length-and-hash",
        secrets: "omitted",
        binaryContent: "metadata-only",
      },
      stats: {
        events: events.length,
        retained: this.events.length - this.eventStart,
        retainedBytes: this.retainedBytes,
        dropped: this.dropped,
        restored: this.restored,
      },
      contentHash: contentHash(events),
      events,
    };
  }

  getState() {
    this.trim(this.clockNow());
    return {
      schema: REPRODUCIBLE_EVENT_LOG_SCHEMA,
      retained: this.events.length - this.eventStart,
      retainedBytes: this.retainedBytes,
      retentionMinutes: Math.round(this.retentionMs / 60_000),
      maxEvents: this.maxEvents,
      maxBytes: this.maxBytes,
      dropped: this.dropped,
      restored: this.restored,
      lastPersistedAt: this.lastPersistedAt,
      lastPersistedEventCount: this.lastPersistedEventCount,
      lastPersistedJsonBytes: this.lastPersistedJsonBytes,
      lastPersistedCompressedBytes: this.lastPersistedCompressedBytes,
      lastPersistenceError: this.lastPersistenceError,
    };
  }

  async flush(): Promise<void> {
    if (!this.storagePath || (!this.dirty && this.lastPersistedAt > 0)) return;
    if (this.flushPromise) return this.flushPromise;
    this.flushPromise = this.persist().finally(() => {
      this.flushPromise = null;
    });
    return this.flushPromise;
  }

  async shutdown(): Promise<void> {
    if (this.flushTimer) clearInterval(this.flushTimer);
    this.trafficBuckets.clear();
    await this.flush();
  }

  private alias(kind: AliasKind, rawValue: unknown, preferredPrefix?: string): string {
    const value = compact(rawValue, 240).toLocaleLowerCase("en-US");
    if (!value) return "";
    if (kind === "user" && /^(all|__all__|\*)$/.test(value)) return "all";
    const mapKey = `${kind}:${value}`;
    const existing = this.aliases.get(mapKey);
    if (existing) return existing;
    const defaultPrefixes: Record<AliasKind, string> = {
      user: "player",
      connection: "connection",
      tab: "tab",
      room: "room",
      entity: "entity",
      message: "message",
    };
    const prefix = compact(preferredPrefix || defaultPrefixes[kind], 24).replace(/[^a-z0-9-]+/gi, "-") || defaultPrefixes[kind];
    const next = Number(this.aliasCounts.get(prefix) || 0) + 1;
    this.aliasCounts.set(prefix, next);
    const alias = `${prefix}-${next}`;
    this.aliases.set(mapKey, alias);
    return alias;
  }

  private aliasRecipient(value: unknown): string {
    const normalized = compact(value, 240);
    if (!normalized) return "";
    if (/^(all|__all__|\*)$/i.test(normalized)) return "all";
    return this.alias("user", normalized);
  }

  private sanitizeRecord(value: Record<string, unknown>): Record<string, unknown> {
    return cloneRecord(this.sanitizeValue(value, "", 0));
  }

  private sanitizeValue(value: unknown, key: string, depth: number): unknown {
    if (value === null || value === undefined) return value;
    if (typeof value === "boolean") return value;
    if (typeof value === "number") return Number.isFinite(value) ? value : 0;
    if (typeof value === "bigint") return Number(value);
    if (isSensitiveKey(key)) return undefined;
    if (isIdentityKey(key)) return this.alias("user", value);
    if (isConnectionKey(key)) return this.alias("connection", value);
    if (isTabKey(key)) return this.alias("tab", value);
    if (isRoomKey(key)) return this.alias("room", value);
    if (isMessageIdKey(key)) return this.alias("message", value);
    if (isEntityKey(key)) return this.alias("entity", value);
    if (isRedactedContentKey(key)) return redactedContent(value);
    if (typeof value === "string") {
      if (isSafeStringKey(key)) return compact(value, MAX_SAFE_STRING);
      return value ? `value-${shortHash(value, 16)}` : "";
    }
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
      return {
        redacted: true,
        bytes: value.byteLength,
        sha256: shortHash(Buffer.from(value).toString("base64"), 24),
      };
    }
    if (depth >= MAX_DEPTH) return { truncated: true, sha256: shortHash(canonicalJson(value), 24) };
    if (Array.isArray(value)) {
      return value.slice(0, MAX_ARRAY_ITEMS).map((item) => this.sanitizeValue(item, key, depth + 1));
    }
    if (typeof value === "object") {
      const output: Record<string, unknown> = {};
      for (const childKey of Object.keys(value as Record<string, unknown>).sort().slice(0, MAX_OBJECT_KEYS)) {
        if (isSensitiveKey(childKey)) continue;
        const sanitized = this.sanitizeValue((value as Record<string, unknown>)[childKey], childKey, depth + 1);
        const sanitizedKey = isDynamicIdentityMap(key)
          ? this.alias("user", childKey)
          : (isDynamicEntityMap(key) ? this.alias("entity", childKey) : compact(childKey, 80));
        if (sanitized !== undefined && sanitizedKey) output[sanitizedKey] = sanitized;
      }
      return output;
    }
    return `value-${shortHash(String(value), 16)}`;
  }

  private clockNow(): number {
    const candidate = Number(this.now());
    if (Number.isFinite(candidate)) this.lastAcceptedAt = Math.max(this.lastAcceptedAt, candidate);
    return this.lastAcceptedAt;
  }

  private markDirty(): void {
    this.mutationVersion += 1;
    this.dirty = true;
  }

  private acceptedStamp(): { timeMs: number; bootId: string; sequence: number } {
    if (this.useSharedTimebase) {
      const stamp = serverMonotonicTime.stamp();
      this.lastAcceptedAt = Math.max(this.lastAcceptedAt, stamp.timeMs);
      return {
        timeMs: this.lastAcceptedAt,
        bootId: stamp.bootId,
        sequence: stamp.sequence,
      };
    }
    return {
      timeMs: this.clockNow(),
      bootId: "injected-timebase",
      sequence: this.sequence + 1,
    };
  }

  private trim(now: number): void {
    const cutoff = now - this.retentionMs;
    while (
      this.eventStart < this.events.length && (
        this.events[this.eventStart].acceptedAt < cutoff ||
        this.events.length - this.eventStart > this.maxEvents ||
        this.retainedBytes > this.maxBytes
      )
    ) {
      const removed = this.events[this.eventStart++];
      this.retainedBytes = Math.max(0, this.retainedBytes - Buffer.byteLength(JSON.stringify(removed), "utf8"));
      this.dropped += 1;
    }
    if (this.eventStart >= 1000 && this.eventStart >= this.events.length / 2) {
      this.events.splice(0, this.eventStart);
      this.eventStart = 0;
    }
  }

  private restore(): void {
    if (!this.storagePath) return;
    try {
      const compressed = fs.readFileSync(this.storagePath);
      const restoredJson = brotliDecompressSync(compressed).toString("utf8");
      const parsed = JSON.parse(restoredJson);
      if (parsed?.schema !== STORE_SCHEMA || !Array.isArray(parsed.events)) return;
      const now = this.clockNow();
      for (const candidate of parsed.events.slice(-this.maxEvents)) {
        if (!candidate || typeof candidate !== "object") continue;
        const at = Number(candidate.at);
        const acceptedAt = Number(candidate.acceptedAt || candidate.at);
        if (
          !Number.isFinite(at) ||
          !Number.isFinite(acceptedAt) ||
          acceptedAt < now - this.retentionMs ||
          acceptedAt > now + 60_000
        ) continue;
        const event: ReproducibleEvent = {
          sequence: ++this.sequence,
          id: `repro-${this.sequence.toString(36)}`,
          at: Math.floor(at),
          acceptedAt: Math.floor(acceptedAt),
          timebaseBootId: compact(candidate.timebaseBootId, 100),
          timebaseSequence: Math.max(0, Math.floor(Number(candidate.timebaseSequence) || this.sequence)),
          kind: candidate.kind,
          direction: candidate.direction,
          event: compact(candidate.event, 120),
          actor: compact(candidate.actor, 80),
          recipient: compact(candidate.recipient, 80),
          connection: compact(candidate.connection, 80),
          room: compact(candidate.room, 80),
          messageType: compact(candidate.messageType, 100),
          appId: compact(candidate.appId, 100),
          channel: compact(candidate.channel, 100),
          outcome: compact(candidate.outcome, 80),
          bytes: Math.max(0, Math.floor(Number(candidate.bytes) || 0)),
          count: Math.max(1, Math.floor(Number(candidate.count) || 1)),
          data: cloneRecord(candidate.data),
        };
        const size = Buffer.byteLength(JSON.stringify(event), "utf8");
        if (!event.event || size > this.maxEventBytes) continue;
        this.events.push(event);
        this.lastAcceptedAt = Math.max(this.lastAcceptedAt, event.acceptedAt);
        this.retainedBytes += size;
        this.restored += 1;
        this.observeRestoredAliases(event);
      }
      this.trim(now);
      this.dirty = false;
      this.lastPersistedAt = Number(parsed.persistedAt) || 0;
      this.lastPersistedEventCount = this.events.length - this.eventStart;
      this.lastPersistedJsonBytes = Buffer.byteLength(restoredJson, "utf8");
      this.lastPersistedCompressedBytes = compressed.length;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
        this.lastPersistenceError = error instanceof Error ? error.message : String(error);
      }
    }
  }

  private async persist(): Promise<void> {
    if (!this.storagePath) return;
    this.trim(this.clockNow());
    const snapshot = {
      schema: STORE_SCHEMA,
      persistedAt: this.clockNow(),
      events: this.events.slice(this.eventStart),
    };
    const snapshotVersion = this.mutationVersion;
    const serialized = Buffer.from(JSON.stringify(snapshot), "utf8");
    try {
      const compressed = await brotliCompressAsync(serialized, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
        },
      }) as Buffer;
      await fs.promises.mkdir(path.dirname(this.storagePath), { recursive: true });
      await writeFileAtomically({
        targetPath: this.storagePath,
        transactionRoot: path.dirname(this.storagePath),
        buffer: compressed,
        expectedSize: compressed.length,
        skipIfUnchanged: true,
        recordDiagnostics: false,
        priority: "background",
        integrity: "sha256",
      });
      this.dirty = this.mutationVersion !== snapshotVersion;
      this.lastPersistedAt = snapshot.persistedAt;
      this.lastPersistedEventCount = snapshot.events.length;
      this.lastPersistedJsonBytes = serialized.length;
      this.lastPersistedCompressedBytes = compressed.length;
      this.lastPersistenceError = "";
    } catch (error) {
      this.lastPersistenceError = error instanceof Error ? error.message : String(error);
    }
  }

  private observeRestoredAlias(value: unknown): void {
    const match = /^([a-z][a-z0-9-]*)-(\d+)$/i.exec(compact(value, 80));
    if (!match) return;
    if (!/^(gm|player|connection|tab|room|entity|message)$/i.test(match[1])) return;
    this.aliasCounts.set(match[1], Math.max(Number(this.aliasCounts.get(match[1]) || 0), Number(match[2]) || 0));
  }

  private observeRestoredAliases(value: unknown, depth = 0): void {
    if (depth > MAX_DEPTH || value === null || value === undefined) return;
    if (typeof value === "string") {
      this.observeRestoredAlias(value);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item) => this.observeRestoredAliases(item, depth + 1));
      return;
    }
    if (typeof value !== "object") return;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      this.observeRestoredAlias(key);
      this.observeRestoredAliases(child, depth + 1);
    }
  }
}

export function validateReproducibleEventRecording(recording: unknown): recording is ReproducibleEventRecording {
  const value = recording as ReproducibleEventRecording;
  return !!(
    value && value.schema === REPRODUCIBLE_EVENT_LOG_SCHEMA &&
    value.version === 1 && value.sanitized === true &&
    Array.isArray(value.events) &&
    value.contentHash === contentHash(value.events)
  );
}

export function replayReproducibleEventLog(recording: unknown): ReproducibleReplayResult {
  if (!validateReproducibleEventRecording(recording)) {
    return {
      validHash: false,
      eventsApplied: 0,
      stateEvents: 0,
      finalState: {},
      finalStateHash: stateHash({}),
      frames: [],
    };
  }
  const sortedEvents = recording.events.slice().sort((left, right) => left.sequence - right.sequence);
  const state: Record<string, unknown> = {
    connections: {},
    apps: {},
  };
  const frames: ReproducibleReplayResult["frames"] = [];
  let stateEvents = 0;
  for (const event of sortedEvents) {
    if (event.kind === "connection" && event.connection) {
      const connections = state.connections as Record<string, unknown>;
      if (event.event === "connection:close") {
        delete connections[event.connection];
      } else {
        connections[event.connection] = {
          actor: event.actor,
          room: event.room,
          status: event.outcome || event.event.split(":").pop(),
        };
      }
    }
    if (event.kind === "state") {
      stateEvents += 1;
      const appKey = `${event.appId || "unknown"}:${event.channel || "default"}`;
      const apps = state.apps as Record<string, unknown>;
      const appState = cloneRecord(apps[appKey]);
      const payload = cloneRecord(event.data?.payload);
      const payloadType = event.messageType || "unknown";
      const entity = compact(payload.id || payload.tokenId || payload.objectId || payload.overlayId, 80);
      const action = compact(payload.action || payload.type || payloadType, 100).toLowerCase();
      if (/(delete|remove|clear)/.test(action) && entity) {
        const entities = cloneRecord(appState.entities);
        delete entities[entity];
        appState.entities = entities;
      } else if (entity) {
        const entities = cloneRecord(appState.entities);
        entities[entity] = /(patch|update|move)/.test(action)
          ? stableDeepMerge(cloneRecord(entities[entity]), payload)
          : payload;
        appState.entities = entities;
      } else {
        const latestByType = cloneRecord(appState.latestByType);
        latestByType[payloadType] = /(patch|update)/.test(action)
          ? stableDeepMerge(cloneRecord(latestByType[payloadType]), payload)
          : payload;
        appState.latestByType = latestByType;
      }
      appState.lastSequence = Number(event.data?.relaySequence) || event.sequence;
      apps[appKey] = appState;
    }
    frames.push({
      sequence: event.sequence,
      offsetMs: Number(event.offsetMs) || 0,
      event: event.event,
      stateHash: stateHash(state),
    });
  }
  return {
    validHash: true,
    eventsApplied: sortedEvents.length,
    stateEvents,
    finalState: state,
    finalStateHash: stateHash(state),
    frames,
  };
}
