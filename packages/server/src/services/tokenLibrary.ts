import fs from "fs";
import path from "path";

export type TokenSystemState = {
  tokens: string[];
  subHtml: string;
  subScript: string;
  subCss: string;
};

type TokenSystemPersisted = {
  tokens: string[];
  subHtml?: string;
  subScript?: string;
  subCss?: string;
};

type PlayerRecord = {
  systems: Record<string, TokenSystemPersisted>;
};

export class TokenLibrary {
  private readonly cache = new Map<string, PlayerRecord>();

  constructor(private readonly baseDir: string) {
    fs.mkdirSync(baseDir, { recursive: true });
  }

  getState(player: string, systemCode: number): TokenSystemState {
    const record = this.loadPlayer(player);
    const key = systemCode.toString();
    const data = record.systems[key] ?? { tokens: [] };
    return {
      tokens: [...(data.tokens ?? [])],
      subHtml: data.subHtml ?? "",
      subScript: data.subScript ?? "",
      subCss: data.subCss ?? "",
    };
  }

  setTokens(player: string, systemCode: number, tokens: string[]): TokenSystemState {
    return this.setState(player, systemCode, { tokens: this.normalizeTokens(tokens) });
  }

  setState(
    player: string,
    systemCode: number,
    updates: Partial<Omit<TokenSystemState, "tokens">> & { tokens?: string[] },
  ): TokenSystemState {
    const record = this.loadPlayer(player);
    const key = systemCode.toString();
    const existing = record.systems[key] ?? { tokens: [] };
    const next: TokenSystemPersisted = {
      tokens: updates.tokens ? this.normalizeTokens(updates.tokens) : existing.tokens ?? [],
      subHtml: updates.subHtml ?? existing.subHtml ?? "",
      subScript: updates.subScript ?? existing.subScript ?? "",
      subCss: updates.subCss ?? existing.subCss ?? "",
    };
    record.systems[key] = next;
    this.persistPlayer(player, record);
    return this.getState(player, systemCode);
  }

  private loadPlayer(player: string): PlayerRecord {
    const key = this.playerKey(player);
    const cached = this.cache.get(key);
    if (cached) {
      return cached;
    }
    const filePath = this.playerPath(player);
    let record: PlayerRecord = { systems: {} };
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, "utf8");
        if (raw.trim()) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && typeof parsed.systems === "object") {
            record = parsed as PlayerRecord;
          }
        }
      }
    } catch (error) {
      console.warn(`[tokenLibrary] failed to load tokens for ${player}:`, (error as Error).message);
      record = { systems: {} };
    }
    this.cache.set(key, record);
    return record;
  }

  private persistPlayer(player: string, record: PlayerRecord): void {
    const filePath = this.playerPath(player);
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(record, null, 2), "utf8");
    } catch (error) {
      console.warn(`[tokenLibrary] failed to save tokens for ${player}:`, (error as Error).message);
    }
  }

  private normalizeTokens(tokens: string[]): string[] {
    return tokens
      .map((token) => (typeof token === "string" ? token.trim() : ""))
      .filter((token) => token.length > 0);
  }

  private playerKey(player: string): string {
    return player.trim().toLowerCase() || "anonymous";
  }

  private playerPath(player: string): string {
    const safe = encodeURIComponent(this.playerKey(player));
    return path.join(this.baseDir, `${safe}.json`);
  }
}

