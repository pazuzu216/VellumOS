import dgram, { RemoteInfo, Socket } from "dgram";

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DELPHI_EPOCH_OFFSET = 25569;
const decimalSeparator = ","; // Delphi RNG expects comma as decimal separator
const udpDebug = process.env.TSIM_UDP_RNG_DEBUG === "true";

interface PendingRequest {
  byteCount: number;
  resolve: (buffer: Buffer) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export interface UdpDiceClientOptions {
  host: string;
  port: number;
  timeoutMs: number;
  localPort?: number;
}

export class UdpDiceClient {
  private readonly socket: Socket;
  private readonly ready: Promise<void>;
  private readonly pending = new Map<string, PendingRequest>();
  private destroyed = false;

  constructor(private readonly options: UdpDiceClientOptions) {
    this.socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
    const localPort = options.localPort ?? 0;
    this.ready = new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        this.socket.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        this.socket.off("error", onError);
        resolve();
      };
      this.socket.once("error", onError);
      this.socket.once("listening", onListening);
      this.socket.bind(localPort);
    });

    this.socket.on("message", (msg, rinfo) => this.handleMessage(msg, rinfo));
    this.socket.on("error", (err) => {
      if (this.destroyed) return;
      console.warn("[udp-rng] socket error:", err.message);
      this.rejectAll(err);
    });
  }

  async fetchBytes(byteCount: number): Promise<Buffer> {
    if (this.destroyed) {
      throw new Error("UDP client destroyed");
    }
    await this.ready;
    const { host, port, timeoutMs } = this.options;
    const sentinel = this.createSentinel();
    const mask = this.buildMask(byteCount);
    const message = Buffer.from(mask + sentinel, "latin1");

    if (udpDebug) {
      try {
        const localAddress = `${this.socket.address().address}:${this.socket.address().port}`;
        console.info(`[udp-rng] ${localAddress} → ${host}:${port} ${mask}${sentinel}`);
      } catch {
        console.info(`[udp-rng] → ${host}:${port} ${mask}${sentinel}`);
      }
    }

    return new Promise<Buffer>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(sentinel)) return;
        this.pending.delete(sentinel);
        reject(new Error("UDP RNG timeout"));
      }, timeoutMs);

      this.pending.set(sentinel, { byteCount, resolve, reject, timer });

      this.socket.send(message, port, host, (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(sentinel);
          reject(err);
        }
      });
    });
  }

  close(): void {
    this.destroyed = true;
    this.rejectAll(new Error("UDP client closed"));
    this.socket.close();
  }

  private handleMessage(msg: Buffer, _info: RemoteInfo): void {
    const text = msg.toString("ascii");
    if (udpDebug) {
      console.info("[udp-rng] ←", text.replace(/\r?\n/g, "\\n"));
    }
    if (text.toLowerCase().startsWith("error")) {
      console.warn("[udp-rng] server error:", text.trim());
      this.rejectAll(new Error(text.trim()));
      return;
    }
    for (const [sentinel, request] of this.pending.entries()) {
      const idx = text.lastIndexOf(sentinel);
      if (idx === -1) {
        continue;
      }
      this.pending.delete(sentinel);
      clearTimeout(request.timer);
      try {
        const payload = text
          .slice(0, idx)
          .split(/\r?\n/)
          .map((chunk) => chunk.trim())
          .filter((chunk) => chunk.length > 0)
          .pop() ?? "";
        const [hexPart] = payload.split("|");
        if (!hexPart || hexPart.length < request.byteCount * 2) {
          throw new Error("UDP RNG malformed response");
        }
        const buffer = Buffer.alloc(request.byteCount);
        for (let i = 0; i < request.byteCount; i += 1) {
          const hex = hexPart.slice(i * 2, i * 2 + 2);
          const value = Number.parseInt(hex, 16);
          if (Number.isNaN(value)) {
            throw new Error("invalid hex value");
          }
          buffer[i] = value;
        }
        request.resolve(buffer);
      } catch (error) {
        request.reject(error as Error);
      }
      return;
    }
  }

  private rejectAll(error: Error): void {
    for (const [key, request] of this.pending.entries()) {
      clearTimeout(request.timer);
      request.reject(error);
      this.pending.delete(key);
    }
  }

  private createSentinel(): string {
    const pid = Math.floor(Math.random() * 0xffff);
    const hex = pid.toString(16).toUpperCase().padStart(4, "0");
    const nowDays = Date.now() / MS_PER_DAY + DELPHI_EPOCH_OFFSET;
    const timestamp = formatDelphiFloat(nowDays, decimalSeparator);
    return `EOF${hex}${timestamp}`;
  }

  private buildMask(byteCount: number): string {
    if (!Number.isFinite(byteCount) || byteCount <= 0) {
      throw new Error("byteCount must be greater than zero");
    }
    const size = Math.floor(byteCount);
    return `<${"hh".repeat(size)}>`;
  }
}

function formatDelphiFloat(value: number, separator: string): string {
  let text = value.toFixed(10);
  text = text.replace(/0+$/, "");
  if (text.endsWith(".")) {
    text = text.slice(0, -1);
  }
  if (!text.includes(".")) {
    text += ".0";
  }
  if (separator !== ".") {
    const idx = text.indexOf(".");
    if (idx >= 0) {
      text = `${text.slice(0, idx)}${separator}${text.slice(idx + 1)}`;
    }
  }
  return text;
}
