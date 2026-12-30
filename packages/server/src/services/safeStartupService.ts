import fs from "fs";
import http, { type RequestListener, type Server as HttpServer } from "http";
import path from "path";

const DEFAULT_STORAGE_RESERVE_BYTES = 256 * 1024 * 1024;
const DEFAULT_STORAGE_EMERGENCY_RESERVE_BYTES = 32 * 1024 * 1024;

export type StartupMode = "starting" | "normal" | "degraded" | "blocked";
export type StartupCheckState = "pending" | "ok" | "warning" | "error" | "skipped";
export type StartupServiceState =
  | "starting"
  | "running"
  | "degraded"
  | "unavailable"
  | "disabled"
  | "stopped";

export interface StartupCheck {
  id: string;
  category: "configuration" | "storage" | "assets" | "network" | "entropy" | "external";
  label: string;
  state: StartupCheckState;
  required: boolean;
  message: string;
  remediation?: string;
  checkedAt: number;
  detail?: Record<string, unknown>;
}

export interface StartupService {
  id: string;
  category: "http" | "storage" | "entropy" | "external" | "core";
  label: string;
  state: StartupServiceState;
  required: boolean;
  message: string;
  remediation?: string;
  updatedAt: number;
  detail?: Record<string, unknown>;
}

export interface StartupStatusSnapshot {
  schema: "tsim-safe-startup-v1";
  version: 1;
  startedAt: number;
  generatedAt: number;
  mode: StartupMode;
  ready: boolean;
  acceptingTraffic: boolean;
  summary: {
    checks: Record<StartupCheckState, number>;
    services: Record<StartupServiceState, number>;
  };
  capabilities: Record<string, boolean>;
  missing: Array<{
    id: string;
    kind: "check" | "service";
    state: string;
    message: string;
    remediation?: string;
  }>;
  checks: StartupCheck[];
  services: StartupService[];
}

export interface SafeStartupPreflightOptions {
  dataRoot: string;
  usersRoot: string;
  legacyRoot: string;
  requiredLegacyFiles?: string[];
  reserveBytes?: number;
  emergencyReserveBytes?: number;
  statfsSync?: (targetPath: string) => fs.StatsFs | fs.BigIntStatsFs;
}

export interface SafeStartupPreflightResult {
  dataRootUsable: boolean;
  usersRootUsable: boolean;
  legacyRootUsable: boolean;
  applicationReady: boolean;
}

export interface StartupPortRequest {
  host?: string;
  id: string;
  label: string;
  port: number;
}

export interface StartupPortPlan extends StartupPortRequest {
  enabled: boolean;
  reason: string;
}

type DynamicServiceProvider = () => Partial<Omit<StartupService, "id" | "label" | "category">>;

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error || "unknown error");
}

function errorCode(error: unknown): string {
  return String((error as NodeJS.ErrnoException | undefined)?.code || "").trim().toUpperCase();
}

function readNonNegativeNumber(value: unknown, fallback: number): number {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? Math.floor(numeric) : fallback;
}

function availableBytesFromStat(stat: fs.StatsFs | fs.BigIntStatsFs): number {
  const blockSize = typeof stat.bsize === "bigint"
    ? stat.bsize
    : BigInt(Math.max(0, Math.floor(Number(stat.bsize) || 0)));
  const availableBlocks = typeof stat.bavail === "bigint"
    ? stat.bavail
    : BigInt(Math.max(0, Math.floor(Number(stat.bavail) || 0)));
  const available = blockSize * availableBlocks;
  return available > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(available);
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "unknown";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let amount = value;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit += 1;
  }
  return `${amount >= 10 || unit === 0 ? amount.toFixed(0) : amount.toFixed(1)} ${units[unit]}`;
}

function cloneCheck(check: StartupCheck, includeSensitive: boolean): StartupCheck {
  const cloned = { ...check };
  if (includeSensitive) {
    if (check.detail) cloned.detail = { ...check.detail };
  } else {
    delete cloned.detail;
    cloned.message = `${check.label}: ${check.state}.`;
  }
  return cloned;
}

