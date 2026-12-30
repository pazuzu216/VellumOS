// @ts-nocheck
/**
 * WebDAV service for user file management
 *
 * Provides WebDAV access to user home directories with permission model:
 * - Owner: full read/write in their home dir
 * - Any logged-in user: read-only access to any user's public_html/
 * - SL (GM): full access to all directories
 *
 * Authentication: Express session cookies (browser) or HTTP Basic (WebDAV clients)
 *
 * NOTE: webdav-server v2 has a bug in FileSystem.readDir() where per-child privilege
 * check results are discarded (line 903 filters original `data` array instead of workflow
 * results). We work around this by:
 * 1. A custom PhysicalFileSystem that filters _readDir results based on the current user
 * 2. Express middleware that blocks unauthorized paths before they reach the WebDAV handler
 */

import * as path from "path";
import * as fs from "fs";
import express from "express";
import { isPermissionsFile, checkPermission, checkDirPermission, initPermissionsForNewEntry, initDirectoryPermissionsFile } from "./permissionService";

const webdav = require("webdav-server").v2;

export interface WebDAVOptions {
    usersRoot: string;
    verifyUser: (username: string, password: string) => Promise<{ username: string; displayName: string; isSL: boolean } | null>;
    getRegisteredUsers: () => string[];
    getUserQuota: (username: string) => number;
    getUserGroups?: (username: string) => string[];
    dataRoot: string;
}

export const DEFAULT_QUOTA = 10 * 1024 * 1024 * 1024; // 10 GB

// Concurrency limiter — keeps WebDAV from starving game traffic
const MAX_CONCURRENT_WEBDAV = 4;
const MAX_WEBDAV_QUEUE = 50;
let davActiveRequests = 0;
const davWaitQueue: Array<() => void> = [];

function davAcquireSlot(): Promise<void> {
    if (davActiveRequests < MAX_CONCURRENT_WEBDAV) {
        davActiveRequests++;
        return Promise.resolve();
    }
    if (davWaitQueue.length >= MAX_WEBDAV_QUEUE) {
        return Promise.reject(new Error("queue full"));
    }
    return new Promise(resolve => {
        davWaitQueue.push(() => { davActiveRequests++; resolve(); });
    });
}

function davReleaseSlot() {
    if (davWaitQueue.length > 0) {
        const next = davWaitQueue.shift()!;
        next();
    } else {
        davActiveRequests--;
    }
}

/**
 * Recursively calculate total size of all files in a directory.
 */
export function calculateDirSize(dirPath: string): number {
    let total = 0;
    try {
        const entries = fs.readdirSync(dirPath, { withFileTypes: true });
        for (const entry of entries) {
            const fullPath = path.join(dirPath, entry.name);
            if (entry.isDirectory()) {
                total += calculateDirSize(fullPath);
            } else if (entry.isFile()) {
                try { total += fs.statSync(fullPath).size; } catch {}
            }
        }
    } catch {}
    return total;
}

// Cached disk usage per user (60s TTL)
const usageCache = new Map<string, { bytes: number; timestamp: number; lastError?: string }>();
const usageRefreshInFlight = new Map<string, Promise<number>>();
const committedBeforeFirstScan = new Map<string, number>();
const USAGE_CACHE_TTL = 60_000;

async function calculateDirSizeAsync(dirPath: string): Promise<number> {
    let total = 0;
    const queue: string[] = [dirPath];

    while (queue.length > 0) {
        const currentDir = queue.pop()!;
        let entries: fs.Dirent[] = [];
        try {
            entries = await fs.promises.readdir(currentDir, { withFileTypes: true });
        } catch {
            continue;
        }

        for (const entry of entries) {
            const fullPath = path.join(currentDir, entry.name);
            if (entry.isDirectory()) {
                queue.push(fullPath);
            } else if (entry.isFile()) {
                try {
                    const stat = await fs.promises.stat(fullPath);
                    total += Number(stat.size) || 0;
                } catch {
                    // ignore transient stat failures
                }
            }
        }

        if (queue.length > 0) {
            await new Promise<void>((resolve) => setImmediate(resolve));
        }
    }

    return total;
}

