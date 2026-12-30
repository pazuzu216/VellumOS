import crypto from "crypto";
import fs from "fs";
import path from "path";
import { writeFileAtomically } from "./atomicFileWrite";

export type RefreshTokenFailureReason =
  | "invalid"
  | "expired"
  | "revoked"
  | "concurrent"
  | "reused";

export interface RefreshTokenRecord {
  tokenId: string;
  familyId: string;
  username: string;
  deviceId: string;
  deviceLabel: string;
  secretHash: string;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
  revokedAt: number;
  replacedBy: string;
  userAgent: string;
  ipHint: string;
}

type RefreshTokenFile = {
  records: RefreshTokenRecord[];
};

export type IssueRefreshTokenInput = {
  username: string;
  deviceId?: string;
  familyId?: string;
  deviceLabel?: string;
  userAgent?: string;
  ipHint?: string;
  expiresInMs?: number;
};

export type IssuedRefreshToken = {
  token: string;
  record: RefreshTokenRecord;
};

export type RotateRefreshTokenInput = {
  token: string;
  deviceLabel?: string;
  userAgent?: string;
  ipHint?: string;
  expiresInMs?: number;
};

export type RotateRefreshTokenResult =
  | {
      ok: true;
      token: string;
      record: RefreshTokenRecord;
      previous: RefreshTokenRecord;
    }
  | {
      ok: false;
      reason: RefreshTokenFailureReason;
    };

export type ResolveRefreshTokenResult =
  | {
      ok: true;
      record: RefreshTokenRecord;
    }
  | {
      ok: false;
      reason: RefreshTokenFailureReason | "missing";
    };

const DEFAULT_REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CONCURRENT_ROTATION_GRACE_MS = 30 * 1000;

function asNonEmptyString(value: unknown, fallback = ""): string {
  const normalized = String(value || "").trim();
  return normalized || fallback;
}

export class RefreshTokenStore {
  private readonly dir: string;
  private readonly records: RefreshTokenRecord[] = [];
  private readonly recordsById = new Map<string, RefreshTokenRecord>();
  private mutationTail: Promise<void> = Promise.resolve();
  private startupCompaction: Promise<void> = Promise.resolve();
  private lastPersistDurationMs = 0;
  private lastPersistAt = 0;
  private lastPersistError = "";

  constructor(
    private readonly filePath: string,
    private readonly defaultExpiresInMs = DEFAULT_REFRESH_TOKEN_TTL_MS,
  ) {
    this.dir = path.dirname(filePath);
    this.ensureDirectory();
    const pruned = this.load();
    if (pruned > 0) {
      this.startupCompaction = this.persistSnapshot().catch(() => undefined);
    }
  }

  issueToken(input: IssueRefreshTokenInput): Promise<IssuedRefreshToken> {
    return this.enqueueMutation(async () => {
      const { record, rawSecret } = this.createRecord(input);
      this.addRecord(record);
      try {
        await this.persistSnapshot();
      } catch (error) {
        this.removeRecord(record.tokenId);
        throw error;
      }
      return {
        token: this.formatRawToken(record.tokenId, rawSecret),
        record: { ...record },
      };
    });
  }

  rotateToken(input: RotateRefreshTokenInput): Promise<RotateRefreshTokenResult> {
    return this.enqueueMutation(async () => this.rotateTokenLocked(input));
  }

  private async rotateTokenLocked(input: RotateRefreshTokenInput): Promise<RotateRefreshTokenResult> {
    const parsed = this.parseRawToken(input.token);
    if (!parsed) {
      return { ok: false, reason: "invalid" };
    }

    const record = this.recordsById.get(parsed.tokenId);
    if (!record) {
      return { ok: false, reason: "invalid" };
    }

    if (!this.verifySecretHash(record.secretHash, parsed.secret)) {
      return { ok: false, reason: "invalid" };
    }

    const now = Date.now();

    if (record.replacedBy) {
      if (record.lastUsedAt > 0 && now - record.lastUsedAt <= CONCURRENT_ROTATION_GRACE_MS) {
        return { ok: false, reason: "concurrent" };
      }
      const changed = this.records
        .filter((candidate) => candidate.familyId === record.familyId)
        .map((candidate) => ({ candidate, revokedAt: candidate.revokedAt }));
      this.revokeFamilyLocked(record.familyId, now);
      try {
        await this.persistSnapshot();
      } catch (error) {
        changed.forEach(({ candidate, revokedAt }) => { candidate.revokedAt = revokedAt; });
        throw error;
      }
      return { ok: false, reason: "reused" };
    }

    if (record.revokedAt > 0) {
      return { ok: false, reason: "revoked" };
    }

    if (record.expiresAt <= now) {
      record.revokedAt = now;
      await this.persistSnapshot();
      return { ok: false, reason: "expired" };
    }

    const previousLastUsedAt = record.lastUsedAt;
    const previousReplacement = record.replacedBy;
    record.lastUsedAt = now;

    const { record: next, rawSecret } = this.createRecord({
      username: record.username,
      familyId: record.familyId,
      deviceId: record.deviceId,
      deviceLabel: input.deviceLabel || record.deviceLabel,
      userAgent: input.userAgent || record.userAgent,
      ipHint: input.ipHint || record.ipHint,
      expiresInMs: input.expiresInMs,
    });

    record.replacedBy = next.tokenId;
    this.addRecord(next);
    try {
      await this.persistSnapshot();
    } catch (error) {
      record.lastUsedAt = previousLastUsedAt;
      record.replacedBy = previousReplacement;
      this.removeRecord(next.tokenId);
      throw error;
    }

    return {
      ok: true,
      token: this.formatRawToken(next.tokenId, rawSecret),
      record: { ...next },
      previous: { ...record },
    };
  }

