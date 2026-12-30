import { EventEmitter } from "events";
import { randomUUID } from "crypto";

const SESSION_VERBOSE_DELIVERY_LOGS = process.env.TSIM_SESSION_VERBOSE_DELIVERY_LOGS === "1";

export interface PlayerMessage {
  messageId: string;
  payload: string;
  createdAt: number;
  deliveredTo: Set<string>; // browsertags that have received this message
  sourceLogin?: string;
}

export interface QueueDeliveryMeta {
  messageId?: string;
  requestedTarget: string;
  resolvedTarget: string;
  aliases: string[];
  queued: boolean;
  strictLoginTarget?: boolean;
  sourceLogin?: string;
}

export interface BroadcastConfig {
  toAll: boolean;
  targets: Set<string>;
}

export interface BrowsertagInfo {
  browsertag: string;
  browser?: string;
  version?: string;
  ip?: string;
  lastSeen: number;      // Updated on ALL requests (including kom=T) - tracks connection
  lastActivity: number;  // Updated only on non-kom=T requests - for idle display
}

export interface PlayerSession {
  id: string;
  pid: number;
  queue: PlayerMessage[];
  memoIndex: number;
  username?: string;  // Login username (separate from display name id)
  browser?: string;
  version?: string;
  ip?: string;
  lastPull: number;
  lastHeartbeat: number;
  broadcast: BroadcastConfig;
  pendingPolls: number;
  lastResponseAt: number;
  lastRollTime: number;
  activeBrowsertags: Map<string, BrowsertagInfo>; // Track each active client
  meterDisplay?: string | null;  // Real-time meter display (replaces who list when active)
}

export class SessionStore extends EventEmitter {
  private readonly sessions = new Map<string, PlayerSession>();
  private readonly nameToPid = new Map<string, number>();
  private readonly pidToName = new Map<number, string>();
  private nextPid = 1;
  private rollLogger?: (id: string, payload: string, message: PlayerMessage) => void;

  private createMessage(payload: string, options?: {
    createdAt?: number;
    messageId?: string;
    sourceLogin?: string;
  }): PlayerMessage {
    return {
      messageId: String(options?.messageId || "").trim() || `queue-${randomUUID()}`,
      payload,
      createdAt: Number(options?.createdAt) || Date.now(),
      deliveredTo: new Set(),
      sourceLogin: String(options?.sourceLogin || "").trim() || undefined,
    };
  }

  private logQueuedMessage(id: string, message: PlayerMessage): void {
    if (this.rollLogger) this.rollLogger(id, message.payload, message);
  }

  private assignPid(id: string): number {
    let pid = this.nameToPid.get(id);
    if (pid === undefined) {
      pid = this.nextPid;
      this.nextPid += 1;
      this.nameToPid.set(id, pid);
      this.pidToName.set(pid, id);
    }
    return pid;
  }

  getOrCreate(id: string): PlayerSession {
    let session = this.sessions.get(id);
    if (!session) {
      const pid = this.assignPid(id);
      session = {
        id,
        pid,
        queue: [],
        memoIndex: 0,
        lastPull: Date.now(),
        lastHeartbeat: Date.now(),
        broadcast: {
          toAll: false,
          targets: new Set<string>(),
        },
        pendingPolls: 0,
        lastResponseAt: Date.now(),
        lastRollTime: 0,
        activeBrowsertags: new Map<string, BrowsertagInfo>(),
      };
      this.sessions.set(id, session);
    }
    return session;
  }

  getPid(id: string): number {
    const session = this.getOrCreate(id);
    if (!this.nameToPid.has(id)) {
      this.nameToPid.set(id, session.pid);
      this.pidToName.set(session.pid, id);
    }
    return session.pid;
  }

  getNameByPid(pid: number): string | undefined {
    return this.pidToName.get(pid);
  }

  private identityKey(value: string | undefined | null): string {
    return String(value || "").trim().toLowerCase();
  }

  private addAlias(aliases: string[], value: string | undefined | null): void {
    const text = String(value || "").trim();
    if (!text) return;
    if (!aliases.some((existing) => this.identityKey(existing) === this.identityKey(text))) {
      aliases.push(text);
    }
  }