function refreshDiskUsageInBackground(usersRoot: string, username: string): Promise<number> {
    const existing = usageRefreshInFlight.get(username);
    if (existing) return existing;

    const beforeScan = usageCache.get(username);
    const refreshPromise = calculateDirSizeAsync(path.join(usersRoot, username))
        .then((bytes) => {
            const current = usageCache.get(username);
            if (current && current !== beforeScan) return current.bytes;
            // A scan can already include the uploads committed while it ran.
            const measured = Math.max(bytes, committedBeforeFirstScan.get(username) || 0);
            committedBeforeFirstScan.delete(username);
            usageCache.set(username, { bytes: measured, timestamp: Date.now() });
            return measured;
        })
        .catch((error) => {
            const previous = usageCache.get(username);
            const bytes = previous?.bytes ?? committedBeforeFirstScan.get(username) ?? 0;
            usageCache.set(username, {
                bytes,
                timestamp: previous ? previous.timestamp : 0,
                lastError: error && error.message ? error.message : String(error || "unknown"),
            });
            return bytes;
        })
        .finally(() => {
            usageRefreshInFlight.delete(username);
        });

    usageRefreshInFlight.set(username, refreshPromise);
    return refreshPromise;
}

export interface CachedDiskUsageOptions {
    refresh?: boolean;
}

export function getCachedDiskUsage(
    usersRoot: string,
    username: string,
    options: CachedDiskUsageOptions = {},
): number {
    const cached = usageCache.get(username);
    if (cached && Date.now() - cached.timestamp < USAGE_CACHE_TTL) {
        return cached.bytes;
    }

    // Never block the node event loop on quota calculation.
    // Interactive file listing and dice traffic must continue even if a
    // background size refresh on a slow disk or network share takes time.
    if (options.refresh !== false) {
        refreshDiskUsageInBackground(usersRoot, username).catch(() => {});
    }
    return cached?.bytes ?? committedBeforeFirstScan.get(username) ?? 0;
}

export function invalidateUsageCache(username: string): void {
  const cached = usageCache.get(username);
  if (cached) {
        // Keep the current value usable until the normal TTL expires. Forcing
        // an immediate rescan after every upload can start overlapping full
        // user-tree scans on HGFS, which starves interactive file operations.
        usageCache.set(username, { bytes: cached.bytes, timestamp: cached.timestamp, lastError: cached.lastError });
  }
}

export function accountStoredUpload(username: string, delta: number): void {
    const cached = usageCache.get(username);
    if (cached) {
        usageCache.set(username, { ...cached, bytes: Math.max(0, cached.bytes + delta) });
    } else if (delta > 0) {
        committedBeforeFirstScan.set(username, (committedBeforeFirstScan.get(username) || 0) + delta);
    }
}

/**
 * Custom StorageManager that enforces per-user disk quotas.
 * Uses actual disk usage (cached 60s) plus in-memory deltas for in-flight writes.
 * SL/admin users bypass all quota checks.
 */
class TSimStorageManager {
    private usersRoot: string;
    private getUserQuota: (username: string) => number;
    private deltas = new Map<string, number>();

    constructor(usersRoot: string, getUserQuota: (username: string) => number) {
        this.usersRoot = usersRoot;
        this.getUserQuota = getUserQuota;
        // Periodically reset in-memory deltas (disk usage cache recalculates from disk)
        const resetTimer = setInterval(() => { this.deltas.clear(); }, USAGE_CACHE_TTL);
        resetTimer.unref();
    }

    private getTargetUser(ctx: any): string | null {
        const paths = ctx?.requested?.path?.paths;
        if (paths && paths.length > 0 && paths[0]) return paths[0];
        return null;
    }

