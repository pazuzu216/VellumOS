import fs from "fs";
import path from "path";

export type MapSnapshotKind = "draft" | "live";

export interface MapSnapshotLookupResult {
  snapshotName: string;
  snapshot: any;
}

interface SnapshotCacheEntry extends MapSnapshotLookupResult {
  lastAccessAt: number;
}

const DEFAULT_MAX_CACHE_ENTRIES = 12;

function snapshotPattern(kind: MapSnapshotKind): RegExp {
  return kind === "draft"
    ? /^draft-r(\d+)-t(\d+)\.json$/i
    : /^live-r(\d+)-t(\d+)\.json$/i;
}

function snapshotOrder(kind: MapSnapshotKind, left: string, right: string): number {
  const pattern = snapshotPattern(kind);
  const leftMatch = String(left || "").match(pattern);
  const rightMatch = String(right || "").match(pattern);
  if (!leftMatch && !rightMatch) return 0;
  if (!leftMatch) return 1;
  if (!rightMatch) return -1;
  const revisionDifference = Number(rightMatch[1]) - Number(leftMatch[1]);
  if (revisionDifference) return revisionDifference;
  return Number(rightMatch[2]) - Number(leftMatch[2]);
}

function cacheKey(snapshotsDirectory: string, kind: MapSnapshotKind): string {
  return `${kind}:${path.resolve(snapshotsDirectory).toLowerCase()}`;
}

export class MapSnapshotLookupService {
  private readonly cache = new Map<string, SnapshotCacheEntry>();
  private readonly candidates = new Map<string, string[]>();
  private readonly inFlight = new Map<string, Promise<MapSnapshotLookupResult | null>>();
  private readonly scanned = new Set<string>();
  private readonly generations = new Map<string, number>();
  private readonly maxCacheEntries: number;

  constructor(maxCacheEntries = DEFAULT_MAX_CACHE_ENTRIES) {
    this.maxCacheEntries = Math.max(1, Math.min(64, Math.floor(maxCacheEntries) || DEFAULT_MAX_CACHE_ENTRIES));
  }

  noteStored(targetPath: string): { snapshotsDirectory: string; kind: MapSnapshotKind } | null {
    const absolutePath = path.resolve(String(targetPath || ""));
    const snapshotName = path.basename(absolutePath);
    const snapshotsDirectory = path.dirname(absolutePath);
    const kind: MapSnapshotKind | null = snapshotPattern("draft").test(snapshotName)
      ? "draft"
      : snapshotPattern("live").test(snapshotName)
        ? "live"
        : null;
    if (!kind || path.basename(snapshotsDirectory).toLowerCase() !== "snapshots") return null;

    const key = cacheKey(snapshotsDirectory, kind);
    this.generations.set(key, (this.generations.get(key) || 0) + 1);
    const names = [snapshotName, ...(this.candidates.get(key) || []).filter((name) => name !== snapshotName)]
      .sort((left, right) => snapshotOrder(kind, left, right))
      .slice(0, 8);
    this.candidates.set(key, names);

    const cached = this.cache.get(key);
    if (cached && snapshotOrder(kind, snapshotName, cached.snapshotName) < 0) {
      this.cache.delete(key);
    }
    return { snapshotsDirectory, kind };
  }

  async noteStoredAndPrime(targetPath: string): Promise<void> {
    const target = this.noteStored(targetPath);
    // Complete the one cold scan before acknowledging an upload. Delayed older
    // notifications still cannot hide a newer file already present on disk.
    if (target) await this.readLatest(target.snapshotsDirectory, target.kind);
  }

  async readLatest(
    snapshotsDirectory: string,
    kind: MapSnapshotKind,
  ): Promise<MapSnapshotLookupResult | null> {
    const key = cacheKey(snapshotsDirectory, kind);
    const cached = this.cache.get(key);
    if (cached) {
      cached.lastAccessAt = Date.now();
      return { snapshotName: cached.snapshotName, snapshot: cached.snapshot };
    }

    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const lookup = this.readLatestUncached(snapshotsDirectory, kind, key)
      .finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, lookup);
    return lookup;
  }

  private async readLatestUncached(
    snapshotsDirectory: string,
    kind: MapSnapshotKind,
    key: string,
  ): Promise<MapSnapshotLookupResult | null> {
    let names = this.candidates.get(key) || [];
    let rescanned = false;
    if (!this.scanned.has(key) || !names.length) {
      names = await this.scanCandidates(snapshotsDirectory, kind, key);
      rescanned = true;
    }
    for (;;) {
      const generation = this.generations.get(key) || 0;
      const result = await this.readFirstValid(snapshotsDirectory, kind, names);
      // An upload completed while this read was pending. Its committed file must
      // be considered before either the response or the cache is published.
      if (generation !== (this.generations.get(key) || 0)) {
        names = this.candidates.get(key) || [];
        continue;
      }
      if (!result && !rescanned) {
        names = await this.scanCandidates(snapshotsDirectory, kind, key);
        rescanned = true;
        continue;
      }
      if (result) this.remember(key, result);
      return result;
    }
  }

  private async scanCandidates(directory: string, kind: MapSnapshotKind, key: string): Promise<string[]> {
    let listed: string[];
    try {
      listed = await fs.promises.readdir(directory);
    } catch (error: any) {
      if (error?.code !== "ENOENT") throw error;
      listed = [];
    }
    const names = [...new Set([...listed, ...(this.candidates.get(key) || [])])]
      .filter((name) => snapshotPattern(kind).test(String(name || "").trim()))
      .sort((left, right) => snapshotOrder(kind, left, right));
    this.candidates.set(key, names.slice(0, 8));
    this.scanned.add(key);
    return names;
  }

  private async readFirstValid(
    snapshotsDirectory: string,
    kind: MapSnapshotKind,
    names: string[],
  ): Promise<MapSnapshotLookupResult | null> {
    const pattern = snapshotPattern(kind);
    for (const snapshotName of names) {
      if (!pattern.test(snapshotName)) continue;
      try {
        const snapshot = JSON.parse(await fs.promises.readFile(path.join(snapshotsDirectory, snapshotName), "utf-8"));
        if (!snapshot || typeof snapshot !== "object") continue;
        return { snapshotName, snapshot };
      } catch {
        // A partial or corrupt newest snapshot must not hide the previous one.
      }
    }
    return null;
  }

  private remember(key: string, result: MapSnapshotLookupResult): void {
    this.cache.delete(key);
    this.cache.set(key, { ...result, lastAccessAt: Date.now() });
    while (this.cache.size > this.maxCacheEntries) {
      let oldestKey = "";
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const [candidateKey, entry] of this.cache) {
        if (entry.lastAccessAt < oldestAt) {
          oldestKey = candidateKey;
          oldestAt = entry.lastAccessAt;
        }
      }
      if (!oldestKey) break;
      this.cache.delete(oldestKey);
    }
  }
}

export const mapSnapshotLookupService = new MapSnapshotLookupService();
