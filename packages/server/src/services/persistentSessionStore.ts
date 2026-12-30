import crypto from "crypto";
import fs from "fs";
import path from "path";
import session from "express-session";
import { ensureAtomicFileRecovery, writeFileAtomically } from "./atomicFileWrite";

type StoredSession = session.SessionData & Record<string, unknown>;
type CachedSession = {
  data: StoredSession;
  checkedAt: number;
};

export interface PersistentSessionStoreOptions {
  recheckMs?: number;
  cleanupIntervalMs?: number;
}

/**
 * Disk-backed express-session store.
 *
 * One atomic file per session avoids a shared JSON-file rewrite on every
 * request and lets separate player/GM processes use the same session data.
 */
export class PersistentSessionStore extends session.Store {
  private readonly cache = new Map<string, CachedSession>();
  private readonly writeQueues = new Map<string, Promise<void>>();
  private readonly recheckMs: number;
  private readonly cleanupTimer: NodeJS.Timeout;

  constructor(
    private readonly directory: string,
    options: PersistentSessionStoreOptions = {},
  ) {
    super();
    this.directory = path.resolve(directory);
    this.recheckMs = Math.max(250, options.recheckMs ?? 5000);
    fs.mkdirSync(this.directory, { recursive: true });
    ensureAtomicFileRecovery(this.directory);

    const cleanupIntervalMs = Math.max(60_000, options.cleanupIntervalMs ?? 6 * 60 * 60 * 1000);
    this.cleanupTimer = setInterval(() => {
      void this.pruneExpiredFiles();
    }, cleanupIntervalMs);
    if (typeof this.cleanupTimer.unref === "function") {
      this.cleanupTimer.unref();
    }
  }

  override get(sid: string, callback: (err: any, session?: session.SessionData | null) => void): void {
    const cached = this.cache.get(sid);
    if (cached && Date.now() - cached.checkedAt < this.recheckMs) {
      if (this.isExpired(cached.data)) {
        void this.destroyAsync(sid);
        callback(null, null);
        return;
      }
      callback(null, this.clone(cached.data));
      return;
    }

    void this.readSession(sid).then((stored) => {
      callback(null, stored ? this.clone(stored) : null);
    }).catch((error) => {
      callback(error);
    });
  }

  override set(sid: string, value: session.SessionData, callback?: (err?: any) => void): void {
    const stored = this.clone(value as StoredSession);
    this.cache.set(sid, { data: stored, checkedAt: Date.now() });
    void this.enqueueWrite(sid, () => this.writeSessionFile(sid, stored))
      .then(() => callback?.())
      .catch((error) => callback?.(error));
  }

  override touch(sid: string, value: session.SessionData, callback?: () => void): void {
    const stored = this.clone(value as StoredSession);
    // The browser cookie is not rolling. Keeping its original disk expiry also
    // prevents a stale process from recreating a session destroyed on another port.
    const checkedAt = this.cache.get(sid)?.checkedAt ?? 0;
    this.cache.set(sid, { data: stored, checkedAt });
    callback?.();
  }

  override destroy(sid: string, callback?: (err?: any) => void): void {
    void this.destroyAsync(sid)
      .then(() => callback?.())
      .catch((error) => callback?.(error));
  }

  override clear(callback?: (err?: any) => void): void {
    this.cache.clear();
    void fs.promises.readdir(this.directory, { withFileTypes: true }).then(async (entries) => {
      await Promise.all(entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
        .map((entry) => fs.promises.rm(path.join(this.directory, entry.name), { force: true })));
      callback?.();
    }).catch((error) => callback?.(error));
  }

  override length(callback: (err: any, length?: number) => void): void {
    void this.readAllSessions().then((sessions) => callback(null, sessions.length)).catch(callback);
  }

  override all(callback: (err: any, obj?: session.SessionData[] | { [sid: string]: session.SessionData } | null) => void): void {
    void this.readAllSessions().then((sessions) => callback(null, sessions)).catch(callback);
  }

  async flush(): Promise<void> {
    await Promise.all(Array.from(this.writeQueues.values()).map((pending) => pending.catch(() => undefined)));
  }

  async shutdown(): Promise<void> {
    clearInterval(this.cleanupTimer);
    await this.flush();
  }