    reserve(ctx: any, _fs: any, size: number, callback: (reserved: boolean) => void): void {
        try {
            if (size <= 0) {
                const user = this.getTargetUser(ctx);
                if (user) this.deltas.set(user, (this.deltas.get(user) || 0) + size);
                return callback(true);
            }
            if (ctx.user?.isAdministrator) return callback(true);
            const targetUser = this.getTargetUser(ctx);
            if (!targetUser) return callback(true);

            const quota = this.getUserQuota(targetUser);
            const newDelta = (this.deltas.get(targetUser) || 0) + size;
            const effectiveUsage = getCachedDiskUsage(this.usersRoot, targetUser) + newDelta;

            if (effectiveUsage > quota) {
                console.log(`[quota] BLOCKED: ${targetUser} would use ${effectiveUsage} of ${quota} bytes`);
                return callback(false);
            }
            this.deltas.set(targetUser, newDelta);
            callback(true);
        } catch (err) {
            console.error("[quota] reserve() error:", err);
            callback(true); // Allow on error rather than hang
        }
    }

    available(ctx: any, _fs: any, callback: (available: number) => void): void {
        try {
            if (ctx.user?.isAdministrator) return callback(-1);
            const targetUser = this.getTargetUser(ctx);
            if (!targetUser) return callback(-1);
            const quota = this.getUserQuota(targetUser);
            const usage = getCachedDiskUsage(this.usersRoot, targetUser) + (this.deltas.get(targetUser) || 0);
            callback(Math.max(0, quota - usage));
        } catch (err) {
            console.error("[quota] available() error:", err);
            callback(-1);
        }
    }

    evaluateContent(ctx: any, _fs: any, expectedSize: number, callback: (size: number) => void): void {
        callback(expectedSize);
    }

    evaluateCreate(ctx: any, _fs: any, _path: any, _type: any, callback: (size: number) => void): void {
        callback(4096);
    }

    evaluateProperty(ctx: any, _fs: any, name: string, value: any, attributes: any, callback: (size: number) => void): void {
        callback(0);
    }

    reserved(ctx: any, _fs: any, callback: (reserved: number) => void): void {
        const targetUser = this.getTargetUser(ctx);
        if (!targetUser) return callback(0);
        callback(getCachedDiskUsage(this.usersRoot, targetUser) + (this.deltas.get(targetUser) || 0));
    }
}

/**
 * Custom authentication that checks Express session first, then falls back to HTTP Basic
 */
class SessionOrBasicAuthentication {
    private verifyUser: WebDAVOptions["verifyUser"];

    constructor(verifyUser: WebDAVOptions["verifyUser"]) {
        this.verifyUser = verifyUser;
    }

    askForAuthentication(ctx) {
        ctx.response.setHeader("WWW-Authenticate", 'Basic realm="TSim WebDAV"');
    }

    async getUser(ctx, callback) {
        try {
            const method = ctx.request.method;
            const url = ctx.request.url;

            const preauthenticated = (ctx.request as any).tsimWebdavUser;
            if (preauthenticated?.username) {
                return callback(null, {
                    uid: preauthenticated.username,
                    username: preauthenticated.username,
                    isDefaultUser: false,
                    isAdministrator: preauthenticated.isSL === true,
                    password: "",
                });
            }

            // 1. Check Express session (browser access)
            const session = (ctx.request as any).session;
            if (session?.isPlayer || session?.isGM) {
                const username = session.username || "unknown";
                const isAdmin = !!session.isGM;
                console.log(`[webdav-auth] ${method} ${url} -> session user: ${username} (admin=${isAdmin})`);
                const user = { uid: username, username, isDefaultUser: false, isAdministrator: isAdmin, password: "" };
                return callback(null, user);
            }

            // 2. Fall back to HTTP Basic auth (WebDAV clients like Explorer/Finder)
            const authHeader = ctx.request.headers["authorization"];
            if (authHeader && authHeader.startsWith("Basic ")) {
                const decoded = Buffer.from(authHeader.substring(6), "base64").toString("utf-8");
                const colonIdx = decoded.indexOf(":");
                if (colonIdx > 0) {
                    let username = decoded.substring(0, colonIdx);
                    // Windows Explorer often sends DOMAIN\username — strip domain prefix
                    const backslashIdx = username.lastIndexOf("\\");
                    if (backslashIdx >= 0) {
                        username = username.substring(backslashIdx + 1);
                    }
                    const verified = await this.verifyUser(username, decoded.substring(colonIdx + 1));
                    if (verified) {
                        console.log(`[webdav-auth] ${method} ${url} -> basic auth OK: ${verified.username} (SL=${verified.isSL})`);
                        const user = {
                            uid: verified.username,
                            username: verified.username,
                            isDefaultUser: false,
                            isAdministrator: verified.isSL,
                            password: "",
                        };
                        return callback(null, user);
                    }
                    console.log(`[webdav-auth] ${method} ${url} -> basic auth FAILED for user: ${username}`);
                }
            } else {
                console.log(`[webdav-auth] ${method} ${url} -> no credentials`);
            }

            // Not authenticated
            callback(webdav.Errors.UserNotAuthorized);
        } catch (err) {
            console.error("[webdav-auth] getUser() error:", err);
            callback(webdav.Errors.UserNotAuthorized);
        }
    }
}

