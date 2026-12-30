import { randomBytes, timingSafeEqual } from "crypto";
import type { IncomingMessage } from "http";
import { loadConfig, type ServerConfig } from "../config";

const readCommands = new Set([
  "CHECKSESSION", "LISTUSERS", "GROUPS", "SL", "V", "U", "RNGDUMP",
  "IMPORTLIST", "FLS", "FDOWNLOAD", "FCAT", "GAMELIST", "GAMEINFO",
]);
const writeCommands = new Set([
  "LOGIN", "REGISTER", "REFRESHSESSION", "FORGETDEVICE", "CHANGEPASSWORD",
  "CHANGEUSERNAME", "LOGOUT", "CHANGENAME", "USERADD", "USERDEL", "PASSWD_USER",
  "GROUPADD", "GROUPDEL", "GROUPMOD", "SU", "R", "T", "B", "W", "RND",
  "EXPORTSAVE", "IMPORTLOAD", "FCHMOD", "FCHOWN", "FCHGRP", "FMKDIR", "FRM",
  "FRMDIR", "FMV", "FCP", "FLN", "GAMECREATE", "GAMEDELETE", "GAMEINVITE",
  "GAMEUNINVITE", "GAMEACCEPT", "GAMEDECLINE", "GAMEENTER", "GAMEEXIT",
  "GAMEBROADCAST", "GAMESETSHEET",
]);
const readEntropyActions = new Set(["status", "statusjson", "devices", "devicesjson"]);
const mixedCommands = new Set(["ENTROPY", "FP", "SESSIONTIME", "C", "QUOTA"]);

export function classifyLegacyCommand(params: Record<string, unknown>) {
  const command = String(params.kom ?? "").toUpperCase() || (params.terning !== undefined ? "RND" : "");
  if (readCommands.has(command)) return { command, writes: false };
  if (writeCommands.has(command)) return { command, writes: true };
  switch (command) {
    case "ENTROPY": return { command, writes: !readEntropyActions.has(String(params.action ?? "status").toLowerCase()) };
    case "FP": return { command, writes: String(params.FPkom ?? params.fpkom ?? "").toLowerCase() !== "get" };
    case "SESSIONTIME": return { command, writes: !!String(params.hours || "").trim() };
    case "C": return { command, writes: String(params.par ?? "").toUpperCase() !== "L" };
    case "QUOTA": return { command, writes: !["get", "list"].includes(String(params.QUOTAkom ?? params.quotakom ?? "").toLowerCase()) };
    default: return { command: command ? "UNKNOWN" : "", writes: !!command };
  }
}

const internalKey = randomBytes(32).toString("hex");
export function getInternalHttpHeaders() {
  return { "X-TSim-Internal-WS": "1", "X-TSim-Internal-Auth": internalKey };
}

function loopback(address: string | undefined): boolean {
  return /^(?:127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/i.test(address || "");
}

export function isInternalHttp(req: IncomingMessage): boolean {
  const key = req.headers["x-tsim-internal-auth"];
  return loopback(req.socket.remoteAddress) && typeof key === "string" && /^[0-9a-f]{64}$/.test(key)
    && timingSafeEqual(Buffer.from(key), Buffer.from(internalKey));
}

type Control = "cors" | "http" | "ws";
export interface PolicyFinding {
  control: Control;
  operation: string;
  method: string;
  reason: string;
  status: 403 | 405;
}

function originOf(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return /^(https?):$/.test(url.protocol) && url.origin === raw ? url.origin : null;
  } catch {
    return null;
  }
}

function readOrigins(value: string, key: string): Set<string> {
  const origins = new Set<string>();
  for (const item of value.split(",").map((value) => value.trim()).filter(Boolean)) {
    const origin = originOf(item);
    if (!origin) throw new Error(`Invalid origin in ${key}; use scheme://host[:port] without a trailing slash`);
    origins.add(origin);
  }
  return origins;
}

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);
const writeMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const nativePosts = new Set(["/api/entropy/agent-pair/claim", "/api/entropy/agent-debug"]);
type PolicyCounter = PolicyFinding & { clientBuild: string; sourceClass: string; count: number; lastSeenAt: string };