  private findSessionByIdentity(value: string): PlayerSession | undefined {
    const target = this.identityKey(value);
    if (!target) return undefined;

    const matches: PlayerSession[] = [];
    for (const session of this.sessions.values()) {
      if (this.identityKey(session.id) === target || this.identityKey(session.username) === target) {
        matches.push(session);
      }
    }

    if (matches.length === 0) return undefined;
    matches.sort((a, b) => {
      const aUsername = this.identityKey(a.username) === target ? 1 : 0;
      const bUsername = this.identityKey(b.username) === target ? 1 : 0;
      if (aUsername !== bUsername) return bUsername - aUsername;
      const aId = this.identityKey(a.id) === target ? 1 : 0;
      const bId = this.identityKey(b.id) === target ? 1 : 0;
      if (aUsername && bUsername && aId !== bId) return aId - bId;
      const aActivity = Math.max(a.lastHeartbeat || 0, a.lastPull || 0, a.lastResponseAt || 0);
      const bActivity = Math.max(b.lastHeartbeat || 0, b.lastPull || 0, b.lastResponseAt || 0);
      if (aActivity !== bActivity) return bActivity - aActivity;
      return bId - aId;
    });
    return matches[0];
  }

  resolveSessionId(value: string): string {
    const requested = String(value || "").trim();
    const session = this.findSessionByIdentity(requested);
    return session?.id ?? requested;
  }

  getIdentityAliases(value: string): string[] {
    const requested = String(value || "").trim();
    const aliases: string[] = [];
    this.addAlias(aliases, requested);

    const session = this.findSessionByIdentity(requested);
    if (session) {
      this.addAlias(aliases, session.id);
      this.addAlias(aliases, session.username);
    }

    return aliases;
  }

  hasIdentity(value: string): boolean {
    return Boolean(this.findSessionByIdentity(String(value || "").trim()));
  }

  heartbeat(id: string, data: { username?: string; browser?: string; version?: string; ip?: string; browsertag?: string; isActivity?: boolean }): PlayerSession {
    const session = this.getOrCreate(id);
    session.username = data.username ?? session.username;
    session.browser = data.browser ?? session.browser;
    session.version = data.version ?? session.version;
    session.ip = data.ip ?? session.ip;
    session.lastHeartbeat = Date.now();

    const now = Date.now();
    const isActivity = data.isActivity !== false; // Default to true if not specified

    // Track individual browsertag if provided
    if (data.browsertag) {
      const existing = session.activeBrowsertags.get(data.browsertag);
      session.activeBrowsertags.set(data.browsertag, {
        browsertag: data.browsertag,
        browser: data.browser ?? existing?.browser,
        version: data.version ?? existing?.version,
        ip: data.ip ?? existing?.ip,
        lastSeen: now, // Always update lastSeen to track connection
        lastActivity: isActivity ? now : (existing?.lastActivity ?? now), // Only update on activity
      });
    }

    return session;
  }

  enqueue(id: string, payload: string): void {
    const session = this.getOrCreate(id);
    const message = this.createMessage(payload);
    session.queue.push(message);
    this.cleanupOldMessages(session);
    this.logQueuedMessage(id, message);
    this.emit('message', id, payload, {
      requestedTarget: id,
      resolvedTarget: session.id,
      aliases: this.getIdentityAliases(id),
      queued: true,
      messageId: message.messageId,
    } as QueueDeliveryMeta);
  }

  enqueueWithoutLogging(id: string, payload: string, timestamp?: number, messageId?: string): void {
    const session = this.getOrCreate(id);
    session.queue.push(this.createMessage(payload, { createdAt: timestamp, messageId }));
    // Don't call cleanupOldMessages or rollLogger during history loading
  }

  setRollLogger(logger: (id: string, payload: string, message: PlayerMessage) => void): void {
    this.rollLogger = logger;
  }