function cloneService(service: StartupService, includeSensitive: boolean): StartupService {
  const cloned = { ...service };
  if (includeSensitive) {
    if (service.detail) cloned.detail = { ...service.detail };
  } else {
    delete cloned.detail;
    cloned.message = `${service.label}: ${service.state}.`;
  }
  return cloned;
}

export class SafeStartupService {
  private readonly startedAt: number;
  private readonly checks = new Map<string, StartupCheck>();
  private readonly services = new Map<string, StartupService>();
  private readonly dynamicServices = new Map<string, DynamicServiceProvider>();
  private readonly httpServiceIds = new Set<string>();
  private readonly capabilities = new Map<string, boolean>();
  private lastLoggedSignature = "";

  constructor(startedAt = Date.now()) {
    this.startedAt = startedAt;
  }

  setCheck(input: Omit<StartupCheck, "checkedAt"> & { checkedAt?: number }): StartupCheck {
    const check: StartupCheck = {
      ...input,
      checkedAt: input.checkedAt || Date.now(),
      detail: input.detail ? { ...input.detail } : undefined,
    };
    this.checks.set(check.id, check);
    return cloneCheck(check, true);
  }

  setCapability(id: string, available: boolean): void {
    this.capabilities.set(String(id || "").trim(), available === true);
  }

  expectHttpService(input: {
    id: string;
    label: string;
    required?: boolean;
    message?: string;
    detail?: Record<string, unknown>;
  }): void {
    this.httpServiceIds.add(input.id);
    this.setService({
      id: input.id,
      category: "http",
      label: input.label,
      state: "starting",
      required: input.required === true,
      message: input.message || `${input.label} is starting.`,
      detail: input.detail,
    });
  }

  setService(input: Omit<StartupService, "updatedAt"> & { updatedAt?: number }): StartupService {
    const existing = this.services.get(input.id);
    const service: StartupService = {
      ...existing,
      ...input,
      updatedAt: input.updatedAt || Date.now(),
      detail: input.detail ? { ...input.detail } : existing?.detail ? { ...existing.detail } : undefined,
    };
    this.services.set(service.id, service);
    return cloneService(service, true);
  }

  setDynamicServiceProvider(id: string, provider?: DynamicServiceProvider): void {
    if (!provider) {
      this.dynamicServices.delete(id);
      return;
    }
    this.dynamicServices.set(id, provider);
  }

  getSnapshot(options: { includeSensitive?: boolean } = {}): StartupStatusSnapshot {
    const includeSensitive = options.includeSensitive === true;
    const checks = Array.from(this.checks.values())
      .map((check) => cloneCheck(check, includeSensitive))
      .sort((left, right) => left.id.localeCompare(right.id));
    const services = this.materializeServices()
      .map((service) => cloneService(service, includeSensitive))
      .sort((left, right) => left.id.localeCompare(right.id));
    const mode = this.getMode(checks, services);
    const acceptingTraffic = services.some((service) =>
      this.httpServiceIds.has(service.id) && service.state === "running");
    const checkCounts: Record<StartupCheckState, number> = {
      pending: 0,
      ok: 0,
      warning: 0,
      error: 0,
      skipped: 0,
    };
    const serviceCounts: Record<StartupServiceState, number> = {
      starting: 0,
      running: 0,
      degraded: 0,
      unavailable: 0,
      disabled: 0,
      stopped: 0,
    };
    checks.forEach((check) => {
      checkCounts[check.state] += 1;
    });
    services.forEach((service) => {
      serviceCounts[service.state] += 1;
    });
    const missing = [
      ...checks
        .filter((check) => check.state === "warning" || check.state === "error")
        .map((check) => ({
          id: check.id,
          kind: "check" as const,
          state: check.state,
          message: check.message,
          remediation: check.remediation,
        })),
      ...services
        .filter((service) => service.state === "degraded" || service.state === "unavailable" || service.state === "stopped")
        .map((service) => ({
          id: service.id,
          kind: "service" as const,
          state: service.state,
          message: service.message,
          remediation: service.remediation,
        })),
    ];
    return {
      schema: "tsim-safe-startup-v1",
      version: 1,
      startedAt: this.startedAt,
      generatedAt: Date.now(),
      mode,
      ready: acceptingTraffic && (mode === "normal" || mode === "degraded"),
      acceptingTraffic,
      summary: {
        checks: checkCounts,
        services: serviceCounts,
      },
      capabilities: Object.fromEntries(
        Array.from(this.capabilities.entries()).filter(([id]) => id).sort(([left], [right]) => left.localeCompare(right)),
      ),
      missing,
      checks,
      services,
    };
  }