  async probe(): Promise<{ ok: boolean; durationMs: number; error: string }> {
    const startedAt = Date.now();
    const sid = `health-canary-${crypto.randomBytes(12).toString("hex")}`;
    const stored = {
      cookie: { expires: new Date(Date.now() + 60_000) },
      healthCanary: crypto.randomBytes(8).toString("hex"),
    } as unknown as StoredSession;
    try {
      await this.enqueueWrite(sid, () => this.writeSessionFile(sid, stored));
      const readBack = await this.readSession(sid);
      if (!readBack || readBack.healthCanary !== stored.healthCanary) {
        throw new Error("session canary read-back mismatch");
      }
      await this.destroyAsync(sid);
      return { ok: true, durationMs: Date.now() - startedAt, error: "" };
    } catch (error) {
      await this.destroyAsync(sid).catch(() => undefined);
      return {
        ok: false,
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async readSession(sid: string): Promise<StoredSession | null> {
    const filePath = this.getSessionPath(sid);
    try {
      const parsed = JSON.parse(await fs.promises.readFile(filePath, "utf8")) as StoredSession;
      if (!parsed || typeof parsed !== "object") {
        throw new Error("invalid session payload");
      }
      if (this.isExpired(parsed)) {
        this.cache.delete(sid);
        await this.enqueueWrite(sid, () => fs.promises.rm(filePath, { force: true }));
        return null;
      }
      this.cache.set(sid, { data: parsed, checkedAt: Date.now() });
      return parsed;
    } catch (error: any) {
      if (String(error?.code || "").toUpperCase() === "ENOENT") {
        this.cache.delete(sid);
        return null;
      }
      console.warn("[sessions] failed to read persisted session:", error instanceof Error ? error.message : String(error));
      this.cache.delete(sid);
      await fs.promises.rm(filePath, { force: true }).catch(() => undefined);
      return null;
    }
  }

  private async destroyAsync(sid: string): Promise<void> {
    this.cache.delete(sid);
    await this.enqueueWrite(sid, () => fs.promises.rm(this.getSessionPath(sid), { force: true }));
  }

  private enqueueWrite(sid: string, operation: () => Promise<void>): Promise<void> {
    const previous = this.writeQueues.get(sid) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(operation);
    this.writeQueues.set(sid, next);
    void next.finally(() => {
      if (this.writeQueues.get(sid) === next) {
        this.writeQueues.delete(sid);
      }
    }).catch(() => undefined);
    return next;
  }

  private async writeSessionFile(sid: string, stored: StoredSession): Promise<void> {
    const destination = this.getSessionPath(sid);
    const payload = Buffer.from(`${JSON.stringify(stored)}\n`, "utf8");
    await writeFileAtomically({
      targetPath: destination,
      transactionRoot: this.directory,
      buffer: payload,
      expectedSize: payload.length,
      priority: "critical",
      integrity: "sha256",
      recordDiagnostics: false,
    });
  }

  private async readAllSessions(): Promise<StoredSession[]> {
    const entries = await fs.promises.readdir(this.directory, { withFileTypes: true });
    const sessions: StoredSession[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(await fs.promises.readFile(path.join(this.directory, entry.name), "utf8")) as StoredSession;
        if (parsed && typeof parsed === "object" && !this.isExpired(parsed)) {
          sessions.push(this.clone(parsed));
        }
      } catch {
        // Cleanup handles malformed files separately.
      }
    }
    return sessions;
  }

  private async pruneExpiredFiles(): Promise<void> {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(this.directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const filePath = path.join(this.directory, entry.name);
      try {
        const parsed = JSON.parse(await fs.promises.readFile(filePath, "utf8")) as StoredSession;
        if (!parsed || typeof parsed !== "object" || this.isExpired(parsed)) {
          await fs.promises.rm(filePath, { force: true });
        }
      } catch {
        await fs.promises.rm(filePath, { force: true }).catch(() => undefined);
      }
    }
  }

  private isExpired(stored: StoredSession): boolean {
    const rawExpires = stored?.cookie?.expires;
    if (!rawExpires) return false;
    const expiresAt = new Date(rawExpires as string | Date).getTime();
    return Number.isFinite(expiresAt) && expiresAt <= Date.now();
  }

  private getSessionPath(sid: string): string {
    const fileName = crypto.createHash("sha256").update(String(sid || ""), "utf8").digest("hex");
    return path.join(this.directory, `${fileName}.json`);
  }

  private clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
  }
}
