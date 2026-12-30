import { checkRollCount } from "./roll-budget";
import crypto from "crypto";
import { DiceRollResult } from "./rng.service";

export class DeterministicRngService {
  private readonly seed: Buffer;
  private readonly label: Buffer;
  private counter = 0;
  private buffer = Buffer.alloc(0);
  private offset = 0;
  private consumed = 0;

  constructor(seed: Buffer | string, label = "tsim-verifiable-rng-v1") {
    this.seed = Buffer.isBuffer(seed) ? Buffer.from(seed) : Buffer.from(seed, "base64url");
    this.label = Buffer.from(label, "utf8");
  }

  get bytesConsumed(): number {
    return this.consumed;
  }

  sliceRnd(min: number, max: number): number {
    if (min > max) throw new Error("sliceRnd: min greater than max");
    const range = max - min;

    if (range <= 254) {
      let result = -1;
      while (result < 0) {
        result = this.limitRnd(this.nextByte(), min, max);
      }
      return result;
    }

    let value = 0;
    let mask = Math.pow(2, Math.ceil(Math.log2(range))) - 1;
    while (mask > 255) {
      value = value * 256 + this.nextByte();
      mask = Math.floor(mask / 256);
    }

    let tmpbyte = -1;
    let tmpres = 0;
    do {
      while (tmpbyte < 0) {
        tmpbyte = this.limitRnd(this.nextByte(), 0, mask);
      }
      tmpres = value + tmpbyte * 256;
      tmpbyte = -1;
    } while (tmpres > range);

    return tmpres + min;
  }

  rollDice(count: number, sides: number): DiceRollResult {
    checkRollCount(count);
    if (!Number.isFinite(sides)) throw new Error("Invalid die size.");
    if (count <= 0 || sides <= 0) {
      return { values: [0] };
    }
    const values: number[] = [];
    for (let i = 0; i < count; i += 1) {
      values.push(this.sliceRnd(1, sides));
    }
    return { values };
  }

  private nextByte(): number {
    if (this.offset >= this.buffer.length) {
      const counter = Buffer.alloc(8);
      counter.writeBigUInt64BE(BigInt(this.counter), 0);
      this.counter += 1;
      this.buffer = crypto
        .createHmac("sha256", this.seed)
        .update(this.label)
        .update(counter)
        .digest();
      this.offset = 0;
    }
    const value = this.buffer[this.offset];
    this.offset += 1;
    this.consumed += 1;
    return value;
  }

  private limitRnd(value: number, min: number, max: number): number {
    let mask = 255;
    const range = max - min;
    while (Math.floor(mask / 2) > range) {
      mask = Math.floor(mask / 2);
    }
    const result = (value & mask) + min;
    return result > max ? -1 : result;
  }
}
