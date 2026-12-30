import fs from "fs";
import path from "path";
import { FortuneStore } from "../../../shared/src/index";

type FortuneSnapshot = Record<string, number>;

export class PersistentFortuneStore extends FortuneStore {
  private saveTimer?: NodeJS.Timeout;
  private readonly debounceMs: number;
  private readonly dir: string;
  private isLoading = false;

  constructor(private readonly filePath: string, debounceMs = 250) {
    super();
    this.debounceMs = debounceMs;
    this.dir = path.dirname(filePath);
    this.ensureDirectory();
    this.loadFromDisk();
  }

  override set(name: string, value: number): void {
    super.set(name, value);
    this.scheduleSave();
  }

  override adjust(name: string, delta: number): number {
    const next = super.adjust(name, delta);
    this.scheduleSave();
    return next;
  }

  private ensureDirectory(): void {
    fs.mkdirSync(this.dir, { recursive: true });
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) {
        return;
      }
      const raw = fs.readFileSync(this.filePath, "utf8");
      if (!raw.trim()) {
        return;
      }
      const parsed: FortuneSnapshot = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") {
        return;
      }
      this.isLoading = true;
      Object.entries(parsed).forEach(([name, value]) => {
        if (typeof value === "number" && Number.isFinite(value)) {
          super.set(name, value);
        }
      });
    } catch (error) {
      console.warn("[fortune] failed to load fortune store:", (error as Error).message);
    } finally {
      this.isLoading = false;
    }
  }

  private scheduleSave(): void {
    if (this.isLoading) {
      return;
    }
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.persist();
    }, this.debounceMs);
  }

  private persist(): void {
    try {
      const snapshot: FortuneSnapshot = {};
      for (const [name, value] of this.entries()) {
        snapshot[name] = value;
      }
      fs.writeFileSync(this.filePath, JSON.stringify(snapshot, null, 2), "utf8");
    } catch (error) {
      console.warn("[fortune] failed to save fortune store:", (error as Error).message);
    }
  }
}
