export type StateConsistencyStatus =
  | "waiting"
  | "consistent"
  | "repair"
  | "ambiguous"
  | "ahead"
  | "authoritative";

export interface StateHashCheckpoint {
  sequence: number;
  hash: string;
}

export interface StateHashReportInput {
  groupKey: string;
  connectionId: string;
  identityKey: string;
  sequence: number;
  hash: string;
  checkpoints?: StateHashCheckpoint[];
  authoritative?: boolean;
  now?: number;
}

export interface StateConsistencyDecision {
  status: StateConsistencyStatus;
  groupKey: string;
  sequence: number;
  hash: string;
  peerCount: number;
  referenceConnectionId: string;
  referenceIdentityKey: string;
  referenceSequence: number;
  referenceHash: string;
  lastCommonSequence: number;
  authoritativeReference: boolean;
}

interface StoredStateHashReport {
  groupKey: string;
  connectionId: string;
  identityKey: string;
  sequence: number;
  hash: string;
  checkpoints: StateHashCheckpoint[];
  authoritative: boolean;
  reportedAt: number;
}

interface IdentityReportResolution {
  reports: StoredStateHashReport[];
  identityCount: number;
  ambiguousAuthoritative: boolean;
}

export interface StateConsistencyServiceOptions {
  reportTtlMs?: number;
  maxGroups?: number;
  maxReportsPerGroup?: number;
  maxCheckpoints?: number;
}

const HASH_PATTERN = /^[A-Za-z0-9._:-]{8,160}$/;

function finiteInteger(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.floor(parsed) : fallback;
}

function cleanKey(value: unknown, maxLength = 240): string {
  return String(value == null ? "" : value).trim().slice(0, maxLength);
}

function normalizeHash(value: unknown): string {
  const hash = cleanKey(value, 160);
  return HASH_PATTERN.test(hash) ? hash : "";
}

export class StateConsistencyService {
  private readonly reportTtlMs: number;
  private readonly maxGroups: number;
  private readonly maxReportsPerGroup: number;
  private readonly maxCheckpoints: number;
  private readonly groups = new Map<string, Map<string, StoredStateHashReport>>();
  private reportCount = 0;
  private consistentCount = 0;
  private repairCount = 0;
  private ambiguousCount = 0;
  private aheadCount = 0;
  private waitingCount = 0;
  private prunedCount = 0;

  constructor(options: StateConsistencyServiceOptions = {}) {
    this.reportTtlMs = Math.max(1000, finiteInteger(options.reportTtlMs, 90_000));
    this.maxGroups = Math.max(1, finiteInteger(options.maxGroups, 500));
    this.maxReportsPerGroup = Math.max(2, finiteInteger(options.maxReportsPerGroup, 64));
    this.maxCheckpoints = Math.max(2, finiteInteger(options.maxCheckpoints, 16));
  }

  report(input: StateHashReportInput): StateConsistencyDecision {
    const now = Math.max(0, finiteInteger(input.now, Date.now()));
    const groupKey = cleanKey(input.groupKey);
    const connectionId = cleanKey(input.connectionId, 160);
    const identityKey = cleanKey(input.identityKey, 160).toLocaleLowerCase("en-US");
    const hash = normalizeHash(input.hash);
    const sequence = Math.max(0, finiteInteger(input.sequence, 0));
    if (!groupKey || !connectionId || !identityKey || !hash) {
      throw new Error("INVALID_STATE_HASH_REPORT");
    }

    this.prune(now);
    let group = this.groups.get(groupKey);
    if (!group) {
      if (this.groups.size >= this.maxGroups) this.removeOldestGroup();
      group = new Map<string, StoredStateHashReport>();
      this.groups.set(groupKey, group);
    }

    const report: StoredStateHashReport = {
      groupKey,
      connectionId,
      identityKey,
      sequence,
      hash,
      checkpoints: this.normalizeCheckpoints(input.checkpoints, sequence, hash),
      authoritative: input.authoritative === true,
      reportedAt: now,
    };
    group.set(connectionId, report);
    this.trimGroup(group);
    this.reportCount += 1;

    const identityResolution = this.latestReportsByIdentity(group);
    const reference = this.selectReference(identityResolution);
    if (!reference) {
      const status: StateConsistencyStatus = identityResolution.identityCount <= 1 &&
        !identityResolution.ambiguousAuthoritative
        ? "waiting"
        : "ambiguous";
      this.recordStatus(status);
      return this.decision(status, report, null, identityResolution.identityCount, 0);
    }

    if (report.authoritative) {
      const status: StateConsistencyStatus = report.hash === reference.hash ? "authoritative" : "ambiguous";
      this.recordStatus(status);
      return this.decision(status, report, reference, identityResolution.identityCount, 0);
    }
    if (report.hash === reference.hash) {
      this.recordStatus("consistent");
      return this.decision("consistent", report, reference, identityResolution.identityCount, report.sequence);
    }
    if (report.sequence > reference.sequence && !reference.authoritative) {
      this.recordStatus("ahead");
      return this.decision("ahead", report, reference, identityResolution.identityCount, 0);
    }

    const lastCommonSequence = this.findLastCommonSequence(report, reference);
    this.recordStatus("repair");
    return this.decision("repair", report, reference, identityResolution.identityCount, lastCommonSequence);
  }

