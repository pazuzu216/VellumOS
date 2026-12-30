export type ClientMatrixAckKind = "queue" | "reliable-relay" | "roll-result";

export interface ClientMatrixIdentity {
  connectionId: string;
  userId: string;
  username: string;
  roomId: string;
  isGM: boolean;
  browsertag?: string;
  connectedAt?: number;
}

interface ClientMatrixMetricState {
  key: string;
  roomId: string;
  identityKey: string;
  userId: string;
  username: string;
  isGM: boolean;
  firstSeenAt: number;
  lastSeenAt: number;
  lastConnectedAt: number;
  lastDisconnectedAt: number;
  lastDisconnectReason: string;
  connectionsOpened: number;
  reconnects: number;
  disconnects: number;
  activeConnectionIds: Set<string>;
  connectionTags: Map<string, string>;
  seenTags: Set<string>;
  bytesFromClient: number;
  bytesToClient: number;
  messagesFromClient: number;
  messagesToClient: number;
  latencySamples: number;
  latencyTotalMs: number;
  latencyLastMs: number;
  latencyMaxMs: number;
  latencyLastAt: number;
  ackSamples: number;
  ackTotalMs: number;
  ackLastMs: number;
  ackMaxMs: number;
  ackLastAt: number;
  ackByKind: Record<ClientMatrixAckKind, number>;
  lostMessages: number;
  lostBytes: number;
  lossByKind: Record<string, number>;
  retries: number;
}

export interface ClientMatrixRow {
  id: string;
  userId: string;
  username: string;
  roomId: string;
  isGM: boolean;
  online: boolean;
  activeConnections: number;
  subscribedConnections: number;
  connectionsOpened: number;
  reconnects: number;
  disconnects: number;
  connectedAt: number;
  lastSeenAt: number;
  lastDisconnectedAt: number;
  lastDisconnectReason: string;
  latency: {
    samples: number;
    lastMs: number;
    averageMs: number;
    maxMs: number;
    measuredAt: number;
  };
  ack: {
    samples: number;
    lastMs: number;
    averageMs: number;
    maxMs: number;
    measuredAt: number;
    byKind: Record<ClientMatrixAckKind, number>;
  };
  loss: {
    messages: number;
    bytes: number;
    retries: number;
    byKind: Record<string, number>;
  };
  traffic: {
    fromClientBytes: number;
    toClientBytes: number;
    fromClientMessages: number;
    toClientMessages: number;
  };
}

export interface ClientMatrixSnapshot {
  schema: "tsim-client-matrix-v1";
  version: 1;
  capturedAt: number;
  roomId: string;
  rows: ClientMatrixRow[];
}

export interface ClientMatrixMetricsOptions {
  maxEntries?: number;
  retentionMs?: number;
  disconnectedVisibleMs?: number;
  maxSeenTagsPerUser?: number;
}

const DEFAULT_MAX_ENTRIES = 500;
const DEFAULT_RETENTION_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DISCONNECTED_VISIBLE_MS = 30 * 60 * 1000;
const DEFAULT_MAX_SEEN_TAGS = 64;

function finiteNonNegative(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, number) : 0;
}

function identityPart(value: unknown, fallback: string): string {
  const normalized = String(value == null ? "" : value).trim().toLocaleLowerCase("en-US");
  return normalized || fallback;
}

function displayPart(value: unknown, fallback: string): string {
  const normalized = String(value == null ? "" : value).trim().slice(0, 160);
  return normalized || fallback;
}

export class ClientMatrixMetrics {
  private readonly states = new Map<string, ClientMatrixMetricState>();
  private readonly maxEntries: number;
  private readonly retentionMs: number;
  private readonly disconnectedVisibleMs: number;
  private readonly maxSeenTagsPerUser: number;

  constructor(options: ClientMatrixMetricsOptions = {}) {
    this.maxEntries = Math.max(10, Math.floor(Number(options.maxEntries) || DEFAULT_MAX_ENTRIES));
    this.retentionMs = Math.max(60_000, Math.floor(Number(options.retentionMs) || DEFAULT_RETENTION_MS));
    this.disconnectedVisibleMs = Math.max(
      60_000,
      Math.floor(Number(options.disconnectedVisibleMs) || DEFAULT_DISCONNECTED_VISIBLE_MS),
    );
    this.maxSeenTagsPerUser = Math.max(
      4,
      Math.floor(Number(options.maxSeenTagsPerUser) || DEFAULT_MAX_SEEN_TAGS),
    );
  }

  connect(identity: ClientMatrixIdentity, now = Date.now()): void {
    const state = this.getOrCreate(identity, now);
    const connectionId = displayPart(identity.connectionId, "");
    if (!connectionId || state.activeConnectionIds.has(connectionId)) return;
    state.activeConnectionIds.add(connectionId);
    state.connectionsOpened += 1;
    state.lastConnectedAt = Math.max(state.lastConnectedAt, finiteNonNegative(identity.connectedAt) || now);
    state.lastSeenAt = now;
  }

