import crypto from "crypto";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue | undefined };

export function canonicalize(value: unknown): string {
  return JSON.stringify(normalize(value));
}

export function sha256Hex(value: string | Buffer): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function sha256Base64Url(value: string | Buffer): string {
  return crypto.createHash("sha256").update(value).digest("base64url");
}

const dualPrefix = "TSIM2:";
const dualAlgorithms = ["ed25519", "ml-dsa-65"] as const;

export function generateDualKeys() {
  const keys = dualAlgorithms.map(name => crypto.generateKeyPairSync(name as "ed25519"));
  return {
    publicKey: dualPrefix + keys.map(k => k.publicKey.export({type:"spki", format:"der"}).toString("base64url")).join("."),
    privateKey: dualPrefix + keys.map(k => k.privateKey.export({type:"pkcs8", format:"der"}).toString("base64url")).join("."),
  };
}

function dualParts(raw: string): Buffer[] {
  if (!raw.startsWith(dualPrefix)) throw new Error("Expected dual format");
  const parts = raw.slice(dualPrefix.length).split(".");
  if (parts.length !== 2) throw new Error("Missing dual component");
  return parts.map(part => {
    const bytes = Buffer.from(part, "base64url");
    if (!bytes.length || bytes.toString("base64url") !== part) throw new Error("Invalid dual component");
    return bytes;
  });
}

function dualKeys(raw: string, secret = false) {
  return dualParts(raw).map((key, i) => {
    const parsed = secret ? crypto.createPrivateKey({key, type:"pkcs8", format:"der"})
      : crypto.createPublicKey({key, type:"spki", format:"der"});
    if (String(parsed.asymmetricKeyType) !== dualAlgorithms[i]) throw new Error("Wrong dual key type");
    return parsed;
  });
}

export function normalizePublicKeyPem(publicKey: unknown): string {
  const value = normalizePublicKeyInput(publicKey);
  if (value.startsWith(dualPrefix)) {
    dualKeys(value);
    return value;
  }
  if (!value) throw new Error("Missing public key");
  return crypto.createPublicKey(value).export({ type: "spki", format: "pem" }).toString().trim();
}

export function publicKeyDer(publicKey: unknown): Buffer {
  if (String(publicKey).startsWith(dualPrefix)) return Buffer.from(normalizePublicKeyPem(publicKey));
  return Buffer.from(crypto.createPublicKey(normalizePublicKeyInput(publicKey)).export({ type: "spki", format: "der" }));
}

export function publicKeysEqual(left: unknown, right: unknown): boolean {
  try {
    return normalizePublicKeyPem(left) === normalizePublicKeyPem(right);
  } catch {
    return String(left || "").trim() === String(right || "").trim();
  }
}

export function publicKeyFingerprint(publicKey: unknown): string {
  try {
    return formatFingerprintHash(sha256Hex(publicKeyDer(publicKey)));
  } catch {
    return publicKeyTextFingerprint(publicKey);
  }
}

export function publicKeyTextFingerprint(publicKey: unknown): string {
  return formatFingerprintHash(sha256Hex(Buffer.from(String(publicKey || "").trim(), "utf8")));
}

function formatFingerprintHash(hash: string): string {
  return hash ? hash.slice(0, 16).match(/.{1,4}/g)?.join(":") || hash.slice(0, 16) : "";
}

function normalizePublicKeyInput(publicKey: unknown): string {
  const raw = String(publicKey || "").replace(/\\n/g, "\n").trim();
  if (!raw.includes("-----BEGIN")) return raw;
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

export function signCanonical(privateKeyPem: string, value: unknown): string {
  if (privateKeyPem.startsWith(dualPrefix)) {
    const body = Buffer.from("TSim.Entropy.Signature.v2:" + canonicalize(value));
    return dualPrefix + dualKeys(privateKeyPem, true).map(key => crypto.sign(null, body, key).toString("base64url")).join(".");
  }
  return crypto.sign(null, Buffer.from(canonicalize(value), "utf8"), privateKeyPem).toString("base64url");
}

export function verifyCanonical(publicKeyPem: string, value: unknown, signatureBase64Url: string): boolean {
  try {
    if (publicKeyPem.startsWith(dualPrefix)) {
      const signatures = dualParts(signatureBase64Url);
      const body = Buffer.from("TSim.Entropy.Signature.v2:" + canonicalize(value));
      return dualKeys(publicKeyPem).every((key, i) => crypto.verify(null, body, key, signatures[i]));
    }
    if (signatureBase64Url.startsWith(dualPrefix)) return false;
    return crypto.verify(
      null,
      Buffer.from(canonicalize(value), "utf8"),
      publicKeyPem,
      Buffer.from(String(signatureBase64Url || ""), "base64url"),
    );
  } catch {
    return false;
  }
}

export function buildEntropyCommitment(
  transcriptHash: string,
  sourceId: string,
  roundIndex: number,
  nonce: string,
  seed: Buffer,
): string {
  return sha256Hex(Buffer.concat([
    Buffer.from("tsim-entropy-v1", "utf8"),
    Buffer.from(String(transcriptHash), "utf8"),
    Buffer.from(String(sourceId), "utf8"),
    Buffer.from(String(roundIndex), "utf8"),
    Buffer.from(String(nonce), "utf8"),
    seed,
  ]));
}

function normalize(value: unknown): JsonValue | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalize(item) ?? null);
  }
  if (typeof value === "object") {
    const input = value as Record<string, unknown>;
    const output: Record<string, JsonValue> = {};
    for (const key of Object.keys(input).sort()) {
      const normalized = normalize(input[key]);
      if (normalized !== undefined) {
        output[key] = normalized;
      }
    }
    return output;
  }
  return String(value);
}