  getPublicSnapshot(): StartupStatusSnapshot {
    return this.getSnapshot({ includeSensitive: false });
  }

  logSummary(context = "status"): void {
    const snapshot = this.getSnapshot({ includeSensitive: true });
    const signature = JSON.stringify({
      mode: snapshot.mode,
      acceptingTraffic: snapshot.acceptingTraffic,
      missing: snapshot.missing.map((entry) => [entry.id, entry.state, entry.message]),
    });
    if (signature === this.lastLoggedSignature) return;
    this.lastLoggedSignature = signature;
    console.log(
      `[startup] ${context}: mode=${snapshot.mode} traffic=${snapshot.acceptingTraffic ? "available" : "unavailable"} checks=${snapshot.checks.length} services=${snapshot.services.length}`,
    );
    for (const entry of snapshot.missing) {
      const remediation = entry.remediation ? ` Action: ${entry.remediation}` : "";
      console.warn(`[startup] ${entry.state.toUpperCase()} ${entry.id}: ${entry.message}${remediation}`);
    }
  }

  private materializeServices(): StartupService[] {
    const materialized = new Map<string, StartupService>();
    this.services.forEach((service, id) => materialized.set(id, { ...service, detail: service.detail ? { ...service.detail } : undefined }));
    this.dynamicServices.forEach((provider, id) => {
      const base = materialized.get(id);
      if (!base) return;
      try {
        const dynamic = provider() || {};
        materialized.set(id, {
          ...base,
          ...dynamic,
          id: base.id,
          label: base.label,
          category: base.category,
          updatedAt: Number(dynamic.updatedAt) || Date.now(),
          detail: dynamic.detail ? { ...dynamic.detail } : base.detail ? { ...base.detail } : undefined,
        });
      } catch (error) {
        materialized.set(id, {
          ...base,
          state: base.required ? "unavailable" : "degraded",
          message: `Status probe failed: ${errorText(error)}`,
          updatedAt: Date.now(),
        });
      }
    });
    return Array.from(materialized.values());
  }

  private getMode(checks: StartupCheck[], services: StartupService[]): StartupMode {
    if (checks.some((check) => check.required && check.state === "error")) return "blocked";
    if (services.some((service) =>
      service.required && !this.httpServiceIds.has(service.id)
      && (service.state === "unavailable" || service.state === "stopped"))) {
      return "blocked";
    }

    const expectedHttp = services.filter((service) => this.httpServiceIds.has(service.id));
    if (expectedHttp.length) {
      const runningHttp = expectedHttp.some((service) => service.state === "running");
      const startingHttp = expectedHttp.some((service) => service.state === "starting");
      if (!runningHttp && startingHttp) return "starting";
      if (!runningHttp) return "blocked";
    }

    if (checks.some((check) => check.required && check.state === "pending")) return "starting";
    if (services.some((service) => service.required && service.state === "starting")) return "starting";
    if (checks.some((check) => check.state === "warning" || check.state === "error")) return "degraded";
    if (services.some((service) =>
      service.state === "degraded" || service.state === "unavailable" || service.state === "stopped")) {
      return "degraded";
    }
    return "normal";
  }
}

