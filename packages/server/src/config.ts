/**
 * Configuration loader for TSim Server
 *
 * Loads config from config.json file only.
 */

import fs from "fs";
import { randomBytes } from "crypto";
import path from "path";
import {
  DeploymentProfileId,
  normalizeDeploymentProfileId,
} from "./services/deploymentProfile";

export interface ServerConfig {
  accountStore?: boolean;
  network?: { mode: string; playerHost: string; adminHost: string; playerUrl?: string; adminUrl?: string };
  // Product focus. Missing values preserve the historical VTT behavior.
  deploymentProfile: DeploymentProfileId;

  // Server ports
  playerPort: number;
  gmPort: number;

  browserRequests?: {
    origins: string;
    originPairs: string;
    enforce: string;
  };

  // Authentication
  gmPassword: string;
  defaultGmName: string;

  // Paths (relative to config file location or absolute)
  legacyRoot: string;
  dataRoot: string;
  usersRoot: string;  // User home directories (Linux-style, with public_html)
  rollLogSegmentsOnDeniedAppend?: boolean;

  // Google Drive VellumOS mount
  googleDrive: {
    enabled: boolean;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    rootFolderName: string;
  };

  // UDP entropy source
  udpRng: {
    enabled: boolean;
    host: string;
    port: number;
    localPort: number;
    timeoutMs: number;
    blockSize: number;
    bufferTarget: number;
  };

  // Audio entropy source
  audioEntropy: {
    autoStart: boolean;
    deviceId: number;  // -1 for default device
  };

  // Per-roll verifiable commit/reveal entropy
  verifiableEntropy: {
    enabled: boolean;
    required: boolean;
      minSources: number;
      minExternalSources: number;
      allowDegradedSlFallback: boolean;
      allowCryptoOnlyFallback: boolean;
      minAudioQualityToCount: string;
      serverSeedSourceMode: string;
      serverAudioFallbackMode: string;
      commitTimeoutMs: number;
      revealTimeoutMs: number;
      maxRounds: number;
      contributionBytes: number;
      agents: Array<{ id: string; publicKey: string; enabled?: boolean; role?: string; assurance?: string }>;
  };
}

let loadedConfig: ServerConfig | null = null;
let configDir: string = process.cwd();

export function requireAdminPassword(value: unknown): asserts value is string {
  if (typeof value !== "string" || !value.trim() || /^(?:admin$|changeme|change-this)/i.test(value.trim())) {
    throw new Error("A private administrator password is required. Run npm run setup:tsim.");
  }
}

// Keep the signing key across restarts, separate from SL credentials and session rotation.
export function loadSessionSecret(root: string): string {
  const dir = path.join(root, "auth");
  const file = path.join(dir, "session-signing.key");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 });
  }
  const key = fs.readFileSync(file, "utf8");
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error("Invalid session signing key. Restore it from backup.");
  return key;
}

/**
 * Load configuration from config.json file
 * Environment variables override file values
 */
