import fs from "fs";
import path from "path";
import vm from "vm";

type TokenProcessParams = {
  player: string;
  systemCode: number;
  expression: string;
  seedTokens?: string[];
};

export type TokenProcessResult = {
  expression?: string;
  displayExpression?: string;
  shouldRoll: boolean;
  message?: string;
  tokensChanged?: boolean;
  tokens?: string[];
};

type LegacyVmContext = vm.Context & Record<string, unknown>;

export class LegacyTokenService {
  private readonly source: string;
  private readonly contexts = new Map<string, LegacyTokenContext>();

  constructor(tokenJsPath: string) {
    const resolved = path.resolve(tokenJsPath);
    this.source = fs.readFileSync(resolved, "utf8");
  }

  process(params: TokenProcessParams): TokenProcessResult {
    const trimmed = params.expression?.trim();
    if (!trimmed) {
      return { shouldRoll: false, message: "OK" };
    }
    const context = this.getOrCreateContext(params.player, params.systemCode);
    if (params.seedTokens && params.seedTokens.length > 0) {
      context.seedTokens(params.seedTokens);
    }
    return context.process(trimmed, params.expression, params.systemCode);
  }

  setTokens(player: string, systemCode: number, tokens: string[]): void {
    const context = this.getOrCreateContext(player, systemCode);
    context.replaceTokens(tokens);
  }

  private getOrCreateContext(player: string, systemCode: number): LegacyTokenContext {
    const key = `${systemCode}:${player.toUpperCase()}`;
    const existing = this.contexts.get(key);
    if (existing) {
      return existing;
    }
    const created = new LegacyTokenContext(this.source);
    this.contexts.set(key, created);
    return created;
  }
}

class LegacyTokenContext {
  private readonly ctx: LegacyVmContext;
  private seeded = false;

  constructor(source: string) {
    this.ctx = createVmContext(source);
  }

  seedTokens(tokens: string[]): void {
    if (this.seeded) return;
    if (!Array.isArray(tokens) || tokens.length === 0) {
      this.seeded = true;
      return;
    }
    this.ctx.TokenArray.length = 0;
    this.ctx.TokenArrayName.length = 0;
    for (const token of tokens) {
      if (!token || typeof token !== "string") continue;
      this.ctx.TokenArray.push(token);
      const name = this.callString("GetToken", token);
      if (name) {
        this.ctx.TokenArrayName.push(name);
      }
    }
    this.seeded = true;
  }

  replaceTokens(tokens: string[]): void {
    this.seeded = false;
    this.seedTokens(tokens);
  }