export class BrowserRequestPolicy {
  private readonly origins: Set<string>;
  private readonly pairs = new Set<string>();
  private readonly strict = new Set<Control>();
  private readonly counts = new Map<string, PolicyCounter>();
  private overflow = 0;

  constructor(env: NodeJS.ProcessEnv = process.env, deployment?: ServerConfig["browserRequests"]) {
    this.origins = readOrigins(env.TSIM_BROWSER_ORIGINS ?? deployment?.origins ?? "", "TSIM_BROWSER_ORIGINS");
    for (const item of (env.TSIM_BROWSER_ORIGIN_PAIRS ?? deployment?.originPairs ?? "").split(",").map((item) => item.trim()).filter(Boolean)) {
      const [source, target, ...rest] = item.split(">");
      if (!this.origins.has(source) || !this.origins.has(target) || rest.length) {
        throw new Error("TSIM_BROWSER_ORIGIN_PAIRS must contain source>target pairs from TSIM_BROWSER_ORIGINS");
      }
      this.pairs.add(item);
    }
    for (const control of (env.TSIM_BROWSER_ENFORCE ?? deployment?.enforce ?? "").split(",").map((item) => item.trim()).filter(Boolean)) {
      if (control !== "cors" && control !== "http" && control !== "ws") {
        throw new Error("TSIM_BROWSER_ENFORCE accepts only cors,http,ws");
      }
      this.strict.add(control);
    }
    if (this.strict.size && !this.origins.size) throw new Error("TSIM_BROWSER_ORIGINS is required for enforcement");
    if (this.strict.has("http") && !this.strict.has("cors")) {
      throw new Error("HTTP enforcement also requires CORS enforcement");
    }
  }

  target(req: IncomingMessage): string | null {
    // Caddy preserves Host. Never derive the public authority from X-Forwarded-Host.
    const forwarded = req.headers["x-forwarded-proto"];
    const scheme = loopback(req.socket.remoteAddress) && (forwarded === "http" || forwarded === "https")
      ? forwarded : ("encrypted" in req.socket && req.socket.encrypted ? "https" : "http");
    return originOf(`${scheme}://${req.headers.host || ""}`);
  }

  allowsOrigin(raw: string | undefined, target: string | null): boolean {
    const source = originOf(raw);
    return !!source && !!target && this.origins.has(source) && this.origins.has(target) &&
      (source === target || this.pairs.has(`${source}>${target}`));
  }

  observesCors(): boolean {
    return !this.strict.has("cors");
  }