function probeDirectory(
  startup: SafeStartupService,
  input: {
    id: string;
    category: StartupCheck["category"];
    label: string;
    targetPath: string;
    required: boolean;
    create: boolean;
    writable: boolean;
  },
): boolean {
  const resolved = path.resolve(input.targetPath);
  let sourceProbe = "";
  let renamedProbe = "";
  let descriptor: number | undefined;
  try {
    if (input.create) fs.mkdirSync(resolved, { recursive: true });
    const stats = fs.statSync(resolved);
    if (!stats.isDirectory()) throw new Error("configured path is not a directory");
    fs.accessSync(resolved, fs.constants.R_OK | (input.writable ? fs.constants.W_OK : 0));
    if (input.writable) {
      const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      sourceProbe = path.join(resolved, `.tsim-startup-probe-${suffix}.tmp`);
      renamedProbe = path.join(resolved, `.tsim-startup-probe-${suffix}.ok`);
      descriptor = fs.openSync(sourceProbe, "wx", 0o600);
      fs.writeSync(descriptor, "tsim-safe-startup");
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = undefined;
      fs.renameSync(sourceProbe, renamedProbe);
      sourceProbe = "";
      if (fs.readFileSync(renamedProbe, "utf8") !== "tsim-safe-startup") {
        throw new Error("write verification returned unexpected content");
      }
      fs.unlinkSync(renamedProbe);
      renamedProbe = "";
    } else {
      fs.readdirSync(resolved, { withFileTypes: true });
    }
    startup.setCheck({
      id: input.id,
      category: input.category,
      label: input.label,
      state: "ok",
      required: input.required,
      message: input.writable
        ? `${input.label} is readable, writable, and supports atomic rename.`
        : `${input.label} is readable.`,
      detail: { path: resolved },
    });
    return true;
  } catch (error) {
    const code = errorCode(error);
    startup.setCheck({
      id: input.id,
      category: input.category,
      label: input.label,
      state: "error",
      required: input.required,
      message: `${input.label} failed validation${code ? ` (${code})` : ""}.`,
      remediation: input.writable
        ? "Restore access to the configured directory and verify that the account running TSim can create, rename, and delete files."
        : "Restore the configured directory and verify that the account running TSim has read access.",
      detail: { path: resolved, code, error: errorText(error) },
    });
    return false;
  } finally {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch {}
    }
    for (const candidate of [sourceProbe, renamedProbe]) {
      if (!candidate) continue;
      try { fs.unlinkSync(candidate); } catch {}
    }
  }
}

function probeDiskSpace(
  startup: SafeStartupService,
  input: {
    id: string;
    label: string;
    targetPath: string;
    required: boolean;
    reserveBytes: number;
    emergencyReserveBytes: number;
    statfsSync: (targetPath: string) => fs.StatsFs | fs.BigIntStatsFs;
  },
): "healthy" | "degraded" | "critical" | "unknown" {
  try {
    const availableBytes = availableBytesFromStat(input.statfsSync(input.targetPath));
    const detail = {
      path: path.resolve(input.targetPath),
      availableBytes,
      reserveBytes: input.reserveBytes,
      emergencyReserveBytes: input.emergencyReserveBytes,
    };
    if (availableBytes < input.emergencyReserveBytes) {
      startup.setCheck({
        id: input.id,
        category: "storage",
        label: input.label,
        state: "error",
        required: input.required,
        message: `${input.label} has only ${formatBytes(availableBytes)} free; the emergency floor is ${formatBytes(input.emergencyReserveBytes)}.`,
        remediation: "Free disk space before enabling persistent TSim services. Existing files are left untouched.",
        detail,
      });
      return "critical";
    }
    if (availableBytes < input.reserveBytes) {
      startup.setCheck({
        id: input.id,
        category: "storage",
        label: input.label,
        state: "warning",
        required: input.required,
        message: `${input.label} has ${formatBytes(availableBytes)} free; normal writes are protected below ${formatBytes(input.reserveBytes)}.`,
        remediation: "Free disk space. Critical writes remain protected by the emergency reserve.",
        detail,
      });
      return "degraded";
    }
    startup.setCheck({
      id: input.id,
      category: "storage",
      label: input.label,
      state: "ok",
      required: input.required,
      message: `${input.label} has ${formatBytes(availableBytes)} free.`,
      detail,
    });
    return "healthy";
  } catch (error) {
    const code = errorCode(error);
    startup.setCheck({
      id: input.id,
      category: "storage",
      label: input.label,
      state: "warning",
      required: false,
      message: `${input.label} free space could not be measured${code ? ` (${code})` : ""}.`,
      remediation: "Check disk capacity manually; TSim will keep per-write low-space protection enabled.",
      detail: { path: path.resolve(input.targetPath), code, error: errorText(error) },
    });
    return "unknown";
  }
}