  removeConnection(connectionId: unknown): number {
    const key = cleanKey(connectionId, 160);
    if (!key) return 0;
    let removed = 0;
    for (const [groupKey, group] of this.groups) {
      if (group.delete(key)) removed += 1;
      if (group.size === 0) this.groups.delete(groupKey);
    }
    return removed;
  }

  getState(now = Date.now()) {
    this.prune(now);
    let activeReports = 0;
    for (const group of this.groups.values()) activeReports += group.size;
    return {
      groups: this.groups.size,
      activeReports,
      reports: this.reportCount,
      consistent: this.consistentCount,
      repairs: this.repairCount,
      ambiguous: this.ambiguousCount,
      ahead: this.aheadCount,
      waiting: this.waitingCount,
      pruned: this.prunedCount,
      reportTtlMs: this.reportTtlMs,
      maxCheckpoints: this.maxCheckpoints,
    };
  }

  private normalizeCheckpoints(
    checkpoints: StateHashCheckpoint[] | undefined,
    sequence: number,
    hash: string,
  ): StateHashCheckpoint[] {
    const bySequence = new Map<number, StateHashCheckpoint>();
    const values = Array.isArray(checkpoints) ? checkpoints.slice(-this.maxCheckpoints) : [];
    for (const checkpoint of values) {
      const checkpointSequence = finiteInteger(checkpoint && checkpoint.sequence, -1);
      const checkpointHash = normalizeHash(checkpoint && checkpoint.hash);
      if (checkpointSequence < 0 || checkpointSequence > sequence || !checkpointHash) continue;
      bySequence.set(checkpointSequence, { sequence: checkpointSequence, hash: checkpointHash });
    }
    bySequence.set(sequence, { sequence, hash });
    return Array.from(bySequence.values())
      .sort((left, right) => left.sequence - right.sequence)
      .slice(-this.maxCheckpoints);
  }

  private latestReportsByIdentity(group: Map<string, StoredStateHashReport>): IdentityReportResolution {
    const byIdentity = new Map<string, StoredStateHashReport[]>();
    for (const report of group.values()) {
      const bucket = byIdentity.get(report.identityKey) || [];
      bucket.push(report);
      byIdentity.set(report.identityKey, bucket);
    }
    const reports: StoredStateHashReport[] = [];
    let ambiguousAuthoritative = false;
    for (const identityReports of byIdentity.values()) {
      const highestSequence = identityReports.reduce(
        (highest, report) => Math.max(highest, report.sequence),
        0,
      );
      const current = identityReports.filter((report) => report.sequence === highestSequence);
      if (new Set(current.map((report) => report.hash)).size > 1) {
        if (current.some((report) => report.authoritative)) ambiguousAuthoritative = true;
        continue;
      }
      current.sort((left, right) => {
        if (left.authoritative !== right.authoritative) return left.authoritative ? -1 : 1;
        return right.reportedAt - left.reportedAt;
      });
      if (current[0]) reports.push(current[0]);
    }
    return {
      reports,
      identityCount: byIdentity.size,
      ambiguousAuthoritative,
    };
  }

