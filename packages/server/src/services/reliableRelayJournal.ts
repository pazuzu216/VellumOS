import { randomUUID } from "crypto";
import type { MonotonicTimeStamp } from "./monotonicTimebase";

export interface ReliableRelayJournalOptions {
  ttlMs: number;
  maxEntries: number;
  maxBytes: number;
  epoch?: string;
  snapshot?: unknown;
}

export interface ReliableRelayInput {
  messageId: string;
  senderKey: string;
  senderUserId: string;
  senderLogin: string;
  senderConnectionId: string;
  roomId?: string;
  recipient: string;
  payload: string;
  payloadBytes: number;
  createdAt?: number;
  serverClock?: MonotonicTimeStamp;
}

export interface ReliableRelayEntry extends ReliableRelayInput {
  sequence: number;
  createdAt: number;
  deliveredTo: Set<string>;
  acknowledgedBy: Set<string>;
}

export interface ReliableRelayPendingDelivery {
  entry: ReliableRelayEntry;
  identityKey: string;
}

export interface ReliableRelayAppendResult {
  entry: ReliableRelayEntry;
  duplicate: boolean;
}

export interface ReliableRelayReplayResult {
  entries: ReliableRelayEntry[];
  earliestSequence: number;
  latestSequence: number;
  throughSequence: number;
  hasMore: boolean;
  gap: boolean;
}

export interface ReliableRelayJournalSnapshotEntry extends Omit<ReliableRelayEntry, "acknowledgedBy" | "deliveredTo"> {
  deliveredTo: string[];
  acknowledgedBy: string[];
}

export interface ReliableRelayJournalSnapshot {
  schema: "tsim-reliable-relay-journal-v1";
  version: 1;
  savedAt: number;
  epoch: string;
  nextSequence: number;
  entries: ReliableRelayJournalSnapshotEntry[];
  metrics: {
    duplicates: number;
    acknowledgements: number;
    evictions: number;
  };
}

function finiteInteger(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.floor(parsed) : fallback;
}

export class ReliableRelayJournal {
  readonly epoch: string;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly entries: ReliableRelayEntry[] = [];
  private entryHead = 0;
  private readonly entriesBySenderMessage = new Map<string, ReliableRelayEntry>();
  private readonly entriesBySequence = new Map<number, ReliableRelayEntry>();
  private nextSequence = 0;
  private totalBytes = 0;
  private duplicateCount = 0;
  private acknowledgementCount = 0;
  private evictionCount = 0;

  constructor(options: ReliableRelayJournalOptions) {
    this.ttlMs = Math.max(1000, finiteInteger(options.ttlMs, 15 * 60 * 1000));
    this.maxEntries = Math.max(1, finiteInteger(options.maxEntries, 20000));
    this.maxBytes = Math.max(1024, finiteInteger(options.maxBytes, 32 * 1024 * 1024));
    const snapshotEpoch = options.snapshot && typeof options.snapshot === "object"
      ? String((options.snapshot as Record<string, unknown>).epoch || "").trim()
      : "";
    this.epoch = String(options.epoch || snapshotEpoch || randomUUID()).trim();
    if (options.snapshot) this.restore(options.snapshot);
  }

  append(input: ReliableRelayInput): ReliableRelayAppendResult {
    const now = Math.max(0, finiteInteger(input.createdAt, Date.now()));
    this.prune(now);
    const senderKey = String(input.senderKey || "").trim().toLowerCase();
    const messageId = String(input.messageId || "").trim();
    const dedupeKey = this.dedupeKey(senderKey, messageId);
    const existing = this.entriesBySenderMessage.get(dedupeKey);
    if (existing) {
      this.duplicateCount += 1;
      return { entry: existing, duplicate: true };
    }

    const entry: ReliableRelayEntry = {
      ...input,
      messageId,
      senderKey,
      roomId: String(input.roomId || "").trim(),
      sequence: ++this.nextSequence,
      createdAt: now,
      payloadBytes: Math.max(0, finiteInteger(input.payloadBytes, 0)),
      deliveredTo: new Set<string>(),
      acknowledgedBy: new Set<string>(),
    };
    this.entries.push(entry);
    this.entriesBySenderMessage.set(dedupeKey, entry);
    this.entriesBySequence.set(entry.sequence, entry);
    this.totalBytes += entry.payloadBytes;
    this.prune(now);
    return { entry, duplicate: false };
  }

