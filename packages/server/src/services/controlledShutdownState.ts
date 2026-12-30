import fs from "fs";
import path from "path";
import { createHash, createHmac, timingSafeEqual } from "crypto";
import {
  brotliCompress,
  brotliDecompressSync,
  constants as zlibConstants,
} from "zlib";
import { promisify } from "util";
import type { ReliableRelayJournalSnapshot } from "./reliableRelayJournal";
import { ensureAtomicFileRecovery, writeFileAtomically } from "./atomicFileWrite";

const brotliCompressAsync = promisify(brotliCompress);

export interface ControlledShutdownCheckpoint {
  schema: "tsim-controlled-shutdown-v1";
  version: 1;
  shutdownId: string;
  reason: string;
  createdAt: number;
  reconnectUntil: number;
  reliableRelayJournal: ReliableRelayJournalSnapshot;
  recentRollResults: Array<Record<string, unknown>>;
  drain: Record<string, unknown>;
}

export interface ReconnectTokenPayload {
  version: 1;
  shutdownId: string;
  username: string;
  sessionFingerprint: string;
  issuedAt: number;
  expiresAt: number;
}

export interface ReconnectTokenVerification {
  valid: boolean;
  reason: string;
  payload?: ReconnectTokenPayload;
}

function base64UrlEncode(value: Buffer | string): string {
  return Buffer.from(value).toString("base64url");
}

function base64UrlDecode(value: string): Buffer {
  return Buffer.from(String(value || ""), "base64url");
}

function normalizedUsername(value: unknown): string {
  return String(value || "").trim().toLocaleLowerCase("en-US").slice(0, 160);
}

function fingerprintSession(sessionId: unknown): string {
  return createHash("sha256").update(String(sessionId || ""), "utf8").digest("base64url");
}

function tokenSignature(secret: string, encodedPayload: string): string {
  return createHmac("sha256", secret).update(encodedPayload, "utf8").digest("base64url");
}

export function createShutdownReconnectToken(
  secret: string,
  input: {
    shutdownId: string;
    username: string;
    sessionId?: string;
    issuedAt?: number;
    expiresAt: number;
  },
): string {
  const payload: ReconnectTokenPayload = {
    version: 1,
    shutdownId: String(input.shutdownId || "").trim().slice(0, 120),
    username: normalizedUsername(input.username),
    sessionFingerprint: fingerprintSession(input.sessionId),
    issuedAt: Math.max(0, Math.floor(Number(input.issuedAt) || Date.now())),
    expiresAt: Math.max(0, Math.floor(Number(input.expiresAt) || 0)),
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  return `${encodedPayload}.${tokenSignature(secret, encodedPayload)}`;
}

export function verifyShutdownReconnectToken(
  secret: string,
  token: unknown,
  context: { username: string; sessionId?: string; now?: number },
): ReconnectTokenVerification {
  const raw = String(token || "").trim();
  const separator = raw.indexOf(".");
  if (!raw || separator <= 0 || separator !== raw.lastIndexOf(".")) {
    return { valid: false, reason: "missing-or-malformed" };
  }
  const encodedPayload = raw.slice(0, separator);
  const suppliedSignature = raw.slice(separator + 1);
  const expectedSignature = tokenSignature(secret, encodedPayload);
  const suppliedBuffer = Buffer.from(suppliedSignature, "utf8");
  const expectedBuffer = Buffer.from(expectedSignature, "utf8");
  if (
    suppliedBuffer.length !== expectedBuffer.length
    || !timingSafeEqual(suppliedBuffer, expectedBuffer)
  ) {
    return { valid: false, reason: "invalid-signature" };
  }

  let payload: ReconnectTokenPayload;
  try {
    payload = JSON.parse(base64UrlDecode(encodedPayload).toString("utf8")) as ReconnectTokenPayload;
  } catch {
    return { valid: false, reason: "invalid-payload" };
  }
  const now = Math.max(0, Math.floor(Number(context.now) || Date.now()));
  if (
    !payload
    || payload.version !== 1
    || !payload.shutdownId
    || payload.expiresAt <= now
  ) {
    return { valid: false, reason: "expired-or-invalid" };
  }
  if (normalizedUsername(payload.username) !== normalizedUsername(context.username)) {
    return { valid: false, reason: "wrong-user" };
  }
  if (payload.sessionFingerprint !== fingerprintSession(context.sessionId)) {
    return { valid: false, reason: "wrong-session" };
  }
  return { valid: true, reason: "accepted", payload };
}

export function loadControlledShutdownCheckpoint(filePath?: string): ControlledShutdownCheckpoint | null {
  if (!filePath) return null;
  const resolved = path.resolve(filePath);
  try {
    ensureAtomicFileRecovery(path.dirname(resolved));
    if (!fs.existsSync(resolved)) return null;
    const compressed = fs.readFileSync(resolved);
    const parsed = JSON.parse(brotliDecompressSync(compressed).toString("utf8")) as ControlledShutdownCheckpoint;
    if (
      !parsed
      || parsed.schema !== "tsim-controlled-shutdown-v1"
      || parsed.version !== 1
      || !parsed.shutdownId
      || !parsed.reliableRelayJournal
    ) return null;
    return parsed;
  } catch (error) {
    console.warn(
      "[shutdown] Failed to restore controlled shutdown checkpoint:",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

export async function saveControlledShutdownCheckpoint(
  filePath: string,
  checkpoint: ControlledShutdownCheckpoint,
): Promise<{ bytes: number; compressedBytes: number }> {
  const resolved = path.resolve(filePath);
  const raw = Buffer.from(`${JSON.stringify(checkpoint)}\n`, "utf8");
  const compressed = await brotliCompressAsync(raw, {
    params: {
      [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
      [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
    },
  }) as Buffer;
  await writeFileAtomically({
    targetPath: resolved,
    transactionRoot: path.dirname(resolved),
    buffer: compressed,
    expectedSize: compressed.length,
    priority: "critical",
    integrity: "sha256",
    recordDiagnostics: true,
  });
  return { bytes: raw.length, compressedBytes: compressed.length };
}