  private cleanupOldMessages(session: PlayerSession): void {
    const now = Date.now();
    const MAX_AGE_MS = 60 * 60 * 1000; // 1 hour
    const MAX_MESSAGES = 1000;

    // Remove messages older than 1 hour
    const oldLength = session.queue.length;
    session.queue = session.queue.filter((msg) => now - msg.createdAt < MAX_AGE_MS);

    // If we removed messages, adjust memoIndex
    const removed = oldLength - session.queue.length;
    if (removed > 0) {
      session.memoIndex = Math.max(0, session.memoIndex - removed);
    }

    // If still too many messages, keep only the most recent MAX_MESSAGES
    if (session.queue.length > MAX_MESSAGES) {
      const excess = session.queue.length - MAX_MESSAGES;
      session.queue = session.queue.slice(excess);
      session.memoIndex = Math.max(0, session.memoIndex - excess);
    }
  }

  sendTo(targetId: string, payload: string, options?: { sourceLogin?: string }): void {
    const requestedTarget = String(targetId || "").trim();
    const session = this.findSessionByIdentity(requestedTarget);
    const resolvedTarget = session?.id ?? requestedTarget;
    const aliases = this.getIdentityAliases(requestedTarget);
    const meta: QueueDeliveryMeta = {
      requestedTarget,
      resolvedTarget,
      aliases,
      queued: Boolean(session),
      sourceLogin: String(options?.sourceLogin || "").trim(),
    };
    if (session) {
      const message = this.createMessage(payload, { sourceLogin: options?.sourceLogin });
      session.queue.push(message);
      meta.messageId = message.messageId;
      this.cleanupOldMessages(session);
      this.logQueuedMessage(session.id, message);
      if (SESSION_VERBOSE_DELIVERY_LOGS) {
        console.log(`[session] sendTo(${JSON.stringify(targetId)}) — session found, queued+emitting`);
      }
    } else {
      if (SESSION_VERBOSE_DELIVERY_LOGS) {
        console.log(`[session] sendTo(${JSON.stringify(targetId)}) — no session exists, emitting event for WS routing only`);
      }
    }
    // Always emit so WebSocket listeners can route even when
    // no HTTP session exists (e.g. "SL" target with GM on player port).
    this.emit('message', resolvedTarget, payload, meta);
  }

  sendToLogin(loginUsername: string, payload: string, options?: { sourceLogin?: string }): void {
    const requestedTarget = String(loginUsername || "").trim();
    const targetKey = this.identityKey(requestedTarget);
    let session: PlayerSession | undefined;
    if (targetKey) {
      const matches = Array.from(this.sessions.values()).filter((candidate) => (
        this.identityKey(candidate.username) === targetKey
        || (!candidate.username && this.identityKey(candidate.id) === targetKey)
      ));
      matches.sort((a, b) => {
        const aActivity = Math.max(a.lastHeartbeat || 0, a.lastPull || 0, a.lastResponseAt || 0);
        const bActivity = Math.max(b.lastHeartbeat || 0, b.lastPull || 0, b.lastResponseAt || 0);
        return bActivity - aActivity;
      });
      session = matches[0];
    }

    if (session) {
      const message = this.createMessage(payload, { sourceLogin: options?.sourceLogin });
      session.queue.push(message);
      this.cleanupOldMessages(session);
      this.logQueuedMessage(session.id, message);
      this.emit('message', requestedTarget, payload, {
        requestedTarget,
        resolvedTarget: requestedTarget,
        aliases: requestedTarget ? [requestedTarget] : [],
        queued: true,
        strictLoginTarget: true,
        sourceLogin: String(options?.sourceLogin || "").trim(),
        messageId: message.messageId,
      } as QueueDeliveryMeta);
      return;
    }
    this.emit('message', requestedTarget, payload, {
      requestedTarget,
      resolvedTarget: requestedTarget,
      aliases: requestedTarget ? [requestedTarget] : [],
      queued: Boolean(session),
      strictLoginTarget: true,
      sourceLogin: String(options?.sourceLogin || "").trim(),
    } as QueueDeliveryMeta);
  }