  process(trimmedExpr: string, originalExpr: string, systemCode: number): TokenProcessResult {
    const tokenCleared = this.callBool("DelToken", systemCode, trimmedExpr, false);
    const tokenName = this.callString("GetToken", trimmedExpr);
    let workingExpr = trimmedExpr;
    let tokensChanged = false;

    if (tokenName) {
      if (!tokenCleared) {
        this.callBool("AddToken", systemCode, trimmedExpr, false);
        tokensChanged = true;
      }
    } else {
      const directIndex = this.findExactTokenIndex(trimmedExpr);
      if (directIndex > -1) {
        const tokenArray = this.getTokenArray();
        const entry = tokenArray[directIndex] ?? "";
        const valueRaw = this.callString("GetTokenEnd", entry);
        const processed = valueRaw ? this.callString("processSuperToken", valueRaw) : "";
        workingExpr = processed || valueRaw || entry || workingExpr;
      } else {
        // Check for single token call pattern: "Name"(Args)
        // We must ensure the closing parenthesis is the very last character to avoid
        // capturing compound expressions like "A"(1) + "B"(2) as a single token "A" with args "1) + "B"(2"
        let isSingleToken = false;
        let singleTokenName = "";
        let singleTokenArgs = "";

        if (trimmedExpr.startsWith('"')) {
          const quoteEnd = trimmedExpr.indexOf('"', 1);
          if (quoteEnd > 1) {
            const afterQuote = trimmedExpr.slice(quoteEnd + 1).trim();
            if (afterQuote.startsWith('(') && afterQuote.endsWith(')')) {
              // Verify parentheses are balanced for the args
              let depth = 0;
              let balancedAtEnd = false;
              for (let i = 0; i < afterQuote.length; i++) {
                if (afterQuote[i] === '(') depth++;
                else if (afterQuote[i] === ')') depth--;

                if (depth === 0) {
                  if (i === afterQuote.length - 1) {
                    balancedAtEnd = true;
                  }
                  break;
                }
              }

              if (balancedAtEnd) {
                isSingleToken = true;
                singleTokenName = trimmedExpr.slice(1, quoteEnd).trim();
                singleTokenArgs = afterQuote.slice(1, -1).trim();
              }
            }
          }
        }

        if (isSingleToken && singleTokenName && singleTokenArgs) {
          const quotedIndex = this.findExactTokenIndex(singleTokenName);
          if (quotedIndex > -1) {
            workingExpr = singleTokenArgs;
          } else {
            workingExpr = this.expandInlineTokens(workingExpr);
          }
        } else {
          workingExpr = this.expandInlineTokens(workingExpr);
        }
      }
    }

    if (tokenCleared) {
      return { shouldRoll: false, message: "OK", tokensChanged: true, tokens: this.getTokenArray() };
    }

    const resolved = this.callString("RecurseTokens", workingExpr) || workingExpr;
    return {
      shouldRoll: true,
      expression: resolved,
      displayExpression: originalExpr,
      tokensChanged,
      tokens: tokensChanged ? this.getTokenArray() : undefined,
    };
  }

  private expandInlineTokens(expression: string): string {
    let result = expression;
    const tokenNames = this.getTokenNames();
    if (tokenNames.length === 0) {
      return result;
    }
    const tokenEntries = this.getTokenArray();
    const initialLength = tokenEntries.length;
    for (let index = 0; index < tokenNames.length; index += 1) {
      const name = tokenNames[index];
      if (!name) continue;
      let searchIndex = 0;
      let guard = 100;
      while ((searchIndex = result.indexOf(name, searchIndex)) > -1) {
        let okHit = false;
        if (searchIndex === 0) {
          okHit = true;
        } else {
          const prev = result[searchIndex - 1];
          if (!this.isAlphaNumeric(prev) && prev !== '"' && prev !== "'") {
            okHit = true;
          }
        }
        if (okHit && searchIndex + name.length < result.length) {
          const next = result[searchIndex + name.length];
          if (this.isAlphaNumeric(next) || next === '"' || next === "'") {
            okHit = false;
          }
        }
        if (okHit) {
          const entry = tokenEntries[index] ?? "";
          const entryString = typeof entry === "string" ? entry : String(entry);
          const resolvedName = this.callString("GetToken", entryString);
          const valueRaw = this.callString("GetTokenEnd", entryString);
          const processedValue = this.callString("processSuperToken", valueRaw);
          const isNull = this.callBool("Null_Token", processedValue);
          if (!isNull) {
            result =
              `${result.slice(0, searchIndex)}"${resolvedName}"(${processedValue})${result.slice(
                searchIndex + name.length,
              )}`;
          } else {
            result = this.removeNullToken(result, searchIndex, name.length);
          }
          searchIndex = searchIndex + 2 + resolvedName.length + processedValue.length;
        } else {
          searchIndex += name.length;
        }
        guard -= 1;
        if (guard < 0) {
          break;
        }
      }
    }
    this.callVoid("ResetProcessSuperToken", initialLength);
    return result;
  }

  private removeNullToken(expression: string, start: number, nameLength: number): string {
    if (start > 0) {
      const before = expression[start - 1];
      if (before === "+" || before === "-") {
        return expression.slice(0, start - 1) + expression.slice(start + nameLength);
      }
    }
    const afterIndex = start + nameLength;
    if (afterIndex < expression.length) {
      const after = expression[afterIndex];
      if (after === "+" || after === "-") {
        return expression.slice(0, start) + expression.slice(afterIndex + 1);
      }
    }
    return `${expression.slice(0, start)}0${expression.slice(start + nameLength)}`;
  }

