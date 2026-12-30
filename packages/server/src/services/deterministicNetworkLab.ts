export type NetworkLabDirection = "inbound" | "outbound";

export interface DeterministicNetworkFaultProfile {
  seed: string;
  directions?: NetworkLabDirection[];
  targetTypes?: string[];
  minDelayMs?: number;
  maxDelayMs?: number;
  dropEvery?: number;
  duplicateEvery?: number;
  reorderEvery?: number;
  reorderExtraDelayMs?: number;
  maxPendingDeliveries?: number;
}

export interface DeterministicServerLoadProfile {
  seed?: string;
  pulseMs?: number;
  intervalMs?: number;
}

export interface NetworkLabFrame {
  direction: NetworkLabDirection;
  messageType: string;
  connectionKey?: string;
  context?: string;
  bytes?: number;
}

interface NormalizedFaultProfile {
  seed: string;
  directions: Set<NetworkLabDirection>;
  targetTypes: Set<string>;
  minDelayMs: number;
  maxDelayMs: number;
  dropEvery: number;
  duplicateEvery: number;
  reorderEvery: number;
  reorderExtraDelayMs: number;
  maxPendingDeliveries: number;
}

interface FaultCounters {
  framesSeen: number;
  targeted: number;
  bytesTargeted: number;
  dropped: number;
  duplicated: number;
  delayed: number;
  reordered: number;
  delivered: number;
  cancelled: number;
  bypassedCapacity: number;
  deliveryErrors: number;
}

const DEFAULT_TARGET_TYPES = [
  "RELIABLE_RELAY",
  "RELIABLE_RELAY_ACK",
  "RELIABLE_RELAY_ACCEPTED",
  "RELIABLE_RELAY_RESUME",
  "RELIABLE_RELAY_RESUMED",
];

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  const numeric = Math.floor(Number(value));
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(min, Math.min(max, numeric));
}

