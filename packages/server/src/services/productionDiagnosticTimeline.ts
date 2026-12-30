import fs from "fs";
import { serverMonotonicTime } from "./monotonicTimebase";

export type ProductionDiagnosticCategory = "websocket" | "runtime" | "queue" | "file" | "roll" | "system";
export type ProductionDiagnosticSeverity = "info" | "warn" | "error";

export interface ProductionDiagnosticEntry {
  sequence: number;
  eventId: string;
  ts: number;
  iso: string;
  receivedAt: number;
  wallReceivedAt: number;
  timebaseBootId: string;
  timebaseSequence: number;
  bootId: string;
  category: ProductionDiagnosticCategory;
  severity: ProductionDiagnosticSeverity;
  source: "server" | "client" | "recovered";
  event: string;
  correlationId: string;
  username: string;
  browsertag: string;
  port: string;
  connectionId: string;
  clientEventId: string;
  details: Record<string, unknown>;
}

export interface ProductionDiagnosticRecordOptions {
  category?: ProductionDiagnosticCategory;
  severity?: ProductionDiagnosticSeverity;
  source?: "server" | "client" | "recovered";
  correlationId?: string;
  timestamp?: number;
  clientEventId?: string;
  bootId?: string;
}

export interface ProductionDiagnosticSnapshotOptions {
  limit?: number;
  since?: number;
  categories?: ProductionDiagnosticCategory[];
  correlationId?: string;
  username?: string;
}

const DEFAULT_TIMELINE_LIMIT = 1200;
const MAX_TIMELINE_LIMIT = 5000;
const MAX_DETAIL_DEPTH = 3;
const MAX_DETAIL_KEYS = 40;
const MAX_ARRAY_ITEMS = 24;
const MAX_STRING_LENGTH = 360;
const MAX_SEEN_CLIENT_EVENTS = 4000;
const bootId = `${serverMonotonicTime.bootId}-${process.pid}`;

function readTimelineLimit(): number {
  const configured = Number(process.env.TSIM_PRODUCTION_TIMELINE_LIMIT);
  if (!Number.isFinite(configured) || configured < 100) return DEFAULT_TIMELINE_LIMIT;
  return Math.min(MAX_TIMELINE_LIMIT, Math.floor(configured));
}

function compactText(value: unknown, limit = MAX_STRING_LENGTH): string {
  return String(value === undefined || value === null ? "" : value)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase();
  if (/(bytes|length|size|hash)$/.test(normalized)) return false;
  return /(password|passord|secret|cookie|authorization|sessionid|sessioncookie|payload|content|requestbody|responsebody)/.test(normalized);
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string") return compactText(value);
  if (typeof value === "bigint") return Number(value);
  if (depth >= MAX_DETAIL_DEPTH) return compactText(value);
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_ITEMS).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [rawKey, child] of Object.entries(value as Record<string, unknown>).slice(0, MAX_DETAIL_KEYS)) {
      const key = compactText(rawKey, 80);
      if (!key || isSensitiveKey(key)) continue;
      result[key] = sanitizeValue(child, depth + 1);
    }
    return result;
  }
  return compactText(value);
}

function sanitizeDetails(details?: Record<string, unknown>): Record<string, unknown> {
  return (sanitizeValue(details || {}, 0) || {}) as Record<string, unknown>;
}

function inferCategory(event: string): ProductionDiagnosticCategory {
  const normalized = event.toLowerCase();
  if (normalized.includes("event-loop") || normalized.startsWith("runtime:")) return "runtime";
  if (normalized.startsWith("roll:") || normalized.startsWith("client:roll")) return "roll";
  if (
    normalized.includes("filequeue") || normalized.startsWith("queue:") ||
    normalized.startsWith("transfer:") || normalized.startsWith("rollqueue:")
  ) return "queue";
  if (
    normalized.startsWith("file:") || normalized.startsWith("mirror:") ||
    normalized.startsWith("atomic-file:") || normalized.startsWith("upload:")
  ) return "file";
  if (normalized.startsWith("connection:") || normalized.startsWith("client:websocket")) return "websocket";
  return "system";
}

function inferSeverity(event: string): ProductionDiagnosticSeverity {
  const normalized = event.toLowerCase();
  if (/(failed|failure|send-throw|write-error|fatal)/.test(normalized)) return "error";
  if (/(error|timeout|expired|reject|refused|stall|pressure-on|backpressure|unacknowledged|recovery-miss|close|reconnect)/.test(normalized)) {
    return "warn";
  }
  return "info";
}

