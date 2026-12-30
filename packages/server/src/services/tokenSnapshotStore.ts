import fs from "fs";
import path from "path";

export type TokenSnapshotType = "pc" | "html" | "css" | "js" | "all";

export interface TokenSnapshotRecord {
  id: string;
  sender: string;
  targets: string[];
  type: TokenSnapshotType;
  payload: string;
  createdAt: number;
}

type TokenSnapshotFile = {
  records: TokenSnapshotRecord[];
};

export class TokenSnapshotStore {
  private readonly dir: string;
  private readonly records: TokenSnapshotRecord[] = [];

  constructor(private readonly filePath: string, private readonly maxRecords = 200) {
    this.dir = path.dirname(filePath);
    this.ensureDirectory();
    this.load();
  }

  list(): TokenSnapshotRecord[] {
    return [...this.records];
  }

  latestByType(type: TokenSnapshotType): TokenSnapshotRecord | undefined {
    for (let i = this.records.length - 1; i >= 0; i -= 1) {
      if (this.records[i].type === type) {
        return this.records[i];
      }
    }
    return undefined;
  }

  record(snapshot: Omit<TokenSnapshotRecord, "id" | "createdAt">): TokenSnapshotRecord {
    const entry: TokenSnapshotRecord = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      createdAt: Date.now(),
      ...snapshot,
    };
    this.records.push(entry);
    if (this.records.length > this.maxRecords) {
      this.records.splice(0, this.records.length - this.maxRecords);
    }
    this.persist();
    return entry;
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
      const parsed: TokenSnapshotFile = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.records)) {
        parsed.records.forEach((record) => {
          if (
            record &&
            typeof record.type === "string" &&
            typeof record.sender === "string" &&
            typeof record.payload === "string"
          ) {
            this.records.push(record);
          }
        });
      }
    } catch (error) {
      console.warn("[tokenSnapshots] failed to load:", (error as Error).message);
      this.records.length = 0;
    }
  }

  private persist(): void {
    try {
      const payload: TokenSnapshotFile = { records: this.records };
      fs.writeFileSync(this.filePath, JSON.stringify(payload, null, 2), "utf8");
    } catch (error) {
      console.warn("[tokenSnapshots] failed to save:", (error as Error).message);
    }
  }
}