function hash32(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function makeCounters(): FaultCounters {
  return {
    framesSeen: 0,
    targeted: 0,
    bytesTargeted: 0,
    dropped: 0,
    duplicated: 0,
    delayed: 0,
    reordered: 0,
    delivered: 0,
    cancelled: 0,
    bypassedCapacity: 0,
    deliveryErrors: 0,
  };
}

function normalizeMessageType(value: unknown): string {
  return String(value || "UNKNOWN").trim().toUpperCase().slice(0, 100) || "UNKNOWN";
}

function normalizeProfile(profile: DeterministicNetworkFaultProfile): NormalizedFaultProfile {
  const minDelayMs = clampInteger(profile.minDelayMs, 0, 0, 60_000);
  const maxDelayMs = clampInteger(profile.maxDelayMs, Math.max(minDelayMs, 120), minDelayMs, 60_000);
  const targetTypes = (profile.targetTypes && profile.targetTypes.length
    ? profile.targetTypes
    : DEFAULT_TARGET_TYPES).map(normalizeMessageType);
  const directions = (profile.directions && profile.directions.length
    ? profile.directions
    : ["inbound", "outbound"]).filter((value): value is NetworkLabDirection => (
    value === "inbound" || value === "outbound"
  ));
  return {
    seed: String(profile.seed || "tsim-network-lab-default").slice(0, 200),
    directions: new Set(directions),
    targetTypes: new Set(targetTypes),
    minDelayMs,
    maxDelayMs,
    dropEvery: clampInteger(profile.dropEvery, 0, 0, 10_000),
    duplicateEvery: clampInteger(profile.duplicateEvery, 0, 0, 10_000),
    reorderEvery: clampInteger(profile.reorderEvery, 0, 0, 10_000),
    reorderExtraDelayMs: clampInteger(profile.reorderExtraDelayMs, 300, 1, 60_000),
    maxPendingDeliveries: clampInteger(profile.maxPendingDeliveries, 2_000, 10, 100_000),
  };
}

function profileForState(profile: NormalizedFaultProfile | null) {
  if (!profile) return null;
  return {
    seed: profile.seed,
    directions: Array.from(profile.directions).sort(),
    targetTypes: Array.from(profile.targetTypes).sort(),
    minDelayMs: profile.minDelayMs,
    maxDelayMs: profile.maxDelayMs,
    dropEvery: profile.dropEvery,
    duplicateEvery: profile.duplicateEvery,
    reorderEvery: profile.reorderEvery,
    reorderExtraDelayMs: profile.reorderExtraDelayMs,
    maxPendingDeliveries: profile.maxPendingDeliveries,
  };
}

export class DeterministicNetworkLab {
  private profile: NormalizedFaultProfile | null = null;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly ordinals = new Map<string, number>();
  private counters = makeCounters();
  private readonly countersByDirection: Record<NetworkLabDirection, FaultCounters> = {
    inbound: makeCounters(),
    outbound: makeCounters(),
  };
  private readonly recentDecisions: Array<Record<string, unknown>> = [];
  private deliveryInFlight = 0;
  private generation = 0;
  private closed = false;
  private loadInterval: ReturnType<typeof setInterval> | null = null;
  private loadProfile: { seed: string; pulseMs: number; intervalMs: number } | null = null;
  private loadState = {
    pulses: 0,
    totalBlockedMs: 0,
    maxBlockedMs: 0,
    checksum: 0,
  };

  configure(profile: DeterministicNetworkFaultProfile | null): ReturnType<DeterministicNetworkLab["getState"]> {
    if (this.closed) throw new Error("NETWORK_LAB_CLOSED");
    this.generation += 1;
    this.profile = profile ? normalizeProfile(profile) : null;
    this.ordinals.clear();
    this.counters = makeCounters();
    this.countersByDirection.inbound = makeCounters();
    this.countersByDirection.outbound = makeCounters();
    this.recentDecisions.length = 0;
    return this.getState();
  }

  dispatch(frame: NetworkLabFrame, deliver: () => unknown): boolean {
    if (this.closed || !this.profile) return false;
    const profile = this.profile;
    const direction = frame.direction;
    const messageType = normalizeMessageType(frame.messageType);
    this.bump("framesSeen", direction, 1);
    if (!profile.directions.has(direction)) return false;
    if (!profile.targetTypes.has("*") && !profile.targetTypes.has(messageType)) return false;
    if (this.timers.size + this.deliveryInFlight >= profile.maxPendingDeliveries) {
      this.bump("bypassedCapacity", direction, 1);
      return false;
    }

    const ordinalKey = `${direction}:${messageType}`;
    const ordinal = (this.ordinals.get(ordinalKey) || 0) + 1;
    this.ordinals.set(ordinalKey, ordinal);
    const bytes = Math.max(0, Math.floor(Number(frame.bytes) || 0));
    const drop = this.matchesEvery(profile, direction, messageType, ordinal, "drop", profile.dropEvery);
    const duplicate = !drop && this.matchesEvery(
      profile,
      direction,
      messageType,
      ordinal,
      "duplicate",
      profile.duplicateEvery,
    );
    const reorder = !drop && this.matchesEvery(
      profile,
      direction,
      messageType,
      ordinal,
      "reorder",
      profile.reorderEvery,
    );
    const spread = profile.maxDelayMs - profile.minDelayMs;
    const baseDelayMs = profile.minDelayMs + (spread > 0
      ? hash32(`${profile.seed}|${direction}|${messageType}|${ordinal}|delay`) % (spread + 1)
      : 0);
    const delayMs = baseDelayMs + (reorder ? profile.reorderExtraDelayMs : 0);

    this.bump("targeted", direction, 1);
    this.bump("bytesTargeted", direction, bytes);
    if (drop) {
      this.bump("dropped", direction, 1);
      this.recordDecision(frame, messageType, ordinal, "drop", 0);
      return true;
    }
    if (duplicate) this.bump("duplicated", direction, 1);
    if (delayMs > 0) this.bump("delayed", direction, 1);
    if (reorder) this.bump("reordered", direction, 1);
    this.recordDecision(
      frame,
      messageType,
      ordinal,
      duplicate ? (reorder ? "duplicate+reorder" : "duplicate") : (reorder ? "reorder" : "delay"),
      delayMs,
    );

    this.scheduleDelivery(deliver, delayMs, direction);
    if (duplicate) {
      const duplicateSkewMs = 1 + (hash32(`${profile.seed}|${direction}|${messageType}|${ordinal}|copy`) % 11);
      this.scheduleDelivery(deliver, delayMs + duplicateSkewMs, direction);
    }
    return true;
  }

  startServerLoad(profile: DeterministicServerLoadProfile = {}) {
    if (this.closed) throw new Error("NETWORK_LAB_CLOSED");
    this.stopServerLoad();
    const pulseMs = clampInteger(profile.pulseMs, 35, 1, 2_000);
    const intervalMs = clampInteger(profile.intervalMs, 180, pulseMs + 1, 60_000);
    this.loadProfile = {
      seed: String(profile.seed || this.profile?.seed || "tsim-network-load").slice(0, 200),
      pulseMs,
      intervalMs,
    };
    this.loadState = { pulses: 0, totalBlockedMs: 0, maxBlockedMs: 0, checksum: 0 };
    this.loadInterval = setInterval(() => this.runLoadPulse(), intervalMs);
    try { (this.loadInterval as any).unref?.(); } catch {}
    return this.getState().serverLoad;
  }

  stopServerLoad() {
    if (this.loadInterval) clearInterval(this.loadInterval);
    this.loadInterval = null;
    this.loadProfile = null;
    return this.getState().serverLoad;
  }

  async drain(timeoutMs = 10_000): Promise<boolean> {
    const deadline = Date.now() + clampInteger(timeoutMs, 10_000, 0, 120_000);
    while ((this.timers.size > 0 || this.deliveryInFlight > 0) && Date.now() <= deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return this.timers.size === 0 && this.deliveryInFlight === 0;
  }

  shutdown() {
    if (this.closed) return;
    this.stopServerLoad();
    this.closed = true;
    this.profile = null;
    for (const timer of this.timers) clearTimeout(timer);
    const cancelled = this.timers.size;
    this.timers.clear();
    this.counters.cancelled += cancelled;
  }

  getState() {
    return {
      available: true,
      active: !!this.profile && !this.closed,
      closed: this.closed,
      generation: this.generation,
      profile: profileForState(this.profile),
      pendingDeliveries: this.timers.size,
      deliveryInFlight: this.deliveryInFlight,
      counters: { ...this.counters },
      byDirection: {
        inbound: { ...this.countersByDirection.inbound },
        outbound: { ...this.countersByDirection.outbound },
      },
      serverLoad: {
        active: !!this.loadInterval,
        profile: this.loadProfile ? { ...this.loadProfile } : null,
        ...this.loadState,
      },
      recentDecisions: this.recentDecisions.slice(-120),
    };
  }

  private matchesEvery(
    profile: NormalizedFaultProfile,
    direction: NetworkLabDirection,
    messageType: string,
    ordinal: number,
    action: string,
    every: number,
  ): boolean {
    if (every <= 0) return false;
    const offset = hash32(`${profile.seed}|${direction}|${messageType}|${action}`) % every;
    return (ordinal + offset) % every === 0;
  }

  private scheduleDelivery(deliver: () => unknown, delayMs: number, direction: NetworkLabDirection) {
    if (delayMs <= 0) {
      this.invokeDelivery(deliver, direction);
      return;
    }
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (this.closed) {
        this.bump("cancelled", direction, 1);
        return;
      }
      this.invokeDelivery(deliver, direction);
    }, delayMs);
    this.timers.add(timer);
    try { (timer as any).unref?.(); } catch {}
  }

  private invokeDelivery(deliver: () => unknown, direction: NetworkLabDirection) {
    if (this.closed) {
      this.bump("cancelled", direction, 1);
      return;
    }
    let result: unknown;
    try {
      result = deliver();
      this.bump("delivered", direction, 1);
    } catch {
      this.bump("deliveryErrors", direction, 1);
      return;
    }
    if (!result || typeof (result as PromiseLike<unknown>).then !== "function") return;
    this.deliveryInFlight += 1;
    Promise.resolve(result).catch(() => {
      this.bump("deliveryErrors", direction, 1);
    }).finally(() => {
      this.deliveryInFlight = Math.max(0, this.deliveryInFlight - 1);
    });
  }

  private bump(key: keyof FaultCounters, direction: NetworkLabDirection, amount: number) {
    this.counters[key] += amount;
    this.countersByDirection[direction][key] += amount;
  }

  private recordDecision(
    frame: NetworkLabFrame,
    messageType: string,
    ordinal: number,
    action: string,
    delayMs: number,
  ) {
    this.recentDecisions.push({
      generation: this.generation,
      direction: frame.direction,
      messageType,
      ordinal,
      action,
      delayMs,
      bytes: Math.max(0, Math.floor(Number(frame.bytes) || 0)),
      connectionKey: String(frame.connectionKey || "").slice(0, 120),
      context: String(frame.context || "").slice(0, 120),
    });
    if (this.recentDecisions.length > 120) {
      this.recentDecisions.splice(0, this.recentDecisions.length - 120);
    }
  }

  private runLoadPulse() {
    const profile = this.loadProfile;
    if (!profile || this.closed) return;
    const startedAt = process.hrtime.bigint();
    const deadline = startedAt + BigInt(profile.pulseMs) * 1_000_000n;
    let checksum = (this.loadState.checksum ^ hash32(`${profile.seed}|${this.loadState.pulses + 1}`)) >>> 0;
    while (process.hrtime.bigint() < deadline) {
      checksum = Math.imul(checksum ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
    }
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    this.loadState.pulses += 1;
    this.loadState.totalBlockedMs += elapsedMs;
    this.loadState.maxBlockedMs = Math.max(this.loadState.maxBlockedMs, elapsedMs);
    this.loadState.checksum = checksum;
  }
}
