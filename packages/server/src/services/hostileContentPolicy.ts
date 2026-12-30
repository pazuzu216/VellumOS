import path from "path";

const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export class HostileContentError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "HostileContentError";
    this.code = code;
  }
}

function decodePath(value: unknown): string {
  let current = String(value ?? "").trim().normalize("NFKC");
  for (let attempt = 0; attempt < 12; attempt += 1) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      throw new HostileContentError("CONTENT_PATH_ENCODING_INVALID", "Invalid percent encoding in content path");
    }
    decoded = decoded.normalize("NFKC");
    if (decoded === current) break;
    current = decoded;
    if (attempt === 11) {
      throw new HostileContentError(
        "CONTENT_PATH_ENCODING_DEPTH",
        "Content path has excessive nested percent encoding",
      );
    }
  }
  return current;
}

export function requirePortableRelativePath(value: unknown, maxDepth = 32): string {
  const raw = decodePath(value);
  if (!raw || raw.length > 512) {
    throw new HostileContentError("CONTENT_PATH_INVALID", "Content path is empty or too long");
  }
  if (/[\u0000-\u001f\u007f]/.test(raw)) {
    throw new HostileContentError("CONTENT_PATH_CONTROL_CHARACTER", "Content path contains a control character");
  }
  if (
    raw.includes("\\") ||
    raw.startsWith("/") ||
    raw.startsWith("//") ||
    /^[a-z]:/i.test(raw) ||
    /^[a-z][a-z0-9+.-]*:/i.test(raw) ||
    /[?#]/.test(raw)
  ) {
    throw new HostileContentError("CONTENT_PATH_ABSOLUTE", "Absolute or URL-like content path is not allowed");
  }

  const parts = raw.split("/");
  if (parts.length > Math.max(1, maxDepth)) {
    throw new HostileContentError("CONTENT_PATH_TOO_DEEP", "Content path is too deep");
  }
  for (const part of parts) {
    if (
      !part ||
      part === "." ||
      part === ".." ||
      part.length > 128 ||
      /[<>:"|?*]/.test(part) ||
      /[. ]$/.test(part) ||
      WINDOWS_RESERVED_NAME.test(part)
    ) {
      throw new HostileContentError("CONTENT_PATH_TRAVERSAL", "Unsafe content path segment");
    }
  }
  return parts.join("/");
}

export function isPathInside(rootInput: string, candidateInput: string, allowRoot = true): boolean {
  const root = path.resolve(rootInput);
  const candidate = path.resolve(candidateInput);
  const relative = path.relative(root, candidate);
  if (!relative) return allowRoot;
  return relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative);
}

export function resolvePathInside(rootInput: string, relativeInput: unknown): string {
  const relative = requirePortableRelativePath(relativeInput);
  const root = path.resolve(rootInput);
  const candidate = path.resolve(root, relative);
  if (!isPathInside(root, candidate, false)) {
    throw new HostileContentError("CONTENT_PATH_TRAVERSAL", "Resolved content path escapes its root");
  }
  return candidate;
}

export function normalizeMimeType(value: unknown): string {
  const raw = String(value ?? "").trim().toLowerCase();
  if (!raw) return "";
  const mime = raw.split(";")[0].trim();
  if (
    mime.length > 127 ||
    /[\u0000-\u001f\u007f]/.test(raw) ||
    !/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(mime)
  ) {
    throw new HostileContentError("CONTENT_MIME_INVALID", "Invalid MIME type");
  }
  return mime;
}

export function hasZipMagic(bytes: Uint8Array | Buffer): boolean {
  return bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (
      (bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06) ||
      (bytes[2] === 0x07 && bytes[3] === 0x08)
    );
}
