import { checkRollCount } from "./roll-budget";
import { StacBuffer } from "./stac-buffer";

export interface DiceRollResult {
  values: number[];
}

export class RngService {
  private readonly buffer = new StacBuffer<number>();
  private maxBufferSize = Number.POSITIVE_INFINITY;
  private entropyRequiredMode = true; // When true, throws error instead of using crypto fallback
  private pausedMode = false;         // When true, blocks all dice rolls (quality gate)
  private pausedReason = "";          // Reason for pause (shown in error message)

  fill(bytes: Iterable<number>): void {
    for (const value of bytes) {
      this.buffer.push(value);
      this.enforceCapacity();
    }
  }

  get bufferedBytes(): number {
    return this.buffer.size;
  }

  takeBytes(count: number): number[] {
    const safeCount = Math.max(0, Math.floor(Number(count) || 0));
    const values: number[] = [];
    while (values.length < safeCount && this.buffer.size > 0) {
      const value = this.buffer.pop();
      if (value === undefined) break;
      values.push(value & 0xff);
    }
    return values;
  }

  setMaxBufferSize(size: number): void {
    if (!Number.isFinite(size) || size <= 0) {
      this.maxBufferSize = Number.POSITIVE_INFINITY;
    } else {
      this.maxBufferSize = Math.floor(size);
    }
    this.enforceCapacity();
  }

  /**
   * Set whether entropy is strictly required (no crypto fallback).
   * When true (default), throws an error if buffer is empty.
   * When false, falls back to crypto.randomInt.
   */
  setEntropyRequired(required: boolean): void {
    this.entropyRequiredMode = required;
    if (required) {
      console.log("[rng] Entropy REQUIRED mode - no crypto fallback allowed");
    } else {
      console.log("[rng] Entropy OPTIONAL mode - crypto fallback enabled");
    }
  }

  get entropyRequired(): boolean {
    return this.entropyRequiredMode;
  }

  /**
   * Pause audio-buffer entropy because the quality gate triggered.
   * Strict mode blocks dice rolls; optional mode degrades to OS crypto fallback.
   */
  pause(reason: string): void {
    this.pausedMode = true;
    this.pausedReason = reason;
    console.log(`[rng] PAUSED: ${reason}`);
  }

  /**
   * Resume dice rolling (quality restored).
   */
  unpause(): void {
    if (this.pausedMode) {
      console.log("[rng] RESUMED: Quality restored");
    }
    this.pausedMode = false;
    this.pausedReason = "";
  }

  get isPaused(): boolean {
    return this.pausedMode;
  }

  /**
   * Delphi-style LimitRnd: Maps a byte (0-255) to range [min, max] using masking.
   * Returns -1 if the masked value falls outside the range (rejection sampling).
   * Matches Delphi StacObj.pas LimitRnd exactly.
   */
  private limitRnd(value: number, min: number, max: number): number {
    let mask = 255;
    const range = max - min;
    // Find smallest mask that covers the range
    while (Math.floor(mask / 2) > range) {
      mask = Math.floor(mask / 2);
    }
    const result = (value & mask) + min;
    // Reject if outside range
    if (result > max) return -1;
    return result;
  }

  /**
   * Delphi-style SliceRnd: Gets random value between min and max (inclusive).
   * Uses rejection sampling with masking for unbiased distribution.
   * Matches Delphi StacObj.pas SliceRnd exactly.
   */
  private sliceFromBuffer(min: number, max: number): number | null {
    const range = max - min;

    if (range <= 254) {
      // Small range: use simple LimitRnd with rejection sampling
      let result = -1;
      while (this.buffer.size > 0 && result < 0) {
        const byte = this.buffer.pop();
        if (byte === undefined) break;
        result = this.limitRnd(byte, min, max);
      }
      return result >= 0 ? result : null;
    } else {
      // Large range: combine multiple bytes (matches Delphi logic)
      let value = 0;
      let mask = Math.pow(2, Math.ceil(Math.log2(range))) - 1;
      let modi = 1;

      // Accumulate bytes for high-order bits
      while (mask > 255 && this.buffer.size > 0) {
        const byte = this.buffer.pop();
        if (byte === undefined) break;
        value = value * 256 + byte;
        mask = Math.floor(mask / 256);
        modi = modi * 256;
      }

      if (this.buffer.size === 0) return null;

      // Get final byte with rejection sampling
      let tmpbyte = -1;
      let tmpres = 0;
      do {
        while (this.buffer.size > 0 && tmpbyte < 0) {
          const byte = this.buffer.pop();
          if (byte === undefined) break;
          tmpbyte = this.limitRnd(byte, 0, mask);
        }
        if (tmpbyte < 0) return null;
        tmpres = value + tmpbyte * 256;
        tmpbyte = -1;
      } while (this.buffer.size > 0 && tmpres > range);

      if (tmpres > range) return null;
      return tmpres + min;
    }
  }

  sliceRnd(min: number, max: number): number {
    // Check if paused due to quality gate
    if (this.pausedMode) {
      if (this.entropyRequiredMode) {
        throw new Error(`ENTROPY_PAUSED: ${this.pausedReason}. Wait for quality to restore or restart entropy source.`);
      }
      const { randomInt } = require("crypto");
      console.warn(`[rng] WARNING: Entropy paused (${this.pausedReason}); using crypto fallback.`);
      return randomInt(min, max + 1);
    }

    if (min > max) throw new Error("sliceRnd: min greater than max");
    const buffered = this.sliceFromBuffer(min, max);
    if (buffered !== null) {
      return buffered;
    }

    // Buffer empty - in strict mode, throw error
    if (this.entropyRequiredMode) {
      throw new Error("NO_ENTROPY: Buffer empty. Start entropy source with kom=ENTROPY&action=start before rolling dice.");
    }

    // Fallback to crypto (only if not in strict mode)
    const { randomInt } = require("crypto");
    console.warn("[rng] WARNING: Using crypto fallback - no entropy in buffer!");
    return randomInt(min, max + 1);
  }

  rollDice(count: number, sides: number): DiceRollResult {
    checkRollCount(count);
    if (!Number.isFinite(sides)) throw new Error("Invalid die size.");
    // Handle edge cases like Delphi does - return 0 instead of erroring
    if (count <= 0 || sides <= 0) {
      return { values: [0] };
    }
    const values: number[] = [];
    for (let i = 0; i < count; i += 1) {
      values.push(this.sliceRnd(1, sides));
    }
    return { values };
  }

  private enforceCapacity(): void {
    if (!Number.isFinite(this.maxBufferSize)) {
      return;
    }
    while (this.buffer.size > this.maxBufferSize) {
      this.buffer.pop();
    }
  }
}