function probeRequiredFiles(
  startup: SafeStartupService,
  rootPath: string,
  relativeFiles: string[],
): boolean {
  const root = path.resolve(rootPath);
  const missing: string[] = [];
  for (const relativeFile of relativeFiles) {
    const target = path.resolve(root, relativeFile);
    const withinRoot = target === root || target.startsWith(root + path.sep);
    if (!withinRoot) {
      missing.push(relativeFile);
      continue;
    }
    try {
      if (!fs.statSync(target).isFile()) missing.push(relativeFile);
      else fs.accessSync(target, fs.constants.R_OK);
    } catch {
      missing.push(relativeFile);
    }
  }
  startup.setCheck({
    id: "assets:required-files",
    category: "assets",
    label: "Required TSim program files",
    state: missing.length ? "error" : "ok",
    required: true,
    message: missing.length
      ? `Required TSim program files are missing or unreadable: ${missing.join(", ")}.`
      : `All ${relativeFiles.length} required TSim program files are readable.`,
    remediation: missing.length
      ? "Restore a complete TSim legacy/program directory before restarting."
      : undefined,
    detail: { root, requiredFiles: [...relativeFiles], missing },
  });
  return missing.length === 0;
}

export function runSafeStartupPreflight(
  startup: SafeStartupService,
  options: SafeStartupPreflightOptions,
): SafeStartupPreflightResult {
  const reserveBytes = readNonNegativeNumber(
    options.reserveBytes ?? process.env.TSIM_STORAGE_RESERVE_BYTES,
    DEFAULT_STORAGE_RESERVE_BYTES,
  );
  const emergencyReserveBytes = Math.min(
    reserveBytes,
    readNonNegativeNumber(
      options.emergencyReserveBytes ?? process.env.TSIM_STORAGE_EMERGENCY_RESERVE_BYTES,
      DEFAULT_STORAGE_EMERGENCY_RESERVE_BYTES,
    ),
  );
  const statfsSync = options.statfsSync || ((targetPath: string) => fs.statfsSync(targetPath, { bigint: true }));

  let dataRootUsable = probeDirectory(startup, {
    id: "path:data-root",
    category: "storage",
    label: "TSim data directory",
    targetPath: options.dataRoot,
    required: true,
    create: true,
    writable: true,
  });
  let usersRootUsable = probeDirectory(startup, {
    id: "path:users-root",
    category: "storage",
    label: "User data directory",
    targetPath: options.usersRoot,
    required: false,
    create: true,
    writable: false,
  });
  let legacyRootUsable = probeDirectory(startup, {
    id: "path:legacy-root",
    category: "assets",
    label: "TSim program files",
    targetPath: options.legacyRoot,
    required: true,
    create: false,
    writable: false,
  });
  if (legacyRootUsable && Array.isArray(options.requiredLegacyFiles) && options.requiredLegacyFiles.length) {
    legacyRootUsable = probeRequiredFiles(startup, options.legacyRoot, options.requiredLegacyFiles);
  } else if (!options.requiredLegacyFiles?.length) {
    startup.setCheck({
      id: "assets:required-files",
      category: "assets",
      label: "Required TSim program files",
      state: "skipped",
      required: false,
      message: "No individual program files were configured for startup validation.",
    });
  } else {
    startup.setCheck({
      id: "assets:required-files",
      category: "assets",
      label: "Required TSim program files",
      state: "skipped",
      required: false,
      message: "Program-file validation was skipped because the program directory is unavailable.",
    });
  }

  if (dataRootUsable) {
    const dataDisk = probeDiskSpace(startup, {
      id: "disk:data-root",
      label: "TSim data disk",
      targetPath: options.dataRoot,
      required: true,
      reserveBytes,
      emergencyReserveBytes,
      statfsSync,
    });
    if (dataDisk === "critical") dataRootUsable = false;
  } else {
    startup.setCheck({
      id: "disk:data-root",
      category: "storage",
      label: "TSim data disk",
      state: "skipped",
      required: false,
      message: "Disk-space validation was skipped because the data directory is unavailable.",
    });
  }

  if (usersRootUsable) {
    const usersDisk = probeDiskSpace(startup, {
      id: "disk:users-root",
      label: "User data disk",
      targetPath: options.usersRoot,
      required: false,
      reserveBytes,
      emergencyReserveBytes,
      statfsSync,
    });
    if (usersDisk === "critical") usersRootUsable = false;
  } else {
    startup.setCheck({
      id: "disk:users-root",
      category: "storage",
      label: "User data disk",
      state: "skipped",
      required: false,
      message: "Disk-space validation was skipped because the user data directory is unavailable.",
    });
  }

  startup.setCapability("persistent-server-state", dataRootUsable);
  startup.setCapability("user-files", usersRootUsable);
  startup.setCapability("legacy-apps", legacyRootUsable);
  startup.setService({
    id: "storage:data",
    category: "storage",
    label: "Persistent server state",
    state: dataRootUsable ? "running" : "unavailable",
    required: true,
    message: dataRootUsable
      ? "Persistent server state is available."
      : "Persistent server state is unavailable; only startup diagnostics can run.",
    remediation: dataRootUsable ? undefined : "Repair the configured data directory and restart TSim.",
  });
  startup.setService({
    id: "storage:users",
    category: "storage",
    label: "User files",
    state: usersRootUsable ? "running" : "unavailable",
    required: false,
    message: usersRootUsable
      ? "User file storage is mounted; individual writes keep their own durability checks."
      : "User file storage is unavailable; file and roll-log persistence is disabled.",
    remediation: usersRootUsable ? undefined : "Repair the configured users directory and restart TSim.",
  });
  startup.setService({
    id: "core:legacy-apps",
    category: "core",
    label: "TSim program files",
    state: legacyRootUsable ? "running" : "unavailable",
    required: true,
    message: legacyRootUsable
      ? "TSim program files are available."
      : "TSim program files are unavailable; only startup diagnostics can run.",
    remediation: legacyRootUsable ? undefined : "Restore the configured legacy/program directory and restart TSim.",
  });

  return {
    dataRootUsable,
    usersRootUsable,
    legacyRootUsable,
    applicationReady: dataRootUsable && legacyRootUsable,
  };
}

