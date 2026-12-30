import fs from "fs";
import path from "path";

export type TransferLimitSnapshot = {
  scope: "file+mirror";
  serverBytesPerSecond: number;
  updatedAt: number;
};

function normalizeBytesPerSecond(value: unknown): number {
  const numeric = Number(value || 0);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return 0;
  }
  return Math.max(0, Math.round(numeric));
}

export class TransferLimitStore {
  private readonly dir: string;
  private snapshot: TransferLimitSnapshot = {
    scope: "file+mirror",
    serverBytesPerSecond: 0,
    updatedAt: 0,
  };

  constructor(private readonly filePath: string) {
    this.dir = path.dirname(filePath);
    this.ensureDirectory();
    this.load();
  }

  getSnapshot(): TransferLimitSnapshot {
    return {
      scope: "file+mirror",
      serverBytesPerSecond: normalizeBytesPerSecond(this.snapshot.serverBytesPerSecond),
      updatedAt: Number(this.snapshot.updatedAt || 0) || 0,
    };
  }

  getServerBytesPerSecond(): number {
    return normalizeBytesPerSecond(this.snapshot.serverBytesPerSecond);
  }

  setServerBytesPerSecond(value: unknown): TransferLimitSnapshot {
    const nextValue = normalizeBytesPerSecond(value);
    if (this.snapshot.serverBytesPerSecond === nextValue) {
      return this.getSnapshot();
    }
    this.snapshot = {
      scope: "file+mirror",
      serverBytesPerSecond: nextValue,
      updatedAt: Date.now(),
    };
    this.save();
    return this.getSnapshot();
  }

  private ensureDirectory(): void {
    fs.mkdirSync(this.dir, { recursive: true });
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) {
        return;
      }
      const raw = fs.readFileSync(this.filePath, "utf8");
      if (!raw.trim()) {
        return;
      }
      const parsed = JSON.parse(raw);
      this.snapshot = {
        scope: "file+mirror",
        serverBytesPerSecond: normalizeBytesPerSecond(parsed?.serverBytesPerSecond),
        updatedAt: Number(parsed?.updatedAt || 0) || 0,
      };
    } catch (error) {
      console.warn("[transfer-limits] failed to load config:", (error as Error).message);
    }
  }

  private save(): void {
    try {
      fs.writeFileSync(this.filePath, JSON.stringify(this.getSnapshot(), null, 2), "utf8");
    } catch (error) {
      console.warn("[transfer-limits] failed to save config:", (error as Error).message);
    }
  }
}