function extractCorrelationId(
  category: ProductionDiagnosticCategory,
  details: Record<string, unknown>,
  explicit?: string,
): string {
  const direct = compactText(explicit || details.correlationId, 120);
  if (direct) return direct;
  const candidates: Array<[string, unknown]> = [
    ["roll", details.recoveryToken || details.rollId],
    ["file", details.uploadId || details.operationId],
    ["ws", details.connectionId],
    [category, details.requestId],
    [category, details.id],
  ];
  for (const [prefix, value] of candidates) {
    const normalized = compactText(value, 96);
    if (normalized) return `${prefix}:${normalized}`;
  }
  return "";
}

class ProductionDiagnosticTimeline {
  private readonly events: ProductionDiagnosticEntry[] = [];
  private readonly listeners = new Set<(entry: ProductionDiagnosticEntry) => void>();
  private readonly restoredFiles = new Set<string>();
  private readonly restoredEventIds = new Set<string>();
  private readonly restoredEventIdOrder: string[] = [];
  private readonly seenClientEventIds = new Set<string>();
  private readonly seenClientEventOrder: string[] = [];
  private sequence = 0;
  private dropped = 0;
  private restored = 0;

  record(
    eventValue: string,
    rawDetails: Record<string, unknown> = {},
    options: ProductionDiagnosticRecordOptions = {},
  ): ProductionDiagnosticEntry | null {
    const event = compactText(eventValue, 120);
    if (!event) return null;
    const details = sanitizeDetails(rawDetails);
    const clientEventId = compactText(options.clientEventId || details.clientEventId, 140);
    if (clientEventId && this.seenClientEventIds.has(clientEventId)) return null;
    if (clientEventId) this.rememberClientEventId(clientEventId);

    const accepted = serverMonotonicTime.stamp();
    const receivedAt = accepted.timeMs;
    const requestedTimestamp = Number(options.timestamp);
    const minimumTimestamp = receivedAt - 24 * 60 * 60 * 1000;
    const maximumTimestamp = receivedAt + 60 * 1000;
    const ts = Number.isFinite(requestedTimestamp)
      ? Math.max(minimumTimestamp, Math.min(maximumTimestamp, Math.floor(requestedTimestamp)))
      : receivedAt;
    const category = options.category || inferCategory(event);
    const sequence = ++this.sequence;
    const entry: ProductionDiagnosticEntry = {
      sequence,
      eventId: `${options.bootId || bootId}:${sequence.toString(36)}`,
      ts,
      iso: new Date(ts).toISOString(),
      receivedAt,
      wallReceivedAt: accepted.wallTimeMs,
      timebaseBootId: accepted.bootId,
      timebaseSequence: accepted.sequence,
      bootId: compactText(options.bootId || bootId, 100),
      category,
      severity: options.severity || inferSeverity(event),
      source: options.source || "server",
      event,
      correlationId: extractCorrelationId(category, details, options.correlationId),
      username: compactText(details.username || details.userId, 100),
      browsertag: compactText(details.browsertag, 120),
      port: compactText(details.port, 20),
      connectionId: compactText(details.connectionId, 120),
      clientEventId,
      details,
    };
    this.events.push(entry);
    this.trim();
    for (const listener of this.listeners) {
      try { listener(entry); } catch { /* Diagnostics must never affect the observed operation. */ }
    }
    return entry;
  }

  snapshot(options: ProductionDiagnosticSnapshotOptions = {}) {
    const categories = new Set(options.categories || []);
    const correlationId = compactText(options.correlationId, 120);
    const username = compactText(options.username, 100).toLowerCase();
    const since = Math.max(0, Number(options.since) || 0);
    const limit = Math.max(1, Math.min(readTimelineLimit(), Math.floor(Number(options.limit) || 400)));
    const filtered = this.events.filter((entry) => {
      if (since && entry.receivedAt < since) return false;
      if (categories.size && !categories.has(entry.category)) return false;
      if (correlationId && entry.correlationId !== correlationId) return false;
      if (username && entry.username.toLowerCase() !== username && entry.category !== "runtime" && entry.category !== "queue") return false;
      return true;
    }).sort((left, right) => left.sequence - right.sequence);
    const events = filtered.slice(-limit).map((entry) => ({ ...entry, details: { ...entry.details } }));
    const byCategory: Record<string, number> = {};
    const bySeverity: Record<string, number> = {};
    for (const entry of this.events) {
      byCategory[entry.category] = Number(byCategory[entry.category] || 0) + 1;
      bySeverity[entry.severity] = Number(bySeverity[entry.severity] || 0) + 1;
    }
    return {
      schema: "tsim-production-timeline-v1",
      bootId,
      generatedAt: Date.now(),
      retained: this.events.length,
      limit: readTimelineLimit(),
      dropped: this.dropped,
      restored: this.restored,
      byCategory,
      bySeverity,
      events,
    };
  }

