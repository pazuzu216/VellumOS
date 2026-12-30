import crypto from "crypto";
import fs from "fs";
import path from "path";

export const JOURNEY_STAGES = [
  "auth-accepted",
  "session-saved",
  "shell-ready",
  "websocket-ready",
  "game-prepare",
  "room-ready",
  "game-committed",
  "file-copy-dispatch",
  "file-copy-queued",
  "file-copy-started",
  "file-copy-read-start",
  "file-copy-mirror-fallback",
  "file-copy-upload-start",
  "file-copy-request-opened",
  "file-copy-request-sent",
  "file-copy-request-received",
  "file-copy-response",
  "file-copy-retrying",
  "file-copy-server-copy-start",
  "file-copy-storage-completed",
  "file-copy-completed",
  "file-copy-cancelled",
  "file-copy-done",
  "file-copy-failed",
  "browser-storage-cleanup-completed",
  "failed",
] as const;

export type JourneyStage = typeof JOURNEY_STAGES[number];

export type JourneyAuditEvent = {
  schema: "tsim-journey-event-v1";
  at: number;
  journeyId: string;
  stage: JourneyStage;
  source: "server" | "client" | "watchdog";
  username: string;
  operationId: string;
  sessionEpoch: number;
  outcome: "progress" | "ok" | "failed" | "timeout";
  elapsedMs: number;
  code: string;
  detail: string;
  ip: string;
};

export type JourneyAuditInput = Partial<Omit<JourneyAuditEvent, "schema" | "at">> & {
  journeyId: string;
  stage: JourneyStage;
};

export type JourneyAuditFilter = {
  username?: string;
  journeyId?: string;
  operationId?: string;
  outcome?: string;
  since?: number;
  until?: number;
  limit?: number;
};

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MEMORY_EVENT_LIMIT = 2500;
const JOURNEY_ID_PATTERN = /^[a-zA-Z0-9_-]{8,120}$/;

function cleanText(value: unknown, maxLength: number): string {
  return String(value || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, maxLength);
}

function normalizeUsername(value: unknown): string {
  return cleanText(value, 100).toLowerCase();
}

export function maskJourneyIp(value: unknown): string {
  const ip = cleanText(value, 120).replace(/^::ffff:/, "");
  if (!ip) return "";
  if (ip === "::1" || ip === "127.0.0.1") return "loopback";
  if (ip.includes(":")) {
    const parts = ip.split(":").filter(Boolean);
    return parts.slice(0, 3).join(":") + "::/48";
  }
  const parts = ip.split(".");
  if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  return "masked";
}

export class JourneyAuditService {
  private readonly directory: string;
  private readonly memoryEvents: JourneyAuditEvent[] = [];
  private writeTail: Promise<void> = Promise.resolve();
  private activeBytes = 0;
  private lastWriteAt = 0;
  private lastWriteDurationMs = 0;
  private lastWriteError = "";
  private pendingWrites = 0;

  constructor(private readonly filePath: string) {
    this.directory = path.dirname(filePath);
    fs.mkdirSync(this.directory, { recursive: true });
    try {
      this.activeBytes = fs.statSync(this.filePath).size;
    } catch (_error) {
      this.activeBytes = 0;
    }
    this.loadRecentEvents();
    this.writeTail = this.cleanupFiles().catch(() => undefined);
  }

  createJourneyId(): string {
    return `j_${Date.now().toString(36)}_${crypto.randomBytes(12).toString("base64url")}`;
  }

  isValidJourneyId(value: unknown): boolean {
    return JOURNEY_ID_PATTERN.test(String(value || ""));
  }

  record(input: JourneyAuditInput): Promise<JourneyAuditEvent> {
    if (!this.isValidJourneyId(input.journeyId)) {
      return Promise.reject(new Error("Invalid journeyId"));
    }
    if (!JOURNEY_STAGES.includes(input.stage)) {
      return Promise.reject(new Error("Invalid journey stage"));
    }
    const event: JourneyAuditEvent = {
      schema: "tsim-journey-event-v1",
      at: Date.now(),
      journeyId: cleanText(input.journeyId, 120),
      stage: input.stage,
      source: input.source === "client" || input.source === "watchdog" ? input.source : "server",
      username: normalizeUsername(input.username),
      operationId: cleanText(input.operationId, 120),
      sessionEpoch: Math.max(0, Math.floor(Number(input.sessionEpoch) || 0)),
      outcome: input.outcome === "failed" || input.outcome === "timeout" || input.outcome === "ok"
        ? input.outcome
        : "progress",
      elapsedMs: Math.max(0, Math.min(24 * 60 * 60 * 1000, Math.floor(Number(input.elapsedMs) || 0))),
      code: cleanText(input.code, 100),
      detail: cleanText(input.detail, 300),
      ip: maskJourneyIp(input.ip),
    };
    this.memoryEvents.push(event);
    if (this.memoryEvents.length > MEMORY_EVENT_LIMIT) {
      this.memoryEvents.splice(0, this.memoryEvents.length - MEMORY_EVENT_LIMIT);
    }
    const line = Buffer.from(`${JSON.stringify(event)}\n`, "utf8");
    this.pendingWrites += 1;
    const write = this.writeTail.catch(() => undefined).then(() => this.appendLine(line))
      .finally(() => { this.pendingWrites = Math.max(0, this.pendingWrites - 1); });
    this.writeTail = write.then(() => undefined, () => undefined);
    return write.then(() => ({ ...event }));
  }