  move(identity: ClientMatrixIdentity, previousRoomId: unknown, now = Date.now()): void {
    const previousKey = this.stateKey(previousRoomId, identity.username || identity.userId);
    const nextKey = this.stateKey(identity.roomId, identity.username || identity.userId);
    if (previousKey !== nextKey) {
      const previous = this.states.get(previousKey);
      if (previous) {
        this.removeActiveConnection(previous, identity.connectionId);
        previous.lastSeenAt = now;
        previous.lastDisconnectedAt = now;
        previous.lastDisconnectReason = "game-change";
      }
    }
    this.connect(identity, now);
    if (identity.browsertag) this.subscribe(identity, now);
  }

  subscribe(identity: ClientMatrixIdentity, now = Date.now()): void {
    const state = this.getOrCreate(identity, now);
    const connectionId = displayPart(identity.connectionId, "");
    const browsertag = displayPart(identity.browsertag, "");
    if (!connectionId || !browsertag) return;
    if (!state.activeConnectionIds.has(connectionId)) this.connect(identity, now);
    if (state.connectionTags.get(connectionId) === browsertag) return;

    if (state.seenTags.has(browsertag)) state.reconnects += 1;
    state.seenTags.delete(browsertag);
    state.seenTags.add(browsertag);
    while (state.seenTags.size > this.maxSeenTagsPerUser) {
      const oldest = state.seenTags.values().next().value;
      if (!oldest) break;
      state.seenTags.delete(oldest);
    }
    state.connectionTags.set(connectionId, browsertag);
    state.lastSeenAt = now;
  }

  disconnect(identity: ClientMatrixIdentity, reason: unknown, now = Date.now()): void {
    const state = this.states.get(this.stateKey(identity.roomId, identity.username || identity.userId));
    if (!state) return;
    const wasActive = state.activeConnectionIds.has(String(identity.connectionId || ""));
    this.removeActiveConnection(state, identity.connectionId);
    if (wasActive) state.disconnects += 1;
    state.lastDisconnectedAt = now;
    state.lastDisconnectReason = displayPart(reason, "closed").slice(0, 120);
    state.lastSeenAt = now;
  }

  recordTraffic(
    identity: ClientMatrixIdentity,
    direction: "from-client" | "to-client",
    bytes: unknown,
    now = Date.now(),
  ): void {
    const state = this.getOrCreate(identity, now);
    const normalizedBytes = finiteNonNegative(bytes);
    if (direction === "from-client") {
      state.bytesFromClient += normalizedBytes;
      state.messagesFromClient += 1;
    } else {
      state.bytesToClient += normalizedBytes;
      state.messagesToClient += 1;
    }
    state.lastSeenAt = now;
  }

  recordLatency(identity: ClientMatrixIdentity, durationMs: unknown, now = Date.now()): void {
    const duration = Math.min(10 * 60 * 1000, finiteNonNegative(durationMs));
    const state = this.getOrCreate(identity, now);
    state.latencySamples += 1;
    state.latencyTotalMs += duration;
    state.latencyLastMs = duration;
    state.latencyMaxMs = Math.max(state.latencyMaxMs, duration);
    state.latencyLastAt = now;
    state.lastSeenAt = now;
  }

  recordAck(
    identity: ClientMatrixIdentity,
    kind: ClientMatrixAckKind,
    durationMs: unknown,
    now = Date.now(),
  ): void {
    const duration = Math.min(24 * 60 * 60 * 1000, finiteNonNegative(durationMs));
    const state = this.getOrCreate(identity, now);
    state.ackSamples += 1;
    state.ackTotalMs += duration;
    state.ackLastMs = duration;
    state.ackMaxMs = Math.max(state.ackMaxMs, duration);
    state.ackLastAt = now;
    state.ackByKind[kind] += 1;
    state.lastSeenAt = now;
  }

  recordLoss(
    identity: ClientMatrixIdentity,
    kind: unknown,
    count = 1,
    bytes = 0,
    now = Date.now(),
  ): void {
    const state = this.getOrCreate(identity, now);
    const normalizedCount = Math.max(1, Math.floor(Number(count) || 1));
    const normalizedKind = displayPart(kind, "unknown").toLocaleLowerCase("en-US").slice(0, 80);
    state.lostMessages += normalizedCount;
    state.lostBytes += finiteNonNegative(bytes);
    state.lossByKind[normalizedKind] = (state.lossByKind[normalizedKind] || 0) + normalizedCount;
    state.lastSeenAt = now;
  }

  recordRetry(identity: ClientMatrixIdentity, kind: unknown, now = Date.now()): void {
    const state = this.getOrCreate(identity, now);
    state.retries += 1;
    this.recordLoss(identity, kind || "ack-timeout", 1, 0, now);
  }

