import fs from "fs";
import path from "path";
import vm from "vm";
import { create, all } from "mathjs";

type YearZeroPreFn = (expr: string) => string;
type YearZeroPostFn = (expr: string, rndArr: number[]) => string[];

type LegacyParseFn = (value: string) => string;
type LegacyParseNoFormatFn = (value: string) => string;

type SupportedSystem = 9 | 10 | 11;

const SYSTEM_PRE_MAP: Record<SupportedSystem, string> = {
  9: "Mutant0_pre",
  10: "Labyrinth_pre",
  11: "SS_pre",
};
const SYSTEM_POST_MAP: Record<SupportedSystem, string> = {
  9: "Mutant0_post",
  10: "Labyrinth_post",
  11: "SS_post",
};

export class YearZeroBridge {
  private readonly context: vm.Context;
  private readonly legacyParse?: LegacyParseFn;
  private readonly legacyParseNoFormat?: LegacyParseNoFormatFn;

  constructor(parseJsPath: string) {
    const resolved = path.resolve(parseJsPath);
    const source = fs.readFileSync(resolved, "utf8");
    const math = create(all, {});
    // Some helpers in the legacy script expect these names on the global object.
    const uniqueSortNoCase = (arr: any[]) => {
      if (!Array.isArray(arr)) return arr;
      const lowered = arr.map((v) => (typeof v === "string" ? v.toLowerCase() : v));
      return Array.from(new Set(lowered));
    };
    const context = vm.createContext({ math, uniqueSortNoCase, Math });
    vm.runInContext(source, context, { filename: resolved });
    this.context = context;
    if (typeof context.parse === "function") {
      this.legacyParse = context.parse as LegacyParseFn;
    }
    if (typeof (context as any).parse_nofmt === "function") {
      this.legacyParseNoFormat = (context as any).parse_nofmt as LegacyParseNoFormatFn;
    }
  }

  pre(systemCode: number, expr: string): string | undefined {
    if (!isSupportedSystem(systemCode)) {
      return undefined;
    }
    const fnName = SYSTEM_PRE_MAP[systemCode];
    const fn: YearZeroPreFn | undefined = this.context[fnName] as YearZeroPreFn | undefined;
    if (typeof fn !== "function") {
      return undefined;
    }
    try {
      return fn.call(this.context, expr);
    } catch (_error) {
      return undefined;
    }
  }

  post(systemCode: number, expr: string, rndArr: number[]): string[] | undefined {
    if (!isSupportedSystem(systemCode)) {
      return undefined;
    }
    const fnName = SYSTEM_POST_MAP[systemCode];
    const fn: YearZeroPostFn | undefined = this.context[fnName] as YearZeroPostFn | undefined;
    if (typeof fn !== "function") {
      return undefined;
    }
    try {
      return fn.call(this.context, expr, rndArr);
    } catch (_error) {
      return undefined;
    }
  }

  parseLegacy(expr: string): string | undefined {
    if (!this.legacyParse) return undefined;
    try {
      return this.legacyParse(expr);
    } catch (_error) {
      return undefined;
    }
  }

  parseLegacyNoFormat(expr: string): string | undefined {
    if (!this.legacyParseNoFormat) return undefined;
    try {
      return this.legacyParseNoFormat(expr);
    } catch (_error) {
      return undefined;
    }
  }
}

export function isSupportedSystem(code: number): code is SupportedSystem {
  return code === 9 || code === 10 || code === 11;
}