  revokeToken(rawToken: string): Promise<boolean> {
    return this.enqueueMutation(async () => {
      const parsed = this.parseRawToken(rawToken);
      if (!parsed) return false;
      const record = this.recordsById.get(parsed.tokenId);
      if (!record) return false;
      if (!this.verifySecretHash(record.secretHash, parsed.secret)) return false;
      if (record.revokedAt > 0) return true;
      const previousRevokedAt = record.revokedAt;
      record.revokedAt = Date.now();
      try {
        await this.persistSnapshot();
      } catch (error) {
        record.revokedAt = previousRevokedAt;
        throw error;
      }
      return true;
    });
  }

  revokeFamily(familyId: string, revokedAt = Date.now()): Promise<number> {
    return this.enqueueMutation(async () => {
      const previous = this.records
        .filter((record) => record.familyId === familyId)
        .map((record) => ({ record, revokedAt: record.revokedAt }));
      const changed = this.revokeFamilyLocked(familyId, revokedAt);
      if (changed > 0) {
        try {
          await this.persistSnapshot();
        } catch (error) {
          previous.forEach(({ record, revokedAt: prior }) => { record.revokedAt = prior; });
          throw error;
        }
      }
      return changed;
    });
  }

  private revokeFamilyLocked(familyId: string, revokedAt: number): number {
    let changed = 0;
    this.records.forEach((record) => {
      if (record.familyId !== familyId) return;
      if (record.revokedAt > 0) return;
      record.revokedAt = revokedAt;
      changed += 1;
    });
    return changed;
  }

  resolveToken(rawToken: string): ResolveRefreshTokenResult {
    const parsed = this.parseRawToken(rawToken);
    if (!parsed) {
      return { ok: false, reason: "missing" };
    }

    const record = this.recordsById.get(parsed.tokenId);
    if (!record) {
      return { ok: false, reason: "invalid" };
    }

    if (!this.verifySecretHash(record.secretHash, parsed.secret)) {
      return { ok: false, reason: "invalid" };
    }

    const now = Date.now();
    if (record.revokedAt > 0) {
      return { ok: false, reason: "revoked" };
    }
    if (record.expiresAt <= now) {
      return { ok: false, reason: "expired" };
    }

    return {
      ok: true,
      record: { ...record },
    };
  }

  getRecordCount(): number {
    return this.records.length;
  }

  getDiagnostics() {
    return {
      recordCount: this.records.length,
      lastPersistAt: this.lastPersistAt,
      lastPersistDurationMs: this.lastPersistDurationMs,
      lastPersistError: this.lastPersistError,
    };
  }

  private createRecord(input: IssueRefreshTokenInput): { record: RefreshTokenRecord; rawSecret: string } {
    const now = Date.now();
    const ttl = this.normalizeTtl(input.expiresInMs);
    const tokenId = this.randomTokenPart(18);
    const rawSecret = this.randomTokenPart(32);
    return {
      rawSecret,
      record: {
        tokenId,
        familyId: asNonEmptyString(input.familyId, this.randomTokenPart(18)),
        username: asNonEmptyString(input.username),
        deviceId: asNonEmptyString(input.deviceId, this.randomTokenPart(18)),
        deviceLabel: asNonEmptyString(input.deviceLabel, "This device"),
        secretHash: this.hashSecret(rawSecret),
        createdAt: now,
        lastUsedAt: now,
        expiresAt: now + ttl,
        revokedAt: 0,
        replacedBy: "",
        userAgent: asNonEmptyString(input.userAgent),
        ipHint: asNonEmptyString(input.ipHint),
      },
    };
  }

  private ensureDirectory(): void {
    fs.mkdirSync(this.dir, { recursive: true });
  }