  markDelivered(sequence: unknown, messageId: unknown, identityKey: string): boolean {
    const entry = this.getEntry(sequence, messageId);
    const normalizedIdentity = String(identityKey || "").trim().toLowerCase();
    if (!entry || !normalizedIdentity || entry.deliveredTo.has(normalizedIdentity)) return false;
    entry.deliveredTo.add(normalizedIdentity);
    return true;
  }

  acknowledge(sequence: unknown, messageId: unknown, identityKey: string): boolean {
    const normalizedSequence = Math.max(0, finiteInteger(sequence, 0));
    const normalizedMessageId = String(messageId || "").trim();
    const normalizedIdentity = String(identityKey || "").trim().toLowerCase();
    if (!normalizedSequence || !normalizedMessageId || !normalizedIdentity) return false;
    const entry = this.entriesBySequence.get(normalizedSequence);
    if (entry && entry.messageId !== normalizedMessageId) return false;
    if (!entry || entry.acknowledgedBy.has(normalizedIdentity)) return false;
    entry.acknowledgedBy.add(normalizedIdentity);
    this.acknowledgementCount += 1;
    return true;
  }

  replayAfter(
    afterSequence: unknown,
    matches: (entry: ReliableRelayEntry) => boolean,
    limit: number,
    now = Date.now(),
  ): ReliableRelayReplayResult {
    this.prune(now);
    const after = Math.max(0, finiteInteger(afterSequence, 0));
    const earliestSequence = this.activeEntryCount()
      ? this.entries[this.entryHead].sequence
      : this.nextSequence + 1;
    const latestSequence = this.nextSequence;
    const maxResults = Math.max(1, finiteInteger(limit, 1000));
    const matched: ReliableRelayEntry[] = [];
    let hasMore = false;

    for (let index = this.entryHead; index < this.entries.length; index += 1) {
      const entry = this.entries[index];
      if (entry.sequence <= after || !matches(entry)) continue;
      if (matched.length >= maxResults) {
        hasMore = true;
        break;
      }
      matched.push(entry);
    }

    const throughSequence = hasMore && matched.length
      ? matched[matched.length - 1].sequence
      : latestSequence;
    return {
      entries: matched,
      earliestSequence,
      latestSequence,
      throughSequence,
      hasMore,
      gap: after > 0 && earliestSequence > after + 1,
    };
  }

  getEntry(sequence: unknown, messageId: unknown): ReliableRelayEntry | null {
    const normalizedSequence = Math.max(0, finiteInteger(sequence, 0));
    const normalizedMessageId = String(messageId || "").trim();
    if (!normalizedSequence || !normalizedMessageId) return null;
    const entry = this.entriesBySequence.get(normalizedSequence);
    return entry && entry.messageId === normalizedMessageId ? entry : null;
  }

  getPendingDeliveries(now = Date.now()): ReliableRelayPendingDelivery[] {
    this.prune(now);
    const pending: ReliableRelayPendingDelivery[] = [];
    for (let index = this.entryHead; index < this.entries.length; index += 1) {
      const entry = this.entries[index];
      for (const identityKey of entry.deliveredTo) {
        if (!entry.acknowledgedBy.has(identityKey)) pending.push({ entry, identityKey });
      }
    }
    return pending;
  }

  getState() {
    this.prune(Date.now());
    const activeEntries = this.activeEntryCount();
    const firstEntry = activeEntries ? this.entries[this.entryHead] : null;
    const pendingDeliveries = this.getPendingDeliveries().length;
    return {
      epoch: this.epoch,
      entries: activeEntries,
      bytes: this.totalBytes,
      earliestSequence: firstEntry ? firstEntry.sequence : this.nextSequence + 1,
      latestSequence: this.nextSequence,
      duplicates: this.duplicateCount,
      acknowledgements: this.acknowledgementCount,
      pendingDeliveries,
      evictions: this.evictionCount,
    };
  }

  snapshot(now = Date.now()): ReliableRelayJournalSnapshot {
    this.prune(now);
    return {
      schema: "tsim-reliable-relay-journal-v1",
      version: 1,
      savedAt: now,
      epoch: this.epoch,
      nextSequence: this.nextSequence,
      entries: this.entries.slice(this.entryHead).map((entry) => ({
        ...entry,
        deliveredTo: Array.from(entry.deliveredTo),
        acknowledgedBy: Array.from(entry.acknowledgedBy),
      })),
      metrics: {
        duplicates: this.duplicateCount,
        acknowledgements: this.acknowledgementCount,
        evictions: this.evictionCount,
      },
    };
  }