/**
 * Custom privilege manager extending webdav-server's PrivilegeManager.
 * The base class provides can() which checks isAdministrator (SL/GM gets full access),
 * then dispatches to our _can() for per-user permission checks.
 */
class TSimPrivilegeManager extends webdav.PrivilegeManager {
    private _usersRoot: string;
    private _getUserGroups: (username: string) => string[];

    constructor(usersRoot: string, getUserGroups: (username: string) => string[]) {
        super();
        this._usersRoot = usersRoot;
        this._getUserGroups = getUserGroups;
    }

    _can(fullPath, user, resource, privilege, callback) {
        try {
            if (!user || !user.uid) {
                return callback(null, false);
            }

            const segments = fullPath.paths || [];
            const username = user.uid || user.username;

            if (segments.length === 0) {
                const isRead = privilege.startsWith("canRead");
                return callback(null, isRead);
            }

            // GM/SL bypass (handled by base class, but double-check)
            if (user.isAdministrator) {
                return callback(null, true);
            }

            const action = privilege.startsWith("canRead") ? "read" : "write";
            const fsPath = path.join(this._usersRoot, ...segments);
            const userGroups = this._getUserGroups(username);

            // For directories, check dir permission; for files, check file permission
            let allowed: boolean;
            try {
                const stat = fs.statSync(fsPath);
                if (stat.isDirectory()) {
                    allowed = checkDirPermission(username, userGroups, false, fsPath, action, this._usersRoot);
                } else {
                    allowed = checkPermission(username, userGroups, false, fsPath, action, this._usersRoot);
                }
            } catch {
                // File doesn't exist yet (creating) — check parent dir write permission
                const parentPath = path.dirname(fsPath);
                allowed = checkDirPermission(username, userGroups, false, parentPath, "write", this._usersRoot);
            }

            callback(null, allowed);
        } catch (err) {
            console.error("[webdav-priv] _can() error:", err);
            callback(null, false);
        }
    }
}

/**
 * Custom PhysicalFileSystem that filters directory listings based on the authenticated user.
 * This works around the webdav-server v2 bug where readDir discards privilege check results.
 *
 * At the root level, only the user's own directory is shown (SL/GM sees all).
 * Inside another user's directory, only public_html is shown.
 */
