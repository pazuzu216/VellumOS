// @ts-nocheck
import fs from "fs";
import path from "path";
import crypto from "crypto";

const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";
const GOOGLE_NATIVE_MIME_PREFIX = "application/vnd.google-apps.";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_API = "https://www.googleapis.com/upload/drive/v3";
const UNLOCK_IDLE_MS = 30 * 60 * 1000;

function now() {
  return Date.now();
}

function safeUsername(username: string): string {
  return String(username || "").trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "_");
}

function normalizeDrivePath(input: string): string {
  return String(input || "")
    .replace(/\0/g, "")
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .filter((segment) => segment && segment !== "." && segment !== "..")
    .join("/");
}

function inferMimeType(filePath: string, fallback = "application/octet-stream"): string {
  const ext = String(filePath || "").toLowerCase().split(".").pop() || "";
  const map: Record<string, string> = {
    txt: "text/plain",
    md: "text/markdown",
    json: "application/json",
    csv: "text/csv",
    html: "text/html",
    htm: "text/html",
    css: "text/css",
    js: "application/javascript",
    svg: "image/svg+xml",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    avif: "image/avif",
    pdf: "application/pdf",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    ogg: "audio/ogg",
    flac: "audio/flac",
    mp4: "video/mp4",
    webm: "video/webm",
    mkv: "video/x-matroska"
  };
  return map[ext] || fallback || "application/octet-stream";
}