  snapshot(roomId: unknown, now = Date.now()): ClientMatrixSnapshot {
    const normalizedRoom = identityPart(roomId, "__lobby__");
    this.prune(now);
    const rows = Array.from(this.states.values())
      .filter((state) => state.roomId === normalizedRoom)
      .filter((state) => (
        state.activeConnectionIds.size > 0 ||
        now - state.lastSeenAt <= this.disconnectedVisibleMs
      ))
      .map((state): ClientMatrixRow => ({
        id: state.identityKey,
        userId: state.userId,
        username: state.username,
        roomId: state.roomId,
        isGM: state.isGM,
        online: state.activeConnectionIds.size > 0,
        activeConnections: state.activeConnectionIds.size,
        subscribedConnections: state.connectionTags.size,
        connectionsOpened: state.connectionsOpened,
        reconnects: state.reconnects,
        disconnects: state.disconnects,
        connectedAt: state.lastConnectedAt,
        lastSeenAt: state.lastSeenAt,
        lastDisconnectedAt: state.lastDisconnectedAt,
        lastDisconnectReason: state.lastDisconnectReason,
        latency: {
          samples: state.latencySamples,
          lastMs: Math.round(state.latencyLastMs),
          averageMs: state.latencySamples
            ? Math.round(state.latencyTotalMs / state.latencySamples)
            : 0,
          maxMs: Math.round(state.latencyMaxMs),
          measuredAt: state.latencyLastAt,
        },
        ack: {
          samples: state.ackSamples,
          lastMs: Math.round(state.ackLastMs),
          averageMs: state.ackSamples ? Math.round(state.ackTotalMs / state.ackSamples) : 0,
          maxMs: Math.round(state.ackMaxMs),
          measuredAt: state.ackLastAt,
          byKind: { ...state.ackByKind },
        },
        loss: {
          messages: state.lostMessages,
          bytes: state.lostBytes,
          retries: state.retries,
          byKind: { ...state.lossByKind },
        },
        traffic: {
          fromClientBytes: state.bytesFromClient,
          toClientBytes: state.bytesToClient,
          fromClientMessages: state.messagesFromClient,
          toClientMessages: state.messagesToClient,
        },
      }))
      .sort((left, right) => left.username.localeCompare(right.username, "nb"));
    return {
      schema: "tsim-client-matrix-v1",
      version: 1,
      capturedAt: now,
      roomId: normalizedRoom,
      rows,
    };
  }

  private getOrCreate(identity: ClientMatrixIdentity, now: number): ClientMatrixMetricState {
    const roomId = identityPart(identity.roomId, "__lobby__");
    const identityKey = identityPart(identity.username || identity.userId, "unknown");
    const key = this.stateKey(roomId, identityKey);
    let state = this.states.get(key);
    if (!state) {
      state = {
        key,
        roomId,
        identityKey,
        userId: displayPart(identity.userId, identityKey),
        username: displayPart(identity.username, displayPart(identity.userId, identityKey)),
        isGM: identity.isGM === true,
        firstSeenAt: now,
        lastSeenAt: now,
        lastConnectedAt: 0,
        lastDisconnectedAt: 0,
        lastDisconnectReason: "",
        connectionsOpened: 0,
        reconnects: 0,
        disconnects: 0,
        activeConnectionIds: new Set(),
        connectionTags: new Map(),
        seenTags: new Set(),
        bytesFromClient: 0,
        bytesToClient: 0,
        messagesFromClient: 0,
        messagesToClient: 0,
        latencySamples: 0,
        latencyTotalMs: 0,
        latencyLastMs: 0,
        latencyMaxMs: 0,
        latencyLastAt: 0,
        ackSamples: 0,
        ackTotalMs: 0,
        ackLastMs: 0,
        ackMaxMs: 0,
        ackLastAt: 0,
        ackByKind: {
          queue: 0,
          "reliable-relay": 0,
          "roll-result": 0,
        },
        lostMessages: 0,
        lostBytes: 0,
        lossByKind: {},
        retries: 0,
      };
      this.states.set(key, state);
      this.prune(now);
    } else {
      state.userId = displayPart(identity.userId, state.userId);
      state.username = displayPart(identity.username, state.username);
      state.isGM = state.isGM || identity.isGM === true;
      state.lastSeenAt = now;
    }
    return state;
  }

  private removeActiveConnection(
    state: ClientMatrixMetricState,
    connectionIdValue: unknown,
  ): void {
    const connectionId = String(connectionIdValue || "");
    state.activeConnectionIds.delete(connectionId);
    state.connectionTags.delete(connectionId);
  }

  private stateKey(roomId: unknown, username: unknown): string {
    return `${identityPart(roomId, "__lobby__")}|${identityPart(username, "unknown")}`;
  }

  private prune(now: number): void {
    for (const [key, state] of this.states) {
      if (state.activeConnectionIds.size === 0 && now - state.lastSeenAt > this.retentionMs) {
        this.states.delete(key);
      }
    }
    if (this.states.size <= this.maxEntries) return;
    const inactive = Array.from(this.states.values())
      .filter((state) => state.activeConnectionIds.size === 0)
      .sort((left, right) => left.lastSeenAt - right.lastSeenAt);
    for (const state of inactive) {
      if (this.states.size <= this.maxEntries) break;
      this.states.delete(state.key);
    }
  }
}
