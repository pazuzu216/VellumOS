import fs from "fs";
import path from "path";
import { getStorageReserveBytes, getStorageWriteOverheadBytes } from "./atomicFileWrite";

const BLOCK = 1024 * 1024;
const volumeReservations = new Map<string, number>();
const quotaReservations = new Map<string, number>();
export const activeUploadTempFiles = new Set<string>();
let admissions = Promise.resolve();

export class UploadSpaceError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

interface Volume {
  key: string;
  root: string;
}

async function volume(root: string): Promise<Volume> {
  root = await fs.promises.realpath(root);
  const key = process.platform === "win32"
    ? path.parse(root).root.toLowerCase()
    : String((await fs.promises.stat(root)).dev);
  return { key, root };
}

function change(map: Map<string, number>, key: string, delta: number) {
  const next = (map.get(key) || 0) + delta;
  if (next) map.set(key, next);
  else map.delete(key);
}

export class UploadSpace {
  private reserved = 0;
  private staged = 0;
  private overhead = 0;
  private quotaBytes = 0;
  private ready = false;
  private closed = false;

  private constructor(
    private readonly target: Volume,
    private readonly temp: Volume | undefined,
    private readonly quota?: { key: string; remaining: () => number },
  ) {}

  static async open(targetRoot: string, tempRoot?: string, quota?: { key: string; remaining: () => number }) {
    try {
      return new UploadSpace(await volume(targetRoot), tempRoot ? await volume(tempRoot) : undefined, quota);
    } catch {
      throw new UploadSpaceError("UPLOAD_STORAGE_UNAVAILABLE", "Could not check upload storage.");
    }
  }

  private claimQuota(bytes: number) {
    const delta = Math.max(0, bytes - this.quotaBytes);
    if (!delta || !this.quota) return;
    const { key, remaining } = this.quota;
    if (remaining() - (quotaReservations.get(key) || 0) < delta) {
      throw new UploadSpaceError("QUOTA_EXCEEDED", "Upload exceeds the available user quota.");
    }
    change(quotaReservations, key, delta);
    this.quotaBytes += delta;
  }

  async ensure(bytes: number, incremental = false) {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || this.closed) {
      throw new UploadSpaceError("UPLOAD_STORAGE_UNAVAILABLE", "Invalid or closed upload reservation.");
    }
    if (this.ready && this.reserved >= bytes) {
      this.claimQuota(bytes);
      return;
    }
    const admit = async () => {
      if (this.closed) throw new UploadSpaceError("UPLOAD_STORAGE_UNAVAILABLE", "Upload was closed.");
      if (this.ready && this.reserved >= bytes) {
        this.claimQuota(bytes);
        return;
      }
      const overhead = this.ready ? 0 : getStorageWriteOverheadBytes();
      const delta = Math.max(0, bytes - this.reserved);
      const requested = incremental && delta ? Math.ceil(bytes / BLOCK) * BLOCK - this.reserved : delta;
      const sameVolume = this.temp?.key === this.target.key;
      const probes = this.temp && !sameVolume ? [this.target, this.temp] : [this.target];
      const remaining = await Promise.all(probes.map(async (disk) => {
        // Snapshot other reservations before statfs; completed writes may already
        // be reflected in the probe, but must never be counted as free twice.
        const pending = volumeReservations.get(disk.key) || 0;
        try {
          const stat = await fs.promises.statfs(disk.root, { bigint: true });
          return Number(stat.bavail * stat.bsize) - getStorageReserveBytes() - pending;
        } catch {
          throw new UploadSpaceError("UPLOAD_STORAGE_UNAVAILABLE", "Could not check upload storage.");
        }
      }));
      if (this.closed) throw new UploadSpaceError("UPLOAD_STORAGE_UNAVAILABLE", "Upload was closed.");
      const granted = Math.min(requested, Math.floor((remaining[0] - overhead) / (sameVolume ? 2 : 1)), remaining[1] ?? Infinity);
      if (granted < delta) throw new UploadSpaceError("STORAGE_LOW_SPACE", "Insufficient upload storage; the previous file was preserved.");
      this.claimQuota(bytes);
      change(volumeReservations, this.target.key, granted + overhead);
      if (this.temp) change(volumeReservations, this.temp.key, granted);
      this.reserved += granted;
      this.overhead += overhead;
      this.ready = true;
    };
    const queued = admissions.then(admit);
    admissions = queued.catch(() => undefined);
    await queued;
  }

  noteStaged(bytes: number) {
    if (!this.temp || this.closed) return;
    this.staged += bytes;
    change(volumeReservations, this.temp.key, -bytes);
  }

  release() {
    if (this.closed) return;
    this.closed = true;
    change(volumeReservations, this.target.key, -this.reserved - this.overhead);
    if (this.temp) change(volumeReservations, this.temp.key, this.staged - this.reserved);
    if (this.quota) change(quotaReservations, this.quota.key, -this.quotaBytes);
  }
}
