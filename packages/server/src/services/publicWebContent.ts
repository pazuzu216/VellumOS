import path from "path";
import fs from "fs/promises";
import { randomBytes } from "crypto";
import type { Request, Response } from "express";
import { isPathInside } from "./hostileContentPolicy";

export const PUBLIC_WEB_PREVIEW_PATH = "/_public-web";
const PREVIEW_TTL_MS = 10 * 60 * 1000;
const PREVIEW_LIMIT = 2048;
const PAGE_EXTENSIONS = new Set([".html", ".htm", ".xhtml"]);
const DOCUMENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".xhtml": "application/xhtml+xml",
  ".svg": "image/svg+xml",
  ".svgz": "image/svg+xml",
};

const DATA_EXTENSIONS = new Set((
  ".json .br .map .webmanifest .js .mjs .css .txt .md .csv " +
  ".png .jpg .jpeg .gif .webp .avif .ico .bmp .tif .tiff .apng " +
  ".woff .woff2 .ttf .otf .wav .mp3 .m4a .m4b .aac .flac .ogg .oga .opus .weba .mka " +
  ".mp4 .m4v .webm .mov .ogv .mkv"
).split(" "));

export const WEB_PROXY_VERSION_HEADER = "X-Vellum-Web-Proxy";
export const WEB_PROXY_VERSION = "2";

export function isOpaqueBrowserOrigin(origin: string | undefined): boolean {
  return origin?.trim().toLowerCase() === "null";
}

export function getPublicWebOrigin(req: Request): string {
  try {
    const url = new URL(req.protocol + "://" + req.get("host"));
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        url.pathname !== "/" || url.search || url.hash || !req.get("host")) return "";
    return url.origin;
  } catch {
    return "";
  }
}

export function isPublicWebPage(filePath: string): boolean {
  return PAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export function decodePublicWebPath(encoded: string): string {
  const decoded = decodeURIComponent(encoded);
  if (decoded.split("/").some(segment => segment.startsWith(".") || /[\\:\x00]|[. ]$/.test(segment))) {
    throw new URIError("Invalid public file path");
  }
  return decoded;
}

// Do not let a preview grant follow a different tree through links or junctions.
export async function resolvePublicWebFile(usersRoot: string, relativePath: string): Promise<string | null> {
  const canonicalRoot = await fs.realpath(usersRoot);
  const candidate = path.resolve(canonicalRoot, relativePath);
  if (!isPathInside(canonicalRoot, candidate, false)) return null;
  const canonical = await fs.realpath(candidate);
  if (path.relative(candidate, canonical) !== "" || !(await fs.stat(canonical)).isFile()) return null;
  return canonical;
}

interface PreviewScope {
  owner: string;
  directory: string;
  acl: string;
  username: string;
  sessionId: string;
  origin: string;
  clientIp: string;
}

export class PublicWebPreviewGrants {
  private readonly active = new Map<string, PreviewScope & { expiresAt: number }>();

  constructor(private readonly now = Date.now) {}

  issue(scope: PreviewScope): string {
    const timestamp = this.now();
    if (this.active.size >= PREVIEW_LIMIT) {
      for (const [key, grant] of this.active) {
        if (grant.expiresAt <= timestamp) this.active.delete(key);
      }
      if (this.active.size >= PREVIEW_LIMIT) this.active.delete(this.active.keys().next().value!);
    }
    const token = randomBytes(24).toString("base64url");
    this.active.set(token, { ...scope, expiresAt: timestamp + PREVIEW_TTL_MS });
    return token;
  }

  find(token: string, origin: string, clientIp: string): PreviewScope | undefined {
    const grant = this.active.get(token);
    if (!grant) return undefined;
    if (grant.expiresAt <= this.now()) {
      this.active.delete(token);
      return undefined;
    }
    return grant.origin === origin && grant.clientIp === clientIp ? grant : undefined;
  }
}

export function sendPublicWebViewer(res: Response, prefix: string, origin: string, entry: string): void {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Security-Policy", [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    `frame-src ${origin}${prefix}/`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; "));
  res.type("html").send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Published page</title><style>html,body,iframe{height:100%;width:100%;margin:0;border:0;display:block}</style></head><body><iframe title="Published page" sandbox="allow-scripts" referrerpolicy="no-referrer" src="${prefix}/${encodeURIComponent(entry)}"></iframe></body></html>`);
}

export function setPublicWebFileHeaders(res: Response, filePath: string, assetSource = ""): void {
  const extension = path.extname(filePath).toLowerCase();
  const documentType = Object.hasOwn(DOCUMENT_TYPES, extension) ? DOCUMENT_TYPES[extension] : "";
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (!documentType) {
    if (!DATA_EXTENSIONS.has(extension)) res.attachment(filePath).type("application/octet-stream");
    return;
  }

  const assets = assetSource || "'none'";
  res.type(documentType);
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Security-Policy", [
    assetSource && isPublicWebPage(filePath) ? "sandbox allow-scripts" : "sandbox",
    "default-src 'none'",
    `script-src 'unsafe-inline' ${assets}`,
    `style-src 'unsafe-inline' ${assets}`,
    `img-src data: ${assets}`,
    `media-src ${assets}`,
    `font-src data: ${assets}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; "));
}