class TSimPhysicalFileSystem extends webdav.PhysicalFileSystem {
    _readDir(path, ctx, callback) {
        const realPath = this.getRealPath(path).realPath;
        fs.readdir(realPath, (e, files) => {
            if (e) return callback(webdav.Errors.ResourceNotFound);

            try {
                // Always hide .permissions.json from all users (including GM)
                files = files.filter(f => !isPermissionsFile(f));

                const user = ctx?.context?.user;
                if (!user || !user.uid) {
                    // No user — return nothing
                    return callback(null, []);
                }

                // SL/GM sees everything (except .permissions.json, already filtered)
                if (user.isAdministrator) {
                    return callback(null, files);
                }

                const segments = path.paths || [];
                const username = user.uid || user.username;

                if (segments.length === 0) {
                    // Root listing: only show the user's own directory
                    const filtered = files.filter(f => f === username);
                    console.log(`[webdav-fs] Root readDir for ${username}: showing ${filtered.length} of ${files.length} dirs`);
                    return callback(null, filtered);
                }

                const targetUser = segments[0];

                if (targetUser === username) {
                    // Owner's own directory — show everything
                    return callback(null, files);
                }

                // Inside another user's directory — only show public_html
                if (segments.length === 1) {
                    const filtered = files.filter(f => f === "public_html");
                    console.log(`[webdav-fs] readDir /${targetUser}/ for ${username}: showing only public_html`);
                    return callback(null, filtered);
                }

                // Deeper inside another user's public_html — show everything
                if (segments.length >= 2 && segments[1] === "public_html") {
                    return callback(null, files);
                }

                // Should not reach here (blocked by middleware), but deny
                callback(null, []);
            } catch (err) {
                console.error("[webdav-fs] _readDir() error:", err);
                callback(null, []);
            }
        });
    }
}

/**
 * Create and configure the WebDAV server, returning Express middleware
 */