  private restore(value: unknown): void {
    if (!value || typeof value !== "object") return;
    const snapshot = value as Partial<ReliableRelayJournalSnapshot>;
    if (
      snapshot.schema !== "tsim-reliable-relay-journal-v1"
      || snapshot.version !== 1
      || String(snapshot.epoch || "").trim() !== this.epoch
    ) return;

    const now = Date.now();
    const oldestAllowed = now - this.ttlMs;
    const sourceEntries = Array.isArray(snapshot.entries) ? snapshot.entries : [];
    for (const source of sourceEntries) {
      if (!source || typeof source !== "object") continue;
      const sequence = Math.max(1, finiteInteger(source.sequence, 0));
      const createdAt = Math.max(0, finiteInteger(source.createdAt, 0));
      const messageId = String(source.messageId || "").trim();
      const senderKey = String(source.senderKey || "").trim().toLowerCase();
      const payload = String(source.payload || "");
      const payloadBytes = Math.max(0, finiteInteger(source.payloadBytes, Buffer.byteLength(payload, "utf8")));
      if (!sequence || !createdAt || createdAt < oldestAllowed || !messageId || !senderKey || !payload) continue;
      if (this.entriesBySequence.has(sequence) || this.entriesBySenderMessage.has(this.dedupeKey(senderKey, messageId))) {
        continue;
      }
      const entry: ReliableRelayEntry = {
        messageId,
        senderKey,
        senderUserId: String(source.senderUserId || ""),
        senderLogin: String(source.senderLogin || ""),
        senderConnectionId: String(source.senderConnectionId || ""),
        roomId: String(source.roomId || "").trim(),
        recipient: String(source.recipient || ""),
        payload,
        payloadBytes,
        sequence,
        createdAt,
        serverClock: source.serverClock && typeof source.serverClock === "object"
          ? { ...source.serverClock } as MonotonicTimeStamp
          : undefined,
        deliveredTo: new Set(
          (Array.isArray(source.deliveredTo) ? source.deliveredTo : [])
            .map((identity) => String(identity || "").trim().toLowerCase())
            .filter(Boolean),
        ),
        acknowledgedBy: new Set(
          (Array.isArray(source.acknowledgedBy) ? source.acknowledgedBy : [])
            .map((identity) => String(identity || "").trim().toLowerCase())
            .filter(Boolean),
        ),
      };
      this.entries.push(entry);
      this.entriesBySequence.set(sequence, entry);
      this.entriesBySenderMessage.set(this.dedupeKey(senderKey, messageId), entry);
      this.totalBytes += payloadBytes;
      this.nextSequence = Math.max(this.nextSequence, sequence);
    }
    this.entries.sort((left, right) => left.sequence - right.sequence);
    this.nextSequence = Math.max(this.nextSequence, finiteInteger(snapshot.nextSequence, 0));
    const metrics = snapshot.metrics && typeof snapshot.metrics === "object" ? snapshot.metrics : null;
    this.duplicateCount = Math.max(0, finiteInteger(metrics?.duplicates, 0));
    this.acknowledgementCount = Math.max(0, finiteInteger(metrics?.acknowledgements, 0));
    this.evictionCount = Math.max(0, finiteInteger(metrics?.evictions, 0));
    this.prune(now);
  }

  private prune(now: number) {
    const oldestAllowed = now - this.ttlMs;
    while (
      this.activeEntryCount() > 0 &&
      (
        this.entries[this.entryHead].createdAt < oldestAllowed ||
        this.activeEntryCount() > this.maxEntries ||
        this.totalBytes > this.maxBytes
      )
    ) {
      const removed = this.entries[this.entryHead++];
      this.totalBytes = Math.max(0, this.totalBytes - removed.payloadBytes);
      const key = this.dedupeKey(removed.senderKey, removed.messageId);
      if (this.entriesBySenderMessage.get(key) === removed) {
        this.entriesBySenderMessage.delete(key);
      }
      this.entriesBySequence.delete(removed.sequence);
      this.evictionCount += 1;
    }
    if (this.entryHead >= 4096 && this.entryHead * 2 >= this.entries.length) {
      this.entries.splice(0, this.entryHead);
      this.entryHead = 0;
    }
  }

  private activeEntryCount(): number {
    return this.entries.length - this.entryHead;
  }

  private dedupeKey(senderKey: string, messageId: string): string {
    return `${String(senderKey || "").trim().toLowerCase()}\u0000${String(messageId || "").trim()}`;
  }
}