  sendToAll(payload: string, skip: string[] = []): void {
    const skipSet = new Set<string>();
    for (const name of skip) {
      for (const alias of this.getIdentityAliases(name)) {
        skipSet.add(this.identityKey(alias));
      }
    }
    for (const session of this.sessions.values()) {
      if (!session.id) continue;
      const aliases = this.getIdentityAliases(session.id);
      if (aliases.some((alias) => skipSet.has(this.identityKey(alias)))) continue;
      const message = this.createMessage(payload);
      session.queue.push(message);
      this.cleanupOldMessages(session);
      this.logQueuedMessage(session.id, message);
      this.emit('message', session.id, payload, {
        requestedTarget: session.id,
        resolvedTarget: session.id,
        aliases,
        queued: true,
        messageId: message.messageId,
      } as QueueDeliveryMeta);
    }
  }

  drain(id: string, browsertag?: string): string {
    const session = this.getOrCreate(this.resolveSessionId(id));
    session.lastPull = Date.now();

    // If no browsertag provided (legacy behavior), use memoIndex to track read position
    if (!browsertag) {
      if (session.memoIndex >= session.queue.length) {
        return 'OK';
      }
      const chunks = session.queue.slice(session.memoIndex).map((item) => item.payload);
      session.memoIndex = session.queue.length; // Move read position forward
      return chunks.join('\r\n');
    }

    // New behavior: only return messages not yet delivered to this browsertag
    const undelivered = session.queue.filter((msg) => !msg.deliveredTo.has(browsertag));
    if (undelivered.length === 0) {
      return 'OK';
    }

    // Mark these messages as delivered to this browsertag
    for (const msg of undelivered) {
      msg.deliveredTo.add(browsertag);
    }

    // Keep history available for a later replay by this browser.
    return undelivered.map((item) => item.payload).join('\r\n');
  }

  hasMessages(id: string, browsertag?: string): boolean {
    const session = this.sessions.get(this.resolveSessionId(id));
    if (!session || session.queue.length === 0) {
      return false;
    }

    // If no browsertag provided (legacy behavior), check if there are unread messages
    if (!browsertag) {
      return session.memoIndex < session.queue.length;
    }

    // Check if there are any undelivered messages for this browsertag
    return session.queue.some((msg) => !msg.deliveredTo.has(browsertag));
  }

  getUndeliveredMessages(id: string, browsertag: string): PlayerMessage[] {
    const tag = String(browsertag || "").trim();
    if (!tag) return [];
    const session = this.sessions.get(this.resolveSessionId(id));
    if (!session) return [];
    return session.queue.filter((msg) => !msg.deliveredTo.has(tag));
  }

  getUndeliveredMessagesForLogin(loginUsername: string, browsertag: string): PlayerMessage[] {
    const loginKey = this.identityKey(loginUsername);
    const tag = String(browsertag || "").trim();
    if (!loginKey || !tag) return [];

    const messages = new Map<string, PlayerMessage>();
    for (const session of this.sessions.values()) {
      const belongsToLogin = this.identityKey(session.username) === loginKey
        || (!session.username && this.identityKey(session.id) === loginKey);
      if (!belongsToLogin) continue;
      for (const message of session.queue) {
        if (!message.deliveredTo.has(tag)) messages.set(message.messageId, message);
      }
    }
    return Array.from(messages.values()).sort((left, right) => (
      left.createdAt - right.createdAt || left.messageId.localeCompare(right.messageId)
    ));
  }

  markMessageDelivered(id: string, payload: string, browsertag: string): number {
    const tag = String(browsertag || "").trim();
    if (!tag) return 0;
    const session = this.sessions.get(this.resolveSessionId(id));
    if (!session) return 0;
    let marked = 0;
    for (const message of session.queue) {
      if (message.payload !== payload || message.deliveredTo.has(tag)) continue;
      message.deliveredTo.add(tag);
      marked += 1;
    }
    return marked;
  }