export function createWebDAVMiddleware(options: WebDAVOptions): express.RequestHandler {
    const { usersRoot, verifyUser, getRegisteredUsers, getUserQuota, dataRoot } = options;

    // Ensure usersRoot exists
    if (!fs.existsSync(usersRoot)) {
        fs.mkdirSync(usersRoot, { recursive: true });
        console.log("[webdav] Created users root");
    }

    const stateFile = path.resolve(dataRoot, "webdav-state.json");
    console.log("[webdav] Configured state file");

    const webdavServer = new webdav.WebDAVServer({
        httpAuthentication: new SessionOrBasicAuthentication(verifyUser),
        privilegeManager: new TSimPrivilegeManager(usersRoot, options.getUserGroups || (() => ["users"])),
        storageManager: new TSimStorageManager(usersRoot, getUserQuota),
    });

    // Ensure home dirs exist for all registered users
    function ensureUserDir(username: string): void {
        const safeName = username.replace(/[^a-zA-Z0-9._-]/g, "_");
        if (!safeName || safeName === "." || safeName === "..") return;
        const publicHtml = path.join(usersRoot, safeName, "public_html");
        if (!fs.existsSync(publicHtml)) {
            fs.mkdirSync(publicHtml, { recursive: true });
            console.log("[webdav] Created home directory");
        }
    }

    const existingUsers = getRegisteredUsers();
    for (const username of existingUsers) {
        ensureUserDir(username);
    }

    // Use our custom filesystem that filters readDir based on the authenticated user
    webdavServer.setFileSystem("/", new TSimPhysicalFileSystem(usersRoot), (success) => {
        if (success) {
            console.log("[webdav] Mounted users root");
        }
    });

    // Call executeRequest directly with rootPath "/dav/" so PROPFIND hrefs
    // include the Express mount prefix (webdav.extensions.express("/") drops it).
    const webdavHandler = (req: express.Request, res: express.Response) => {
        webdavServer.executeRequest(req, res, "/dav/");
    };

    // Identify the authenticated user from session or Basic auth header.
    async function identifyUser(req: express.Request): Promise<{ username: string; isSL: boolean } | null> {
        const session = (req as any).session;
        if (session?.isPlayer || session?.isGM) {
            return { username: session.username || "unknown", isSL: !!session.isGM };
        }
        const authHeader = req.headers["authorization"];
        if (authHeader && authHeader.startsWith("Basic ")) {
            const decoded = Buffer.from(authHeader.substring(6), "base64").toString("utf-8");
            const colonIdx = decoded.indexOf(":");
            if (colonIdx > 0) {
                let username = decoded.substring(0, colonIdx);
                const backslashIdx = username.lastIndexOf("\\");
                if (backslashIdx >= 0) username = username.substring(backslashIdx + 1);
                const verified = await verifyUser(username, decoded.substring(colonIdx + 1));
                if (verified) return { username: verified.username, isSL: verified.isSL };
            }
        }
        return null;
    }

    // Express-level path enforcement (belt-and-suspenders with the filesystem filter)
    const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS", "PROPFIND"]);

    function isPathAllowed(req: express.Request, user: { username: string; isSL: boolean }): boolean {
        if (user.isSL) return true;

        const urlPath = decodeURIComponent(req.url.split("?")[0]);
        const segments = urlPath.replace(/^\/|\/$/g, "").split("/").filter(Boolean);

        if (segments.length === 0) return READ_METHODS.has(req.method);

        const targetUser = segments[0];

        if (targetUser === user.username) return true;

        // Other user's public_html — read-only
        if (segments.length >= 2 && segments[1] === "public_html") {
            return READ_METHODS.has(req.method);
        }

        return false;
    }

    // Express middleware: enforce path ACL then delegate to WebDAV handler
    const middleware: express.RequestHandler = async (req, res, next) => {
        console.log(`[webdav] ${req.method} ${req.originalUrl} (stripped: ${req.url})`);

        // Prevent Windows WebClient from caching directory listings
        res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
        res.setHeader("Pragma", "no-cache");
        res.setHeader("Expires", "0");

        let user: { username: string; isSL: boolean } | null;
        try {
            user = await identifyUser(req);
        } catch (error) {
            next(error);
            return;
        }
        if (user) (req as any).tsimWebdavUser = user;

        // Non-admin users: prepend their username so they always operate
        // within their home directory (e.g. / -> /alice/, /exports -> /alice/exports)
        if (user && !user.isSL) {
            const qIdx = req.url.indexOf("?");
            const pathPart = qIdx >= 0 ? req.url.substring(0, qIdx) : req.url;
            const query = qIdx >= 0 ? req.url.substring(qIdx) : "";
            const segments = pathPart.split("/").filter(Boolean);
            if (segments.length === 0 || segments[0] !== user.username) {
                req.url = `/${user.username}${pathPart}${query}`;
                console.log(`[webdav] Rewrite -> ${req.url} for user=${user.username}`);
            }
        }

        if (user && !isPathAllowed(req, user)) {
            console.log(`[webdav-acl] BLOCKED ${req.method} ${req.url} for user=${user.username}`);
            res.status(403).send("Forbidden");
            return;
        }

        webdavHandler(req, res);
    };

    // Wrap with concurrency limiter + timeout so WebDAV never starves game traffic
    const WEBDAV_TIMEOUT_MS = 30000; // 30 second timeout per request
    const throttledMiddleware: express.RequestHandler = (req, res, next) => {
        davAcquireSlot().then(() => {
            let released = false;
            const release = () => { if (!released) { released = true; davReleaseSlot(); } };
            res.on("close", release);
            res.on("finish", release);

            // Safety timeout: release the slot if the request hangs
            const timer = setTimeout(() => {
                if (!released) {
                    console.log(`[webdav] TIMEOUT ${req.method} ${req.originalUrl} after ${WEBDAV_TIMEOUT_MS}ms`);
                    release();
                    if (!res.headersSent) {
                        res.status(504).send("WebDAV request timed out");
                    }
                }
            }, WEBDAV_TIMEOUT_MS);

            // Clear timeout when response finishes normally
            res.on("close", () => clearTimeout(timer));
            res.on("finish", () => clearTimeout(timer));

            middleware(req, res, next);
        }).catch(() => {
            console.log(`[webdav] 503 queue full (active=${davActiveRequests}, queued=${davWaitQueue.length})`);
            res.status(503).send("Server busy, try again later");
        });
    };

    // Store reference for external use
    (throttledMiddleware as any).webdavServer = webdavServer;
    (throttledMiddleware as any).ensureUserDir = ensureUserDir;

    return throttledMiddleware;
}