export function planStartupPorts(
  startup: SafeStartupService,
  requests: StartupPortRequest[],
): StartupPortPlan[] {
  const claimed = new Map<number, string>();
  return requests.map((request) => {
    let enabled = Number.isInteger(request.port) && request.port >= 0 && request.port <= 65535;
    let reason = "";
    if (!enabled) {
      reason = `Port ${String(request.port)} is outside the valid range 0-65535.`;
    } else if (request.port !== 0 && claimed.has(request.port)) {
      enabled = false;
      reason = `Port ${request.port} is already assigned to ${claimed.get(request.port)}.`;
    } else {
      if (request.port !== 0) claimed.set(request.port, request.label);
    }
    startup.setCheck({
      id: `port:${request.id}`,
      category: "network",
      label: `${request.label} port`,
      state: enabled ? "ok" : "error",
      required: false,
      message: enabled ? `${request.label} will bind port ${request.port}.` : reason,
      remediation: enabled ? undefined : "Choose a distinct, valid port and restart TSim.",
      detail: { port: request.port },
    });
    return { ...request, enabled, reason };
  });
}

export function createTrackedHttpServer(
  requestListener: RequestListener,
  startup: SafeStartupService,
  plan: StartupPortPlan,
): HttpServer {
  const server = http.createServer(requestListener);
  let listened = false;
  startup.expectHttpService({
    id: plan.id,
    label: plan.label,
    detail: { configuredPort: plan.port },
  });

  const markUnavailable = (error: unknown) => {
    const code = errorCode(error);
    const occupied = code === "EADDRINUSE";
    startup.setService({
      id: plan.id,
      category: "http",
      label: plan.label,
      state: "unavailable",
      required: false,
      message: occupied
        ? `${plan.label} could not bind port ${plan.port} because it is already in use.`
        : `${plan.label} could not listen on port ${plan.port}: ${errorText(error)}`,
      remediation: occupied
        ? `Stop the other process using port ${plan.port}, or configure another port.`
        : "Check the configured port and operating-system network permissions.",
      detail: { configuredPort: plan.port, code },
    });
    startup.setCapability(plan.id, false);
    startup.logSummary("listener failure");
  };

  server.once("listening", () => {
    listened = true;
    const address = server.address();
    const actualPort = address && typeof address === "object" ? address.port : plan.port;
    startup.setService({
      id: plan.id,
      category: "http",
      label: plan.label,
      state: "running",
      required: false,
      message: `${plan.label} is listening on port ${actualPort}.`,
      detail: { configuredPort: plan.port, actualPort },
    });
    startup.setCapability(plan.id, true);
    console.log(`[startup] ${plan.label} listening on port ${actualPort}`);
    startup.logSummary("listener ready");
  });
  server.on("error", markUnavailable);
  server.on("close", () => {
    if (!listened) return;
    startup.setService({
      id: plan.id,
      category: "http",
      label: plan.label,
      state: "stopped",
      required: false,
      message: `${plan.label} has stopped accepting connections.`,
      remediation: "Restart TSim if this stop was not requested.",
      detail: { configuredPort: plan.port },
    });
    startup.setCapability(plan.id, false);
  });

  if (!plan.enabled) {
    markUnavailable(new Error(plan.reason || "Port is disabled by startup validation."));
    return server;
  }
  try {
    if (plan.host) server.listen(plan.port, plan.host);
    else server.listen(plan.port);
  } catch (error) {
    markUnavailable(error);
  }
  return server;
}