  private load(): number {
    try {
      if (!fs.existsSync(this.filePath)) {
        return 0;
      }
      const raw = fs.readFileSync(this.filePath, "utf8");
      if (!raw.trim()) {
        return 0;
      }
      const parsed = JSON.parse(raw) as RefreshTokenFile;
      this.records.length = 0;
      this.recordsById.clear();
      if (parsed && Array.isArray(parsed.records)) {
        parsed.records.forEach((record) => {
          if (!record || typeof record.tokenId !== "string" || typeof record.secretHash !== "string") {
            return;
          }
          this.addRecord({
            tokenId: asNonEmptyString(record.tokenId),
            familyId: asNonEmptyString(record.familyId),
            username: asNonEmptyString(record.username),
            deviceId: asNonEmptyString(record.deviceId),
            deviceLabel: asNonEmptyString(record.deviceLabel, "This device"),
            secretHash: asNonEmptyString(record.secretHash),
            createdAt: Number(record.createdAt || 0) || 0,
            lastUsedAt: Number(record.lastUsedAt || 0) || 0,
            expiresAt: Number(record.expiresAt || 0) || 0,
            revokedAt: Number(record.revokedAt || 0) || 0,
            replacedBy: asNonEmptyString(record.replacedBy),
            userAgent: asNonEmptyString(record.userAgent),
            ipHint: asNonEmptyString(record.ipHint),
          });
        });
      }
      return this.pruneExpiredRecords();
    } catch (error) {
      console.warn("[refreshTokens] failed to load:", (error as Error).message);
      this.records.length = 0;
      this.recordsById.clear();
      return 0;
    }
  }

  private async persistSnapshot(): Promise<void> {
    const startedAt = Date.now();
    try {
      this.pruneExpiredRecords();
      const payload: RefreshTokenFile = { records: this.records };
      const buffer = Buffer.from(JSON.stringify(payload), "utf8");
      await writeFileAtomically({
        targetPath: this.filePath,
        transactionRoot: this.dir,
        buffer,
        expectedSize: buffer.length,
        priority: "critical",
        integrity: "sha256",
        recordDiagnostics: false,
      });
      this.lastPersistAt = Date.now();
      this.lastPersistError = "";
    } catch (error) {
      this.lastPersistError = (error as Error).message;
      console.warn("[refreshTokens] failed to save:", (error as Error).message);
      throw error;
    } finally {
      this.lastPersistDurationMs = Math.max(0, Date.now() - startedAt);
    }
  }

  private pruneExpiredRecords(): number {
    const now = Date.now();
    let removed = 0;
    for (let i = this.records.length - 1; i >= 0; i -= 1) {
      const record = this.records[i];
      if (record.expiresAt > 0 && record.expiresAt <= now) {
        this.records.splice(i, 1);
        this.recordsById.delete(record.tokenId);
        removed += 1;
      }
    }
    return removed;
  }

  private addRecord(record: RefreshTokenRecord): void {
    this.records.push(record);
    this.recordsById.set(record.tokenId, record);
  }

  private removeRecord(tokenId: string): void {
    const record = this.recordsById.get(tokenId);
    if (!record) return;
    const index = this.records.indexOf(record);
    if (index >= 0) this.records.splice(index, 1);
    this.recordsById.delete(tokenId);
  }

  private enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.mutationTail.catch(() => undefined).then(async () => {
      await this.startupCompaction;
      return operation();
    });
    this.mutationTail = run.then(() => undefined, () => undefined);
    return run;
  }

  private normalizeTtl(value: unknown): number {
    const numeric = Number(value || 0);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      return this.defaultExpiresInMs;
    }
    return Math.max(60 * 1000, Math.round(numeric));
  }

  private randomTokenPart(bytes: number): string {
    return crypto.randomBytes(bytes).toString("base64url");
  }

  private hashSecret(secret: string): string {
    return crypto.createHash("sha256").update(secret, "utf8").digest("base64url");
  }

  private verifySecretHash(expectedHash: string, secret: string): boolean {
    const actualHash = this.hashSecret(secret);
    const expected = Buffer.from(expectedHash, "utf8");
    const actual = Buffer.from(actualHash, "utf8");
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(expected, actual);
  }

  private parseRawToken(rawToken: string): { tokenId: string; secret: string } | null {
    const normalized = String(rawToken || "").trim();
    if (!normalized) return null;
    const dotIndex = normalized.indexOf(".");
    if (dotIndex <= 0 || dotIndex === normalized.length - 1) {
      return null;
    }
    return {
      tokenId: normalized.slice(0, dotIndex),
      secret: normalized.slice(dotIndex + 1),
    };
  }

  private formatRawToken(tokenId: string, rawSecret: string): string {
    return `${tokenId}.${rawSecret}`;
  }
}