  subscribe(listener: (entry: ProductionDiagnosticEntry) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  restoreFromDebugStateFile(filePathValue: string): number {
    const filePath = String(filePathValue || "").trim();
    if (!filePath || this.restoredFiles.has(filePath)) return 0;
    this.restoredFiles.add(filePath);
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      return this.restoreSnapshot(parsed && parsed.productionTimeline);
    } catch {
      return 0;
    }
  }

  restoreSnapshot(value: unknown): number {
    const previous = value && typeof value === "object"
      ? value as { events?: unknown[] }
      : null;
    const entries = Array.isArray(previous?.events)
      ? previous.events.slice(-readTimelineLimit())
      : [];
    let accepted = 0;
    for (const candidate of entries) {
      if (!candidate || typeof candidate !== "object") continue;
      const value = candidate as Partial<ProductionDiagnosticEntry>;
      if (!value.event) continue;
      const restoredEventId = compactText(value.eventId, 160);
      if (restoredEventId && this.restoredEventIds.has(restoredEventId)) continue;
      const details = value.details && typeof value.details === "object" ? value.details : {};
      const entry = this.record(String(value.event), {
        ...details,
        username: value.username || (details as any).username,
        browsertag: value.browsertag || (details as any).browsertag,
        port: value.port || (details as any).port,
        connectionId: value.connectionId || (details as any).connectionId,
      }, {
        category: value.category,
        severity: value.severity,
        source: "recovered",
        correlationId: value.correlationId,
        timestamp: Number(value.ts),
        clientEventId: value.clientEventId,
        bootId: compactText(value.bootId || "previous", 100),
      });
      if (!entry) continue;
      if (restoredEventId) this.rememberRestoredEventId(restoredEventId);
      accepted += 1;
    }
    this.restored += accepted;
    return accepted;
  }

  resetForTests(): void {
    this.events.splice(0);
    this.listeners.clear();
    this.restoredFiles.clear();
    this.restoredEventIds.clear();
    this.restoredEventIdOrder.splice(0);
    this.seenClientEventIds.clear();
    this.seenClientEventOrder.splice(0);
    this.sequence = 0;
    this.dropped = 0;
    this.restored = 0;
  }

  private rememberClientEventId(eventId: string): void {
    this.seenClientEventIds.add(eventId);
    this.seenClientEventOrder.push(eventId);
    while (this.seenClientEventOrder.length > MAX_SEEN_CLIENT_EVENTS) {
      const oldest = this.seenClientEventOrder.shift();
      if (oldest) this.seenClientEventIds.delete(oldest);
    }
  }

  private rememberRestoredEventId(eventId: string): void {
    this.restoredEventIds.add(eventId);
    this.restoredEventIdOrder.push(eventId);
    while (this.restoredEventIdOrder.length > MAX_SEEN_CLIENT_EVENTS) {
      const oldest = this.restoredEventIdOrder.shift();
      if (oldest) this.restoredEventIds.delete(oldest);
    }
  }

  private trim(): void {
    const overflow = this.events.length - readTimelineLimit();
    if (overflow <= 0) return;
    this.events.splice(0, overflow);
    this.dropped += overflow;
  }
}

const productionDiagnosticTimeline = new ProductionDiagnosticTimeline();

export function recordProductionDiagnostic(
  event: string,
  details?: Record<string, unknown>,
  options?: ProductionDiagnosticRecordOptions,
): ProductionDiagnosticEntry | null {
  return productionDiagnosticTimeline.record(event, details, options);
}

export function getProductionDiagnosticTimeline(options?: ProductionDiagnosticSnapshotOptions) {
  return productionDiagnosticTimeline.snapshot(options);
}

export function subscribeProductionDiagnostics(listener: (entry: ProductionDiagnosticEntry) => void): () => void {
  return productionDiagnosticTimeline.subscribe(listener);
}

export function restoreProductionDiagnosticTimeline(filePath: string): number {
  return productionDiagnosticTimeline.restoreFromDebugStateFile(filePath);
}

export function restoreProductionDiagnosticCheckpoint(snapshot: unknown): number {
  return productionDiagnosticTimeline.restoreSnapshot(snapshot);
}

export function resetProductionDiagnosticTimelineForTests(): void {
  productionDiagnosticTimeline.resetForTests();
}

export function getProductionDiagnosticBootId(): string {
  return bootId;
}