export function loadConfig(configPath?: string): ServerConfig {
  if (loadedConfig) {
    return loadedConfig;
  }

  // Get the directory of the running script (works with bundled code)
  const scriptDir = path.dirname(process.argv[1] || process.cwd());

  // Try to find config.json - prioritize scriptDir (where server.js is located)
  const environmentConfigPath = String(process.env.TSIM_CONFIG_PATH || "").trim();
  const searchPaths = configPath
    ? [configPath]
    : environmentConfigPath
      ? [path.resolve(environmentConfigPath)]
      : [
          path.join(scriptDir, "config.json"),
          path.join(process.cwd(), "config.json"),
        ];

  let fileConfig: Record<string, unknown> = {};
  let configFound = false;

  for (const searchPath of searchPaths) {
    try {
      if (fs.existsSync(searchPath)) {
        const content = fs.readFileSync(searchPath, "utf-8").replace(/^\uFEFF/, "");
        fileConfig = JSON.parse(content);
        configDir = path.dirname(path.resolve(searchPath));
        console.log("[config] Settings loaded");
        configFound = true;
        break;
      }
    } catch (err) {
      console.warn("[config] Unable to load settings");
    }
  }

  if (!configFound) {
    console.log(`[config] No config.json found, using defaults`);
  }

  // Build config explicitly - no spread operator tricks
  const fileUdpRng = (fileConfig.udpRng || {}) as Record<string, unknown>;
  const fileAudioEntropy = (fileConfig.audioEntropy || {}) as Record<string, unknown>;
  const fileVerifiableEntropy = (fileConfig.verifiableEntropy || {}) as Record<string, unknown>;
  const fileGoogleDrive = (fileConfig.googleDrive || {}) as Record<string, unknown>;
  const fileBrowserRequests = (fileConfig.browserRequests || {}) as Record<string, unknown>;

  // Parse port values - handle both number and string
  const parsePort = (val: unknown, defaultVal: number): number => {
    if (typeof val === "number") return val;
    if (typeof val === "string") {
      const parsed = parseInt(val, 10);
      if (!isNaN(parsed)) return parsed;
    }
    return defaultVal;
  };

  const network = fileConfig.network as ServerConfig["network"];
  if (network) {
    const { mode, playerHost, adminHost } = network;
    if (!["local","lan","custom","caddy"].includes(mode) ||
        ![playerHost,adminHost].every(require("node:net").isIPv4) ||
        (mode !== "custom" && adminHost !== "127.0.0.1") ||
        (["local","caddy"].includes(mode) && playerHost !== "127.0.0.1"))
      throw Error("Invalid listener settings");
  }
  const config: ServerConfig = {
    deploymentProfile: normalizeDeploymentProfileId(
      process.env.TSIM_DEPLOYMENT_PROFILE || fileConfig.deploymentProfile,
    ),
    playerPort: parsePort(fileConfig.playerPort, 8081),
    gmPort: parsePort(fileConfig.gmPort, 8082),
    browserRequests: {
      origins: typeof fileBrowserRequests.origins === "string" ? fileBrowserRequests.origins : "",
      originPairs: typeof fileBrowserRequests.originPairs === "string" ? fileBrowserRequests.originPairs : "",
      enforce: typeof fileBrowserRequests.enforce === "string" ? fileBrowserRequests.enforce : "",
    },
    accountStore: fileConfig.accountStore === true,
    network,
    gmPassword: fileConfig.accountStore !== true && typeof fileConfig.gmPassword === "string" ? fileConfig.gmPassword : "",
    defaultGmName: typeof fileConfig.defaultGmName === "string" ? fileConfig.defaultGmName : "SL",
    legacyRoot: typeof fileConfig.legacyRoot === "string" ? fileConfig.legacyRoot : "./legacy",
    dataRoot: typeof fileConfig.dataRoot === "string" ? fileConfig.dataRoot : "./data",
    usersRoot: typeof fileConfig.usersRoot === "string" ? fileConfig.usersRoot : "./users",
    rollLogSegmentsOnDeniedAppend: fileConfig.rollLogSegmentsOnDeniedAppend === true,
    googleDrive: {
      enabled: typeof fileGoogleDrive.enabled === "boolean" ? fileGoogleDrive.enabled : false,
      clientId: typeof fileGoogleDrive.clientId === "string" ? fileGoogleDrive.clientId : "",
      clientSecret: typeof fileGoogleDrive.clientSecret === "string" ? fileGoogleDrive.clientSecret : "",
      redirectUri: typeof fileGoogleDrive.redirectUri === "string" ? fileGoogleDrive.redirectUri : "",
      rootFolderName: typeof fileGoogleDrive.rootFolderName === "string" ? fileGoogleDrive.rootFolderName : "VellumOS",
    },
    udpRng: {
      enabled: typeof fileUdpRng.enabled === "boolean" ? fileUdpRng.enabled : false,
      host: typeof fileUdpRng.host === "string" ? fileUdpRng.host : "127.0.0.1",
      port: typeof fileUdpRng.port === "number" ? fileUdpRng.port : 90,
      localPort: typeof fileUdpRng.localPort === "number" ? fileUdpRng.localPort : 91,
      timeoutMs: typeof fileUdpRng.timeoutMs === "number" ? fileUdpRng.timeoutMs : 1000,
      blockSize: typeof fileUdpRng.blockSize === "number" ? fileUdpRng.blockSize : 64,
      bufferTarget: typeof fileUdpRng.bufferTarget === "number" ? fileUdpRng.bufferTarget : 512,
    },
    audioEntropy: {
      autoStart: typeof fileAudioEntropy.autoStart === "boolean" ? fileAudioEntropy.autoStart : false,
      deviceId: typeof fileAudioEntropy.deviceId === "number" ? fileAudioEntropy.deviceId : -1,
    },
    verifiableEntropy: {
      enabled: typeof fileVerifiableEntropy.enabled === "boolean" ? fileVerifiableEntropy.enabled : false,
      required: typeof fileVerifiableEntropy.required === "boolean" ? fileVerifiableEntropy.required : false,
      minSources: typeof fileVerifiableEntropy.minSources === "number" ? fileVerifiableEntropy.minSources : 2,
      minExternalSources: typeof fileVerifiableEntropy.minExternalSources === "number" ? fileVerifiableEntropy.minExternalSources : 1,
      allowDegradedSlFallback: typeof fileVerifiableEntropy.allowDegradedSlFallback === "boolean" ? fileVerifiableEntropy.allowDegradedSlFallback : false,
      allowCryptoOnlyFallback: typeof fileVerifiableEntropy.allowCryptoOnlyFallback === "boolean" ? fileVerifiableEntropy.allowCryptoOnlyFallback : false,
      minAudioQualityToCount: typeof fileVerifiableEntropy.minAudioQualityToCount === "string" ? fileVerifiableEntropy.minAudioQualityToCount : "none",
      serverSeedSourceMode: typeof fileVerifiableEntropy.serverSeedSourceMode === "string" ? fileVerifiableEntropy.serverSeedSourceMode : "crypto-plus-audio-preferred",
      serverAudioFallbackMode: typeof fileVerifiableEntropy.serverAudioFallbackMode === "string" ? fileVerifiableEntropy.serverAudioFallbackMode : "progressive",
      commitTimeoutMs: typeof fileVerifiableEntropy.commitTimeoutMs === "number" ? fileVerifiableEntropy.commitTimeoutMs : 1000,
      revealTimeoutMs: typeof fileVerifiableEntropy.revealTimeoutMs === "number" ? fileVerifiableEntropy.revealTimeoutMs : 1000,
      maxRounds: typeof fileVerifiableEntropy.maxRounds === "number" ? fileVerifiableEntropy.maxRounds : 3,
      contributionBytes: typeof fileVerifiableEntropy.contributionBytes === "number" ? fileVerifiableEntropy.contributionBytes : 32,
      agents: Array.isArray(fileVerifiableEntropy.agents)
        ? fileVerifiableEntropy.agents.filter((agent): agent is { id: string; publicKey: string; enabled?: boolean; role?: string; assurance?: string } => {
            return !!agent && typeof agent === "object" && typeof (agent as any).id === "string" && typeof (agent as any).publicKey === "string";
          })
        : [],
    },
  };

  console.log(
    `[config] deploymentProfile=${config.deploymentProfile}, playerPort=${config.playerPort}, gmPort=${config.gmPort}`,
  );
  loadedConfig = config;
  return config;
}

/**
 * Resolve a path relative to the config file location
 */
export function resolveConfigPath(relativePath: string): string {
  if (path.isAbsolute(relativePath)) {
    return relativePath;
  }
  return path.resolve(configDir, relativePath);
}

/**
 * Get the directory containing the config file
 */
export function getConfigDir(): string {
  return configDir;
}