export async function probeExternalHttpService(
  startup: SafeStartupService,
  input: {
    id: string;
    label: string;
    url: string;
    timeoutMs?: number;
    required?: boolean;
    fetchImpl?: typeof fetch;
  },
): Promise<boolean> {
  const timeoutMs = Math.max(250, Math.min(15_000, Math.floor(Number(input.timeoutMs) || 2500)));
  const fetchImpl = input.fetchImpl || globalThis.fetch;
  startup.setService({
    id: input.id,
    category: "external",
    label: input.label,
    state: "starting",
    required: input.required === true,
    message: `${input.label} connectivity is being checked.`,
    detail: { url: input.url, timeoutMs },
  });
  if (typeof fetchImpl !== "function") {
    startup.setService({
      id: input.id,
      category: "external",
      label: input.label,
      state: "unavailable",
      required: input.required === true,
      message: `${input.label} could not be checked because fetch is unavailable.`,
      remediation: "Use a supported Node.js runtime or disable this integration.",
      detail: { url: input.url },
    });
    return false;
  }

  const AbortControllerType = (globalThis as any).AbortController as (new () => AbortController) | undefined;
  const controller = AbortControllerType ? new AbortControllerType() : null;
  let timedOut = false;
  let timeoutHandle: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      try { controller?.abort(); } catch {}
      reject(new Error("EXTERNAL_PROBE_TIMEOUT"));
    }, timeoutMs);
  });
  try {
    const response = await Promise.race([
      fetchImpl(input.url, {
        method: "HEAD",
        redirect: "manual",
        ...(controller ? { signal: controller.signal } : {}),
      }),
      timeout,
    ]);
    const reachable = response.status < 500;
    startup.setService({
      id: input.id,
      category: "external",
      label: input.label,
      state: reachable ? "running" : "degraded",
      required: input.required === true,
      message: reachable
        ? `${input.label} is reachable (HTTP ${response.status}).`
        : `${input.label} responded with HTTP ${response.status}.`,
      remediation: reachable ? undefined : "Check the external service and network path; TSim continues without it.",
      detail: { url: input.url, statusCode: response.status },
    });
    startup.logSummary("external probe");
    return reachable;
  } catch (error) {
    const code = errorCode(error);
    startup.setService({
      id: input.id,
      category: "external",
      label: input.label,
      state: "unavailable",
      required: input.required === true,
      message: timedOut
        ? `${input.label} did not respond within ${timeoutMs} ms.`
        : `${input.label} connectivity failed${code ? ` (${code})` : ""}.`,
      remediation: "Check DNS, routing, firewall, and the external service. TSim continues without this integration.",
      detail: { url: input.url, code, error: errorText(error), timeoutMs },
    });
    startup.logSummary("external probe");
    return false;
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}