  private findExactTokenIndex(target: string): number {
    const tokenNames = this.getTokenNames();
    const normalized = target.trim().toLowerCase();
    if (!normalized) {
      return -1;
    }
    for (let i = 0; i < tokenNames.length; i += 1) {
      const name = tokenNames[i];
      if (!name) continue;
      if (name.toLowerCase() === normalized) {
        return i;
      }
    }
    return -1;
  }

  private getTokenNames(): string[] {
    const rawNames = this.ctx.TokenArrayName;
    if (!Array.isArray(rawNames)) {
      return [];
    }
    return rawNames.map((value) => (typeof value === "string" ? value : "")).filter((value) => value.length > 0);
  }

  private getTokenArray(): string[] {
    const raw = this.ctx.TokenArray;
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw.map((value) => (typeof value === "string" ? value : String(value ?? "")));
  }

  private isAlphaNumeric(char?: string): boolean {
    if (!char || typeof char !== "string") {
      return false;
    }
    const fn = this.ctx.alphanumeric;
    if (typeof fn === "function") {
      return Boolean(fn.call(this.ctx, char));
    }
    return /^[0-9a-zA-Z]+$/.test(char);
  }

  private callString(name: string, ...args: unknown[]): string {
    const fn = this.ctx[name];
    if (typeof fn !== "function") {
      return "";
    }
    const value = fn.apply(this.ctx, args);
    if (typeof value === "string") {
      return value;
    }
    if (value === null || value === undefined) {
      return "";
    }
    return String(value);
  }

  private callBool(name: string, ...args: unknown[]): boolean {
    const fn = this.ctx[name];
    if (typeof fn !== "function") {
      return false;
    }
    return Boolean(fn.apply(this.ctx, args));
  }

  private callVoid(name: string, ...args: unknown[]): void {
    const fn = this.ctx[name];
    if (typeof fn === "function") {
      fn.apply(this.ctx, args);
    }
  }
}

function createVmContext(source: string): LegacyVmContext {
  const stubElement = {
    style: {},
    appendChild: () => { },
    setAttribute: () => { },
    focus: () => { },
    options: [] as unknown[],
    innerHTML: "",
  };

  const documentStub = {
    getElementById: () => stubElement,
    createElement: () => stubElement,
    body: { appendChild: () => { } },
  };

  const localStorageStub = {
    getItem: () => null,
    setItem: () => { },
  };

  const noop = () => { };

  const context: LegacyVmContext = {
    console,
    document: documentStub,
    localStorage: localStorageStub,
    tfocus_terning: null,
    setTimeout: () => { },
    navigator: { appVersion: "" },
    window: {},
    LZString: {
      compressToUTF16: () => "",
      decompressFromUTF16: () => "",
      compress: () => "",
      decompress: () => "",
    },
    MyTrim: (value: unknown) => (typeof value === "string" ? value.trim() : ""),
    alphanumeric: (input: unknown) => (typeof input === "string" ? /^[0-9a-zA-Z]+$/.test(input) : false),
    AddLog: noop,
    resetlastcommand: noop,
    RPrull: noop,
    SettDice: noop,
    SettTarget: noop,
    FillSuggestList: noop,
    SetTokenStorage: noop,
    GetTokenStorage: noop,
    GetSubHTMLStorage: noop,
    SetSubHTMLStorage: noop,
    Show_Token_Edit: noop,
    Hide_Token_Edit: noop,
    Save_Token_Edit: noop,
    token_download: noop,
    token_export: noop,
    SuperWatchdog: noop,
    mousecut: noop,
    ShowHelp: noop,
  };

  vm.createContext(context);
  vm.runInContext(source, context, { filename: "legacy-token.js" });
  context.SetTokenStorage = noop;
  context.GetTokenStorage = noop;
  context.FillSuggestList = noop;
  context.GetSubHTMLStorage = noop;
  context.SetSubHTMLStorage = noop;
  context.Show_Token_Edit = noop;
  context.Hide_Token_Edit = noop;
  context.Save_Token_Edit = noop;
  return context;
}