  private selectReference(resolution: IdentityReportResolution): StoredStateHashReport | null {
    if (resolution.ambiguousAuthoritative) return null;
    const reports = resolution.reports;
    const authoritative = reports.filter((report) => report.authoritative);
    if (authoritative.length > 0) return this.strictMajorityReference(authoritative, true);
    if (resolution.identityCount < 2) return null;
    return this.strictMajorityReference(reports, false, resolution.identityCount);
  }

  private strictMajorityReference(
    reports: StoredStateHashReport[],
    allowSingle: boolean,
    populationSize = reports.length,
  ): StoredStateHashReport | null {
    if (reports.length === 1) return allowSingle ? reports[0] : null;
    const byHash = new Map<string, StoredStateHashReport[]>();
    for (const report of reports) {
      const bucket = byHash.get(report.hash) || [];
      bucket.push(report);
      byHash.set(report.hash, bucket);
    }
    let winner: StoredStateHashReport[] | null = null;
    for (const bucket of byHash.values()) {
      if (!winner || bucket.length > winner.length) winner = bucket;
    }
    if (!winner || winner.length <= populationSize / 2) return null;
    return winner.slice().sort((left, right) => {
      if (right.sequence !== left.sequence) return right.sequence - left.sequence;
      return right.reportedAt - left.reportedAt;
    })[0];
  }

  private findLastCommonSequence(
    report: StoredStateHashReport,
    reference: StoredStateHashReport,
  ): number {
    const referenceBySequence = new Map<number, string>();
    for (const checkpoint of reference.checkpoints) {
      referenceBySequence.set(checkpoint.sequence, checkpoint.hash);
    }
    let latest = 0;
    for (const checkpoint of report.checkpoints) {
      if (
        checkpoint.sequence <= reference.sequence &&
        checkpoint.hash === referenceBySequence.get(checkpoint.sequence)
      ) {
        latest = Math.max(latest, checkpoint.sequence);
      }
    }
    return latest;
  }

  private decision(
    status: StateConsistencyStatus,
    report: StoredStateHashReport,
    reference: StoredStateHashReport | null,
    peerCount: number,
    lastCommonSequence: number,
  ): StateConsistencyDecision {
    return {
      status,
      groupKey: report.groupKey,
      sequence: report.sequence,
      hash: report.hash,
      peerCount,
      referenceConnectionId: reference ? reference.connectionId : "",
      referenceIdentityKey: reference ? reference.identityKey : "",
      referenceSequence: reference ? reference.sequence : 0,
      referenceHash: reference ? reference.hash : "",
      lastCommonSequence: Math.max(0, lastCommonSequence),
      authoritativeReference: !!(reference && reference.authoritative),
    };
  }

  private recordStatus(status: StateConsistencyStatus): void {
    if (status === "repair") this.repairCount += 1;
    else if (status === "ambiguous") this.ambiguousCount += 1;
    else if (status === "ahead") this.aheadCount += 1;
    else if (status === "waiting") this.waitingCount += 1;
    else this.consistentCount += 1;
  }

  private trimGroup(group: Map<string, StoredStateHashReport>): void {
    if (group.size <= this.maxReportsPerGroup) return;
    const oldest = Array.from(group.values())
      .sort((left, right) => left.reportedAt - right.reportedAt)
      .slice(0, group.size - this.maxReportsPerGroup);
    for (const report of oldest) {
      if (group.delete(report.connectionId)) this.prunedCount += 1;
    }
  }

  private removeOldestGroup(): void {
    let oldestKey = "";
    let oldestAt = Number.POSITIVE_INFINITY;
    for (const [groupKey, group] of this.groups) {
      let newestInGroup = 0;
      for (const report of group.values()) newestInGroup = Math.max(newestInGroup, report.reportedAt);
      if (newestInGroup < oldestAt) {
        oldestAt = newestInGroup;
        oldestKey = groupKey;
      }
    }
    if (!oldestKey) return;
    const removed = this.groups.get(oldestKey);
    this.prunedCount += removed ? removed.size : 0;
    this.groups.delete(oldestKey);
  }

  private prune(now: number): void {
    const oldestAllowed = now - this.reportTtlMs;
    for (const [groupKey, group] of this.groups) {
      for (const [connectionId, report] of group) {
        if (report.reportedAt >= oldestAllowed) continue;
        group.delete(connectionId);
        this.prunedCount += 1;
      }
      if (group.size === 0) this.groups.delete(groupKey);
    }
  }
}