  async query(filter: JourneyAuditFilter = {}): Promise<JourneyAuditEvent[]> {
    await this.writeTail.catch(() => undefined);
    return this.getRecentEvents(filter);
  }

  getRecentEvents(filter: JourneyAuditFilter = {}): JourneyAuditEvent[] {
    const limit = Math.max(1, Math.min(5000, Math.floor(Number(filter.limit) || 500)));
    const username = normalizeUsername(filter.username);
    const journeyId = cleanText(filter.journeyId, 120);
    const operationId = cleanText(filter.operationId, 120);
    const outcome = cleanText(filter.outcome, 30);
    const since = Math.max(0, Number(filter.since) || 0);
    const until = Math.max(0, Number(filter.until) || 0);
    return this.memoryEvents.filter((event) => {
      if (username && event.username !== username) return false;
      if (journeyId && event.journeyId !== journeyId) return false;
      if (operationId && event.operationId !== operationId) return false;
      if (outcome && event.outcome !== outcome) return false;
      if (since && event.at < since) return false;
      if (until && event.at > until) return false;
      return true;
    }).slice(-limit).map((event) => ({ ...event }));
  }

  getHealthSnapshot(now = Date.now()) {
    const recentTimeouts = this.memoryEvents.filter((event) =>
      now - event.at <= 120_000
      && event.stage === "failed"
      && event.outcome === "timeout");
    const affectedUsers = [...new Set(recentTimeouts.map((event) => event.username).filter(Boolean))];
    return {
      lastWriteAt: this.lastWriteAt,
      lastWriteDurationMs: this.lastWriteDurationMs,
      lastWriteError: this.lastWriteError,
      pendingWrites: this.pendingWrites,
      recentTimeoutCount: recentTimeouts.length,
      affectedUsers,
      restartable: affectedUsers.length >= 2,
    };
  }

  async flush(): Promise<void> {
    await this.writeTail;
  }

  private async appendLine(line: Buffer): Promise<void> {
    const startedAt = Date.now();
    try {
      if (this.activeBytes + line.length > MAX_FILE_BYTES) await this.rotateActiveFile();
      await fs.promises.appendFile(this.filePath, line);
      this.activeBytes += line.length;
      this.lastWriteAt = Date.now();
      this.lastWriteError = "";
    } catch (error) {
      this.lastWriteError = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      this.lastWriteDurationMs = Math.max(0, Date.now() - startedAt);
    }
  }

  private async rotateActiveFile(): Promise<void> {
    try {
      await fs.promises.rename(
        this.filePath,
        path.join(this.directory, `${path.basename(this.filePath, ".jsonl")}-${Date.now()}.jsonl`),
      );
    } catch (error: any) {
      if (error?.code !== "ENOENT") throw error;
    }
    this.activeBytes = 0;
    await this.cleanupFiles();
  }

  private async cleanupFiles(): Promise<void> {
    const basename = path.basename(this.filePath, ".jsonl");
    const now = Date.now();
    const entries = await fs.promises.readdir(this.directory, { withFileTypes: true });
    const files = await Promise.all(entries
      .filter((entry) => entry.isFile() && entry.name.startsWith(basename) && entry.name.endsWith(".jsonl"))
      .map(async (entry) => {
        const file = path.join(this.directory, entry.name);
        const stat = await fs.promises.stat(file);
        return { file, size: stat.size, mtimeMs: stat.mtimeMs };
      }));
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    let retainedBytes = 0;
    for (const file of files) {
      retainedBytes += file.size;
      if (now - file.mtimeMs > RETENTION_MS || retainedBytes > MAX_TOTAL_BYTES) {
        await fs.promises.unlink(file.file).catch(() => undefined);
      }
    }
  }

  private loadRecentEvents(): void {
    try {
      const basename = path.basename(this.filePath, ".jsonl");
      const files = fs.readdirSync(this.directory, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.startsWith(basename) && entry.name.endsWith(".jsonl"))
        .map((entry) => {
          const file = path.join(this.directory, entry.name);
          return { file, mtimeMs: fs.statSync(file).mtimeMs };
        })
        .sort((left, right) => left.mtimeMs - right.mtimeMs);
      for (const file of files) {
        const lines = fs.readFileSync(file.file, "utf8").split(/\r?\n/).filter(Boolean);
        for (const line of lines) {
          try {
            const event = JSON.parse(line) as JourneyAuditEvent;
            if (
              event?.schema === "tsim-journey-event-v1"
              && JOURNEY_STAGES.includes(event.stage)
              && Date.now() - Number(event.at || 0) <= RETENTION_MS
            ) {
              this.memoryEvents.push(event);
            }
          } catch (_error) {}
        }
        if (this.memoryEvents.length > MEMORY_EVENT_LIMIT) {
          this.memoryEvents.splice(0, this.memoryEvents.length - MEMORY_EVENT_LIMIT);
        }
      }
    } catch (_error) {}
  }
}