function escapeDriveQueryLiteral(value: string): string {
  return String(value || "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function jsonResponseError(status: number, text: string): Error {
  const err: any = new Error(text || `GOOGLE_DRIVE_HTTP_${status}`);
  err.status = status;
  return err;
}

export type GoogleDriveConfig = {
  enabled?: boolean;
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
  rootFolderName?: string;
};

type TokenRecord = {
  username: string;
  createdAt: string;
  updatedAt: string;
  rootFolderId?: string;
  rootFolderName?: string;
  encryptedRefreshToken: {
    version: 1;
    kdf: "scrypt";
    salt: string;
    iv: string;
    tag: string;
    data: string;
  };
};

export class GoogleDriveService {
  private readonly config: GoogleDriveConfig;
  private readonly tokenStorePath: string;
  private readonly unlocked = new Map<string, any>();
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor(options: { config?: GoogleDriveConfig; dataRoot: string }) {
    this.config = options.config || {};
    this.tokenStorePath = path.join(options.dataRoot, "auth", "google-drive-tokens.json");
  }

  isConfigured(): boolean {
    return !!(
      this.config &&
      this.config.enabled !== false &&
      String(this.config.clientId || "").trim() &&
      String(this.config.clientSecret || "").trim()
    );
  }

  getScope(): string {
    return DRIVE_SCOPE;
  }

  getRootFolderName(): string {
    return String(this.config.rootFolderName || "VellumOS").trim() || "VellumOS";
  }

  getRedirectUri(req?: any): string {
    const configured = String(this.config.redirectUri || "").trim();
    if (configured) return configured;
    if (!req) return "/api/google-drive/auth/callback";
    const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "http").split(",")[0].trim() || "http";
    const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
    return `${proto}://${host}/api/google-drive/auth/callback`;
  }

  buildAuthUrl(req: any, state: string): string {
    if (!this.isConfigured()) throw jsonResponseError(503, "GOOGLE_DRIVE_NOT_CONFIGURED");
    const url = new URL(AUTH_URL);
    url.searchParams.set("client_id", String(this.config.clientId || ""));
    url.searchParams.set("redirect_uri", this.getRedirectUri(req));
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", DRIVE_SCOPE);
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("include_granted_scopes", "true");
    url.searchParams.set("state", state);
    return url.toString();
  }

  async exchangeCode(req: any, code: string): Promise<any> {
    if (!this.isConfigured()) throw jsonResponseError(503, "GOOGLE_DRIVE_NOT_CONFIGURED");
    const body = new URLSearchParams();
    body.set("code", String(code || ""));
    body.set("client_id", String(this.config.clientId || ""));
    body.set("client_secret", String(this.config.clientSecret || ""));
    body.set("redirect_uri", this.getRedirectUri(req));
    body.set("grant_type", "authorization_code");
    const response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body
    });
    const text = await response.text();
    let json: any = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {};
    }
    if (!response.ok) {
      throw jsonResponseError(response.status, json.error_description || json.error || text || "GOOGLE_OAUTH_EXCHANGE_FAILED");
    }
    if (!json.refresh_token) {
      throw jsonResponseError(400, "GOOGLE_REFRESH_TOKEN_MISSING");
    }
    return json;
  }

  getStatus(username: string, sessionId: string, pendingLink = false): any {
    const cleanUser = safeUsername(username);
    const record = cleanUser ? this.readTokenStore()[cleanUser] || null : null;
    const unlocked = this.getUnlocked(sessionId, cleanUser);
    return {
      enabled: this.isConfigured(),
      configured: this.isConfigured(),
      linked: !!record,
      pendingLink: !!pendingLink,
      unlocked: !!unlocked,
      username: cleanUser,
      rootFolderName: record?.rootFolderName || this.getRootFolderName(),
      rootFolderId: unlocked?.rootFolderId || record?.rootFolderId || "",
      scope: DRIVE_SCOPE
    };
  }

  async completeLink(username: string, sessionId: string, refreshToken: string, passphrase: string): Promise<any> {
    const cleanUser = safeUsername(username);
    if (!cleanUser) throw jsonResponseError(401, "NOT_LOGGED_IN");
    if (!refreshToken) throw jsonResponseError(400, "GOOGLE_DRIVE_NO_PENDING_TOKEN");
    if (!passphrase) throw jsonResponseError(400, "GOOGLE_DRIVE_PASSPHRASE_REQUIRED");

    const created = new Date().toISOString();
    const encrypted = this.encryptRefreshToken(refreshToken, passphrase);
    const rootFolderName = this.getRootFolderName();
    const record: TokenRecord = {
      username: cleanUser,
      createdAt: created,
      updatedAt: created,
      rootFolderName,
      encryptedRefreshToken: encrypted
    };
    const store = this.readTokenStore();
    store[cleanUser] = record;
    this.writeTokenStore(store);
    await this.unlock(cleanUser, sessionId, passphrase);
    return this.getStatus(cleanUser, sessionId, false);
  }

  async unlock(username: string, sessionId: string, passphrase: string): Promise<any> {
    const cleanUser = safeUsername(username);
    if (!cleanUser) throw jsonResponseError(401, "NOT_LOGGED_IN");
    if (!passphrase) throw jsonResponseError(400, "GOOGLE_DRIVE_PASSPHRASE_REQUIRED");
    const store = this.readTokenStore();
    const record: TokenRecord | null = store[cleanUser] || null;
    if (!record) throw jsonResponseError(404, "GOOGLE_DRIVE_NOT_LINKED");
    let refreshToken = "";
    try {
      refreshToken = this.decryptRefreshToken(record.encryptedRefreshToken, passphrase);
    } catch {
      throw jsonResponseError(403, "GOOGLE_DRIVE_BAD_PASSPHRASE");
    }
    const session = {
      username: cleanUser,
      refreshToken,
      accessToken: "",
      accessTokenExpiresAt: 0,
      rootFolderId: record.rootFolderId || "",
      rootFolderName: record.rootFolderName || this.getRootFolderName(),
      lastUsed: now()
    };
    this.unlocked.set(this.sessionKey(sessionId, cleanUser), session);
    this.ensureCleanupTimer();
    const rootFolderId = await this.ensureRootFolder(cleanUser, sessionId);
    if (rootFolderId && rootFolderId !== record.rootFolderId) {
      record.rootFolderId = rootFolderId;
      record.rootFolderName = session.rootFolderName;
      record.updatedAt = new Date().toISOString();
      store[cleanUser] = record;
      this.writeTokenStore(store);
    }
    return this.getStatus(cleanUser, sessionId, false);
  }

  lock(username: string, sessionId: string): void {
    this.unlocked.delete(this.sessionKey(sessionId, safeUsername(username)));
  }

  lockSession(sessionId: string): void {
    const prefix = String(sessionId || "") + ":";
    for (const key of Array.from(this.unlocked.keys())) {
      if (key.indexOf(prefix) === 0) this.unlocked.delete(key);
    }
  }

  async disconnect(username: string, sessionId: string): Promise<void> {
    const cleanUser = safeUsername(username);
    if (!cleanUser) return;
    this.lock(cleanUser, sessionId);
    const store = this.readTokenStore();
    delete store[cleanUser];
    this.writeTokenStore(store);
  }

  async list(username: string, sessionId: string, relPath: string): Promise<any[]> {
    const parent = await this.resolvePath(username, sessionId, relPath || "", { expectFolder: true });
    if (!parent || !parent.id) throw jsonResponseError(404, "GOOGLE_DRIVE_DIR_NOT_FOUND");
    const q = `'${escapeDriveQueryLiteral(parent.id)}' in parents and trashed = false`;
    const params = new URLSearchParams();
    params.set("q", q);
    params.set("pageSize", "1000");
    params.set("orderBy", "folder,name");
    params.set("fields", "files(id,name,mimeType,size,modifiedTime,webViewLink,parents,trashed)");
    const json = await this.driveFetchJson(username, sessionId, `${DRIVE_API}/files?${params.toString()}`);
    return (Array.isArray(json.files) ? json.files : []).map((file: any) => this.toEntry(file, relPath || ""));
  }

  async metadata(username: string, sessionId: string, relPath: string): Promise<any> {
    const item = await this.resolvePath(username, sessionId, relPath || "", {});
    if (!item) throw jsonResponseError(404, "GOOGLE_DRIVE_FILE_NOT_FOUND");
    return this.toEntry(item, normalizeDrivePath(relPath).split("/").slice(0, -1).join("/"));
  }

  async readFile(username: string, sessionId: string, relPath: string): Promise<{ metadata: any; buffer: Buffer; mimeType: string }> {
    const item = await this.resolvePath(username, sessionId, relPath, { expectFile: true });
    if (!item || !item.id) throw jsonResponseError(404, "GOOGLE_DRIVE_FILE_NOT_FOUND");
    if (this.isNativeGoogleFile(item)) throw jsonResponseError(415, "GOOGLE_NATIVE_FILE");
    const accessToken = await this.getAccessToken(username, sessionId);
    const response = await fetch(`${DRIVE_API}/files/${encodeURIComponent(item.id)}?alt=media`, {
      headers: { authorization: `Bearer ${accessToken}` }
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw jsonResponseError(response.status, text || "GOOGLE_DRIVE_DOWNLOAD_FAILED");
    }
    const arrayBuffer = await response.arrayBuffer();
    const mimeType = String(response.headers.get("content-type") || item.mimeType || inferMimeType(relPath)).trim();
    return {
      metadata: this.toEntry(item, normalizeDrivePath(relPath).split("/").slice(0, -1).join("/")),
      buffer: Buffer.from(arrayBuffer),
      mimeType
    };
  }

  async mkdir(username: string, sessionId: string, relPath: string): Promise<any> {
    const normalized = normalizeDrivePath(relPath);
    if (!normalized) return this.metadata(username, sessionId, "");
    const folder = await this.ensureFolderPath(username, sessionId, normalized);
    return this.toEntry(folder, normalized.split("/").slice(0, -1).join("/"));
  }

  async writeFile(username: string, sessionId: string, relPath: string, buffer: Buffer, mimeType?: string): Promise<any> {
    const normalized = normalizeDrivePath(relPath);
    if (!normalized) throw jsonResponseError(400, "GOOGLE_DRIVE_INVALID_PATH");
    const parts = normalized.split("/");
    const name = parts.pop() || "";
    const parentRel = parts.join("/");
    const parent = await this.ensureFolderPath(username, sessionId, parentRel);
    const existing = await this.findChild(username, sessionId, parent.id, name);
    const effectiveMime = String(mimeType || existing?.mimeType || inferMimeType(name)).trim() || "application/octet-stream";
    const metadata: any = { name };
    if (!existing) metadata.parents = [parent.id];
    const result = existing
      ? await this.multipartDriveUpload(username, sessionId, `${DRIVE_UPLOAD_API}/files/${encodeURIComponent(existing.id)}?uploadType=multipart&fields=${encodeURIComponent("id,name,mimeType,size,modifiedTime,webViewLink,parents,trashed")}`, "PATCH", metadata, buffer, effectiveMime)
      : await this.multipartDriveUpload(username, sessionId, `${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=${encodeURIComponent("id,name,mimeType,size,modifiedTime,webViewLink,parents,trashed")}`, "POST", metadata, buffer, effectiveMime);
    return this.toEntry(result, parentRel);
  }

  async trash(username: string, sessionId: string, relPath: string): Promise<boolean> {
    const item = await this.resolvePath(username, sessionId, relPath, {});
    if (!item || !item.id) throw jsonResponseError(404, "GOOGLE_DRIVE_FILE_NOT_FOUND");
    await this.driveFetchJson(username, sessionId, `${DRIVE_API}/files/${encodeURIComponent(item.id)}?fields=id,trashed`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ trashed: true })
    });
    return true;
  }

  async move(username: string, sessionId: string, fromPath: string, toPath: string): Promise<any> {
    const source = await this.resolvePath(username, sessionId, fromPath, {});
    if (!source || !source.id) throw jsonResponseError(404, "GOOGLE_DRIVE_FILE_NOT_FOUND");
    const normalizedTo = normalizeDrivePath(toPath);
    if (!normalizedTo) throw jsonResponseError(400, "GOOGLE_DRIVE_INVALID_PATH");
    const parts = normalizedTo.split("/");
    const newName = parts.pop() || "";
    const targetParentRel = parts.join("/");
    const targetParent = await this.ensureFolderPath(username, sessionId, targetParentRel);
    const currentParents = Array.isArray(source.parents) ? source.parents.join(",") : "";
    const params = new URLSearchParams();
    params.set("fields", "id,name,mimeType,size,modifiedTime,webViewLink,parents,trashed");
    if (targetParent.id && currentParents.indexOf(targetParent.id) === -1) params.set("addParents", targetParent.id);
    if (currentParents) params.set("removeParents", currentParents);
    const result = await this.driveFetchJson(username, sessionId, `${DRIVE_API}/files/${encodeURIComponent(source.id)}?${params.toString()}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: newName })
    });
    return this.toEntry(result, targetParentRel);
  }

  private async ensureRootFolder(username: string, sessionId: string): Promise<string> {
    const session = this.requireUnlocked(username, sessionId);
    if (session.rootFolderId) return session.rootFolderId;
    const folderName = session.rootFolderName || this.getRootFolderName();
    const params = new URLSearchParams();
    params.set("q", `name = '${escapeDriveQueryLiteral(folderName)}' and mimeType = '${DRIVE_FOLDER_MIME}' and trashed = false`);
    params.set("pageSize", "10");
    params.set("fields", "files(id,name,mimeType,size,modifiedTime,webViewLink,parents,trashed)");
    const json = await this.driveFetchJson(username, sessionId, `${DRIVE_API}/files?${params.toString()}`);
    const existing = Array.isArray(json.files) && json.files.length ? json.files[0] : null;
    if (existing && existing.id) {
      session.rootFolderId = existing.id;
      return existing.id;
    }
    const created = await this.driveFetchJson(username, sessionId, `${DRIVE_API}/files?fields=id,name,mimeType,size,modifiedTime,webViewLink,parents,trashed`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: folderName, mimeType: DRIVE_FOLDER_MIME })
    });
    session.rootFolderId = created.id;
    return created.id;
  }

  private async ensureFolderPath(username: string, sessionId: string, relPath: string): Promise<any> {
    const rootId = await this.ensureRootFolder(username, sessionId);
    const normalized = normalizeDrivePath(relPath);
    if (!normalized) {
      return { id: rootId, name: this.getRootFolderName(), mimeType: DRIVE_FOLDER_MIME, parents: [] };
    }
    const parts = normalized.split("/");
    let parentId = rootId;
    let current: any = null;
    for (const segment of parts) {
      const existing = await this.findChild(username, sessionId, parentId, segment);
      if (existing) {
        if (existing.mimeType !== DRIVE_FOLDER_MIME) throw jsonResponseError(409, "GOOGLE_DRIVE_PATH_NOT_FOLDER");
        current = existing;
        parentId = existing.id;
        continue;
      }
      current = await this.driveFetchJson(username, sessionId, `${DRIVE_API}/files?fields=id,name,mimeType,size,modifiedTime,webViewLink,parents,trashed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: segment, mimeType: DRIVE_FOLDER_MIME, parents: [parentId] })
      });
      parentId = current.id;
    }
    return current || { id: rootId, name: this.getRootFolderName(), mimeType: DRIVE_FOLDER_MIME, parents: [] };
  }

  private async resolvePath(username: string, sessionId: string, relPath: string, options: any): Promise<any | null> {
    const rootId = await this.ensureRootFolder(username, sessionId);
    const normalized = normalizeDrivePath(relPath);
    if (!normalized) return { id: rootId, name: this.getRootFolderName(), mimeType: DRIVE_FOLDER_MIME, parents: [] };
    const parts = normalized.split("/");
    let parentId = rootId;
    let current: any = null;
    for (let i = 0; i < parts.length; i += 1) {
      current = await this.findChild(username, sessionId, parentId, parts[i]);
      if (!current) return null;
      if (i < parts.length - 1) {
        if (current.mimeType !== DRIVE_FOLDER_MIME) return null;
        parentId = current.id;
      }
    }
    if (options?.expectFolder && current?.mimeType !== DRIVE_FOLDER_MIME) throw jsonResponseError(400, "GOOGLE_DRIVE_NOT_A_FOLDER");
    if (options?.expectFile && current?.mimeType === DRIVE_FOLDER_MIME) throw jsonResponseError(400, "GOOGLE_DRIVE_IS_A_FOLDER");
    return current;
  }

  private async findChild(username: string, sessionId: string, parentId: string, name: string): Promise<any | null> {
    const params = new URLSearchParams();
    params.set("q", `'${escapeDriveQueryLiteral(parentId)}' in parents and name = '${escapeDriveQueryLiteral(name)}' and trashed = false`);
    params.set("pageSize", "10");
    params.set("fields", "files(id,name,mimeType,size,modifiedTime,webViewLink,parents,trashed)");
    const json = await this.driveFetchJson(username, sessionId, `${DRIVE_API}/files?${params.toString()}`);
    return Array.isArray(json.files) && json.files.length ? json.files[0] : null;
  }

  private async multipartDriveUpload(username: string, sessionId: string, url: string, method: string, metadata: any, buffer: Buffer, mimeType: string): Promise<any> {
    const boundary = "vellumos_drive_" + crypto.randomBytes(12).toString("hex");
    const head = Buffer.from(
      `--${boundary}\r\n` +
      "Content-Type: application/json; charset=UTF-8\r\n\r\n" +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${mimeType || "application/octet-stream"}\r\n\r\n`,
      "utf-8"
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf-8");
    return this.driveFetchJson(username, sessionId, url, {
      method,
      headers: { "content-type": `multipart/related; boundary=${boundary}` },
      body: Buffer.concat([head, Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []), tail])
    });
  }

  private async driveFetchJson(username: string, sessionId: string, url: string, init?: any): Promise<any> {
    const response = await this.driveFetch(username, sessionId, url, init);
    const text = await response.text();
    let json: any = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {};
    }
    if (!response.ok) {
      throw jsonResponseError(response.status, json.error?.message || json.error_description || json.error || text || "GOOGLE_DRIVE_REQUEST_FAILED");
    }
    return json;
  }

  private async driveFetch(username: string, sessionId: string, url: string, init?: any): Promise<Response> {
    let accessToken = await this.getAccessToken(username, sessionId);
    let response = await fetch(url, this.withAuth(init, accessToken));
    if (response.status === 401) {
      const session = this.requireUnlocked(username, sessionId);
      session.accessToken = "";
      session.accessTokenExpiresAt = 0;
      accessToken = await this.getAccessToken(username, sessionId);
      response = await fetch(url, this.withAuth(init, accessToken));
    }
    return response;
  }

  private withAuth(init: any, accessToken: string): any {
    const next = Object.assign({}, init || {});
    next.headers = Object.assign({}, next.headers || {}, { authorization: `Bearer ${accessToken}` });
    return next;
  }

  private async getAccessToken(username: string, sessionId: string): Promise<string> {
    const session = this.requireUnlocked(username, sessionId);
    session.lastUsed = now();
    if (session.accessToken && session.accessTokenExpiresAt > now() + 60_000) return session.accessToken;
    const body = new URLSearchParams();
    body.set("client_id", String(this.config.clientId || ""));
    body.set("client_secret", String(this.config.clientSecret || ""));
    body.set("refresh_token", session.refreshToken);
    body.set("grant_type", "refresh_token");
    const response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body
    });
    const text = await response.text();
    let json: any = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {};
    }
    if (!response.ok) {
      this.lock(username, sessionId);
      throw jsonResponseError(response.status, json.error_description || json.error || text || "GOOGLE_DRIVE_REAUTH_REQUIRED");
    }
    session.accessToken = json.access_token || "";
    session.accessTokenExpiresAt = now() + (Number(json.expires_in || 3600) * 1000);
    return session.accessToken;
  }

  private requireUnlocked(username: string, sessionId: string): any {
    const cleanUser = safeUsername(username);
    const session = this.getUnlocked(sessionId, cleanUser);
    if (!session) throw jsonResponseError(423, "GOOGLE_DRIVE_LOCKED");
    return session;
  }

  private getUnlocked(sessionId: string, username: string): any | null {
    const key = this.sessionKey(sessionId, username);
    const session = this.unlocked.get(key);
    if (!session) return null;
    if (now() - Number(session.lastUsed || 0) > UNLOCK_IDLE_MS) {
      this.unlocked.delete(key);
      return null;
    }
    return session;
  }

  private sessionKey(sessionId: string, username: string): string {
    return `${String(sessionId || "")}:${safeUsername(username)}`;
  }

  private isNativeGoogleFile(file: any): boolean {
    const mimeType = String(file?.mimeType || "");
    return mimeType.indexOf(GOOGLE_NATIVE_MIME_PREFIX) === 0 && mimeType !== DRIVE_FOLDER_MIME;
  }

  private toEntry(file: any, parentRel: string): any {
    const isDir = String(file?.mimeType || "") === DRIVE_FOLDER_MIME;
    const cleanParent = normalizeDrivePath(parentRel || "");
    const cleanName = String(file?.name || "").replace(/[\\\/]+/g, "_");
    const relPath = cleanParent ? `${cleanParent}/${cleanName}` : cleanName;
    return {
      id: file?.id || "",
      name: cleanName,
      path: relPath,
      isDir,
      size: Number(file?.size || 0) || 0,
      modified: file?.modifiedTime ? Date.parse(file.modifiedTime) || now() : now(),
      mtime: file?.modifiedTime || "",
      mimeType: String(file?.mimeType || (isDir ? "" : inferMimeType(cleanName))),
      nativeGoogle: this.isNativeGoogleFile(file),
      webViewLink: file?.webViewLink || "",
      provider: "gdrive"
    };
  }

  private encryptRefreshToken(refreshToken: string, passphrase: string): TokenRecord["encryptedRefreshToken"] {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = crypto.scryptSync(String(passphrase || ""), salt, 32, { N: 16384, r: 8, p: 1 });
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([cipher.update(String(refreshToken || ""), "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      version: 1,
      kdf: "scrypt",
      salt: salt.toString("base64"),
      iv: iv.toString("base64"),
      tag: tag.toString("base64"),
      data: encrypted.toString("base64")
    };
  }

  private decryptRefreshToken(payload: TokenRecord["encryptedRefreshToken"], passphrase: string): string {
    if (!payload || payload.version !== 1) throw new Error("Unsupported token format");
    const salt = Buffer.from(payload.salt, "base64");
    const iv = Buffer.from(payload.iv, "base64");
    const tag = Buffer.from(payload.tag, "base64");
    const data = Buffer.from(payload.data, "base64");
    const key = crypto.scryptSync(String(passphrase || ""), salt, 32, { N: 16384, r: 8, p: 1 });
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  }

  private readTokenStore(): Record<string, TokenRecord> {
    try {
      if (!fs.existsSync(this.tokenStorePath)) return {};
      const raw = fs.readFileSync(this.tokenStorePath, "utf-8");
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  private writeTokenStore(store: Record<string, TokenRecord>): void {
    fs.mkdirSync(path.dirname(this.tokenStorePath), { recursive: true });
    fs.writeFileSync(this.tokenStorePath, JSON.stringify(store || {}, null, 2), "utf-8");
  }

  private ensureCleanupTimer(): void {
    if (this.cleanupTimer) return;
    this.cleanupTimer = setInterval(() => {
      const cutoff = now() - UNLOCK_IDLE_MS;
      for (const [key, session] of Array.from(this.unlocked.entries())) {
        if (Number(session?.lastUsed || 0) < cutoff) this.unlocked.delete(key);
      }
      if (!this.unlocked.size && this.cleanupTimer) {
        clearInterval(this.cleanupTimer);
        this.cleanupTimer = null;
      }
    }, 60_000);
    this.cleanupTimer.unref?.();
  }
}