  markMessageDeliveredById(id: string, messageId: string, browsertag: string): boolean {
    const tag = String(browsertag || "").trim();
    const normalizedMessageId = String(messageId || "").trim();
    if (!tag || !normalizedMessageId) return false;
    const session = this.sessions.get(this.resolveSessionId(id));
    if (!session) return false;
    let found = false;
    for (const message of session.queue) {
      if (message.messageId !== normalizedMessageId) continue;
      message.deliveredTo.add(tag);
      found = true;
    }
    return found;
  }

  markMessageDeliveredByIdForLogin(loginUsername: string, messageId: string, browsertag: string): boolean {
    const loginKey = this.identityKey(loginUsername);
    const normalizedMessageId = String(messageId || "").trim();
    const tag = String(browsertag || "").trim();
    if (!loginKey || !normalizedMessageId || !tag) return false;

    let found = false;
    for (const session of this.sessions.values()) {
      const belongsToLogin = this.identityKey(session.username) === loginKey
        || (!session.username && this.identityKey(session.id) === loginKey);
      if (!belongsToLogin) continue;
      for (const message of session.queue) {
        if (message.messageId !== normalizedMessageId) continue;
        message.deliveredTo.add(tag);
        found = true;
      }
    }
    return found;
  }

  enumerate(): PlayerSession[] {
    return Array.from(this.sessions.values());
  }

  has(id: string): boolean {
    return this.sessions.has(id) || this.hasIdentity(id);
  }

  listNames(): string[] {
    return Array.from(this.sessions.keys());
  }

  updateBroadcast(id: string, updater: (config: BroadcastConfig) => void): void {
    const session = this.sessions.get(this.resolveSessionId(id));
    if (!session) return;
    updater(session.broadcast);
  }

  getBroadcastConfig(id: string): BroadcastConfig | undefined {
    return this.sessions.get(this.resolveSessionId(id))?.broadcast;
  }

  incrementPending(id: string): void {
    const session = this.getOrCreate(id);
    session.pendingPolls += 1;
  }

  decrementPending(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    session.pendingPolls = Math.max(0, session.pendingPolls - 1);
  }

  getPendingCount(id: string): number {
    const session = this.sessions.get(id);
    return session?.pendingPolls ?? 0;
  }

  markResponse(id: string): void {
    const session = this.getOrCreate(id);
    session.lastResponseAt = Date.now();
  }

  getLastResponseAt(id: string): number {
    const session = this.sessions.get(id);
    if (!session) return Date.now();
    return session.lastResponseAt ?? session.lastPull;
  }

  markRoll(id: string): void {
    const session = this.getOrCreate(id);
    session.lastRollTime = Date.now();
  }

  /** Rewind only the reader that requested history, never other clients' ACKs. */
  resetDelivery(id: string, browsertag?: string): void {
    const session = this.sessions.get(this.resolveSessionId(id));
    if (!session) return;
    if (!browsertag) {
      session.memoIndex = 0;
      return;
    }
    for (const msg of session.queue) msg.deliveredTo.delete(browsertag);
  }

  /**
   * Get all active browsertags for a user.
   * Cleans up stale browsertags (not seen in 70 seconds).
   */
  getActiveBrowsertags(id: string, maxAge = 70000): BrowsertagInfo[] {
    const session = this.sessions.get(id);
    if (!session) return [];

    const now = Date.now();
    const active: BrowsertagInfo[] = [];

    // Clean up stale browsertags and collect active ones
    for (const [tag, info] of session.activeBrowsertags.entries()) {
      if (now - info.lastSeen > maxAge) {
        session.activeBrowsertags.delete(tag);
      } else {
        active.push(info);
      }
    }

    return active;
  }

  /**
   * Count active browsertags for a user (cleans up stale ones first).
   */
  countActiveBrowsertags(id: string): number {
    return this.getActiveBrowsertags(id).length;
  }

  /**
   * Set real-time meter display for a user (shown in who position).
   * Pass null to clear the meter display.
   */
  setMeterDisplay(id: string, display: string | null): void {
    const session = this.getOrCreate(id);
    session.meterDisplay = display;
  }

  /**
   * Get the current meter display for a user, or null if none.
   */
  getMeterDisplay(id: string): string | null {
    const session = this.sessions.get(id);
    return session?.meterDisplay ?? null;
  }
}
