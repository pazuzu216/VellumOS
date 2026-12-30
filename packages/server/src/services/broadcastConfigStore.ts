import fs from "fs";
import path from "path";
import { SessionStore } from "../../../shared/src/index";

type BroadcastSnapshot = {
  enabled: boolean;
};

export class BroadcastConfigStore {
  private readonly dir: string;
  private enabled = false;

  constructor(private readonly filePath: string) {
    this.dir = path.dirname(filePath);
    this.ensureDirectory();
    this.load();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(value: boolean): void {
    if (this.enabled === value) {
      return;
    }
    this.enabled = value;
    this.save();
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
      const snapshot: BroadcastSnapshot = JSON.parse(raw);
      if (snapshot && typeof snapshot.enabled === "boolean") {
        this.enabled = snapshot.enabled;
      }
    } catch (error) {
      console.warn("[broadcast] failed to load config:", (error as Error).message);
    }
  }

  private save(): void {
    try {
      const payload: BroadcastSnapshot = { enabled: this.enabled };
      fs.writeFileSync(this.filePath, JSON.stringify(payload, null, 2), "utf8");
    } catch (error) {
      console.warn("[broadcast] failed to save config:", (error as Error).message);
    }
  }
}

export function applyGlobalBroadcast(sessionStore: SessionStore, enable: boolean): void {
  for (const session of sessionStore.enumerate()) {
    if (!session.id) continue;
    sessionStore.updateBroadcast(session.id, (config) => {
      config.toAll = enable;
      if (!enable) {
        config.targets.clear();
      }
    });
  }
}