  httpFindings(req: IncomingMessage, path: string, query: Record<string, unknown>): PolicyFinding[] {
    const route = path.toLowerCase();
    const isCommand = /^\/terning\.html(?:\/|$)/.test(route) || (route === "/" && query.kom !== undefined);
    const dav = /^\/dav(?:\/|$)/.test(route);
    const api = /^\/api(?:\/|$)/.test(route);
    if (!isCommand && !api && !dav) return [];
    const { command, writes } = isCommand ? classifyLegacyCommand(query) : { command: "", writes: false };
    const operation = command || (dav ? "DAV" : route === "/api/fupload" ? "FUPLOAD" : "API");
    const method = req.method || "GET";
    const wrongMethod = isCommand && writes && !writeMethods.has(method) && method !== "OPTIONS";
    if (isInternalHttp(req)) {
      return wrongMethod ? [{ control: "http", operation, method, reason: "legacy-method", status: 405 }] : [];
    }
    const target = this.target(req);
    const origin = req.headers.origin;
    const fetchSite = req.headers["sec-fetch-site"];
    const native = !origin && !fetchSite && (
      (dav && !req.headers.cookie && /^Basic /i.test(req.headers.authorization || "")) ||
      // WebDAV must still be able to send an authentication challenge and DAV discovery headers.
      (dav && safeMethods.has(method)) ||
      (method === "POST" && !req.headers.cookie && nativePosts.has(route)) ||
      (method === "POST" && route === "/api/internal/graceful-shutdown" && loopback(req.socket.remoteAddress))
    );
    if (native) return [];
    const invalidOrigin = fetchSite === "cross-site" || (origin !== undefined && !this.allowsOrigin(origin, target));
    const findings: PolicyFinding[] = [];
    if (invalidOrigin) findings.push({ control: "cors", operation, method, reason: "origin", status: 403 });
    if (wrongMethod) {
      findings.push({ control: "http", operation, method, reason: "legacy-method", status: 405 });
    } else if (!safeMethods.has(method)) {
      // Without Origin, same-origin Fetch Metadata is acceptable only with the custom header.
      const sameOriginMetadata = origin === undefined && fetchSite === "same-origin" && !!target && this.origins.has(target);
      if (invalidOrigin || (!sameOriginMetadata && !this.allowsOrigin(origin, target))) {
        findings.push({ control: "http", operation, method, reason: "unverified-write-origin", status: 403 });
      } else if (req.headers["x-tsim-request"] !== "1") {
        findings.push({ control: "http", operation, method, reason: "missing-write-header", status: 403 });
      }
    }
    return findings;
  }

  wsFindings(req: IncomingMessage, path: string): PolicyFinding[] {
    return path === "/" && req.headers["sec-fetch-site"] !== "cross-site" && this.allowsOrigin(req.headers.origin, this.target(req))
      ? [] : [{ control: "ws", operation: "GAME_SOCKET", method: "GET", reason: path !== "/" ? "path" : "origin", status: 403 }];
  }

  agentWsFindings(req: IncomingMessage): PolicyFinding[] {
    return req.headers.origin === undefined && req.headers["sec-fetch-site"] === undefined && !req.headers.cookie
      ? [] : [{ control: "ws", operation: "AGENT_SOCKET", method: "GET", reason: "browser-agent-request", status: 403 }];
  }

  evaluate(findings: PolicyFinding[], req: IncomingMessage): PolicyFinding | undefined {
    if (!findings.length) return undefined;
    const origin = req.headers.origin;
    const target = this.target(req);
    const sourceClass = origin ? (this.allowsOrigin(origin, target) ? "allowed" : "unlisted") : "no-origin";
    const lastSeenAt = new Date().toISOString();
    for (const finding of findings) {
      const rawBuild = req.headers["x-tsim-client-build"];
      const clientBuild = typeof rawBuild === "string" && /^[0-9a-f]{16}$/.test(rawBuild) ? rawBuild : "unknown";
      const method = /^[A-Z]{3,12}$/.test(finding.method) ? finding.method : "OTHER";
      const key = JSON.stringify([finding.control, finding.operation, method, finding.reason, clientBuild, sourceClass]);
      const known = this.counts.get(key);
      if (known) {
        known.count += 1;
        known.lastSeenAt = lastSeenAt;
      } else if (this.counts.size < 256) this.counts.set(key, { ...finding, method, clientBuild, sourceClass, count: 1, lastSeenAt });
      else this.overflow += 1;
    }
    return findings.find((finding) => this.strict.has(finding.control));
  }

  snapshot() {
    return {
      enforcing: Array.from(this.strict),
      configuredOrigins: this.origins.size,
      configuredPairs: this.pairs.size,
      overflow: this.overflow,
      counts: Array.from(this.counts.values(), (item) => ({ ...item })),
    };
  }
}

export const legacyPolicyCommands = new Set([...readCommands, ...writeCommands, ...mixedCommands]);

// The two HTTP listeners and the WebSocket service intentionally share counters.
let defaultPolicy: BrowserRequestPolicy | undefined;
export function getBrowserRequestPolicy(): BrowserRequestPolicy {
  return defaultPolicy ??= new BrowserRequestPolicy(process.env, loadConfig().browserRequests);
}
