import fs from "fs";
import { Transform } from "stream";
import { pipeline } from "stream/promises";
import { createBrotliDecompress } from "zlib";

export const MiB = 1024 * 1024;

export function configuredByteLimit(name: string, fallback: number, ceiling: number): number {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 && value <= ceiling ? value : fallback;
}

export class ContentReadError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export function createReadSlots(limit: number, code: string) {
  let active = 0;
  return async <T>(work: () => Promise<T>) => {
    if (active >= limit) throw new ContentReadError(503, code, "Too many concurrent reads; try again shortly.");
    active += 1;
    try {
      return await work();
    } finally {
      active -= 1;
    }
  };
}

export async function readProxyBody(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > maxBytes) throw new ContentReadError(413, "WEB_PROXY_TOO_LARGE", "The page is too large to preview.");
      chunks.push(value);
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

const withBrotliSlot = createReadSlots(2, "BROTLI_READ_BUSY");

export async function consumeLocalFile<T>(
  filename: string,
  options: { brotli: boolean; maxInputBytes: number; maxOutputBytes: number; signal: AbortSignal },
  consume: (source: AsyncIterable<Buffer>) => Promise<T>,
): Promise<T> {
  const work = async () => {
    const makeLimiter = (limit: number) => {
      let bytes = 0;
      return new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          bytes += chunk.length;
          if (bytes > limit) {
            return callback(new ContentReadError(413, "FILE_READ_TOO_LARGE", "File is too large to expand on the server; download the original file."));
          }
          callback(null, chunk);
        },
      });
    };
    const source = fs.createReadStream(filename);
    const output = makeLimiter(options.maxOutputBytes);
    if (options.brotli) {
      return pipeline(source, makeLimiter(options.maxInputBytes), createBrotliDecompress(), output, consume, {
        signal: options.signal,
      });
    }
    return pipeline(source, output, consume, { signal: options.signal });
  };
  return options.brotli ? withBrotliSlot(work) : work();
}

export async function previewLocalFile(filename: string, brotli: boolean, characters: number, signal: AbortSignal) {
  const decoder = new TextDecoder();
  const enough = new Error("Preview complete");
  let text = "";
  try {
    await consumeLocalFile(filename, { brotli, maxInputBytes: 8 * MiB, maxOutputBytes: Infinity, signal }, async (chunks) => {
      for await (const chunk of chunks) {
        text += decoder.decode(chunk, { stream: true });
        if (text.length > characters) throw enough;
      }
      text += decoder.decode();
    });
  } catch (error) {
    // Returning early from a Node stream iterator may surface its abort
    // instead of our sentinel. Only suppress this after capturing the prefix.
    if (error !== enough && !(text.length > characters && (error as Error).name === "AbortError")) throw error;
  }
  return text.length > characters ? text.substring(0, characters) + "\n[truncated]" : text;
}
