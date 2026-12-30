import { randomUUID } from "crypto";

export const MONOTONIC_TIME_SCHEMA = "tsim-monotonic-time-v1";

export interface MonotonicTimeStamp {
  schema: typeof MONOTONIC_TIME_SCHEMA;
  bootId: string;
  sequence: number;
  timeMs: number;
  elapsedMs: number;
  wallTimeMs: number;
  wallAdjustmentMs: number;
}

export interface MonotonicTimebaseOptions {
  wallNow?: () => number;
  monotonicNow?: () => number;
  bootId?: string;
}

function defaultMonotonicNow(): number {
  return Number(process.hrtime.bigint()) / 1_000_000;
}

function finite(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Epoch-shaped timestamps backed by process monotonic time. Date.now() is only
 * sampled for display diagnostics and can never move the shared time backwards.
 */
export class MonotonicTimebase {
  readonly bootId: string;
  private readonly wallNow: () => number;
  private readonly monotonicNow: () => number;
  private readonly anchorWallMs: number;
  private readonly anchorMonotonicMs: number;
  private lastElapsedMs = 0;
  private lastTimeMs: number;
  private sequence = 0;

  constructor(options: MonotonicTimebaseOptions = {}) {
    this.wallNow = options.wallNow || (() => Date.now());
    this.monotonicNow = options.monotonicNow || defaultMonotonicNow;
    this.anchorWallMs = finite(this.wallNow(), Date.now());
    this.anchorMonotonicMs = finite(this.monotonicNow(), 0);
    this.lastTimeMs = this.anchorWallMs;
    this.bootId = String(options.bootId || randomUUID()).trim() || randomUUID();
  }

  nowMs(): number {
    const rawElapsed = finite(this.monotonicNow(), this.anchorMonotonicMs) - this.anchorMonotonicMs;
    this.lastElapsedMs = Math.max(this.lastElapsedMs, rawElapsed, 0);
    this.lastTimeMs = Math.max(this.lastTimeMs, this.anchorWallMs + this.lastElapsedMs);
    return this.lastTimeMs;
  }

  snapshot(): MonotonicTimeStamp {
    return this.makeStamp(this.sequence);
  }

  stamp(): MonotonicTimeStamp {
    this.sequence += 1;
    return this.makeStamp(this.sequence);
  }

  getSequence(): number {
    return this.sequence;
  }

  private makeStamp(sequence: number): MonotonicTimeStamp {
    const timeMs = this.nowMs();
    const wallTimeMs = finite(this.wallNow(), timeMs);
    return {
      schema: MONOTONIC_TIME_SCHEMA,
      bootId: this.bootId,
      sequence,
      timeMs,
      elapsedMs: Math.max(0, timeMs - this.anchorWallMs),
      wallTimeMs,
      wallAdjustmentMs: wallTimeMs - timeMs,
    };
  }
}

export const serverMonotonicTime = new MonotonicTimebase();
