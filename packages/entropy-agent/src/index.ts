#!/usr/bin/env node
import crypto from "crypto";
import childProcess from "child_process";
import fs from "fs";
import http from "http";
import https from "https";
import os from "os";
import path from "path";
import { type ClientOptions, WebSocket } from "ws";
import {
  buildEntropyCommitment,
  normalizePublicKeyPem,
  publicKeyFingerprint,
  signCanonical,
  generateDualKeys,
  verifyCanonical,
} from "../../shared/src/index";

type AgentConfig = {
  agentId: string;
  publicKey: string;
  privateKey: string;
  serverUrl?: string;
  seedSourceMode?: AgentSeedSourceMode | string;
  audioFallbackMode?: AgentAudioFallbackMode | string;
  minimumAudioQualityToCount?: AudioQualityThreshold | string;
  contributionBytes?: number;
  reconnectDelayMs?: number;
  allowInsecureTls?: boolean;
  allowPrivateTlsAutoTrust?: boolean;
  caFile?: string;
  trustedServerFingerprint?: string;
  pairedAt?: string;
  pairingId?: string;
  agentLabel?: string;
  pairedServerUrl?: string;
  nodeAudioAutoStart?: boolean;
  nodeAudioDeviceId?: number;
  nodeAudioDeviceName?: string;
  configPath?: string;
  privateTlsFallbackActive?: boolean;
  notReady?: boolean;
};

type AgentSeedSourceMode = "crypto-plus-audio-preferred" | "crypto-only" | "audio-required";
type AgentAudioFallbackMode = "progressive" | "usable-only" | "good-only";
type AudioQuality = "none" | "warming-up" | "weak" | "usable" | "good";
type AudioQualityThreshold = "none" | "weak" | "usable" | "good";

type PendingContribution = {
  rollId: string;
  roundIndex: number;
  requestHash: string;
  nonce: string;
  seed: Buffer;
  commitBody: Record<string, unknown>;
  commitSignature: string;
  createdAt: number;
  entropySources: string;
  entropyMetadata: EntropyContributionMetadata;
};

type EntropyContributionMetadata = {
  entropySources: string;
  seedPolicy: {
    seedSourceMode: AgentSeedSourceMode;
    audioFallbackMode: AgentAudioFallbackMode;
    minimumAudioQualityToCount: AudioQualityThreshold;
  };
  fallbackTier: "audio-good" | "audio-usable" | "audio-weak" | "crypto-only" | "not-ready";
  audioQuality: AudioQuality;
  audioEntropyStats: Record<string, unknown> | null;
  audioRmsPercent: number;
  audioVolumeAverage: number;
  audioNoisePercent: number;
  audioQualityPaused: boolean;
  audioBufferedBytes: number;
  audioBytesReceived: number;
  audioMixed: boolean;
};

type EntropyMixResult = {
  seed: Buffer;
  entropySources: string;
  entropyMetadata: EntropyContributionMetadata;
  notReadyReason?: string;
};

type NodeAudioAttempt = {
  deviceId: number;
  deviceName: string;
  hostAPIName: string;
  channelCount: number;
  sampleRate: number;
  sampleFormat: number;
  sampleKind: "pcm16" | "float32";
  label: string;
};

type DiagnosticAttempt = {
  url: string;
  mode: "normal" | "private-wss";
  opened: boolean;
  accepted: boolean;
  closeCode?: number;
  closeReason?: string;
  error?: string;
  serverFingerprint?: string;
  serverError?: string;
  retry?: "wss" | "private-wss";
  durationMs: number;
};

type DiagnosticResult = {
  version: string;
  agentId: string;
  agentFingerprint: string;
  initialUrl: string;
  normalizedUrl: string;
  finalUrl: string;
  accepted: boolean;
  transportOk: boolean;
  serverAuthRejected: boolean;
  attempts: DiagnosticAttempt[];
  summary: string;
  recommendation: string;
};

const DEFAULT_CONFIG = "entropy-agent.json";
const SERVER_URL_HINT = "wss://YOUR-TSIM-HOST:8082/api/entropy/agent";
const AGENT_VERSION = "0.2.4";
const PRIVATE_TLS_RETRY_ERROR = "TLS_PRIVATE_WSS_RETRY";
const WS_TO_WSS_RETRY_ERROR = "WS_TO_WSS_RETRY";
const DEFAULT_SEED_SOURCE_MODE: AgentSeedSourceMode = "crypto-plus-audio-preferred";
const DEFAULT_AUDIO_FALLBACK_MODE: AgentAudioFallbackMode = "progressive";
const DEFAULT_MINIMUM_AUDIO_QUALITY_TO_COUNT: AudioQualityThreshold = "none";

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] || "help";

  if (command === "init") {
    initAgent(args);
    return;
  }
  if (command === "connect") {
    await connectAgent(args);
    return;
  }
  if (command === "pair") {
    await pairAgent(args);
    return;
  }
  if (command === "diagnose" || command === "doctor") {
    await diagnoseAgent(args);
    return;
  }
  if (command === "audio-diagnose" || command === "audio-doctor") {
    printNodeAudioDiagnostics();
    return;
  }
  if (command === "debug-report" || command === "support-report") {
    await writeOrUploadSupportReport(args);
    return;
  }
  if (command === "web") {
    startWebGui(args);
    return;
  }
  if (command === "status") {
    printStatus(args);
    return;
  }
  if (command === "version") {
    console.log(`TSim entropy agent ${AGENT_VERSION}`);
    return;
  }
  printHelp();
}

function initAgent(args: ParsedArgs): void {
  const configPath = path.resolve(String(args.config || DEFAULT_CONFIG));
  if (fs.existsSync(configPath) && !args.force) {
    throw new Error(`${configPath} exists. Use --force to replace it.`);
  }

  const agentId = String(args.id || `agent-${crypto.randomBytes(4).toString("hex")}`);
  const config = createAgentConfig(agentId, requireServerUrl(args.server, "--server"));
  config.contributionBytes = normalizeInt(args.bytes, 32, 32, 4096);
  config.reconnectDelayMs = normalizeInt(args.reconnectDelayMs, 2000, 250, 60000);
  config.allowInsecureTls = args.allowInsecureTls === true || args.insecure === true;
  config.allowPrivateTlsAutoTrust = args.noPrivateTlsAutoTrust === true ? false : true;
  if (args.caFile) config.caFile = String(args.caFile);

  writeAgentConfig(configPath, config, args.force === true);
  console.log(`Created ${configPath}`);
  console.log(`Agent id: ${config.agentId}`);
  console.log("Register this public key in server config verifiableEntropy.agents[]:");
  console.log(config.publicKey.trim());
}

function createAgentConfig(agentId: string, serverUrl: string): AgentConfig {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  return {
    agentId,
    ...(process.env.TSIM_PQ_ENTROPY === "1" ? generateDualKeys() : {
      publicKey: publicKey.export({ type: "spki", format: "pem" }).toString().trim(),
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString().trim(),
    }),
    serverUrl: toWebSocketUrl(requireServerUrl(serverUrl, "serverUrl")),
    contributionBytes: 32,
    reconnectDelayMs: 2000,
    seedSourceMode: DEFAULT_SEED_SOURCE_MODE,
    audioFallbackMode: DEFAULT_AUDIO_FALLBACK_MODE,
    minimumAudioQualityToCount: DEFAULT_MINIMUM_AUDIO_QUALITY_TO_COUNT,
    allowInsecureTls: false,
    allowPrivateTlsAutoTrust: true,
  };
}

function writeAgentConfig(configPath: string, config: AgentConfig, force: boolean): void {
  if (fs.existsSync(configPath) && !force) {
    throw new Error(`${configPath} exists. Use --force to replace it.`);
  }
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const { configPath: _configPath, privateTlsFallbackActive: _privateTlsFallbackActive, ...persisted } = config;
  fs.writeFileSync(configPath, `${JSON.stringify(persisted, null, 2)}\n`, { mode: 0o600 });
}

async function connectAgent(args: ParsedArgs): Promise<void> {
  const config = loadConfig(args);
  if (args.allowInsecureTls === true || args.insecure === true) config.allowInsecureTls = true;
  if (args.noPrivateTlsAutoTrust === true) config.allowPrivateTlsAutoTrust = false;
  if (args.caFile) config.caFile = String(args.caFile);
  const serverUrl = toWebSocketUrl(requireServerUrl(args.server || config.serverUrl, "serverUrl"));
  const reconnectDelayMs = normalizeInt(args.reconnectDelayMs ?? config.reconnectDelayMs, 2000, 250, 60000);

  console.log(`Connecting ${config.agentId} to ${serverUrl}`);
  console.log(`TSim entropy agent ${AGENT_VERSION}`);
  console.log(`Fingerprint: ${publicKeyFingerprint(config.publicKey)}`);
  if (isWssUrl(serverUrl) && config.allowInsecureTls) {
    console.warn("[entropy-agent] WARNING: TLS certificate verification is disabled for this connection.");
  }
  if (isWssUrl(serverUrl) && config.caFile) {
    console.log(`[entropy-agent] TLS CA file: ${path.resolve(config.caFile)}`);
  }
  let stopped = false;
  const stop = () => {
    stopped = true;
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  while (!stopped) {
    try {
      await connectOnceWithPrivateTlsFallback(serverUrl, config, () => stopped);
    } catch (error) {
      if (!stopped) console.warn(`[entropy-agent] ${messageOf(error)}`);
    }
    if (!stopped) await delay(reconnectDelayMs);
  }
}

async function pairAgent(args: ParsedArgs): Promise<void> {
  const configPath = path.resolve(String(args.config || DEFAULT_CONFIG));
  let config: AgentConfig;
  if (fs.existsSync(configPath)) {
    config = normalizeAgentConfig(JSON.parse(fs.readFileSync(configPath, "utf8")), configPath);
  } else {
    config = null as any;
  }
  const serverUrl = toWebSocketUrl(requireServerUrl(args.server || config?.serverUrl, "--server"));
  if (config) {
    config.serverUrl = serverUrl;
  } else {
    const safeHost = sanitizeAgentId(os.hostname?.() || "pc") || crypto.randomBytes(4).toString("hex");
    config = createAgentConfig(`agent-${safeHost}-${crypto.randomBytes(4).toString("hex")}`, serverUrl);
    config.configPath = configPath;
  }
  if (args.allowInsecureTls === true || args.insecure === true) config.allowInsecureTls = true;
  if (args.noPrivateTlsAutoTrust === true) config.allowPrivateTlsAutoTrust = false;
  if (args.caFile) config.caFile = String(args.caFile);
  const result = await claimPairing(config, {
    pairingSecret: String(args.pairing || args.code || ""),
    serverUrl,
    label: String(args.label || ""),
  });
  config.agentId = String(result.agentId || config.agentId);
  config.serverUrl = serverUrl;
  config.agentLabel = String(result.label || args.label || config.agentLabel || "");
  config.pairedAt = new Date().toISOString();
  config.pairingId = result.pairing?.pairingId || config.pairingId;
  config.pairedServerUrl = serverUrl;
  if (result.serverPublicKeyFingerprint) {
    config.trustedServerFingerprint = String(result.serverPublicKeyFingerprint);
  }
  writeAgentConfig(configPath, config, true);
  console.log(`Paired ${config.agentId} with TSim`);
  console.log(`Fingerprint: ${publicKeyFingerprint(config.publicKey)}`);
  console.log(`Server key: ${config.trustedServerFingerprint || "-"}`);
  if (args.connect === true) {
    await connectAgent({ ...args, config: configPath, server: serverUrl, _: ["connect"] });
  }
}

async function claimPairing(config: AgentConfig, input: { pairingSecret: string; serverUrl: string; label?: string }): Promise<any> {
  const pairingSecret = String(input.pairingSecret || "").trim();
  if (!pairingSecret) throw new Error("Pairing code is required");
  const selfTest = {
    type: "entropy-agent.self-test",
    agentId: config.agentId,
    publicKey: config.publicKey,
    createdAt: new Date().toISOString(),
    agentVersion: AGENT_VERSION,
  };
  const body = {
    pairingSecret,
    publicKey: config.publicKey,
    agentId: config.agentId,
    agentLabel: String(input.label || config.agentLabel || config.agentId || "").trim(),
    agentVersion: AGENT_VERSION,
    selfTest,
    selfTestSignature: signCanonical(config.privateKey, selfTest),
  };
  try {
    return await postJson(toEntropyPairClaimUrl(input.serverUrl), body, config);
  } catch (error) {
    if (shouldRetryWithPrivateTls(toWebSocketUrl(input.serverUrl), config, error)) {
      config.privateTlsFallbackActive = true;
      try {
        return await postJson(toEntropyPairClaimUrl(input.serverUrl), body, config);
      } finally {
        config.privateTlsFallbackActive = false;
      }
    }
    throw error;
  }
}

async function diagnoseAgent(args: ParsedArgs): Promise<void> {
  const config = loadConfig(args);
  if (args.allowInsecureTls === true || args.insecure === true) config.allowInsecureTls = true;
  if (args.noPrivateTlsAutoTrust === true) config.allowPrivateTlsAutoTrust = false;
  if (args.caFile) config.caFile = String(args.caFile);
  const initialUrl = requireServerUrl(args.server || config.serverUrl, "serverUrl");
  const timeoutMs = normalizeInt(args.timeoutMs, 5000, 250, 60000);
  const result = await diagnoseTransport(initialUrl, config, timeoutMs);
  if (args.json === true) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(`TSim entropy agent ${AGENT_VERSION} diagnose`);
  console.log(`Agent: ${result.agentId}`);
  console.log(`Fingerprint: ${result.agentFingerprint}`);
  console.log(`Initial URL: ${result.initialUrl}`);
  console.log(`Normalized URL: ${result.normalizedUrl}`);
  for (let i = 0; i < result.attempts.length; i += 1) {
    const a = result.attempts[i];
    console.log(`Attempt ${i + 1}: ${a.url} [${a.mode}]`);
    console.log(`  opened=${a.opened} accepted=${a.accepted} durationMs=${a.durationMs}`);
    if (a.serverFingerprint) console.log(`  server=${a.serverFingerprint}`);
    if (a.error) console.log(`  error=${a.error}`);
    if (a.serverError) console.log(`  serverError=${a.serverError}`);
    if (a.closeCode || a.closeReason) console.log(`  close=${formatCloseEvent(a.closeCode, a.closeReason) || "-"}`);
    if (a.retry) console.log(`  retry=${a.retry}`);
  }
  console.log(`Summary: ${result.summary}`);
  console.log(`Recommendation: ${result.recommendation}`);
  if (!result.transportOk) process.exitCode = 2;
}

async function connectOnceWithPrivateTlsFallback(serverUrl: string, config: AgentConfig, isStopped: () => boolean): Promise<void> {
  try {
    await connectOnce(serverUrl, config, isStopped);
    return;
  } catch (error) {
    if (shouldRetryWithWssUpgrade(serverUrl, error) && !isStopped()) {
      const upgradedUrl = upgradeWsToWssUrl(serverUrl);
      console.warn(`[entropy-agent] Plain ws:// connection was rejected/closed; retrying as ${upgradedUrl}`);
      await connectOnceWithPrivateTlsFallback(upgradedUrl, config, isStopped);
      return;
    }
    if (!shouldRetryWithPrivateTls(serverUrl, config, error) || isStopped()) throw error;
    console.warn("[entropy-agent] TLS certificate is not trusted by Node; retrying with private WSS mode and server-key pinning.");
    const fallbackConfig = {
      ...config,
      allowInsecureTls: true,
      privateTlsFallbackActive: true,
    };
    await connectOnce(serverUrl, fallbackConfig, isStopped);
    config.trustedServerFingerprint = fallbackConfig.trustedServerFingerprint || config.trustedServerFingerprint;
  }
}

function connectOnce(serverUrl: string, config: AgentConfig, isStopped: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(serverUrl, buildWebSocketOptions(serverUrl, config));
    const pending = new Map<string, PendingContribution>();
    let accepted = false;
    let retryingPrivateTls = false;
    let lastSocketError = "";

    ws.once("open", () => {
      console.log("[entropy-agent] socket open");
    });

    ws.on("message", (raw) => {
      let message: any;
      try {
        message = JSON.parse(String(raw));
      } catch {
        console.warn("[entropy-agent] ignored invalid json");
        return;
      }

      try {
        if (message.type === "agent.challenge") {
          handleChallenge(ws, config, message, serverUrl);
          return;
        }
        if (message.type === "agent.accepted") {
          accepted = true;
          console.log(`[entropy-agent] accepted as ${message.agentId}`);
          return;
        }
        if (message.type === "entropy.request") {
          handleEntropyRequest(ws, config, pending, message);
          return;
        }
        if (message.type === "entropy.revealRequest") {
          handleRevealRequest(ws, config, pending, message);
          return;
        }
        if (message.type === "error") {
          console.warn(`[entropy-agent] server error: ${formatServerError(message)}`);
        }
      } catch (error) {
        console.warn(`[entropy-agent] ${messageOf(error)}`);
      }
    });

    ws.once("error", (error) => {
      const formatted = formatSocketError(error, serverUrl);
      lastSocketError = formatted;
      retryingPrivateTls = shouldRetryWithPrivateTls(serverUrl, config, error);
      if (!accepted && !isStopped()) {
        reject(new Error(formatted));
        return;
      }
      if (!isStopped()) console.warn(`[entropy-agent] socket error: ${formatted}`);
    });
    ws.once("close", (code, reason) => {
      if (!accepted && !isStopped() && shouldRetryWithWssUpgradeClose(serverUrl, code)) {
        console.log("[entropy-agent] Plain ws:// connection closed before authentication; retrying as wss://.");
        reject(new Error(WS_TO_WSS_RETRY_ERROR));
        return;
      }
      if (!accepted && !isStopped() && shouldRetryWithPrivateTlsClose(serverUrl, config, code)) {
        console.log("[entropy-agent] TLS connection closed before Node exposed a trusted certificate error; retrying with private WSS server-key pinning.");
        reject(new Error(PRIVATE_TLS_RETRY_ERROR));
        return;
      }
      if (retryingPrivateTls) {
        console.log("[entropy-agent] TLS trust check failed; retrying with private WSS server-key pinning.");
      } else if (Number(code) === 1006 && lastSocketError) {
        console.warn(`[entropy-agent] transport failed${formatCloseEvent(code, reason)}: ${lastSocketError}`);
      } else {
        console.log(`[entropy-agent] socket closed${formatCloseEvent(code, reason)}`);
      }
      resolve();
    });
  });
}

async function diagnoseTransport(initialUrl: string, config: AgentConfig, timeoutMs: number): Promise<DiagnosticResult> {
  let currentUrl = toWebSocketUrl(initialUrl);
  let currentConfig = { ...config };
  const attempts: DiagnosticAttempt[] = [];
  for (let i = 0; i < 4; i += 1) {
    const attempt = await diagnoseOnce(currentUrl, currentConfig, timeoutMs);
    attempts.push(attempt);
    if (attempt.retry === "wss") {
      currentUrl = upgradeWsToWssUrl(currentUrl);
      continue;
    }
    if (attempt.retry === "private-wss") {
      currentConfig = { ...currentConfig, allowInsecureTls: true, privateTlsFallbackActive: true };
      continue;
    }
    break;
  }
  const last = attempts[attempts.length - 1];
  const accepted = !!last?.accepted;
  const serverAuthRejected = !!last?.serverError || Number(last?.closeCode) === 1008;
  const transportOk = accepted || serverAuthRejected || !!last?.serverFingerprint || !!last?.opened;
  return {
    version: AGENT_VERSION,
    agentId: config.agentId,
    agentFingerprint: publicKeyFingerprint(config.publicKey),
    initialUrl,
    normalizedUrl: toWebSocketUrl(initialUrl),
    finalUrl: last?.url || toWebSocketUrl(initialUrl),
    accepted,
    transportOk,
    serverAuthRejected,
    attempts,
    summary: buildDiagnosticSummary(accepted, transportOk, serverAuthRejected, last),
    recommendation: buildDiagnosticRecommendation(accepted, transportOk, serverAuthRejected, last),
  };
}

function diagnoseOnce(serverUrl: string, config: AgentConfig, timeoutMs: number): Promise<DiagnosticAttempt> {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const attempt: DiagnosticAttempt = {
      url: serverUrl,
      mode: config.privateTlsFallbackActive || config.allowInsecureTls ? "private-wss" : "normal",
      opened: false,
      accepted: false,
      durationMs: 0,
    };
    let settled = false;
    let lastError: unknown = null;
    let ws: WebSocket | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      attempt.durationMs = Date.now() - startedAt;
      if (lastError && !attempt.error) attempt.error = formatSocketError(lastError, serverUrl);
      if (!attempt.accepted && !attempt.serverError) {
        if ((lastError && shouldRetryWithWssUpgrade(serverUrl, lastError)) || shouldRetryWithWssUpgradeClose(serverUrl, attempt.closeCode)) {
          attempt.retry = "wss";
        } else if ((lastError && shouldRetryWithPrivateTls(serverUrl, config, lastError)) || shouldRetryWithPrivateTlsClose(serverUrl, config, attempt.closeCode)) {
          attempt.retry = "private-wss";
        }
      }
      try {
        if (ws && ws.readyState === WebSocket.OPEN) ws.close();
      } catch {}
      resolve(attempt);
    };
    const timer = setTimeout(() => {
      attempt.error = `timeout after ${timeoutMs}ms`;
      finish();
    }, timeoutMs);
    const finishWithTimer = () => {
      clearTimeout(timer);
      finish();
    };
    try {
      ws = new WebSocket(serverUrl, buildWebSocketOptions(serverUrl, config));
    } catch (error) {
      clearTimeout(timer);
      lastError = error;
      finish();
      return;
    }
    ws.once("open", () => {
      attempt.opened = true;
    });
    ws.on("message", (raw) => {
      let message: any;
      try {
        message = JSON.parse(String(raw));
      } catch {
        return;
      }
      try {
        if (message.type === "agent.challenge" && ws) {
          attempt.serverFingerprint = publicKeyFingerprint(String(message.serverPublicKey || ""));
          handleChallenge(ws, config, message, serverUrl);
          return;
        }
        if (message.type === "agent.accepted") {
          attempt.accepted = true;
          finishWithTimer();
          return;
        }
        if (message.type === "error") {
          attempt.serverError = formatServerError(message);
          finishWithTimer();
        }
      } catch (error) {
        lastError = error;
        finishWithTimer();
      }
    });
    ws.once("error", (error) => {
      lastError = error;
      attempt.error = formatSocketError(error, serverUrl);
    });
    ws.once("close", (code, reason) => {
      attempt.closeCode = Number(code) || 0;
      attempt.closeReason = Buffer.isBuffer(reason) ? reason.toString("utf8") : String(reason || "");
      finishWithTimer();
    });
  });
}

function buildDiagnosticSummary(accepted: boolean, transportOk: boolean, serverAuthRejected: boolean, last?: DiagnosticAttempt): string {
  if (accepted) return "agent accepted by server";
  if (isFingerprintMismatchText(`${last?.error || ""} ${last?.closeReason || ""}`)) return "server fingerprint mismatch";
  if (serverAuthRejected) return "transport reached TSim; server rejected agent identity/auth";
  if (transportOk) return "transport opened but did not reach accepted state";
  if (last?.closeCode === 1006) return `transport failed with code=1006${last.error ? ` after ${last.error}` : ""}`;
  return last?.error ? `transport failed: ${last.error}` : "transport failed before server authentication";
}

function buildDiagnosticRecommendation(accepted: boolean, transportOk: boolean, serverAuthRejected: boolean, last?: DiagnosticAttempt): string {
  if (accepted) return "No transport action needed.";
  if (isFingerprintMismatchText(`${last?.error || ""} ${last?.closeReason || ""}`)) return "The agent is pinned to an older TSim server fingerprint. If this server/endpoint change is intentional, use Clear Trusted Server Fingerprint, then run Diagnose/Connect again. Otherwise stop and verify the server.";
  if (serverAuthRejected) return "Open Entropy Admin and trust/register the shown received key for this agent id.";
  if (last?.retry === "wss") return "Use wss:// for this endpoint, or let the agent retry from ws:// to wss://.";
  if (last?.retry === "private-wss") return "TLS trust failed; use private WSS pinning, --caFile, or node --use-system-ca.";
  if (last?.error && /404|Unexpected server response/i.test(last.error)) return "Check the URL path. It must be /api/entropy/agent.";
  if (!transportOk) return "Check host, port, firewall, reverse proxy, and ws/wss scheme.";
  return "Inspect the server error and auth failure details in Entropy Admin.";
}

function isFingerprintMismatchText(value: string): boolean {
  return /fingerprint mismatch/i.test(String(value || ""));
}

function describeDiagnosticFailure(result: DiagnosticResult): string {
  const last = result.attempts[result.attempts.length - 1];
  if (!last) return result.summary || "no diagnostic attempts completed";
  const combined = `${last.error || ""} ${last.closeReason || ""}`;
  if (isFingerprintMismatchText(combined)) {
    return last.error || last.closeReason || result.summary;
  }
  if (last.serverError) return last.serverError;
  if (last.error) return last.error;
  const closeText = formatCloseEvent(last.closeCode, last.closeReason).trim();
  if (closeText) return `${result.summary} ${closeText}`;
  return result.summary || "not accepted by server";
}

function handleChallenge(ws: WebSocket, config: AgentConfig, message: any, serverUrl: string): void {
  const serverFingerprint = publicKeyFingerprint(String(message.serverPublicKey || ""));
  const trust = verifyOrPinServerFingerprint(config, serverUrl, serverFingerprint);
  if (!trust.ok) {
    try { ws.close(1008, "server fingerprint mismatch"); } catch {}
    throw new Error(trust.message);
  }
  if (trust.message) console.warn(`[entropy-agent] ${trust.message}`);
  const body = {
    type: "agent.hello",
    agentId: config.agentId,
    publicKey: config.publicKey,
    challenge: String(message.challenge || ""),
  };
  send(ws, {
    type: "agent.hello",
    agentId: config.agentId,
    publicKey: config.publicKey,
    signature: signCanonical(config.privateKey, body),
  });
}

function handleEntropyRequest(
  ws: WebSocket,
  config: AgentConfig,
  pending: Map<string, PendingContribution>,
  message: any,
  mixEntropy?: (seed: Buffer, contributionBytes: number, config: AgentConfig) => EntropyMixResult,
): { status: "commit" | "notReady"; rollId: string; roundIndex: number; entropySources?: string } {
  const rollId = String(message.rollId || "");
  const roundIndex = Number(message.roundIndex);
  const requestHash = String(message.requestHash || "");
  const contributionBytes = normalizeInt(message.contributionBytes ?? config.contributionBytes, 32, 32, 4096);

  if (!rollId || !Number.isInteger(roundIndex) || !requestHash || config.notReady === true) {
    send(ws, {
      type: "entropy.notReady",
      sourceId: config.agentId,
      rollId,
      roundIndex,
      requestHash,
      reason: config.notReady === true ? "configured notReady" : "invalid request",
    });
    return { status: "notReady", rollId, roundIndex };
  }

  let seed: Buffer = Buffer.from(crypto.randomBytes(contributionBytes));
  let mixResult = buildCryptoOnlyMixResult(seed, config, "no audio mixer");
  if (mixEntropy) {
    mixResult = mixEntropy(seed, contributionBytes, config);
  }
  if (mixResult.notReadyReason) {
    send(ws, {
      type: "entropy.notReady",
      sourceId: config.agentId,
      rollId,
      roundIndex,
      requestHash,
      reason: mixResult.notReadyReason,
      entropySources: mixResult.entropySources,
      seedPolicy: mixResult.entropyMetadata.seedPolicy,
      fallbackTier: mixResult.entropyMetadata.fallbackTier,
      audioQuality: mixResult.entropyMetadata.audioQuality,
      audioEntropyStats: mixResult.entropyMetadata.audioEntropyStats,
      audioRmsPercent: mixResult.entropyMetadata.audioRmsPercent,
      audioVolumeAverage: mixResult.entropyMetadata.audioVolumeAverage,
      audioNoisePercent: mixResult.entropyMetadata.audioNoisePercent,
      audioQualityPaused: mixResult.entropyMetadata.audioQualityPaused,
    });
    return { status: "notReady", rollId, roundIndex, entropySources: mixResult.entropySources };
  }
  seed = Buffer.from(mixResult.seed);
  const entropySources = mixResult.entropySources || "os";
  const entropyMetadata = mixResult.entropyMetadata;
  const nonce = crypto.randomBytes(24).toString("base64url");
  const commitBody = {
    type: "entropy.commit",
    sourceId: config.agentId,
    rollId,
    roundIndex,
    requestHash,
    contributionBytes,
    entropySources,
    seedPolicy: entropyMetadata.seedPolicy,
    fallbackTier: entropyMetadata.fallbackTier,
    audioQuality: entropyMetadata.audioQuality,
    audioEntropyStats: entropyMetadata.audioEntropyStats,
    audioRmsPercent: entropyMetadata.audioRmsPercent,
    audioVolumeAverage: entropyMetadata.audioVolumeAverage,
    audioNoisePercent: entropyMetadata.audioNoisePercent,
    audioQualityPaused: entropyMetadata.audioQualityPaused,
    audioMixed: entropyMetadata.audioMixed,
    commitment: buildEntropyCommitment(requestHash, config.agentId, roundIndex, nonce, seed),
  };
  const commitSignature = signCanonical(config.privateKey, commitBody);
  pending.set(contributionKey(rollId, roundIndex), {
    rollId,
    roundIndex,
    requestHash,
    nonce,
    seed,
    commitBody,
    commitSignature,
    createdAt: Date.now(),
    entropySources,
    entropyMetadata,
  });
  send(ws, {
    type: "entropy.commit",
    sourceId: config.agentId,
    rollId,
    roundIndex,
    body: commitBody,
    signature: commitSignature,
  });
  return { status: "commit", rollId, roundIndex, entropySources };
}

function handleRevealRequest(
  ws: WebSocket,
  config: AgentConfig,
  pending: Map<string, PendingContribution>,
  message: any,
): { status: "reveal" | "notReady"; rollId: string; roundIndex: number; latencyMs?: number; entropySources?: string } {
  const rollId = String(message.rollId || "");
  const roundIndex = Number(message.roundIndex);
  const requestHash = String(message.requestHash || "");
  const contribution = pending.get(contributionKey(rollId, roundIndex));
  if (!contribution || contribution.requestHash !== requestHash) {
    send(ws, {
      type: "entropy.notReady",
      sourceId: config.agentId,
      rollId,
      roundIndex,
      requestHash,
      reason: "no matching commit",
    });
    return { status: "notReady", rollId, roundIndex };
  }

  const body = {
    type: "entropy.reveal",
    sourceId: config.agentId,
    rollId,
    roundIndex,
    requestHash,
    nonce: contribution.nonce,
    entropySources: contribution.entropySources,
    seedPolicy: contribution.entropyMetadata.seedPolicy,
    fallbackTier: contribution.entropyMetadata.fallbackTier,
    audioQuality: contribution.entropyMetadata.audioQuality,
    audioEntropyStats: contribution.entropyMetadata.audioEntropyStats,
    audioRmsPercent: contribution.entropyMetadata.audioRmsPercent,
    audioVolumeAverage: contribution.entropyMetadata.audioVolumeAverage,
    audioNoisePercent: contribution.entropyMetadata.audioNoisePercent,
    audioQualityPaused: contribution.entropyMetadata.audioQualityPaused,
    audioMixed: contribution.entropyMetadata.audioMixed,
    seedBytesBase64: contribution.seed.toString("base64"),
  };
  send(ws, {
    type: "entropy.reveal",
    sourceId: config.agentId,
    rollId,
    roundIndex,
    body,
    signature: signCanonical(config.privateKey, body),
    commitBody: contribution.commitBody,
    commitSignature: contribution.commitSignature,
  });
  pending.delete(contributionKey(rollId, roundIndex));
  return {
    status: "reveal",
    rollId,
    roundIndex,
    latencyMs: Date.now() - contribution.createdAt,
    entropySources: contribution.entropySources,
  };
}

function buildSeedPolicy(config: AgentConfig): EntropyContributionMetadata["seedPolicy"] {
  return {
    seedSourceMode: normalizeSeedSourceMode(config.seedSourceMode),
    audioFallbackMode: normalizeAudioFallbackMode(config.audioFallbackMode),
    minimumAudioQualityToCount: normalizeAudioQualityThreshold(config.minimumAudioQualityToCount),
  };
}

function isAgentAudioQualityGateEnabled(policyLike: { seedSourceMode?: unknown; audioFallbackMode?: unknown; minimumAudioQualityToCount?: unknown }): boolean {
  return normalizeSeedSourceMode(policyLike.seedSourceMode) === "audio-required"
    || normalizeAudioFallbackMode(policyLike.audioFallbackMode) === "usable-only"
    || normalizeAudioFallbackMode(policyLike.audioFallbackMode) === "good-only"
    || normalizeAudioQualityThreshold(policyLike.minimumAudioQualityToCount) !== "none";
}

function buildCryptoOnlyMixResult(seed: Buffer, config: AgentConfig, reason: string, audioStatus?: any): EntropyMixResult {
  const entropy = audioStatus?.entropy || null;
  const seedPolicy = buildSeedPolicy(config);
  const audioGateEnabled = isAgentAudioQualityGateEnabled(seedPolicy);
  const metadata: EntropyContributionMetadata = {
    entropySources: "os",
    seedPolicy,
    fallbackTier: "crypto-only",
    audioQuality: normalizeAudioQuality(entropy?.quality),
    audioEntropyStats: entropy,
    audioRmsPercent: Number(audioStatus?.rmsPercent) || 0,
    audioVolumeAverage: Number(audioStatus?.volumeAverage) || 0,
    audioNoisePercent: Number(audioStatus?.noisePercent) || 0,
    audioQualityPaused: audioGateEnabled && audioStatus?.qualityPaused === true,
    audioBufferedBytes: Number(audioStatus?.bufferedBytes) || 0,
    audioBytesReceived: Number(audioStatus?.totalBytesReceived) || 0,
    audioMixed: false,
  };
  return { seed, entropySources: "os", entropyMetadata: metadata, notReadyReason: reason && normalizeSeedSourceMode(config.seedSourceMode) === "audio-required" ? reason : undefined };
}

function normalizeSeedSourceMode(value: unknown): AgentSeedSourceMode {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "crypto-only" || raw === "audio-required" || raw === "crypto-plus-audio-preferred") return raw;
  return DEFAULT_SEED_SOURCE_MODE;
}

function normalizeAudioFallbackMode(value: unknown): AgentAudioFallbackMode {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "usable-only" || raw === "good-only" || raw === "progressive") return raw;
  return DEFAULT_AUDIO_FALLBACK_MODE;
}

function normalizeAudioQualityThreshold(value: unknown): AudioQualityThreshold {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "weak" || raw === "usable" || raw === "good" || raw === "none") return raw;
  return DEFAULT_MINIMUM_AUDIO_QUALITY_TO_COUNT;
}

function normalizeAudioQuality(value: unknown): AudioQuality {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "good" || raw === "usable" || raw === "weak" || raw === "warming-up") return raw;
  return "none";
}

function audioQualityRank(value: unknown): number {
  const quality = normalizeAudioQuality(value);
  if (quality === "good") return 3;
  if (quality === "usable") return 2;
  if (quality === "weak") return 1;
  return 0;
}

function requiredAudioRankForFallback(mode: AgentAudioFallbackMode): number {
  if (mode === "good-only") return 3;
  if (mode === "usable-only") return 2;
  return 1;
}

const RAW_VOLUME_DISPLAY_REFERENCE = 3375;
const VOLUME_GREEN_MIN = 50;
const VOLUME_GREEN_MAX = 90;
const VOLUME_CRITICAL_LOW = 50;
const VOLUME_CRITICAL_HIGH = 90;
const VOLUME_MAX_STEP_UP = 4;
const VOLUME_MAX_STEP_DOWN = 8;
const NN_INPUTS = 100;
const NN_HIDDEN = 4;
const NN_OUTPUTS = 1;

function toDelphiFormat(sample: number): number {
  return sample < 0 ? (1 + (~Math.abs(sample))) & 0xffff : sample & 0xffff;
}

function fft(ar: number[], ai: number[], n: number): void {
  const m = Math.round(Math.log2(n));
  const n2 = n >>> 1;
  let l = 1;
  for (let k = 0; k < n - 1; k += 1) {
    if (k < l - 1) {
      let tmp = ar[l - 1];
      ar[l - 1] = ar[k];
      ar[k] = tmp;
      tmp = ai[l - 1];
      ai[l - 1] = ai[k];
      ai[k] = tmp;
    }
    let j = n2;
    while (j < l) {
      l -= j;
      j >>>= 1;
    }
    l += j;
  }
  let l2 = 1;
  for (let level = 0; level < m; level += 1) {
    const l1 = l2;
    l2 = l1 << 1;
    let q = 0;
    const qStep = Math.PI / l1;
    for (let k = 0; k < l1; k += 1) {
      const u = Math.cos(q);
      const v = -Math.sin(q);
      q += qStep;
      for (let j = k; j < n; j += l2) {
        const i = j + l1;
        const a1 = ar[i] * u - ai[i] * v;
        const a2 = ar[i] * v + ai[i] * u;
        ar[i] = ar[j] - a1;
        ar[j] += a1;
        ai[i] = ai[j] - a2;
        ai[j] += a2;
      }
    }
  }
}

function computeFftMagnitude(samples: number[], fftSize: number): number[] {
  const ar = new Array(fftSize).fill(0);
  const ai = new Array(fftSize).fill(0);
  for (let i = 0; i < Math.min(samples.length, fftSize); i += 1) ar[i] = samples[i];
  fft(ar, ai, fftSize);
  const magnitude = new Array(fftSize / 2);
  for (let i = 1; i < fftSize / 2; i += 1) magnitude[i] = Math.sqrt(ar[i] * ar[i] + ai[i] * ai[i]);
  magnitude[0] = 0;
  return magnitude;
}

function fftToTrainData(fftMagnitude: number[], lenIn: number, lenOut: number): boolean[] {
  const result = new Array(lenOut).fill(false);
  const bandCount = Math.floor(lenOut / 5);
  const step = lenIn / bandCount;
  const bandAvg = new Array(bandCount).fill(0);
  let maxAvg = 1;
  for (let t = 1; t < bandCount; t += 1) {
    const startBin = Math.round(step * Math.log10(t));
    const endBin = Math.round(step * Math.log10(t + 1));
    if (endBin > startBin) {
      let sum = 0;
      for (let bin = startBin; bin <= endBin && bin < fftMagnitude.length; bin += 1) sum += fftMagnitude[bin] || 0;
      bandAvg[t] = sum / (endBin - startBin);
      if (bandAvg[t] > maxAvg) maxAvg = bandAvg[t];
    }
  }
  for (let level = 0; level < 5; level += 1) {
    const threshold = (bandCount * (level + 1)) - 17;
    for (let t = 1; t < bandCount; t += 1) {
      const normalized = Math.round((100 * bandAvg[t]) / maxAvg);
      if (normalized > threshold) result[level * bandCount + t - 1] = true;
    }
  }
  return result;
}

function sigmoid(value: number): number {
  if (value > 50) return 1;
  if (value < -50) return 0;
  return 1 / (1 + Math.exp(-value));
}

class WhiteNoiseDetector {
  private w1: number[] = [];
  private w2: number[] = [];
  private initialized = false;
  private sampleBuffer: number[] = [];
  private readonly fftSize = 2048;
  private readonly bufferSize = 2048;
  private smoothedOutput = 0;
  private readonly smoothingFactor = 1 / 6;

  loadWeights(weightsPath: string): boolean {
    try {
      const buffer = fs.readFileSync(weightsPath);
      const expectedSize = (NN_INPUTS * NN_HIDDEN + NN_HIDDEN * NN_OUTPUTS) * 8;
      if (buffer.length !== expectedSize) return false;
      this.w1 = new Array(NN_INPUTS * NN_HIDDEN);
      for (let i = 0; i < NN_INPUTS * NN_HIDDEN; i += 1) this.w1[i] = buffer.readDoubleLE(i * 8);
      this.w2 = new Array(NN_HIDDEN * NN_OUTPUTS);
      const w2Offset = NN_INPUTS * NN_HIDDEN * 8;
      for (let i = 0; i < NN_HIDDEN * NN_OUTPUTS; i += 1) this.w2[i] = buffer.readDoubleLE(w2Offset + i * 8);
      this.initialized = true;
      return true;
    } catch {
      this.initialized = false;
      return false;
    }
  }

  addSamples(samples: number[]): void {
    if (!this.initialized || !samples.length) return;
    this.sampleBuffer.push(...samples);
    if (this.sampleBuffer.length > this.bufferSize * 2) this.sampleBuffer = this.sampleBuffer.slice(-this.bufferSize);
  }

  analyze(): number {
    if (!this.initialized) return 0;
    if (this.sampleBuffer.length < this.fftSize) return Math.round(this.smoothedOutput * 100);
    const samples = this.sampleBuffer.slice(-this.fftSize);
    const magnitude = computeFftMagnitude(samples, this.fftSize);
    const nnInput = fftToTrainData(magnitude, this.fftSize / 2, NN_INPUTS);
    const output = this.forwardPass(nnInput);
    this.smoothedOutput = this.smoothingFactor * output + (1 - this.smoothingFactor) * this.smoothedOutput;
    this.sampleBuffer = this.sampleBuffer.slice(this.fftSize / 2);
    return Math.round(this.smoothedOutput * 100);
  }

  private forwardPass(input: boolean[]): number {
    const hidden = new Array(NN_HIDDEN);
    for (let h = 0; h < NN_HIDDEN; h += 1) {
      let sum = 0;
      for (let i = 0; i < NN_INPUTS; i += 1) {
        if (input[i]) sum += this.w1[h + i * NN_HIDDEN];
      }
      hidden[h] = sigmoid(sum);
    }
    let output = 0;
    for (let h = 0; h < NN_HIDDEN; h += 1) output += hidden[h] * this.w2[h * NN_OUTPUTS];
    return sigmoid(output);
  }
}

function resolveWhiteNoiseWeightsPath(): string {
  const candidates = [
    path.resolve(process.cwd(), "sync.dat"),
    path.resolve(process.cwd(), "assets", "sync.dat"),
    path.resolve(__dirname, "sync.dat"),
    path.resolve(__dirname, "..", "sync.dat"),
    path.resolve(__dirname, "..", "..", "sync.dat"),
  ];
  let cursor = __dirname;
  for (let i = 0; i < 10; i += 1) {
    candidates.push(path.join(cursor, "sync.dat"));
    candidates.push(path.join(cursor, "assets", "sync.dat"));
    candidates.push(path.join(cursor, "packages", "server", "assets", "sync.dat"));
    const next = path.dirname(cursor);
    if (next === cursor) break;
    cursor = next;
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return "";
}

function extractAudioSignalAnalysis(buffer: Buffer, sampleKind: "pcm16" | "float32") {
  const sampleCount = sampleKind === "float32" ? Math.floor(buffer.length / 4) : Math.floor(buffer.length / 2);
  let volSumPos = 0;
  let volSumNeg = 0;
  let dcOffsetSum = 0;
  const filteredSamples: number[] = [];
  for (let i = 0; i < sampleCount; i += 1) {
    const raw = sampleKind === "float32"
      ? Math.round(clampNumber(buffer.readFloatLE(i * 4), -1, 1) * 32767)
      : buffer.readInt16LE(i * 2);
    if (raw > 0) volSumPos += raw;
    else if (raw < 0) volSumNeg += -raw;
    dcOffsetSum += raw;
  }
  const dcOffset = sampleCount > 0 ? Math.floor(dcOffsetSum / (2 * sampleCount)) : 0;
  for (let i = 0; i < sampleCount; i += 1) {
    const raw = sampleKind === "float32"
      ? Math.round(clampNumber(buffer.readFloatLE(i * 4), -1, 1) * 32767)
      : buffer.readInt16LE(i * 2);
    const v = toDelphiFormat(raw);
    if (v !== 32768 && v !== 0 && v !== 32767) filteredSamples.push((v - dcOffset) & 0xffff);
  }
  const avgVolume = sampleCount > 0 ? Math.max(volSumPos, volSumNeg) / sampleCount : 0;
  return { sampleCount, filteredSamples, avgVolume };
}

function classifyAudioQualityFromTsimsMeters(volumePercent: number, noisePercent: number, noiseReady: boolean): { quality: AudioQuality; reason: string; paused: boolean } {
  const volumeRed = volumePercent < VOLUME_CRITICAL_LOW || volumePercent > VOLUME_CRITICAL_HIGH;
  const noiseRed = noiseReady && noisePercent < 50;
  if (!noiseReady) return { quality: "weak", reason: "white-noise model warming up or sync.dat missing", paused: false };
  if (volumePercent >= VOLUME_GREEN_MIN && volumePercent <= VOLUME_GREEN_MAX && noisePercent >= 80) return { quality: "good", reason: "TSim volume/noise green zone", paused: false };
  if (volumePercent >= 25 && volumePercent <= 95 && noisePercent >= 50) return { quality: "usable", reason: "TSim volume/noise usable zone", paused: false };
  let reason = "TSim audio quality weak";
  if (volumeRed && noiseRed) reason = "volume and white noise are both in red zone";
  else if (volumePercent < VOLUME_CRITICAL_LOW) reason = `volume ${volumePercent}% critically low`;
  else if (volumePercent > VOLUME_CRITICAL_HIGH) reason = `volume ${volumePercent}% critically high`;
  else if (noiseRed) reason = `white noise ${noisePercent}% in red zone`;
  return { quality: "weak", reason, paused: volumeRed || noiseRed };
}

function lowerAudioQuality(left: AudioQuality, right: AudioQuality): AudioQuality {
  return audioQualityRank(left) <= audioQualityRank(right) ? left : right;
}

class AudioEntropyPool {
  private chunks: Buffer[] = [];
  private total = 0;
  private maxBytes = 8192;
  private measurement = Buffer.alloc(32768);
  private measurementOffset = 0;
  private measurementFilled = 0;
  private readonly noiseDetector = new WhiteNoiseDetector();
  private readonly whiteNoiseWeightsPath = resolveWhiteNoiseWeightsPath();
  private whiteNoiseReady = false;
  private currentVolume = 0;
  private volumeSum = 0;
  private volumeSampleCount = 0;
  private currentNoise = 0;
  private lastRawNoise = -1;
  private qualityPaused = false;
  totalBytesReceived = 0;
  lastAudioAt = 0;
  rmsPercent = 0;

  constructor() {
    this.whiteNoiseReady = !!this.whiteNoiseWeightsPath && this.noiseDetector.loadWeights(this.whiteNoiseWeightsPath);
  }

  add(chunk: Buffer, rmsPercent: number, sampleKind: "pcm16" | "float32" = "pcm16"): void {
    if (!chunk.length) return;
    this.chunks.push(Buffer.from(chunk));
    this.addMeasurementBytes(chunk);
    this.addSignalAnalysis(chunk, sampleKind);
    this.total += chunk.length;
    this.totalBytesReceived += chunk.length;
    this.lastAudioAt = Date.now();
    this.rmsPercent = Math.max(0, Math.min(100, Math.round(Number(rmsPercent) || 0)));
    while (this.total > this.maxBytes && this.chunks.length) {
      const removed = this.chunks.shift()!;
      this.total -= removed.length;
    }
  }

  mix(seed: Buffer, config: AgentConfig): EntropyMixResult {
    const policy = buildSeedPolicy(config);
    const audioGateEnabled = isAgentAudioQualityGateEnabled(policy);
    const status = this.status();
    if (policy.seedSourceMode === "crypto-only") {
      return buildCryptoOnlyMixResult(seed, config, "crypto-only policy", status);
    }
    const entropy = status.entropy || {};
    const audioQuality = normalizeAudioQuality(entropy.quality);
    const hasEnoughBufferedAudio = this.total >= 32;
    const canMixAudio = hasEnoughBufferedAudio && audioQualityRank(audioQuality) >= requiredAudioRankForFallback(policy.audioFallbackMode);
    if (!canMixAudio) {
      const reason = !hasEnoughBufferedAudio
        ? "audio-required: no buffered audio entropy"
        : `audio-required: audio quality ${audioQuality} below ${policy.audioFallbackMode}`;
      return buildCryptoOnlyMixResult(seed, config, reason, status);
    }
    const audio = Buffer.alloc(seed.length, 0);
    let offset = 0;
    while (offset < audio.length && this.chunks.length) {
      const chunk = this.chunks[0];
      const n = Math.min(chunk.length, audio.length - offset);
      chunk.copy(audio, offset, 0, n);
      offset += n;
      if (n === chunk.length) {
        this.chunks.shift();
      } else {
        this.chunks[0] = chunk.subarray(n);
      }
      this.total -= n;
    }
    const digest = crypto.createHash("sha256")
      .update("tsim-agent-audio-entropy-v1")
      .update(audio)
      .update(String(Date.now()))
      .digest();
    const mixed = Buffer.from(seed);
    for (let i = 0; i < mixed.length; i += 1) {
      mixed[i] ^= digest[i % digest.length];
    }
    const entropySources = `os+audio-${audioQuality}`;
    return {
      seed: mixed,
      entropySources,
      entropyMetadata: {
        entropySources,
        seedPolicy: policy,
        fallbackTier: audioQuality === "good" ? "audio-good" : audioQuality === "usable" ? "audio-usable" : "audio-weak",
        audioQuality,
        audioEntropyStats: entropy,
        audioRmsPercent: Number(status.rmsPercent) || 0,
        audioVolumeAverage: Number(status.volumeAverage) || 0,
        audioNoisePercent: Number(status.noisePercent) || 0,
        audioQualityPaused: audioGateEnabled && status.qualityPaused === true,
        audioBufferedBytes: Number(status.bufferedBytes) || 0,
        audioBytesReceived: Number(status.totalBytesReceived) || 0,
        audioMixed: true,
      },
    };
  }

  status() {
    const entropy = this.withTsimsAudioQuality(estimateAudioEntropy(this.measurement, this.measurementOffset, this.measurementFilled));
    const volumeAverage = this.volumeSampleCount > 0 ? Math.round(this.volumeSum / this.volumeSampleCount) : 0;
    return {
      bufferedBytes: this.total,
      totalBytesReceived: this.totalBytesReceived,
      lastAudioAt: this.lastAudioAt || null,
      rmsPercent: this.rmsPercent,
      volumePercent: this.currentVolume,
      volumeAverage,
      noisePercent: this.currentNoise,
      whiteNoiseReady: this.whiteNoiseReady,
      whiteNoiseWeightsPath: this.whiteNoiseWeightsPath || null,
      qualityPaused: this.qualityPaused,
      active: Date.now() - this.lastAudioAt < 3000 && this.total >= 32,
      entropy,
    };
  }

  private addMeasurementBytes(chunk: Buffer): void {
    for (let i = 0; i < chunk.length; i += 1) {
      this.measurement[this.measurementOffset] = chunk[i];
      this.measurementOffset = (this.measurementOffset + 1) % this.measurement.length;
      if (this.measurementFilled < this.measurement.length) this.measurementFilled += 1;
    }
  }

  private addSignalAnalysis(chunk: Buffer, sampleKind: "pcm16" | "float32"): void {
    const analysis = extractAudioSignalAnalysis(chunk, sampleKind);
    if (!analysis.sampleCount) return;
    if (this.whiteNoiseReady) this.noiseDetector.addSamples(analysis.filteredSamples);
    const scaledVolume = Math.min(100, (analysis.avgVolume / RAW_VOLUME_DISPLAY_REFERENCE) * 100);
    const limitedVolume = Math.min(
      this.currentVolume + VOLUME_MAX_STEP_UP,
      Math.max(this.currentVolume - VOLUME_MAX_STEP_DOWN, scaledVolume),
    );
    this.currentVolume = Math.round(0.15 * limitedVolume + 0.85 * this.currentVolume);
    this.volumeSum += this.currentVolume;
    this.volumeSampleCount += 1;
    const rawNoise = this.whiteNoiseReady ? this.noiseDetector.analyze() : 0;
    if (rawNoise !== this.lastRawNoise) {
      const scaledNoise = Math.min(100, Math.round((rawNoise * 100) / 75));
      this.currentNoise = Math.round(0.25 * scaledNoise + 0.75 * this.currentNoise);
      this.lastRawNoise = rawNoise;
    }
    this.qualityPaused = classifyAudioQualityFromTsimsMeters(this.currentVolume, this.currentNoise, this.whiteNoiseReady).paused;
  }

  private withTsimsAudioQuality(entropy: any) {
    const meter = classifyAudioQualityFromTsimsMeters(this.currentVolume, this.currentNoise, this.whiteNoiseReady);
    const volumeAverage = this.volumeSampleCount > 0 ? Math.round(this.volumeSum / this.volumeSampleCount) : 0;
    if (!entropy || entropy.ready === false) {
      return {
        ...(entropy || {}),
        quality: entropy?.quality || "warming-up",
        qualityClass: "warn",
        qualityReason: entropy?.qualityReason || "need more audio bytes",
        volumePercent: this.currentVolume,
        volumeAverage,
        noisePercent: this.currentNoise,
        whiteNoiseReady: this.whiteNoiseReady,
        whiteNoiseWeightsPath: this.whiteNoiseWeightsPath || null,
        qualityPaused: false,
        tsimMeterQuality: meter.quality,
        tsimMeterReason: meter.reason,
      };
    }
    const statsQuality = normalizeAudioQuality(entropy.quality);
    const combined = this.whiteNoiseReady ? lowerAudioQuality(statsQuality, meter.quality) : statsQuality;
    const qualityClass = combined === "good" ? "ok" : combined === "usable" ? "warn" : "bad";
    const qualityReason = this.whiteNoiseReady
      ? (combined === statsQuality ? meter.reason : `statistical entropy limited quality: ${entropy.qualityReason || statsQuality}`)
      : `${entropy.qualityReason || "statistical entropy only"}; white-noise model unavailable`;
    return {
      ...entropy,
      quality: combined,
      qualityClass,
      qualityReason,
      statisticalQuality: statsQuality,
      statisticalQualityReason: entropy.qualityReason || "",
      volumePercent: this.currentVolume,
      volumeAverage,
      noisePercent: this.currentNoise,
      whiteNoiseReady: this.whiteNoiseReady,
      whiteNoiseWeightsPath: this.whiteNoiseWeightsPath || null,
      qualityPaused: meter.paused,
      tsimMeterQuality: meter.quality,
      tsimMeterReason: meter.reason,
    };
  }
}

class NodeAudioCapture {
  private portAudio: any = null;
  private input: any = null;
  private running = false;
  private deviceId: number | null = null;
  private deviceName = "";
  private errorMessage = "";
  private loadErrorMessage = "";
  private bytesReceived = 0;
  private bytesPerSecond = 0;
  private rateWindowStartedAt = 0;
  private rateWindowBytes = 0;
  private channelCount = 1;
  private sampleRate = 44100;
  private sampleKind: "pcm16" | "float32" = "pcm16";
  private audioAttempts: NodeAudioAttempt[] = [];
  private audioAttemptIndex = 0;
  private audioAttemptStartedBytes = 0;
  private audioAttemptPeakPercent = 0;
  private audioAttemptTimer: ReturnType<typeof setTimeout> | null = null;
  private audioAttemptRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private audioAttemptHistory: Array<{ label: string; result: string }> = [];
  private audioStartSerial = 0;
  private probeActive = false;
  private probeMessage = "";
  private lastAudioAt = 0;
  private lastBufferBytes = 0;
  private lastRmsPercent = 0;
  private lastPeakPercent = 0;
  private lastDbFs: number | null = null;

  constructor(private readonly pool: AudioEntropyPool) {}

  listDevices(): Array<{ id: number; name: string; channels: number; sampleRate: number; hostAPIName: string; source: string }> {
    const pa = this.loadPortAudio();
    const devices = pa.getDevices();
    const result: Array<{ id: number; name: string; channels: number; sampleRate: number; hostAPIName: string; source: string }> = [];
    for (let i = 0; i < devices.length; i += 1) {
      const device = devices[i] || {};
      if (Number(device.maxInputChannels || 0) <= 0) continue;
      const id = Number.isFinite(device.id) ? Number(device.id) : i;
      result.push({
        id,
        name: String(device.name || `Input device ${id}`),
        channels: Number(device.maxInputChannels || 1),
        sampleRate: normalizeAudioSampleRate(device.defaultSampleRate),
        hostAPIName: String(device.hostAPIName || ""),
        source: "PortAudio",
      });
    }
    return result;
  }

  start(deviceId: number): { ok: boolean; error?: string } {
    try {
      this.stop();
      const pa = this.loadPortAudio();
      const devices = pa.getDevices();
      const inputDevices = this.listDevices();
      if (!inputDevices.length) throw new Error("No Node/PortAudio input devices found");
      const usePortAudioDefault = !Number.isFinite(deviceId) || deviceId < 0;
      const targetId = usePortAudioDefault ? -1 : Math.floor(deviceId);
      let device: any = usePortAudioDefault ? null : devices.find((entry: any) => Number.isFinite(entry?.id) && Number(entry.id) === targetId);
      let deviceIndex = device ? devices.indexOf(device) : -1;
      if (!usePortAudioDefault && !device && targetId >= 0 && targetId < devices.length) {
        device = devices[targetId];
        deviceIndex = targetId;
      }
      if (!usePortAudioDefault && (!device || Number(device.maxInputChannels || 0) <= 0)) throw new Error(`Input device ${targetId} not found`);
      const effectiveDeviceId = usePortAudioDefault ? -1 : (Number.isFinite(device.id) ? Number(device.id) : deviceIndex);
      const channelCount = usePortAudioDefault ? 2 : Math.max(1, Math.min(2, Math.floor(Number(device.maxInputChannels || 1))));
      const sampleRate = usePortAudioDefault ? 44100 : normalizeAudioSampleRate(device.defaultSampleRate);
      const deviceName = usePortAudioDefault ? "Default Node/PortAudio input" : String(device.name || `Input device ${effectiveDeviceId}`);
      const hostAPIName = usePortAudioDefault ? "default" : String(device.hostAPIName || "");
      this.audioAttempts = buildNodeAudioAttempts(buildNodeAudioDeviceProbeTargets(devices, effectiveDeviceId, deviceName, hostAPIName, channelCount, sampleRate));
      this.audioAttemptIndex = 0;
      this.audioAttemptHistory = [];
      this.audioStartSerial += 1;
      this.startAvailableAudioAttempt(pa, this.audioStartSerial, 0, "");
      return { ok: true };
    } catch (error) {
      this.errorMessage = messageOf(error);
      this.stop();
      return { ok: false, error: this.errorMessage };
    }
  }

  private startAudioAttempt(pa: any, attempt: NodeAudioAttempt, serial: number): void {
    this.closeInput();
    this.deviceId = attempt.deviceId;
      this.deviceName = attempt.hostAPIName ? `${attempt.deviceName} [${attempt.hostAPIName}]` : attempt.deviceName;
    this.channelCount = attempt.channelCount;
    this.sampleRate = attempt.sampleRate;
    this.sampleKind = attempt.sampleKind;
    this.audioAttemptStartedBytes = this.bytesReceived;
    this.audioAttemptPeakPercent = 0;
    this.probeActive = true;
    this.probeMessage = `probing ${attempt.label}`;
    this.lastRmsPercent = 0;
    this.lastPeakPercent = 0;
    this.lastDbFs = null;
    this.lastBufferBytes = 0;
    this.rateWindowStartedAt = Date.now();
    this.rateWindowBytes = 0;
    this.bytesPerSecond = 0;
    const inOptions: Record<string, unknown> = {
      channelCount: attempt.channelCount,
      sampleFormat: attempt.sampleFormat,
      sampleRate: attempt.sampleRate,
      closeOnError: false,
    };
    if (Number.isFinite(attempt.deviceId) && attempt.deviceId >= 0) {
      inOptions.deviceId = attempt.deviceId;
    }
    this.input = new pa.AudioIO({ inOptions });
    this.input.on("data", (buffer: Buffer) => {
      const now = Date.now();
      const level = attempt.sampleKind === "float32" ? measureFloat32AudioLevel(buffer) : measurePcm16AudioLevel(buffer);
      this.bytesReceived += buffer.length;
      this.rateWindowBytes += buffer.length;
      if (!this.rateWindowStartedAt) this.rateWindowStartedAt = now;
      const elapsed = now - this.rateWindowStartedAt;
      if (elapsed >= 500) {
        this.bytesPerSecond = Math.round((this.rateWindowBytes * 1000) / Math.max(1, elapsed));
        this.rateWindowBytes = 0;
        this.rateWindowStartedAt = now;
      }
      this.lastAudioAt = now;
      this.lastBufferBytes = buffer.length;
      this.lastRmsPercent = level.rmsPercent;
      this.lastPeakPercent = level.peakPercent;
      if (level.peakPercent > this.audioAttemptPeakPercent) this.audioAttemptPeakPercent = level.peakPercent;
      this.lastDbFs = level.dbFs;
      if (level.peakPercent > 0 || level.rmsPercent > 0) {
        this.probeActive = false;
        this.probeMessage = `active ${attempt.label}`;
        this.recordAudioAttempt(attempt.label, "active signal");
      }
      this.pool.add(buffer, level.rmsPercent, attempt.sampleKind);
    });
    this.input.on("error", (error: Error) => {
      this.errorMessage = messageOf(error);
      this.tryNextAudioAttempt(pa, serial, `error: ${this.errorMessage}`);
    });
    this.input.start();
    if (typeof this.input.resume === "function") this.input.resume();
    this.running = true;
    this.errorMessage = "";
    this.recordAudioAttempt(attempt.label, "opened");
    this.scheduleAudioAttemptCheck(pa, serial);
  }

  private startAvailableAudioAttempt(pa: any, serial: number, startIndex: number, previousReason: string): void {
    let lastReason = previousReason;
    for (let index = Math.max(0, startIndex); index < this.audioAttempts.length; index += 1) {
      this.audioAttemptIndex = index;
      try {
        if (lastReason) this.probeMessage = `${lastReason}; trying ${this.audioAttempts[index].label}`;
        this.startAudioAttempt(pa, this.audioAttempts[index], serial);
        return;
      } catch (error) {
        lastReason = `error: ${messageOf(error)}`;
        this.errorMessage = lastReason;
        this.recordAudioAttempt(this.audioAttempts[index]?.label || `attempt ${index + 1}`, lastReason);
      }
    }
    this.probeActive = false;
    this.probeMessage = lastReason || "no usable Node audio format";
    throw new Error(this.probeMessage);
  }

  private scheduleAudioAttemptCheck(pa: any, serial: number): void {
    if (this.audioAttemptTimer) clearTimeout(this.audioAttemptTimer);
    this.audioAttemptTimer = setTimeout(() => {
      if (!this.running || serial !== this.audioStartSerial) return;
      const bytesForAttempt = this.bytesReceived - this.audioAttemptStartedBytes;
      if (this.audioAttemptPeakPercent > 0 || this.lastPeakPercent > 0 || this.lastRmsPercent > 0) {
        this.probeActive = false;
        return;
      }
      const reason = bytesForAttempt > 0 ? "silent samples" : "no audio bytes";
      this.tryNextAudioAttempt(pa, serial, reason);
    }, 1400);
  }

  private tryNextAudioAttempt(pa: any, serial: number, reason: string): void {
    if (serial !== this.audioStartSerial) return;
    const currentAttempt = this.audioAttempts[this.audioAttemptIndex];
    if (currentAttempt) this.recordAudioAttempt(currentAttempt.label, reason);
    if (this.audioAttemptIndex + 1 >= this.audioAttempts.length) {
      this.probeActive = false;
      this.probeMessage = `no live signal detected (${reason})`;
      this.errorMessage = this.probeMessage;
      this.closeInput();
      this.running = false;
      return;
    }
    this.closeInput();
    this.probeMessage = `${reason}; trying next audio format`;
    if (this.audioAttemptRetryTimer) clearTimeout(this.audioAttemptRetryTimer);
    this.audioAttemptRetryTimer = setTimeout(() => {
      this.audioAttemptRetryTimer = null;
      if (serial !== this.audioStartSerial) return;
      try {
        this.startAvailableAudioAttempt(pa, serial, this.audioAttemptIndex + 1, reason);
      } catch (error) {
        this.errorMessage = messageOf(error);
      }
    }, 180);
  }

  private closeInput(): void {
    if (this.audioAttemptTimer) {
      clearTimeout(this.audioAttemptTimer);
      this.audioAttemptTimer = null;
    }
    if (this.audioAttemptRetryTimer) {
      clearTimeout(this.audioAttemptRetryTimer);
      this.audioAttemptRetryTimer = null;
    }
    if (this.input) {
      try {
        if (typeof this.input.abort === "function") this.input.abort();
        else this.input.quit();
      } catch {}
    }
    this.input = null;
  }

  stop(): void {
    this.audioStartSerial += 1;
    this.closeInput();
    this.running = false;
    this.probeActive = false;
  }

  private recordAudioAttempt(label: string, result: string): void {
    const normalizedLabel = String(label || "audio attempt");
    const normalizedResult = String(result || "");
    const last = this.audioAttemptHistory[this.audioAttemptHistory.length - 1];
    if (last && last.label === normalizedLabel && last.result === normalizedResult) return;
    this.audioAttemptHistory.push({ label: normalizedLabel, result: normalizedResult });
    if (this.audioAttemptHistory.length > 24) this.audioAttemptHistory.splice(0, this.audioAttemptHistory.length - 24);
  }

  status() {
    return {
      available: this.isAvailable(),
      running: this.running,
      deviceId: this.deviceId,
      deviceName: this.deviceName || null,
      errorMessage: this.errorMessage || this.loadErrorMessage || null,
      bytesReceived: this.bytesReceived,
      bytesPerSecond: this.bytesPerSecond,
      channelCount: this.channelCount,
      sampleRate: this.sampleRate,
      sampleKind: this.sampleKind,
      lastAudioAt: this.lastAudioAt || null,
      lastBufferBytes: this.lastBufferBytes,
      rmsPercent: this.lastRmsPercent,
      peakPercent: this.lastPeakPercent,
      dbFs: this.lastDbFs,
      probeActive: this.probeActive,
      probeMessage: this.probeMessage || null,
      probeAttempt: this.audioAttemptIndex + 1,
      probeAttempts: this.audioAttempts.length,
      attemptHistory: this.audioAttemptHistory.slice(-12),
    };
  }

  diagnostics() {
    const modulePath = resolveOptionalModule("naudiodon");
    const moduleRoot = modulePath ? findNodeModuleRoot(modulePath, "naudiodon") : "";
    const packageVersion = moduleRoot ? readPackageVersion(moduleRoot) : "";
    const nativeBinaries = moduleRoot ? findNativeBinaries(moduleRoot).slice(0, 12) : [];
    const available = this.isAvailable();
    return {
      available,
      running: this.running,
      errorMessage: this.errorMessage || this.loadErrorMessage || null,
      nodeVersion: process.version,
      nodeModulesAbi: process.versions.modules,
      nodeExecPath: process.execPath,
      platform: process.platform,
      arch: process.arch,
      modulePath: modulePath || null,
      moduleRoot: moduleRoot || null,
      packageVersion: packageVersion || null,
      nativeBinaries,
      repairHint: "Run repair-audio.cmd on the agent PC with the same Node version/architecture used to run start-agent.cmd, then run audio-diagnose.cmd.",
    };
  }

  private isAvailable(): boolean {
    try {
      this.loadPortAudio();
      return true;
    } catch {
      return false;
    }
  }

  private loadPortAudio(): any {
    if (!this.portAudio) {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      try {
        this.portAudio = require("naudiodon");
        this.loadErrorMessage = "";
      } catch (error) {
        this.loadErrorMessage = formatNodeAudioLoadError(error);
        throw new Error(this.loadErrorMessage);
      }
    }
    return this.portAudio;
  }
}

function printNodeAudioDiagnostics(): void {
  const nodeAudio = new NodeAudioCapture(new AudioEntropyPool());
  const diagnostics = nodeAudio.diagnostics();
  console.log(`TSim entropy agent ${AGENT_VERSION} Node audio diagnose`);
  console.log(`Node: ${diagnostics.nodeVersion} ABI ${diagnostics.nodeModulesAbi} ${diagnostics.platform}/${diagnostics.arch}`);
  console.log(`node executable: ${diagnostics.nodeExecPath || process.execPath}`);
  console.log(`naudiodon module: ${diagnostics.modulePath || "not found"}`);
  console.log(`naudiodon version: ${diagnostics.packageVersion || "unknown"}`);
  if (diagnostics.nativeBinaries.length) {
    console.log("native binaries:");
    diagnostics.nativeBinaries.forEach((file) => console.log(`  ${file}`));
  } else {
    console.log("native binaries: none found");
  }
  console.log(`available: ${diagnostics.available}`);
  if (diagnostics.errorMessage) console.log(`error: ${diagnostics.errorMessage}`);
  try {
    const devices = nodeAudio.listDevices();
    console.log(`input devices: ${devices.length}`);
    devices.forEach((device) => console.log(`  ${device.id}: ${device.name} (${device.channels} ch, ${device.sampleRate} Hz, ${device.hostAPIName || "unknown host"})`));
  } catch (error) {
    console.log(`device list failed: ${messageOf(error)}`);
  }
  if (!diagnostics.available) {
    console.log(`repair: ${diagnostics.repairHint}`);
    process.exitCode = 2;
  }
}

async function writeOrUploadSupportReport(args: ParsedArgs): Promise<void> {
  const configPath = path.resolve(String(args.config || DEFAULT_CONFIG));
  const report = buildSupportReport(configPath, null, null, null);
  if (args.upload === true) {
    const result = await uploadSupportReport(configPath, report);
    console.log(`Uploaded entropy-agent debug report: ${result.reportId || "ok"}`);
    if (result.summary) console.log(JSON.stringify(result.summary, null, 2));
    return;
  }
  const outputFile = path.resolve(String(args.out || path.join(process.cwd(), `entropy-agent-debug-${safeTimestamp()}.json`)));
  fs.writeFileSync(outputFile, JSON.stringify(report, null, 2), "utf8");
  console.log(`Wrote entropy-agent debug report: ${outputFile}`);
}

function buildSupportReport(
  configPath: string,
  runtime: AgentRuntime | null,
  audioPool: AudioEntropyPool | null,
  nodeAudio: NodeAudioCapture | null,
) {
  const effectiveNodeAudio = nodeAudio || new NodeAudioCapture(new AudioEntropyPool());
  const configStatus = safeReadAgentGuiStatus(configPath);
  return {
    reportType: "tsim-entropy-agent-debug-v1",
    createdAt: new Date().toISOString(),
    agentVersion: AGENT_VERSION,
    configPath,
    config: configStatus,
    process: {
      nodeVersion: process.version,
      nodeModulesAbi: process.versions.modules,
      platform: process.platform,
      arch: process.arch,
      execPath: process.execPath,
      cwd: process.cwd(),
    },
    packageFiles: describePackageFiles(),
    npmVersion: runQuickCommand("npm", ["--version"]),
    nodeAudio: effectiveNodeAudio.diagnostics(),
    nodeAudioDevices: safeListNodeAudioDevices(effectiveNodeAudio),
    windowsAudioInputs: listSystemAudioInputs(),
    audioPool: audioPool ? audioPool.status() : null,
    runtime: runtime ? runtime.getStatus() : null,
  };
}

function safeReadAgentGuiStatus(configPath: string) {
  try {
    return readAgentGuiStatus(configPath);
  } catch (error) {
    return {
      configured: false,
      version: AGENT_VERSION,
      configPath,
      error: messageOf(error),
    };
  }
}

function safeListNodeAudioDevices(nodeAudio: NodeAudioCapture) {
  try {
    return nodeAudio.listDevices();
  } catch (error) {
    return { error: messageOf(error), devices: [] };
  }
}

function saveNodeAudioPreferences(configPath: string, input: { deviceId?: number; deviceName?: string; autoStart?: boolean }): void {
  if (!fs.existsSync(configPath)) return;
  const config = normalizeAgentConfig(JSON.parse(fs.readFileSync(configPath, "utf8")), configPath);
  if (Number.isFinite(input.deviceId)) config.nodeAudioDeviceId = Math.floor(Number(input.deviceId));
  if (input.deviceName !== undefined) config.nodeAudioDeviceName = String(input.deviceName || "");
  if (input.autoStart !== undefined) config.nodeAudioAutoStart = input.autoStart === true;
  writeAgentConfig(configPath, config, true);
}

function autoStartRememberedNodeAudio(configPath: string, nodeAudio: NodeAudioCapture): void {
  if (!fs.existsSync(configPath)) return;
  try {
    const config = normalizeAgentConfig(JSON.parse(fs.readFileSync(configPath, "utf8")), configPath);
    if (config.nodeAudioAutoStart !== true && !Number.isFinite(config.nodeAudioDeviceId)) return;
    const deviceId = Number.isFinite(config.nodeAudioDeviceId) ? Number(config.nodeAudioDeviceId) : -1;
    nodeAudio.start(deviceId);
  } catch {
    // Startup should not fail because an old audio device is unavailable.
  }
}

function describePackageFiles() {
  const candidates = [
    "package.json",
    "VERSION.txt",
    "sync.dat",
    path.join("dist", "packages", "entropy-agent", "assets", "sync.dat"),
    "install-windows.ps1",
    "repair-audio.cmd",
    "audio-diagnose.cmd",
    path.join("node_modules", "naudiodon", "package.json"),
    path.join("node_modules", "naudiodon", "build", "Release", "naudiodon.node"),
    path.join("node_modules", "segfault-handler", "package.json"),
    path.join("node_modules", "segfault-handler", "build", "Release", "segfault-handler.node"),
  ];
  return candidates.map((relativePath) => {
    const fullPath = path.resolve(process.cwd(), relativePath);
    try {
      const stat = fs.statSync(fullPath);
      return {
        path: relativePath.replace(/\\/g, "/"),
        exists: true,
        bytes: stat.size,
        mtime: stat.mtime.toISOString(),
      };
    } catch {
      return {
        path: relativePath.replace(/\\/g, "/"),
        exists: false,
      };
    }
  });
}

async function uploadSupportReport(configPath: string, report: any): Promise<any> {
  const config = loadConfig({ _: [], config: configPath });
  const uploadUrl = toEntropyDebugUploadUrl(requireServerUrl(config.serverUrl, "serverUrl"));
  const body = {
    type: "agent.debugReport",
    agentId: config.agentId,
    publicKey: config.publicKey,
    createdAt: report.createdAt || new Date().toISOString(),
    report,
  };
  const payload = {
    ...body,
    signature: signCanonical(config.privateKey, body),
  };
  return postJson(uploadUrl, payload, config);
}

function toEntropyDebugUploadUrl(serverUrl: string): string {
  const url = new URL(toWebSocketUrl(serverUrl));
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  url.pathname = "/api/entropy/agent-debug";
  url.search = "";
  url.hash = "";
  return url.toString();
}

function toEntropyPairClaimUrl(serverUrl: string): string {
  const url = new URL(toWebSocketUrl(serverUrl));
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  url.pathname = "/api/entropy/agent-pair/claim";
  url.search = "";
  url.hash = "";
  return url.toString();
}

function postJson(targetUrl: string, body: unknown, config: AgentConfig): Promise<any> {
  return new Promise((resolve, reject) => {
    const url = new URL(targetUrl);
    const data = Buffer.from(JSON.stringify(body), "utf8");
    const isHttps = url.protocol === "https:";
    const options: any = {
      method: "POST",
      hostname: url.hostname,
      port: url.port ? Number(url.port) : (isHttps ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      headers: {
        "content-type": "application/json",
        "content-length": data.length,
        "user-agent": `TSim-Entropy-Agent/${AGENT_VERSION}`,
      },
      timeout: 10000,
    };
    if (isHttps) {
      if (config.allowInsecureTls === true || config.privateTlsFallbackActive === true) {
        options.rejectUnauthorized = false;
      }
      if (config.caFile) {
        try {
          options.ca = fs.readFileSync(path.resolve(config.caFile));
        } catch (error) {
          reject(new Error(`Cannot read caFile ${config.caFile}: ${messageOf(error)}`));
          return;
        }
      }
    }
    const request = (isHttps ? https : http).request(options, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let parsed: any = null;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {}
        if (Number(response.statusCode || 0) < 200 || Number(response.statusCode || 0) >= 300) {
          reject(new Error((parsed && parsed.error) || text || `HTTP ${response.statusCode}`));
          return;
        }
        resolve(parsed || { ok: true });
      });
    });
    request.on("timeout", () => {
      request.destroy(new Error("debug upload timeout"));
    });
    request.on("error", reject);
    request.end(data);
  });
}

function runQuickCommand(command: string, args: string[]): string {
  try {
    return childProcess.execFileSync(command, args, {
      encoding: "utf8",
      timeout: 3000,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    return `unavailable: ${messageOf(error)}`;
  }
}

function safeTimestamp(): string {
  return new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
}

function measurePcm16AudioLevel(buffer: Buffer): { rmsPercent: number; peakPercent: number; dbFs: number | null } {
  const samples = Math.floor(buffer.length / 2);
  if (!samples) return { rmsPercent: 0, peakPercent: 0, dbFs: null };
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < samples; i += 1) {
    const raw = buffer.readInt16LE(i * 2);
    const value = raw / 32768;
    const abs = Math.abs(raw) / 32768;
    if (abs > peak) peak = abs;
    sum += value * value;
  }
  const rms = Math.sqrt(sum / samples);
  const dbFs = rms > 0 ? Math.round(20 * Math.log10(rms) * 10) / 10 : null;
  return {
    rmsPercent: Math.max(0, Math.min(100, Math.round(rms * 320))),
    peakPercent: Math.max(0, Math.min(100, Math.round(peak * 100))),
    dbFs,
  };
}

function measureFloat32AudioLevel(buffer: Buffer): { rmsPercent: number; peakPercent: number; dbFs: number | null } {
  const samples = Math.floor(buffer.length / 4);
  if (!samples) return { rmsPercent: 0, peakPercent: 0, dbFs: null };
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < samples; i += 1) {
    const value = clampNumber(buffer.readFloatLE(i * 4), -1, 1);
    const abs = Math.abs(value);
    if (abs > peak) peak = abs;
    sum += value * value;
  }
  const rms = Math.sqrt(sum / samples);
  const dbFs = rms > 0 ? Math.round(20 * Math.log10(rms) * 10) / 10 : null;
  return {
    rmsPercent: Math.max(0, Math.min(100, Math.round(rms * 320))),
    peakPercent: Math.max(0, Math.min(100, Math.round(peak * 100))),
    dbFs,
  };
}

function estimateAudioEntropy(buffer: Buffer, offset: number, filled: number) {
  const windowBytes = Math.max(0, Math.min(buffer.length, Math.floor(Number(filled) || 0)));
  if (windowBytes < 256) {
    return {
      windowBytes,
      ready: false,
      quality: "warming-up",
      qualityClass: "warn",
      qualityReason: "need at least 256 audio bytes",
      shannonBitsPerByte: 0,
      minEntropyBitsPerByte: 0,
      lsbEntropyBits: 0,
      lsb2EntropyBits: 0,
      bitBalancePercent: 0,
      serialCorrelation: null,
      estimatedUsableBits: 0,
    };
  }
  const counts = new Uint32Array(256);
  const lsbCounts = new Uint32Array(2);
  const lsb2Counts = new Uint32Array(4);
  let oneBits = 0;
  let previous = 0;
  let sumX = 0;
  let sumY = 0;
  let sumX2 = 0;
  let sumY2 = 0;
  let sumXY = 0;
  let pairCount = 0;
  let maxCount = 0;
  const start = (offset - windowBytes + buffer.length) % buffer.length;
  for (let i = 0; i < windowBytes; i += 1) {
    const value = buffer[(start + i) % buffer.length];
    const count = ++counts[value];
    if (count > maxCount) maxCount = count;
    lsbCounts[value & 1] += 1;
    lsb2Counts[value & 3] += 1;
    oneBits += popcount8(value);
    if (i > 0) {
      sumX += previous;
      sumY += value;
      sumX2 += previous * previous;
      sumY2 += value * value;
      sumXY += previous * value;
      pairCount += 1;
    }
    previous = value;
  }
  const shannonBitsPerByte = roundMetric(shannonEntropy(counts, windowBytes));
  const minEntropyBitsPerByte = roundMetric(-Math.log2(maxCount / windowBytes));
  const lsbEntropyBits = roundMetric(shannonEntropy(lsbCounts, windowBytes));
  const lsb2EntropyBits = roundMetric(shannonEntropy(lsb2Counts, windowBytes));
  const bitBalancePercent = roundMetric((oneBits * 100) / Math.max(1, windowBytes * 8));
  let serialCorrelation: number | null = null;
  if (pairCount > 1) {
    const numerator = pairCount * sumXY - sumX * sumY;
    const denominatorX = pairCount * sumX2 - sumX * sumX;
    const denominatorY = pairCount * sumY2 - sumY * sumY;
    const denominator = Math.sqrt(Math.max(0, denominatorX * denominatorY));
    serialCorrelation = denominator > 0 ? roundMetric(numerator / denominator) : null;
  }
  const balanceDistance = Math.abs(bitBalancePercent - 50);
  const correlationAbs = Math.abs(serialCorrelation ?? 0);
  const estimatedBitsPerByte = Math.max(0, Math.min(minEntropyBitsPerByte, shannonBitsPerByte, lsb2EntropyBits * 3.25));
  const estimatedUsableBits = Math.floor(estimatedBitsPerByte * windowBytes);
  let quality = "weak";
  let qualityClass = "bad";
  let qualityReason = "low measured entropy";
  if (shannonBitsPerByte >= 7.35 && minEntropyBitsPerByte >= 5.25 && lsb2EntropyBits >= 1.85 && balanceDistance <= 4.5 && correlationAbs <= 0.2) {
    quality = "good";
    qualityClass = "ok";
    qualityReason = "balanced byte/bit distribution";
  } else if (shannonBitsPerByte >= 6.6 && minEntropyBitsPerByte >= 4.25 && lsb2EntropyBits >= 1.65 && balanceDistance <= 8 && correlationAbs <= 0.35) {
    quality = "usable";
    qualityClass = "warn";
    qualityReason = "usable, but not strong";
  } else if (balanceDistance > 12) {
    qualityReason = "bit balance is skewed";
  } else if (lsb2EntropyBits < 1.4) {
    qualityReason = "low low-bit entropy";
  } else if (correlationAbs > 0.45) {
    qualityReason = "high serial correlation";
  }
  return {
    windowBytes,
    ready: true,
    quality,
    qualityClass,
    qualityReason,
    shannonBitsPerByte,
    minEntropyBitsPerByte,
    lsbEntropyBits,
    lsb2EntropyBits,
    bitBalancePercent,
    serialCorrelation,
    estimatedUsableBits,
  };
}

function shannonEntropy(counts: Uint32Array, total: number): number {
  if (!total) return 0;
  let entropy = 0;
  for (let i = 0; i < counts.length; i += 1) {
    const count = counts[i];
    if (!count) continue;
    const p = count / total;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function roundMetric(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 1000) / 1000;
}

function popcount8(value: number): number {
  let v = value & 0xff;
  v = v - ((v >> 1) & 0x55);
  v = (v & 0x33) + ((v >> 2) & 0x33);
  return (v + (v >> 4)) & 0x0f;
}

function normalizeAudioSampleRate(value: unknown): number {
  const sampleRate = Math.round(Number(value));
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000) return 44100;
  return sampleRate;
}

function buildNodeAudioDeviceProbeTargets(
  devices: any[],
  selectedDeviceId: number,
  selectedDeviceName: string,
  selectedHostAPIName: string,
  selectedChannels: number,
  selectedSampleRate: number,
): Array<{ deviceId: number; deviceName: string; hostAPIName: string; maxChannels: number; preferredSampleRate: number }> {
  const targets: Array<{ deviceId: number; deviceName: string; hostAPIName: string; maxChannels: number; preferredSampleRate: number }> = [];
  const seen = new Set<number>();
  const add = (deviceId: number, deviceName: string, hostAPIName: string, maxChannels: number, preferredSampleRate: number) => {
    if (seen.has(deviceId)) return;
    seen.add(deviceId);
    targets.push({ deviceId, deviceName, hostAPIName, maxChannels, preferredSampleRate });
  };
  add(selectedDeviceId, selectedDeviceName, selectedHostAPIName, selectedChannels, selectedSampleRate);
  if (selectedDeviceId !== -1) {
    const selectedKey = normalizeAudioDeviceName(selectedDeviceName);
    const selectedTokens = new Set(selectedKey.split(" ").filter((part) => part.length >= 3));
    const scored = devices
      .map((device, index) => ({ device, index, score: scoreAudioDeviceSimilarity(selectedTokens, selectedKey, device) }))
      .filter((entry) => Number(entry.device?.maxInputChannels || 0) > 0 && entry.score > 0)
      .sort((a, b) => b.score - a.score);
    for (const entry of scored) {
      const device = entry.device;
      const id = Number.isFinite(device.id) ? Number(device.id) : entry.index;
      add(
        id,
        String(device.name || `Input device ${id}`),
        String(device.hostAPIName || ""),
        Number(device.maxInputChannels || 1),
        normalizeAudioSampleRate(device.defaultSampleRate),
      );
    }
  }
  add(-1, "Default Node/PortAudio input", "default", 2, 44100);
  return targets;
}

function buildNodeAudioAttempts(targets: Array<{ deviceId: number; deviceName: string; hostAPIName: string; maxChannels: number; preferredSampleRate: number }>): NodeAudioAttempt[] {
  const formats: Array<{ sampleFormat: number; sampleKind: "pcm16" | "float32"; name: string }> = [
    { sampleFormat: 16, sampleKind: "pcm16", name: "pcm16" },
    { sampleFormat: 1, sampleKind: "float32", name: "float32" },
  ];
  const attempts: NodeAudioAttempt[] = [];
  const seen = new Set<string>();
  for (const target of targets) {
    const channels = Array.from(new Set([1, Math.max(1, Math.min(2, Math.floor(target.maxChannels || 1)))])).filter((value) => value >= 1);
    const rates = Array.from(new Set([
      normalizeAudioSampleRate(target.preferredSampleRate),
      48000,
      44100,
      32000,
      22050,
      16000,
      11025,
    ]));
    for (const channelCount of channels) {
      for (const sampleRate of rates) {
        for (const format of formats) {
          const key = `${target.deviceId}:${channelCount}:${sampleRate}:${format.sampleKind}`;
          if (seen.has(key)) continue;
          seen.add(key);
          attempts.push({
            deviceId: target.deviceId,
            deviceName: target.deviceName,
            hostAPIName: target.hostAPIName,
            channelCount,
            sampleRate,
            sampleFormat: format.sampleFormat,
            sampleKind: format.sampleKind,
            label: `${target.deviceName}${target.hostAPIName ? ` [${target.hostAPIName}]` : ""} ${channelCount} ch @ ${sampleRate} Hz ${format.name}`,
          });
        }
      }
    }
  }
  return attempts;
}

function normalizeAudioDeviceName(value: string): string {
  return String(value || "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(microphone|mikrofon|usb|audio|device|input|array|line|in|high|definition|communications)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function scoreAudioDeviceSimilarity(selectedTokens: Set<string>, selectedKey: string, device: any): number {
  const maxInput = Number(device?.maxInputChannels || 0);
  if (maxInput <= 0) return 0;
  const name = String(device?.name || "");
  const key = normalizeAudioDeviceName(name);
  if (!key) return 0;
  let score = 0;
  if (key === selectedKey) score += 100;
  if (key.includes(selectedKey) || selectedKey.includes(key)) score += 50;
  for (const token of key.split(" ")) {
    if (selectedTokens.has(token)) score += 10;
  }
  const host = String(device?.hostAPIName || "").toLowerCase();
  if (host.includes("wasapi")) score += 8;
  if (host.includes("directsound")) score += 4;
  if (host.includes("mme")) score += 2;
  return score;
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(min, Math.min(max, value));
}

function resolveOptionalModule(moduleName: string): string {
  try {
    return require.resolve(moduleName);
  } catch {
    return "";
  }
}

function findNodeModuleRoot(startFile: string, packageName: string): string {
  let dir = path.dirname(startFile);
  for (let i = 0; i < 12; i += 1) {
    const packageJson = path.join(dir, "package.json");
    if (fs.existsSync(packageJson)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(packageJson, "utf8")) as { name?: string };
        if (parsed.name === packageName) return dir;
      } catch {}
    }
    if (path.basename(dir) === packageName) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return "";
}

function readPackageVersion(packageRoot: string): string {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8")) as { version?: string };
    return String(parsed.version || "");
  } catch {
    return "";
  }
}

function findNativeBinaries(root: string): string[] {
  const result: string[] = [];
  const stack = [root];
  while (stack.length && result.length < 40) {
    const current = stack.pop();
    if (!current) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        stack.push(full);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".node")) {
        result.push(full);
      }
    }
  }
  return result;
}

function formatNodeAudioLoadError(error: unknown): string {
  const message = messageOf(error);
  const nodeInfo = `Node ${process.version}, ABI ${process.versions.modules}, ${process.platform}/${process.arch}`;
  if (/NODE_MODULE_VERSION|was compiled against|Module did not self-register|not a valid Win32 application|%1 is not a valid Win32 application|The specified module could not be found|Cannot find module/i.test(message)) {
    return `${message} (${nodeInfo}). Native Node audio is installed for another Node version/architecture or is missing. Run repair-audio.cmd on this PC, then start-agent.cmd again.`;
  }
  return `${message} (${nodeInfo})`;
}

class AgentRuntime {
  private ws: WebSocket | null = null;
  private pending = new Map<string, PendingContribution>();
  private reconnectTimer: NodeJS.Timeout | null = null;
  private config: AgentConfig | null = null;
  private manualStop = true;
  private privateTlsFallbackActive = false;
  private wsUrlOverride = "";
  private statusText = "stopped";
  private serverPublicKeyFingerprint = "";
  private serverAssignedRole = "";
  private serverAssignedAssurance = "";
  private accepted = false;
  private retryingPrivateTls = false;
  private retryingWsToWss = false;
  private diagnosticInFlight = false;
  private lastDiagnostic: DiagnosticResult | null = null;
  private lastRollId = "";
  private lastLatencyMs: number | null = null;
  private reconnectCount = 0;
  private counters = { commits: 0, reveals: 0, notReady: 0, timeouts: 0, errors: 0 };
  private events: Array<{ at: string; type: string; message: string }> = [];

  constructor(
    private readonly configPath: string,
    private readonly audioPool: AudioEntropyPool,
    private readonly nodeAudio: NodeAudioCapture,
  ) {}

  async start(): Promise<void> {
    this.manualStop = false;
    this.privateTlsFallbackActive = false;
    this.wsUrlOverride = "";
    this.lastDiagnostic = null;
    this.config = normalizeAgentConfig(JSON.parse(fs.readFileSync(this.configPath, "utf8")), this.configPath);
    this.config.serverUrl = toWebSocketUrl(requireServerUrl(this.config.serverUrl, "serverUrl"));
    this.statusText = "checking transport";
    const result = await this.runTransportDiagnostic(this.activeServerUrl());
    if (this.manualStop) return;
    if (!result?.accepted) {
      const detail = result ? describeDiagnosticFailure(result) : "diagnose did not return a result";
      this.manualStop = true;
      this.statusText = `not connected: ${detail}`;
      this.log("connect", `Connect stopped before persistent socket: ${detail}${result?.recommendation ? `. ${result.recommendation}` : ""}`);
      return;
    }
    this.open();
  }

  stop(): void {
    this.manualStop = true;
    this.statusText = "stopped";
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.ws) {
      try { this.ws.close(); } catch {}
    }
    this.ws = null;
    this.accepted = false;
    this.log("status", "Disconnected");
  }

  getStatus() {
    return {
      running: !this.manualStop,
      connected: !!this.ws && this.ws.readyState === WebSocket.OPEN,
      accepted: this.accepted,
      statusText: this.statusText,
      activeAgentId: this.config?.agentId || null,
      activeFingerprint: this.config ? publicKeyFingerprint(this.config.publicKey) : null,
      activeConfigPath: this.config?.configPath || null,
      activeServerUrl: this.activeServerUrl(),
      seedPolicy: this.config ? buildSeedPolicy(this.config) : null,
      serverPublicKeyFingerprint: this.serverPublicKeyFingerprint,
      serverAssignedRole: this.serverAssignedRole || null,
      serverAssignedAssurance: this.serverAssignedAssurance || null,
      diagnosticInFlight: this.diagnosticInFlight,
      lastDiagnostic: this.lastDiagnostic,
      lastRollId: this.lastRollId || null,
      lastLatencyMs: this.lastLatencyMs,
      reconnectCount: this.reconnectCount,
      counters: this.counters,
      events: this.events.slice(-50).reverse(),
      audio: this.audioPool.status(),
      nodeAudio: this.nodeAudio.status(),
    };
  }

  private open(): void {
    if (this.manualStop || !this.config) return;
    const serverUrl = this.activeServerUrl();
    this.statusText = "connecting";
    this.log("connect", `Connecting to ${serverUrl}`);
    const wsConfig = {
      ...this.config,
      allowInsecureTls: this.config.allowInsecureTls === true || this.privateTlsFallbackActive,
      privateTlsFallbackActive: this.privateTlsFallbackActive,
    };
    if (isWssUrl(serverUrl) && wsConfig.allowInsecureTls) {
      this.log("tls", "WARNING: TLS certificate verification is disabled for this connection");
    }
    if (isWssUrl(serverUrl) && wsConfig.caFile) {
      this.log("tls", `Using CA file: ${path.resolve(wsConfig.caFile)}`);
    }
    this.ws = new WebSocket(serverUrl, buildWebSocketOptions(serverUrl, wsConfig));
    this.accepted = false;
    this.retryingPrivateTls = false;
    this.retryingWsToWss = false;
    let lastSocketError = "";

    this.ws.once("open", () => {
      this.statusText = "socket open";
      this.log("connect", "Socket open");
    });
    this.ws.on("message", (raw) => this.handleMessage(raw));
    this.ws.once("error", (error) => {
      this.counters.errors += 1;
      const formatted = formatSocketError(error, serverUrl);
      lastSocketError = formatted;
      this.retryingWsToWss = shouldRetryWithWssUpgrade(serverUrl, error);
      if (this.retryingWsToWss) {
        this.wsUrlOverride = upgradeWsToWssUrl(serverUrl);
        this.log("connect", `Plain ws:// connection was rejected; retrying as ${this.wsUrlOverride}`);
      } else if (shouldRetryWithPrivateTls(serverUrl, wsConfig, error)) {
        this.retryingPrivateTls = true;
        this.privateTlsFallbackActive = true;
        this.log("tls", "TLS certificate is not trusted by Node; retrying with private WSS mode and server-key pinning.");
      } else {
        this.log("error", `Socket error: ${formatted}`);
      }
    });
    this.ws.once("close", (code, reason) => {
      const retryWsToWssFromClose = shouldRetryWithWssUpgradeClose(serverUrl, code);
      if (retryWsToWssFromClose) {
        this.wsUrlOverride = upgradeWsToWssUrl(serverUrl);
        this.retryingWsToWss = true;
      }
      const retryFromClose = shouldRetryWithPrivateTlsClose(serverUrl, wsConfig, code);
      if (retryFromClose) {
        this.privateTlsFallbackActive = true;
        this.retryingPrivateTls = true;
      }
      const closeText = formatCloseEvent(code, reason).trim();
      this.statusText = this.manualStop
        ? "stopped"
        : this.retryingWsToWss
          ? "retrying as WSS"
          : this.retryingPrivateTls
          ? "retrying private WSS TLS"
          : Number(code) === 1006 && lastSocketError
          ? `transport failed: ${lastSocketError}`
          : `disconnected${closeText ? ` ${closeText}` : ""}`;
      this.accepted = false;
      this.ws = null;
      if (this.retryingWsToWss) {
        this.log("connect", `Retrying as ${this.wsUrlOverride}`);
        if (!this.manualStop) this.scheduleReconnect(25);
        return;
      }
      if (this.retryingPrivateTls) {
        this.log("tls", "Retrying connection with private WSS server-key pinning");
        if (!this.manualStop) this.scheduleReconnect(25);
        return;
      }
      if (Number(code) === 1006) {
        const detail = lastSocketError ? `: ${lastSocketError}` : "";
        this.log("error", `Transport closed with code=1006${detail}`);
        if (!this.manualStop) {
          void this.runTransportDiagnostic(serverUrl).finally(() => this.scheduleReconnect());
          return;
        }
      } else {
        this.log("connect", `Socket closed${formatCloseEvent(code, reason)}`);
      }
      if (!this.manualStop) this.scheduleReconnect();
    });
  }

  async diagnoseNow(): Promise<void> {
    if (!this.config) {
      this.config = normalizeAgentConfig(JSON.parse(fs.readFileSync(this.configPath, "utf8")), this.configPath);
    }
    this.config.serverUrl = toWebSocketUrl(requireServerUrl(this.config.serverUrl, "serverUrl"));
    await this.runTransportDiagnostic(this.activeServerUrl());
  }

  reloadConfig(): void {
    if (!fs.existsSync(this.configPath)) return;
    this.config = normalizeAgentConfig(JSON.parse(fs.readFileSync(this.configPath, "utf8")), this.configPath);
    this.config.serverUrl = toWebSocketUrl(requireServerUrl(this.config.serverUrl, "serverUrl"));
    this.log("config", `Seed policy: ${this.config.seedSourceMode}/${this.config.audioFallbackMode}, minimum audio ${this.config.minimumAudioQualityToCount}`);
  }

  private async runTransportDiagnostic(serverUrl: string): Promise<DiagnosticResult | null> {
    if (this.diagnosticInFlight || !this.config) return null;
    this.diagnosticInFlight = true;
    this.statusText = "diagnosing transport";
    this.log("diagnose", `Running transport diagnose for ${serverUrl}`);
    try {
      const result = await diagnoseTransport(serverUrl, { ...this.config }, 5000);
      this.lastDiagnostic = result;
      this.statusText = result.accepted
        ? "diagnose accepted"
        : `diagnose: ${describeDiagnosticFailure(result)}`;
      for (let i = 0; i < result.attempts.length; i += 1) {
        const attempt = result.attempts[i];
        const parts = [
          `#${i + 1}`,
          attempt.url,
          `opened=${attempt.opened ? "yes" : "no"}`,
          `accepted=${attempt.accepted ? "yes" : "no"}`,
        ];
        if (attempt.mode) parts.push(`mode=${attempt.mode}`);
        if (attempt.closeCode || attempt.closeReason) parts.push(`close=${formatCloseEvent(attempt.closeCode, attempt.closeReason).trim() || "-"}`);
        if (attempt.retry) parts.push(`retry=${attempt.retry}`);
        if (attempt.serverFingerprint) parts.push(`server=${attempt.serverFingerprint}`);
        if (attempt.serverError) parts.push(`serverError=${attempt.serverError}`);
        if (attempt.error) parts.push(`error=${attempt.error}`);
        this.log("diagnose", parts.join(" "));
      }
      this.log("diagnose", `${result.summary}. ${result.recommendation}`);
      if (result.finalUrl && result.finalUrl !== this.activeServerUrl() && (result.transportOk || result.serverAuthRejected)) {
        this.wsUrlOverride = result.finalUrl;
      }
      if (result.attempts.some((attempt) => attempt.mode === "private-wss" && (attempt.opened || attempt.accepted || attempt.serverFingerprint || attempt.serverError))) {
        this.privateTlsFallbackActive = true;
      }
      return result;
    } catch (error) {
      this.statusText = `diagnose failed: ${messageOf(error)}`;
      this.log("diagnose", `failed: ${messageOf(error)}`);
      return null;
    } finally {
      this.diagnosticInFlight = false;
    }
  }

  private scheduleReconnect(delayOverrideMs?: number): void {
    if (this.reconnectTimer || !this.config) return;
    const delayMs = typeof delayOverrideMs === "number"
      ? Math.max(0, Math.floor(delayOverrideMs))
      : normalizeInt(this.config.reconnectDelayMs, 2000, 250, 60000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnectCount += 1;
      this.open();
    }, delayMs);
  }

  private handleMessage(raw: any): void {
    if (!this.ws || !this.config) return;
    let message: any;
    try {
      message = JSON.parse(String(raw));
    } catch {
      this.log("error", "Invalid server JSON");
      return;
    }
    try {
      if (message.type === "agent.challenge") {
        this.serverPublicKeyFingerprint = publicKeyFingerprint(String(message.serverPublicKey || ""));
        handleChallenge(this.ws, this.config, message, this.activeServerUrl());
        this.log("auth", `Challenge answered; server ${this.serverPublicKeyFingerprint || "unknown"}`);
        return;
      }
      if (message.type === "agent.accepted") {
        this.accepted = true;
        this.serverAssignedRole = String(message.role || "");
        this.serverAssignedAssurance = String(message.assurance || "");
        this.statusText = "accepted";
        this.log("auth", `Accepted as ${message.agentId}${this.serverAssignedRole ? ` (${this.serverAssignedRole}/${this.serverAssignedAssurance || "unknown"})` : ""}`);
        return;
      }
      if (message.type === "entropy.request") {
        const result = handleEntropyRequest(this.ws, this.config, this.pending, message, (seed, _bytes, cfg) => this.audioPool.mix(seed, cfg));
        this.lastRollId = result.rollId;
        if (result.status === "commit") {
          this.counters.commits += 1;
          this.log("commit", `${result.rollId} round ${result.roundIndex} (${result.entropySources})`);
        } else {
          this.counters.notReady += 1;
          this.log("notReady", `${result.rollId} round ${result.roundIndex}`);
        }
        return;
      }
      if (message.type === "entropy.revealRequest") {
        const result = handleRevealRequest(this.ws, this.config, this.pending, message);
        this.lastRollId = result.rollId;
        if (result.status === "reveal") {
          this.counters.reveals += 1;
          this.lastLatencyMs = result.latencyMs ?? null;
          this.log("reveal", `${result.rollId} round ${result.roundIndex} (${result.latencyMs}ms, ${result.entropySources})`);
        } else {
          this.counters.notReady += 1;
          this.log("notReady", `${result.rollId} round ${result.roundIndex}: no matching commit`);
        }
        return;
      }
      if (message.type === "error") {
        this.counters.errors += 1;
        this.log("error", formatServerError(message));
      }
    } catch (error) {
      this.counters.errors += 1;
      this.log("error", messageOf(error));
    }
  }

  private log(type: string, message: string): void {
    this.events.push({ at: new Date().toISOString(), type, message });
    if (this.events.length > 200) this.events.splice(0, this.events.length - 200);
  }

  private activeServerUrl(): string {
    return this.wsUrlOverride || toWebSocketUrl(String(this.config?.serverUrl || ""));
  }
}

function startWebGui(args: ParsedArgs): void {
  const configPath = path.resolve(String(args.config || DEFAULT_CONFIG));
  const port = normalizeInt(args.port, 18190, 1, 65535);
  const host = String(args.host || "127.0.0.1");
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error("Agent GUI is local-only by default. Use 127.0.0.1.");
  }
  const audioPool = new AudioEntropyPool();
  const nodeAudio = new NodeAudioCapture(audioPool);
  const runtime = new AgentRuntime(configPath, audioPool, nodeAudio);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${host}:${port}`);
      if (req.method === "GET" && url.pathname === "/") {
        sendHtml(res, agentGuiHtml());
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/status") {
        sendJson(res, { ...readAgentGuiStatus(configPath), runtime: runtime.getStatus() });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/pair") {
        const body = await readJsonBody(req);
        const serverUrl = toWebSocketUrl(requireServerUrl(body.serverUrl, "TSim server URL"));
        let config: AgentConfig;
        if (fs.existsSync(configPath)) {
          config = normalizeAgentConfig(JSON.parse(fs.readFileSync(configPath, "utf8")), configPath);
          config.serverUrl = serverUrl;
        } else {
          const safeHost = sanitizeAgentId(os.hostname?.() || "pc") || crypto.randomBytes(4).toString("hex");
          config = createAgentConfig(`agent-${safeHost}-${crypto.randomBytes(4).toString("hex")}`, serverUrl);
          config.configPath = configPath;
        }
        config.allowInsecureTls = body.allowInsecureTls === true;
        config.allowPrivateTlsAutoTrust = body.allowPrivateTlsAutoTrust === false ? false : true;
        if (body.caFile) config.caFile = String(body.caFile);
        const result = await claimPairing(config, {
          pairingSecret: String(body.pairingSecret || ""),
          serverUrl,
          label: String(body.agentLabel || ""),
        });
        config.agentId = String(result.agentId || config.agentId);
        config.agentLabel = String(result.label || body.agentLabel || config.agentLabel || "");
        config.pairingId = result.pairing?.pairingId || config.pairingId;
        config.pairedAt = new Date().toISOString();
        config.pairedServerUrl = serverUrl;
        if (result.serverPublicKeyFingerprint) config.trustedServerFingerprint = String(result.serverPublicKeyFingerprint);
        writeAgentConfig(configPath, config, true);
        runtime.stop();
        runtime.reloadConfig();
        sendJson(res, { ok: true, pairing: result.pairing, ...readAgentGuiStatus(configPath), runtime: runtime.getStatus() });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/init") {
        const body = await readJsonBody(req);
        const agentId = String(body.agentId || `agent-${crypto.randomBytes(4).toString("hex")}`).trim();
        const serverUrl = requireServerUrl(body.serverUrl, "TSim server WebSocket URL");
        if (!agentId) throw new Error("Missing agent id");
        const config = createAgentConfig(agentId, serverUrl);
        config.allowInsecureTls = body.allowInsecureTls === true;
        config.allowPrivateTlsAutoTrust = body.allowPrivateTlsAutoTrust === false ? false : true;
        config.seedSourceMode = normalizeSeedSourceMode(body.seedSourceMode);
        config.audioFallbackMode = normalizeAudioFallbackMode(body.audioFallbackMode);
        config.minimumAudioQualityToCount = normalizeAudioQualityThreshold(body.minimumAudioQualityToCount);
        if (body.caFile) config.caFile = String(body.caFile);
        writeAgentConfig(configPath, config, body.force === true);
        runtime.stop();
        sendJson(res, { ...readAgentGuiStatus(configPath), runtime: runtime.getStatus() });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/seed-policy") {
        if (!fs.existsSync(configPath)) throw new Error("No agent config exists yet");
        const body = await readJsonBody(req);
        const config = normalizeAgentConfig(JSON.parse(fs.readFileSync(configPath, "utf8")), configPath);
        config.seedSourceMode = normalizeSeedSourceMode(body.seedSourceMode);
        config.audioFallbackMode = normalizeAudioFallbackMode(body.audioFallbackMode);
        config.minimumAudioQualityToCount = normalizeAudioQualityThreshold(body.minimumAudioQualityToCount);
        writeAgentConfig(configPath, config, true);
        runtime.reloadConfig();
        sendJson(res, { ok: true, ...readAgentGuiStatus(configPath), runtime: runtime.getStatus() });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/connect") {
        await runtime.start();
        sendJson(res, { ok: true, runtime: runtime.getStatus() });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/diagnose") {
        await runtime.diagnoseNow();
        sendJson(res, { ok: true, runtime: runtime.getStatus() });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/trusted-server/clear") {
        const previous = clearTrustedServerFingerprint(configPath);
        runtime.stop();
        sendJson(res, { ok: true, previousTrustedServerFingerprint: previous, ...readAgentGuiStatus(configPath), runtime: runtime.getStatus() });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/disconnect") {
        runtime.stop();
        sendJson(res, { ok: true, runtime: runtime.getStatus() });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/support-report") {
        sendJson(res, { ok: true, report: buildSupportReport(configPath, runtime, audioPool, nodeAudio) });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/support-upload") {
        const report = buildSupportReport(configPath, runtime, audioPool, nodeAudio);
        const result = await uploadSupportReport(configPath, report);
        sendJson(res, { ok: true, result });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/audio-entropy") {
        const body = await readJsonBody(req);
        const chunk = Buffer.from(String(body.chunkBase64 || ""), "base64");
        audioPool.add(chunk, Number(body.rmsPercent) || 0);
        sendJson(res, { ok: true, audio: audioPool.status() });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/system-audio-inputs") {
        sendJson(res, { ok: true, devices: listSystemAudioInputs() });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/node-audio-devices") {
        try {
          sendJson(res, { ok: true, devices: nodeAudio.listDevices(), status: nodeAudio.status(), diagnostics: nodeAudio.diagnostics() });
        } catch (error) {
          sendJson(res, { ok: false, error: messageOf(error), devices: [], status: nodeAudio.status(), diagnostics: nodeAudio.diagnostics() });
        }
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/node-audio/diagnostics") {
        sendJson(res, { ok: true, diagnostics: nodeAudio.diagnostics(), status: nodeAudio.status() });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/node-audio/start") {
        const body = await readJsonBody(req);
        const deviceId = Number(body.deviceId);
        const result = nodeAudio.start(deviceId);
        if (result.ok) {
          const status = nodeAudio.status();
          saveNodeAudioPreferences(configPath, {
            deviceId: Number.isFinite(deviceId) ? deviceId : -1,
            deviceName: String(status.deviceName || ""),
            autoStart: body.autoStart !== false,
          });
        }
        sendJson(res, { ...result, status: nodeAudio.status(), diagnostics: nodeAudio.diagnostics(), audio: audioPool.status() });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/node-audio/stop") {
        nodeAudio.stop();
        sendJson(res, { ok: true, status: nodeAudio.status(), diagnostics: nodeAudio.diagnostics(), audio: audioPool.status() });
        return;
      }
      res.statusCode = 404;
      sendJson(res, { error: "not found" });
    } catch (error) {
      res.statusCode = 400;
      sendJson(res, { error: messageOf(error) });
    }
  });

  server.on("error", (error: NodeJS.ErrnoException) => {
    void handleAgentGuiListenError(error, host, port, configPath, args);
  });

  server.listen(port, host, () => {
    console.log(`Entropy agent GUI: http://${host}:${port}/`);
    console.log(`Config: ${configPath}`);
    autoStartRememberedNodeAudio(configPath, nodeAudio);
    if ((args.autoConnect === true || args.connect === true) && fs.existsSync(configPath)) {
      console.log("Auto-connect enabled.");
      runtime.start().catch((error) => {
        console.warn(`[entropy-agent] auto-connect failed: ${messageOf(error)}`);
      });
    }
  });
}

async function handleAgentGuiListenError(error: NodeJS.ErrnoException, host: string, port: number, configPath: string, args: ParsedArgs): Promise<void> {
  const url = `http://${host}:${port}/`;
  if (error.code === "EADDRINUSE") {
    console.warn(`[entropy-agent] GUI port is already in use: ${url}`);
    const existing = await probeExistingAgentGui(host, port);
    if (existing.ok) {
      console.log(`[entropy-agent] An entropy agent GUI is already running on ${url}`);
      if (existing.agentId) console.log(`[entropy-agent] Existing agent: ${existing.agentId}`);
      if ((args.autoConnect === true || args.connect === true) && fs.existsSync(configPath)) {
        const connect = await requestExistingAgentGuiConnect(host, port);
        if (connect.ok) {
          console.log("[entropy-agent] Existing GUI was told to connect.");
        } else {
          console.warn(`[entropy-agent] Existing GUI connect request failed: ${connect.error || "unknown error"}`);
        }
      }
      console.log(`[entropy-agent] Open ${url}`);
      process.exit(0);
      return;
    }
    console.error(`[entropy-agent] Port ${host}:${port} is used by another process, not a TSim entropy agent GUI.`);
    console.error(`[entropy-agent] Close the other process or start this agent with: node dist\\packages\\entropy-agent\\src\\index.js web --config entropy-agent.json --port ${port + 1}`);
    process.exit(1);
    return;
  }
  console.error(`[entropy-agent] GUI listen failed: ${messageOf(error)}`);
  process.exit(1);
}

function probeExistingAgentGui(host: string, port: number): Promise<{ ok: boolean; agentId?: string; error?: string }> {
  return new Promise((resolve) => {
    const req = http.request({
      hostname: normalizeLocalGuiHost(host),
      port,
      path: "/api/status",
      method: "GET",
      timeout: 1000,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      res.on("end", () => {
        if (res.statusCode !== 200) {
          resolve({ ok: false, error: `status ${res.statusCode || 0}` });
          return;
        }
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { agentId?: string };
          resolve({ ok: true, agentId: parsed.agentId });
        } catch (error) {
          resolve({ ok: false, error: messageOf(error) });
        }
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (requestError) => resolve({ ok: false, error: messageOf(requestError) }));
    req.end();
  });
}

function requestExistingAgentGuiConnect(host: string, port: number): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    const req = http.request({
      hostname: normalizeLocalGuiHost(host),
      port,
      path: "/api/connect",
      method: "POST",
      timeout: 2000,
      headers: {
        "content-type": "application/json",
        "content-length": "2",
      },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      res.on("end", () => {
        if (res.statusCode !== 200) {
          resolve({ ok: false, error: `status ${res.statusCode || 0}: ${Buffer.concat(chunks).toString("utf8")}` });
          return;
        }
        resolve({ ok: true });
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (requestError) => resolve({ ok: false, error: messageOf(requestError) }));
    req.write("{}");
    req.end();
  });
}

function normalizeLocalGuiHost(host: string): string {
  return host === "localhost" ? "127.0.0.1" : host;
}

function readAgentGuiStatus(configPath: string) {
  if (!fs.existsSync(configPath)) {
    return {
        version: AGENT_VERSION,
        configured: false,
        configPath,
        serverUrlHint: SERVER_URL_HINT,
        packageFiles: describePackageFiles(),
    };
  }
  const config = JSON.parse(fs.readFileSync(configPath, "utf8")) as AgentConfig;
  const normalized = normalizeAgentConfig(config, configPath);
  const selfTest = { type: "entropy-agent.self-test", agentId: normalized.agentId, createdAt: "self-test" };
  const signature = signCanonical(normalized.privateKey, selfTest);
  return {
    configured: true,
    version: AGENT_VERSION,
    configPath,
    agentId: normalized.agentId,
    agentLabel: normalized.agentLabel || "",
    pairedAt: normalized.pairedAt || "",
    pairingId: normalized.pairingId || "",
    pairedServerUrl: normalized.pairedServerUrl || "",
    serverUrl: normalized.serverUrl || "",
    serverUrlHint: SERVER_URL_HINT,
    seedSourceMode: normalized.seedSourceMode || DEFAULT_SEED_SOURCE_MODE,
    audioFallbackMode: normalized.audioFallbackMode || DEFAULT_AUDIO_FALLBACK_MODE,
    minimumAudioQualityToCount: normalized.minimumAudioQualityToCount || DEFAULT_MINIMUM_AUDIO_QUALITY_TO_COUNT,
    allowInsecureTls: normalized.allowInsecureTls === true,
    allowPrivateTlsAutoTrust: normalized.allowPrivateTlsAutoTrust !== false,
    caFile: normalized.caFile || "",
    nodeAudioAutoStart: normalized.nodeAudioAutoStart === true,
    nodeAudioDeviceId: Number.isFinite(normalized.nodeAudioDeviceId) ? Number(normalized.nodeAudioDeviceId) : -1,
    nodeAudioDeviceName: normalized.nodeAudioDeviceName || "",
    trustedServerFingerprint: normalized.trustedServerFingerprint || "",
    publicKey: normalized.publicKey,
    fingerprint: publicKeyFingerprint(normalized.publicKey),
    selfTestOk: verifyCanonical(normalized.publicKey, selfTest, signature),
    packageFiles: describePackageFiles(),
  };
}

function clearTrustedServerFingerprint(configPath: string): string {
  if (!fs.existsSync(configPath)) throw new Error("No agent config exists yet");
  const config = normalizeAgentConfig(JSON.parse(fs.readFileSync(configPath, "utf8")), configPath);
  const previous = String(config.trustedServerFingerprint || "");
  delete config.trustedServerFingerprint;
  writeAgentConfig(configPath, config, true);
  return previous;
}

function listSystemAudioInputs(): Array<{ name: string; status?: string; source: string }> {
  if (process.platform !== "win32") return [];
  const script = `
$items = Get-CimInstance Win32_PnPEntity |
  Where-Object {
    $_.Name -and (
      $_.PNPClass -eq 'AudioEndpoint' -or
      $_.Name -match 'Microphone|Line In|Line-In|Input|Recording|Audio'
    )
  } |
  Select-Object -Property Name,Status,PNPClass
$items | ConvertTo-Json -Depth 3
`;
  try {
    const output = childProcess.execFileSync("powershell.exe", [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      script,
    ], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    }).trim();
    if (!output) return [];
    const parsed = JSON.parse(output);
    const items = Array.isArray(parsed) ? parsed : [parsed];
    const seen = new Set<string>();
    return items
      .map((item) => ({
        name: String(item?.Name || "").trim(),
        status: item?.Status ? String(item.Status) : "",
        source: item?.PNPClass ? `Windows ${String(item.PNPClass)}` : "Windows",
      }))
      .filter((item) => {
        if (!item.name) return false;
        const key = item.name.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 40);
  } catch {
    return [];
  }
}

function readJsonBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) reject(new Error("request too large"));
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error("invalid json"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, body: unknown): void {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function sendHtml(res: http.ServerResponse, body: string): void {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
}

function agentGuiHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>TSim Entropy Agent</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='12' fill='%23111722'/%3E%3Cpath d='M32 7 52 18v17c0 11-8 18-20 22C20 53 12 46 12 35V18L32 7Z' fill='%237ac7d9' opacity='.95'/%3E%3Cpath d='M22 24h20v6H30v5h10v6H30v8h-8V24Z' fill='%23111722'/%3E%3Ccircle cx='43' cy='43' r='6' fill='%23b68b5f'/%3E%3C/svg%3E">
<style>
:root{--bg:#0f141d;--panel:#171d2a;--panel2:#111722;--line:#2f3950;--text:#edf2fb;--muted:#9ca8bd;--accent:#7ac7d9;--accent2:#b68b5f;--good:#81c784;--warn:#ffb74d;--bad:#e57373}
*{box-sizing:border-box}
body{margin:0;background:radial-gradient(circle at top left,#1d2938 0,#0f141d 42%,#0b0f16 100%);color:var(--text);font-family:Segoe UI,Arial,sans-serif}
main{max-width:1120px;margin:0 auto;padding:22px}
.app-header{display:flex;justify-content:space-between;gap:18px;align-items:flex-start;padding:18px 20px;border:1px solid var(--line);background:linear-gradient(135deg,#1a2332,#111722);border-radius:10px}
.eyebrow{color:var(--accent);font-size:12px;text-transform:uppercase;letter-spacing:.08em}
h1{font-size:26px;margin:4px 0 6px}
h2{font-size:17px;margin:0 0 12px}
p{margin:6px 0;color:var(--muted)}
.header-status{text-align:right;min-width:190px}.version{display:block;color:var(--muted);font-size:12px;margin-top:8px}
.tabs{display:flex;gap:8px;margin:14px 0;position:sticky;top:0;z-index:3;padding:8px 0;background:linear-gradient(180deg,rgba(15,20,29,.98),rgba(15,20,29,.88))}
button{margin:0;padding:9px 13px;border:1px solid #455470;background:#121a28;color:#eaf7ff;border-radius:6px;cursor:pointer;font-weight:600}
button:hover{background:#182338}button.primary{background:#1e5364;border-color:#7ac7d9;color:#fff}button.danger{border-color:#8b4a4a;color:#ffd5d5}
.tabs button{border-color:#354057;background:#111722;color:#b9c5d8}.tabs button.active{background:#233044;color:#fff;border-color:var(--accent)}
.tab-panel{display:none;border:1px solid var(--line);background:rgba(23,29,42,.96);border-radius:10px;padding:16px}.tab-panel.active{display:block}
section.subpanel{border:1px solid #303a52;background:rgba(17,23,34,.72);border-radius:8px;padding:14px;margin:12px 0}
label{display:block;color:#b7c2d5;font-size:13px;margin:8px 0 4px}
input,select{width:100%;padding:9px;border:1px solid #48546d;background:#0f1521;color:#fff;border-radius:5px}
pre{white-space:pre-wrap;word-break:break-all;background:#0b0f16;border:1px solid #30364c;border-radius:6px;padding:10px;color:#c9d4ef;max-height:220px;overflow:auto}
.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}.row.three{grid-template-columns:1fr 1fr 1fr}
.cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}.card{background:#111722;border:1px solid #303a52;border-radius:8px;padding:13px;min-height:96px}.card .label{color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.05em}.card .value{font-size:20px;font-weight:700;margin-top:8px}.card .detail{color:var(--muted);font-size:13px;margin-top:5px;line-height:1.35}
.actions{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0}.ok{color:var(--good)}.bad{color:var(--bad)}.warn{color:var(--warn)}.muted{color:var(--muted)}
.bar{height:16px;background:#0b0e15;border:1px solid #30364c;border-radius:5px;overflow:hidden}.fill{height:100%;width:0;background:#4fc3f7}.fill.noise{background:var(--good)}.fill.warn{background:var(--warn)}.fill.bad{background:var(--bad)}
.meter-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}.meter-label{display:flex;justify-content:space-between;color:#c6d2e4;font-size:13px;margin:8px 0 5px}
table{width:100%;border-collapse:collapse;font-size:13px}td,th{border-bottom:1px solid #30364c;padding:7px;text-align:left;vertical-align:top}.pill{display:inline-block;border:1px solid #4b556f;border-radius:999px;padding:3px 9px}.pill.ok{border-color:var(--good);color:var(--good)}.pill.bad{border-color:var(--bad);color:var(--bad)}.pill.warn{border-color:var(--warn);color:var(--warn)}
.small-note{font-size:13px;color:var(--muted);line-height:1.45}.hide{display:none}
@media(max-width:780px){main{padding:12px}.app-header{display:block}.header-status{text-align:left;margin-top:12px}.cards,.row,.row.three,.meter-grid{grid-template-columns:1fr}.tabs{overflow:auto}}
</style>
</head>
<body>
<main>
<header class="app-header">
<div><div class="eyebrow">TSim local entropy client</div><h1>Entropy Agent</h1><p>Daglig bruk for signert entropy-bidrag. Pairing, audio og debug er delt i egne arbeidsflater.</p></div>
<div class="header-status"><span id="headerStatus" class="pill warn">Loading</span><span class="version">v${AGENT_VERSION}</span></div>
</header>
<nav class="tabs" aria-label="Agent sections">
<button type="button" data-tab="status" onclick="switchTab('status')">Status</button>
<button type="button" data-tab="pairing" onclick="switchTab('pairing')">Pairing</button>
<button type="button" data-tab="audio" onclick="switchTab('audio')">Audio</button>
<button type="button" data-tab="debug" onclick="switchTab('debug')">Debug</button>
<button type="button" data-tab="advanced" onclick="switchTab('advanced')">Advanced</button>
</nav>

<section id="tab-status" class="tab-panel active">
<h2>Daily status</h2>
<div class="cards">
<div class="card"><div class="label">Connection</div><div id="connectionCard" class="value">Loading</div><div id="connectionDetail" class="detail"></div></div>
<div class="card"><div class="label">Registered</div><div id="registrationCard" class="value">Unknown</div><div id="registrationDetail" class="detail"></div></div>
<div class="card"><div class="label">Audio tier</div><div id="audioCard" class="value">Unknown</div><div id="audioDetail" class="detail"></div></div>
<div class="card"><div class="label">Contribution tier</div><div id="contributionCard" class="value">Unknown</div><div id="contributionDetail" class="detail"></div></div>
<div class="card"><div class="label">Roll traffic</div><div id="counterCard" class="value">0 / 0</div><div id="counterDetail" class="detail"></div></div>
<div class="card"><div class="label">Server</div><div id="serverCard" class="value">Not set</div><div id="serverDetail" class="detail"></div></div>
</div>
<div class="actions">
<button class="primary" onclick="connectAgent()">Connect</button>
<button onclick="disconnectAgent()">Disconnect</button>
<button onclick="startNodeAudio()">Start Audio</button>
<button onclick="stopNodeAudio()">Stop Audio</button>
<button onclick="switchTab('pairing')">Pairing</button>
<button onclick="switchTab('debug')">Debug</button>
</div>
<section class="subpanel"><h2>Agent summary</h2><div id="status">Loading...</div><div id="runtimeStatus" class="small-note"></div></section>
</section>

<section id="tab-pairing" class="tab-panel">
<h2>Pair with TSim</h2>
<p>Use a one-time pairing code from TSim Entropy Admin. The private key stays on this PC.</p>
<div class="row">
<div><label>TSim server URL</label><input id="pairServerUrl" placeholder="ws://TSIM-SERVER:8082/api/entropy/agent"></div>
<div><label>Pairing code</label><input id="pairingSecret" placeholder="XXXX-XXXX-XXXX-XXXX"></div>
</div>
<div class="row">
<div><label>Agent label</label><input id="agentLabel" placeholder="Room PC, SL laptop, dice audio box"></div>
<div><label>Pairing options</label><label><input id="pairAllowPrivateTlsAutoTrust" type="checkbox" style="width:auto" checked> auto-handle private WSS TLS</label><label><input id="pairAllowInsecureTls" type="checkbox" style="width:auto"> allow self-signed TLS for private/testing WSS</label></div>
</div>
<div class="actions"><button onclick="pairWithTsim()">Pair only</button><button class="primary" onclick="pairAndConnect()">Pair + Connect</button></div>
<div id="pairingMessage" class="small-note">Create the code in TSim, paste it here, then pair.</div>
</section>

<section id="tab-audio" class="tab-panel">
<h2>Audio</h2>
<p>Node direct audio is the normal high-security path. OS crypto remains the base seed even when audio is weak or missing.</p>
<div class="row">
<div><label>Node direct audio / line-in</label><select id="nodeAudioDevice" onchange="startNodeAudio()"><option value="-1">Default Node/PortAudio input</option></select></div>
<div><label>Node audio controls</label><div class="small-note">The last started input is remembered and auto-started next time.</div><div class="actions"><button onclick="loadNodeAudioDevices()">Refresh Devices</button><button onclick="startNodeAudio()">Start Audio</button><button onclick="stopNodeAudio()">Stop Audio</button><button onclick="diagnoseNodeAudio()">Diagnose</button></div></div>
</div>
<div class="meter-grid">
<div><div class="meter-label"><span>RMS / Peak</span><span id="rmsValue">0%</span></div><div class="bar"><div class="fill" id="rms"></div></div></div>
<div><div class="meter-label"><span>Volume average</span><span id="volumeAvgValue">0%</span></div><div class="bar"><div class="fill" id="volumeAvg"></div></div></div>
<div><div class="meter-label"><span>White noise</span><span id="noiseValue">0%</span></div><div class="bar"><div class="fill noise" id="noise"></div></div></div>
<div><div class="meter-label"><span>Quality gate</span><span id="qualityGateValue">waiting</span></div><div class="bar"><div class="fill warn" id="qualityGate"></div></div></div>
</div>
<div id="micStatus" class="small-note">Node captures audio directly through PortAudio/naudiodon. Browser audio is fallback only.</div>
<div id="entropyMeter" class="small-note"></div>
<div id="audioDeviceDetails" class="small-note"></div>
</section>

<section id="tab-debug" class="tab-panel">
<h2>Debug</h2>
<div class="actions"><button onclick="diagnoseAgent()">Diagnose Transport</button><button onclick="diagnoseNodeAudio()">Diagnose Node Audio</button><button onclick="uploadSupportReport()">Upload Debug Report</button><button onclick="downloadSupportReport()">Download Debug Report</button></div>
<section class="subpanel"><h2>Traffic</h2><div id="trafficSummary" class="small-note"></div><table><thead><tr><th>Time</th><th>Type</th><th>Message</th></tr></thead><tbody id="trafficRows"></tbody></table></section>
<section class="subpanel"><h2>Package files</h2><div id="packageFileStatus" class="small-note">Loading...</div></section>
</section>

<section id="tab-advanced" class="tab-panel">
<h2>Advanced</h2>
<section class="subpanel">
<h2>Seed policy</h2>
<div class="row">
<div><label>Seed source mode</label><select id="seedSourceMode"><option value="crypto-plus-audio-preferred">Crypto + audio preferred</option><option value="crypto-only">Crypto only</option><option value="audio-required">Audio required</option></select></div>
<div><label>Audio fallback mode</label><select id="audioFallbackMode"><option value="progressive">Progressive: good -> usable -> weak -> crypto</option><option value="usable-only">Use usable/good audio only</option><option value="good-only">Use good audio only</option></select></div>
</div>
<div class="row">
<div><label>Minimum audio quality to count in server policy</label><select id="minimumAudioQualityToCount"><option value="none">None: OS crypto source can count</option><option value="weak">Weak or better</option><option value="usable">Usable or better</option><option value="good">Good only</option></select></div>
<div><label>Policy controls</label><button onclick="saveSeedPolicy()">Save Seed Policy</button><div class="muted">Weak audio is mixed into OS crypto when allowed, but proof labels it as weak.</div></div>
</div>
</section>
<section class="subpanel">
<h2>Advanced: manual keypair</h2>
<div class="row">
<div><label>Agent id</label><input id="agentId" placeholder="entropy-pc-1"></div>
<div><label>TSim server WebSocket URL</label><input id="serverUrl" placeholder="${escapeHtml(SERVER_URL_HINT)}"></div>
</div>
<div class="row">
<div><label>CA certificate file for WSS</label><input id="caFile" placeholder="C:\\path\\to\\root-ca.pem"></div>
<div><label><input id="allowPrivateTlsAutoTrust" type="checkbox" style="width:auto" checked> auto-handle private WSS TLS with server-key pinning</label><label><input id="allowInsecureTls" type="checkbox" style="width:auto"> always allow self-signed TLS for private/testing WSS</label></div>
</div>
<label><input id="force" type="checkbox" style="width:auto"> replace existing config</label>
<button onclick="generateKey()">Generate / Save Config</button>
<div class="muted">Manual public-key registration is for recovery/debug. Normal setup should use Pair with TSim above.</div>
</section>
<section class="subpanel">
<h2>Raw public key and recovery</h2>
<pre id="publicKey"></pre>
<div class="actions"><button class="danger" onclick="clearTrustedServer()">Clear Trusted Server Fingerprint</button></div>
</section>
<section class="subpanel">
<h2>Browser audio fallback</h2>
<div class="row">
<div><label>Browser audio input</label><select id="audioDevice"><option value="">Default browser input</option></select></div>
<div><label>Browser controls</label><button onclick="unlockAudioDevices()">Unlock Browser Names</button><button onclick="loadAudioDevices()">Refresh Browser Devices</button><button onclick="startMic()">Start Browser Audio</button><button onclick="stopMic()">Stop Browser Audio</button></div>
</div>
</section>
<section class="subpanel"><h2>Raw config/status</h2><div id="advancedStatus" class="small-note"></div></section>
</section>
</main>
<script>
let currentTab='status';
let initialTabChosen=false;
let lastStatusPayload=null;
function switchTab(tab){
  currentTab=tab||'status';
  document.querySelectorAll('.tab-panel').forEach(function(panel){ panel.classList.toggle('active',panel.id==='tab-'+currentTab); });
  document.querySelectorAll('.tabs button').forEach(function(btn){ btn.classList.toggle('active',btn.dataset.tab===currentTab); });
}
function setText(id,value){ const el=document.getElementById(id); if(el) el.textContent=value==null?'':String(value); }
function setHtml(id,value){ const el=document.getElementById(id); if(el) el.innerHTML=value||''; }
function setCard(id,value,detail,cls){
  const valueEl=document.getElementById(id); const detailEl=document.getElementById(id.replace('Card','Detail'));
  if(valueEl){ valueEl.textContent=value||'-'; valueEl.className='value '+(cls||''); }
  if(detailEl) detailEl.innerHTML=detail||'';
}
function qualityClass(value){ return value==='good'?'ok':((value==='usable'||value==='weak')?'warn':'bad'); }
function qualityRank(value){ return value==='good'?3:(value==='usable'?2:(value==='weak'?1:0)); }
function audioGateEnabled(seedPolicy){
  seedPolicy=seedPolicy||{};
  return seedPolicy.seedSourceMode==='audio-required'
    || seedPolicy.audioFallbackMode==='usable-only'
    || seedPolicy.audioFallbackMode==='good-only'
    || (seedPolicy.minimumAudioQualityToCount&&seedPolicy.minimumAudioQualityToCount!=='none');
}
function audioUsableForPolicy(quality,seedPolicy){
  seedPolicy=seedPolicy||{};
  if(seedPolicy.seedSourceMode==='crypto-only') return false;
  const required=seedPolicy.audioFallbackMode==='good-only'?3:(seedPolicy.audioFallbackMode==='usable-only'?2:1);
  return qualityRank(quality)>=required;
}
function renderPackageFiles(files){
  const el=document.getElementById('packageFileStatus'); if(!el) return;
  files=files||[];
  if(!files.length){ el.textContent='No package file status available.'; return; }
  el.innerHTML='<table><thead><tr><th>File</th><th>Status</th><th>Bytes</th></tr></thead><tbody>'+files.map(function(file){
    return '<tr><td>'+esc(file.path||'')+'</td><td><span class="pill '+(file.exists?'ok':'bad')+'">'+(file.exists?'found':'missing')+'</span></td><td>'+esc(file.bytes==null?'-':String(file.bytes))+'</td></tr>';
  }).join('')+'</tbody></table>';
}
function renderConfigSummary(d){
  const configured=!!(d&&d.configured);
  const paired=!!(d&&d.pairedAt);
  setHtml('headerStatus','<span class="pill '+(configured?(paired?'ok':'warn'):'bad')+'">'+(configured?(paired?'Paired':'Configured'):'Not paired')+'</span>');
  if(!configured){
    setHtml('status','<span class="pill bad">No config yet</span><br><span class="small-note">'+esc(d.configPath||'')+'<br>Use the real TSim server URL, not localhost unless TSim runs on this PC.</span>');
    setHtml('advancedStatus','No config yet.<br>Config path: '+esc(d.configPath||''));
    setCard('registrationCard','Not paired','Open Pairing and use a one-time code from TSim.','bad');
    setCard('serverCard','Not set','Server URL missing.','bad');
    return;
  }
  const agentLabel=d.agentLabel?(' / '+esc(d.agentLabel)):'';
  setHtml('status','<span class="pill '+(d.selfTestOk?'ok':'bad')+'">'+(d.selfTestOk?'Key self-test OK':'Key self-test failed')+'</span><br>Agent: '+esc(d.agentId||'-')+agentLabel+'<br>Paired: '+esc(d.pairedAt||'not paired')+'<br>Server: '+esc(d.serverUrl||'-'));
  setHtml('advancedStatus','Version: '+esc(d.version||'-')+'<br>Agent: '+esc(d.agentId||'-')+agentLabel+'<br>Server: '+esc(d.serverUrl||'-')+'<br>Paired: '+esc(d.pairedAt||'not paired')+'<br>Fingerprint: '+esc(d.fingerprint||'-')+'<br>Trusted server: '+esc(d.trustedServerFingerprint||'-')+'<br>Config: '+esc(d.configPath||'-'));
  setCard('registrationCard',paired?'Paired':'Configured',paired?'Registered through pairing code.':'Manual/unpaired config. Pairing is recommended. ',paired?'ok':'warn');
  setCard('serverCard',d.serverUrl?'Set':'Not set',d.serverUrl?esc(d.serverUrl):'Server URL missing.',d.serverUrl?'ok':'bad');
}
function fieldIsDirtyOrFocused(id){
  const el=document.getElementById(id);
  return !!el && (document.activeElement===el || el.dataset.dirty==='1');
}
function setInputValue(id,value,force){
  const el=document.getElementById(id); if(!el) return;
  if(!force && fieldIsDirtyOrFocused(id)) return;
  el.value=value||'';
  el.dataset.dirty='';
}
function setCheckboxValue(id,value,force){
  const el=document.getElementById(id); if(!el) return;
  if(!force && fieldIsDirtyOrFocused(id)) return;
  el.checked=!!value;
  el.dataset.dirty='';
}
function markConfigFieldsClean(){
  ['agentId','serverUrl','caFile','allowInsecureTls','allowPrivateTlsAutoTrust','force','seedSourceMode','audioFallbackMode','minimumAudioQualityToCount','pairServerUrl','pairingSecret','agentLabel','pairAllowInsecureTls','pairAllowPrivateTlsAutoTrust','nodeAudioDevice'].forEach(function(id){ const el=document.getElementById(id); if(el) el.dataset.dirty=''; });
}
function wireDirtyFields(){
  ['agentId','serverUrl','caFile','allowInsecureTls','allowPrivateTlsAutoTrust','force','seedSourceMode','audioFallbackMode','minimumAudioQualityToCount','pairServerUrl','pairingSecret','agentLabel','pairAllowInsecureTls','pairAllowPrivateTlsAutoTrust','nodeAudioDevice'].forEach(function(id){
    const el=document.getElementById(id); if(!el) return;
    el.addEventListener('input',function(){ el.dataset.dirty='1'; });
    el.addEventListener('change',function(){ el.dataset.dirty='1'; });
  });
}
async function loadStatus(force){
  const r=await fetch('/api/status'); const d=await r.json();
  lastStatusPayload=d;
  const key=document.getElementById('publicKey');
  renderConfigSummary(d);
  renderPackageFiles(d.packageFiles||[]);
  if(!d.configured){
    if(key) key.textContent='';
    document.getElementById('serverUrl').placeholder=d.serverUrlHint||'';
    document.getElementById('pairServerUrl').placeholder=d.serverUrlHint||'';
    renderRuntime(d.runtime||{});
    if(!initialTabChosen){ switchTab('pairing'); initialTabChosen=true; }
    return;
  }
  if(key) key.textContent=d.publicKey||'';
  setInputValue('agentId',d.agentId||'',!!force);
  setInputValue('serverUrl',d.serverUrl||'',!!force);
  setInputValue('pairServerUrl',d.serverUrl||'',!!force);
  setInputValue('agentLabel',d.agentLabel||'',!!force);
  document.getElementById('serverUrl').placeholder=d.serverUrlHint||'';
  document.getElementById('pairServerUrl').placeholder=d.serverUrlHint||'';
  setInputValue('caFile',d.caFile||'',!!force);
  setInputValue('seedSourceMode',d.seedSourceMode||'crypto-plus-audio-preferred',!!force);
  setInputValue('audioFallbackMode',d.audioFallbackMode||'progressive',!!force);
  setInputValue('minimumAudioQualityToCount',d.minimumAudioQualityToCount||'none',!!force);
  if(d.nodeAudioDeviceId!==undefined && d.nodeAudioDeviceId!==null) setInputValue('nodeAudioDevice',String(d.nodeAudioDeviceId),!!force);
  setCheckboxValue('allowInsecureTls',!!d.allowInsecureTls,!!force);
  setCheckboxValue('allowPrivateTlsAutoTrust',d.allowPrivateTlsAutoTrust!==false,!!force);
  setCheckboxValue('pairAllowInsecureTls',!!d.allowInsecureTls,!!force);
  setCheckboxValue('pairAllowPrivateTlsAutoTrust',d.allowPrivateTlsAutoTrust!==false,!!force);
  renderRuntime(d.runtime||{});
  if(!initialTabChosen){ switchTab(d.pairedAt?'status':'pairing'); initialTabChosen=true; }
}
async function pairWithTsim(){ await doPair(false); }
async function pairAndConnect(){ await doPair(true); }
async function doPair(connectAfter){
  const body={serverUrl:document.getElementById('pairServerUrl').value||document.getElementById('serverUrl').value,pairingSecret:document.getElementById('pairingSecret').value,agentLabel:document.getElementById('agentLabel').value,allowPrivateTlsAutoTrust:document.getElementById('pairAllowPrivateTlsAutoTrust').checked,allowInsecureTls:document.getElementById('pairAllowInsecureTls').checked,caFile:document.getElementById('caFile').value};
  const r=await fetch('/api/pair',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const d=await r.json(); if(!r.ok||d.error){ alert(d.error||'Pairing failed'); return; }
  setHtml('pairingMessage','<span class="pill ok">Paired</span> '+(connectAfter?'Connecting to TSim...':'Pairing saved. Use Connect when ready.'));
  markConfigFieldsClean(); document.getElementById('pairingSecret').value=''; await loadStatus(true);
  switchTab('status');
  if(connectAfter) await connectAgent();
}
async function generateKey(){
  const body={agentId:document.getElementById('agentId').value,serverUrl:document.getElementById('serverUrl').value,caFile:document.getElementById('caFile').value,seedSourceMode:document.getElementById('seedSourceMode').value,audioFallbackMode:document.getElementById('audioFallbackMode').value,minimumAudioQualityToCount:document.getElementById('minimumAudioQualityToCount').value,allowPrivateTlsAutoTrust:document.getElementById('allowPrivateTlsAutoTrust').checked,allowInsecureTls:document.getElementById('allowInsecureTls').checked,force:document.getElementById('force').checked};
  const r=await fetch('/api/init',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const d=await r.json(); if(!r.ok||d.error){ alert(d.error||'Failed'); return; } markConfigFieldsClean(); loadStatus(true);
}
async function saveSeedPolicy(){
  const body={seedSourceMode:document.getElementById('seedSourceMode').value,audioFallbackMode:document.getElementById('audioFallbackMode').value,minimumAudioQualityToCount:document.getElementById('minimumAudioQualityToCount').value};
  const r=await fetch('/api/seed-policy',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const d=await r.json(); if(!r.ok||d.error){ alert(d.error||'Failed'); return; } markConfigFieldsClean(); renderRuntime(d.runtime||{}); loadStatus(true);
}
async function connectAgent(){ const r=await fetch('/api/connect',{method:'POST'}); const d=await r.json(); if(!r.ok||d.error){ alert(d.error||'Failed'); return; } renderRuntime(d.runtime||{}); }
async function diagnoseAgent(){ const r=await fetch('/api/diagnose',{method:'POST'}); const d=await r.json(); if(!r.ok||d.error){ alert(d.error||'Failed'); return; } renderRuntime(d.runtime||{}); }
async function uploadSupportReport(){
  const rs=document.getElementById('runtimeStatus');
  try{
    rs.innerHTML=(rs.innerHTML||'')+'<br><span class="pill warn">uploading debug report</span>';
    const r=await fetch('/api/support-upload',{method:'POST'});
    const d=await r.json();
    if(!r.ok||d.error){ alert(d.error||'Upload failed'); return; }
    const result=d.result||{};
    alert('Debug report uploaded to TSim: '+(result.reportId||'ok'));
  }catch(e){ alert('Debug upload failed: '+e.message); }
}
async function downloadSupportReport(){
  try{
    const r=await fetch('/api/support-report');
    const d=await r.json();
    if(!r.ok||d.error){ alert(d.error||'Debug report failed'); return; }
    const blob=new Blob([JSON.stringify(d.report||d,null,2)],{type:'application/json'});
    const a=document.createElement('a');
    a.href=URL.createObjectURL(blob);
    a.download='tsim-entropy-agent-debug.json';
    a.click();
    setTimeout(function(){URL.revokeObjectURL(a.href);},0);
  }catch(e){ alert('Debug report failed: '+e.message); }
}
async function clearTrustedServer(){ if(!confirm('Clear the pinned TSim server fingerprint? Only do this if you intentionally changed server/endpoint or trust the new server shown by Diagnose.')) return; const r=await fetch('/api/trusted-server/clear',{method:'POST'}); const d=await r.json(); if(!r.ok||d.error){ alert(d.error||'Failed'); return; } markConfigFieldsClean(); loadStatus(true); }
async function disconnectAgent(){ const r=await fetch('/api/disconnect',{method:'POST'}); const d=await r.json(); if(!r.ok||d.error){ alert(d.error||'Failed'); return; } renderRuntime(d.runtime||{}); }
function renderRuntime(rt){
  const rs=document.getElementById('runtimeStatus'); const ts=document.getElementById('trafficSummary'); const rows=document.getElementById('trafficRows');
  const connected=rt.connected&&rt.accepted;
  const lastAttempt=rt.lastDiagnostic&&rt.lastDiagnostic.attempts&&rt.lastDiagnostic.attempts.length?rt.lastDiagnostic.attempts[rt.lastDiagnostic.attempts.length-1]:null;
  const diagDetail=lastAttempt?(lastAttempt.serverError||lastAttempt.error||lastAttempt.closeReason||''):'';
  const diag=rt.lastDiagnostic?('<br>Diagnose: '+esc(rt.lastDiagnostic.summary||'')+(diagDetail?'<br><span class="bad">'+esc(diagDetail)+'</span>':'')+'<br><span class="muted">'+esc(rt.lastDiagnostic.recommendation||'')+'</span>'):'';
  const sp=rt.seedPolicy||{};
  const c=rt.counters||{}; const a=rt.audio||{};
  const na=rt.nodeAudio||{};
  const e=(a&&a.entropy)||{};
  const audioQuality=e.quality||'none';
  const audioMixed=Number(a.bufferedBytes||0)>0 && audioUsableForPolicy(audioQuality,sp);
  const contribution=audioMixed?('os+audio-'+audioQuality):'os crypto';
  const nodeAudioState=na.running?'running':(na.available?'idle':'unavailable');
  const connectionCls=connected?'ok':(rt.running?'warn':'bad');
  setHtml('headerStatus','<span class="pill '+connectionCls+'">'+esc(connected?'Connected':(rt.running?'Connecting':'Disconnected'))+'</span>');
  setCard('connectionCard',connected?'Connected':(rt.running?'Connecting':'Disconnected'),esc(rt.statusText||'stopped')+(rt.diagnosticInFlight?' | diagnosing':''),connectionCls);
  setCard('audioCard',audioQuality,('Node audio '+esc(nodeAudioState))+(na.deviceName?'<br>'+esc(na.deviceName):'')+'<br>OS crypto remains active.',qualityClass(audioQuality));
  setCard('contributionCard',contribution,esc(sp.seedSourceMode||'-')+' / '+esc(sp.audioFallbackMode||'-')+'<br>Minimum audio to count: '+esc(sp.minimumAudioQualityToCount||'-'),audioMixed?qualityClass(audioQuality):'warn');
  setCard('counterCard',(c.commits||0)+' / '+(c.reveals||0),'commits / reveals<br>notReady '+(c.notReady||0)+' | errors '+(c.errors||0)+' | reconnects '+(rt.reconnectCount||0),(c.errors||0)?'warn':'ok');
  if(rt.activeServerUrl) setCard('serverCard','Set',esc(rt.activeServerUrl)+(rt.serverAssignedRole?'<br>role '+esc(rt.serverAssignedRole)+'/'+esc(rt.serverAssignedAssurance||''):'')+(rt.serverPublicKeyFingerprint?'<br>server key pinned':'') ,'ok');
  if(rs) rs.innerHTML='Connection: <span class="pill '+connectionCls+'">'+esc(rt.statusText||'stopped')+'</span> '+(rt.diagnosticInFlight?'<span class="pill warn">diagnosing</span> ':'')+(rt.activeServerUrl?' | URL '+esc(rt.activeServerUrl):'')+(rt.serverAssignedRole?' | role '+esc(rt.serverAssignedRole)+'/'+esc(rt.serverAssignedAssurance||''):'')+'<br>Seed policy: '+esc(sp.seedSourceMode||'-')+' / '+esc(sp.audioFallbackMode||'-')+' | min audio to count '+esc(sp.minimumAudioQualityToCount||'-')+diag;
  if(ts) ts.innerHTML='commits '+(c.commits||0)+' | reveals '+(c.reveals||0)+' | notReady '+(c.notReady||0)+' | errors '+(c.errors||0)+' | reconnects '+(rt.reconnectCount||0)+' | audio buffer '+(a.bufferedBytes||0)+' B | entropy '+(e.quality||'n/a')+' | node audio '+nodeAudioState+(na.deviceName?' ('+esc(na.deviceName)+')':'');
  renderAudioMeterFromRuntime(rt);
  if(rows) rows.innerHTML=(rt.events||[]).map(function(e){return '<tr><td>'+esc((e.at||'').slice(11,19))+'</td><td>'+esc(e.type||'')+'</td><td>'+esc(e.message||'')+'</td></tr>'}).join('');
}
let micStream=null, micCtx=null, micRun=false;
function renderAudioMeterFromRuntime(rt){
  if(micRun) return;
  const el=document.getElementById('micStatus'); const fill=document.getElementById('rms'); const noiseFill=document.getElementById('noise'); const volumeFill=document.getElementById('volumeAvg'); const qualityFill=document.getElementById('qualityGate');
  const entropyEl=document.getElementById('entropyMeter');
  if(!el||!fill) return;
  const audio=(rt&&rt.audio)||{}; const node=(rt&&rt.nodeAudio)||{};
  const gateOn=audioGateEnabled((rt&&rt.seedPolicy)||{});
  const entropy=(audio&&audio.entropy)||{};
  const pct=Math.max(0,Math.min(100,Math.round(Number(audio.rmsPercent)||0)));
  fill.style.width=pct+'%';
  setText('rmsValue',pct+'%');
  const volumeAvgPct=Math.max(0,Math.min(100,Math.round(Number(entropy.volumeAverage||audio.volumeAverage)||0)));
  if(volumeFill) volumeFill.style.width=volumeAvgPct+'%';
  setText('volumeAvgValue',volumeAvgPct+'%');
  const noisePct=Math.max(0,Math.min(100,Math.round(Number(audio.noisePercent!==undefined?audio.noisePercent:entropy.noisePercent)||0)));
  if(noiseFill){
    noiseFill.style.width=noisePct+'%';
    noiseFill.className='fill noise '+(noisePct>=80?'':(noisePct>=50?'warn':'bad'));
  }
  setText('noiseValue',noisePct+'%');
  const q=entropy.quality||'none';
  const qRank=qualityRank(q);
  if(qualityFill){
    qualityFill.style.width=(qRank===3?100:(qRank===2?70:(qRank===1?35:12)))+'%';
    qualityFill.className='fill '+(!gateOn?'noise':(qRank>=3?'noise':(qRank>=1?'warn':'bad')));
  }
  setText('qualityGateValue',gateOn?((entropy.qualityPaused?'paused ':'')+q):('off / monitoring '+q));
  if(node.running){
    const active=Date.now()-(Number(node.lastAudioAt)||Number(audio.lastAudioAt)||0)<3500;
    const bytes=Number(node.bytesReceived)||0;
    const nodeRms=Math.max(0,Math.min(100,Math.round(Number(node.rmsPercent)||pct)));
    const peak=Math.max(0,Math.min(100,Math.round(Number(node.peakPercent)||0)));
    const displayPct=Math.max(nodeRms,Math.min(100,Math.round(peak*0.5)));
    fill.style.width=displayPct+'%';
    setText('rmsValue',displayPct+'%');
    const db=(node.dbFs===null||node.dbFs===undefined)?'silent':(Number(node.dbFs).toFixed(1)+' dBFS');
    const probe=node.probeActive?(' - '+(node.probeMessage||'probing')+' '+(node.probeAttempt||1)+'/'+(node.probeAttempts||1)):(node.probeMessage?(' - '+node.probeMessage):'');
    el.textContent='Node RMS '+nodeRms+'% / peak '+peak+'% / '+db+' - '+(node.deviceName||'selected input')+' - '+bytes+' B, '+(node.bytesPerSecond||0)+' B/s, '+(node.channelCount||1)+' ch @ '+(node.sampleRate||44100)+' Hz '+(node.sampleKind||'pcm16')+probe+(active?'':' - no recent audio samples');
  }else if(node.available){
    el.textContent='Node audio idle. Select an input or press Start Node Audio.';
  }else{
    el.textContent='Node audio unavailable: '+(node.errorMessage||'native module not loaded');
  }
  if(entropyEl) entropyEl.innerHTML=renderEntropyMeter(entropy,gateOn);
}
function renderEntropyMeter(entropy,gateOn){
  if(!entropy||!entropy.windowBytes) return '<span class="pill warn">Entropy: waiting for audio bytes</span>';
  const cls=entropy.qualityClass||'warn';
  const corr=(entropy.serialCorrelation===null||entropy.serialCorrelation===undefined)?'n/a':Number(entropy.serialCorrelation).toFixed(3);
  const volume=Number(entropy.volumePercent||0).toFixed(0);
  const volumeAverage=Number(entropy.volumeAverage||0).toFixed(0);
  const noise=Number(entropy.noisePercent||0).toFixed(0);
  const paused=gateOn?(entropy.qualityPaused?'paused':'active'):'gate off / monitoring';
  const noiseState=entropy.whiteNoiseReady?'white-noise model loaded':'white-noise model warming up or sync.dat missing';
  const statisticalQuality=entropy.statisticalQuality?(' | stats '+esc(entropy.statisticalQuality)):'';
  return '<div style="margin-top:8px"><span class="pill '+esc(cls)+'">Entropy: '+esc(entropy.quality||'unknown')+'</span> '
    +'<span class="muted">'+esc(entropy.qualityReason||'')+'</span><br>'
    +'TSim audio meter: volume '+esc(volume)+'% (avg '+esc(volumeAverage)+'%)'
    +' | white noise '+esc(noise)+'%'
    +' | '+esc(paused)
    +' | '+esc(noiseState)+'<br>'
    +'window '+esc(entropy.windowBytes)+' B'
    +' | Shannon '+Number(entropy.shannonBitsPerByte||0).toFixed(2)+' b/B'
    +' | min '+Number(entropy.minEntropyBitsPerByte||0).toFixed(2)+' b/B'
    +' | LSB2 '+Number(entropy.lsb2EntropyBits||0).toFixed(2)+'/2'
    +' | ones '+Number(entropy.bitBalancePercent||0).toFixed(1)+'%'
    +' | corr '+esc(corr)
    +' | est '+esc(entropy.estimatedUsableBits||0)+' bits'
    +statisticalQuality+'</div>';
}
function renderNodeAudioDiagnostics(diag){
  if(!diag) return '';
  const bins=(diag.nativeBinaries||[]).map(function(file){return esc(file);}).join('<br>');
  return '<div style="margin-top:8px"><b>Node audio diagnostics</b><br>'
    +'Node '+esc(diag.nodeVersion||'unknown')+' ABI '+esc(diag.nodeModulesAbi||'unknown')+' '+esc(diag.platform||'')+'/'+esc(diag.arch||'')+'<br>'
    +(diag.nodeExecPath?('node.exe: '+esc(diag.nodeExecPath)+'<br>'):'')
    +'naudiodon: '+esc(diag.modulePath||'not found')+' '+(diag.packageVersion?'<span class="muted">v'+esc(diag.packageVersion)+'</span>':'')+'<br>'
    +(bins?'<span class="muted">native binary:</span><br>'+bins+'<br>':'<span class="bad">No native .node binary found.</span><br>')
    +(diag.errorMessage?'<div class="bad">'+esc(diag.errorMessage)+'</div>':'')
    +(!diag.available?'<div class="warn">Repair: '+esc(diag.repairHint||'Run repair-audio.cmd on this PC.')+'</div>':'')
    +'</div>';
}
function renderNodeAudioAttemptHistory(status){
  const attempts=(status&&status.attemptHistory)||[];
  if(!attempts.length) return '';
  return '<div style="margin-top:8px"><b>Recent Node audio attempts</b><br>'+attempts.map(function(a){return esc(a.label||'attempt')+' <span class="muted">- '+esc(a.result||'')+'</span>';}).join('<br>')+'</div>';
}
async function loadNodeAudioDevices(){
  const sel=document.getElementById('nodeAudioDevice'); const el=document.getElementById('micStatus'); const details=document.getElementById('audioDeviceDetails');
  try{
    const r=await fetch('/api/node-audio-devices'); const d=await r.json();
    const devices=d.devices||[];
    const configuredDevice=(lastStatusPayload&&lastStatusPayload.nodeAudioDeviceId!==undefined&&lastStatusPayload.nodeAudioDeviceId!==null)?String(lastStatusPayload.nodeAudioDeviceId):'';
    const previous=sel.value||configuredDevice;
    sel.innerHTML='<option value="-1">Default Node/PortAudio input</option>'+devices.map(function(dev){return '<option value="'+escAttr(dev.id)+'">'+esc(dev.name)+' ['+esc(dev.hostAPIName||'PortAudio')+'] ('+esc(dev.channels)+' ch, '+esc(dev.sampleRate||44100)+' Hz)</option>';}).join('');
    if(previous && Array.prototype.some.call(sel.options,function(o){return o.value===previous;})) sel.value=previous;
    const status=d.status||{};
    el.textContent=d.ok?(devices.length?'Node sees '+devices.length+' direct audio input(s).':'Node/PortAudio found no input devices.'):'Node audio unavailable: '+(d.error||'unknown');
    details.innerHTML='<div style="margin-top:8px"><b>Node direct devices</b><br>'+(devices.length?devices.map(function(dev){return esc(dev.id)+': '+esc(dev.name)+' <span class="muted">['+esc(dev.hostAPIName||'PortAudio')+'] ('+esc(dev.channels)+' channels, '+esc(dev.sampleRate||44100)+' Hz)</span>';}).join('<br>'):'none')+'</div>'+(status.errorMessage?'<div class="bad">'+esc(status.errorMessage)+'</div>':'')+renderNodeAudioDiagnostics(d.diagnostics)+renderNodeAudioAttemptHistory(status);
    renderAudioMeterFromRuntime({audio:d.audio||{},nodeAudio:status});
  }catch(e){ el.textContent='Node audio device list failed: '+e.message; }
}
async function diagnoseNodeAudio(){
  const el=document.getElementById('micStatus'); const details=document.getElementById('audioDeviceDetails');
  try{
    const r=await fetch('/api/node-audio/diagnostics'); const d=await r.json();
    details.innerHTML=renderNodeAudioDiagnostics(d.diagnostics);
    const diag=d.diagnostics||{};
    el.textContent=diag.available?'Node audio native module is available.':'Node audio unavailable: '+(diag.errorMessage||'unknown');
  }catch(e){ el.textContent='Node audio diagnose failed: '+e.message; }
}
async function startNodeAudio(){
  const el=document.getElementById('micStatus');
  const deviceId=Number(document.getElementById('nodeAudioDevice').value);
  try{
    const r=await fetch('/api/node-audio/start',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({deviceId:deviceId})});
    const d=await r.json();
    if(!d.ok){ el.textContent='Node audio failed: '+(d.error||'unknown'); document.getElementById('audioDeviceDetails').innerHTML=renderNodeAudioDiagnostics(d.diagnostics)+renderNodeAudioAttemptHistory(d.status); return; }
    el.textContent='Node audio running: '+((d.status&&d.status.deviceName)||'default input');
    renderAudioMeterFromRuntime({audio:d.audio||{},nodeAudio:d.status||{}});
  }catch(e){ el.textContent='Node audio start failed: '+e.message; }
}
async function stopNodeAudio(){
  const el=document.getElementById('micStatus');
  try{ await fetch('/api/node-audio/stop',{method:'POST'}); el.textContent='Node audio stopped.'; }catch(e){ el.textContent='Node audio stop failed: '+e.message; }
}
async function getAudioPermissionState(){
  try{
    if(!navigator.permissions||!navigator.permissions.query) return 'unknown';
    const p=await navigator.permissions.query({name:'microphone'});
    return p.state||'unknown';
  }catch(e){ return 'unknown'; }
}
async function unlockAudioDevices(){
  const el=document.getElementById('micStatus');
  try{
    const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}});
    stream.getTracks().forEach(function(t){t.stop();});
    el.textContent='Microphone permission granted. Refreshing browser device names.';
    await loadAudioDevices();
  }catch(e){ el.textContent='Microphone permission failed: '+e.message; }
}
async function loadSystemAudioInputs(){
  try{
    const r=await fetch('/api/system-audio-inputs'); const d=await r.json();
    return d.devices||[];
  }catch(e){ return []; }
}
async function loadAudioDevices(){
  const sel=document.getElementById('audioDevice'); const el=document.getElementById('micStatus'); const details=document.getElementById('audioDeviceDetails');
  if(!navigator.mediaDevices||!navigator.mediaDevices.enumerateDevices){ el.textContent='Audio device list unavailable in this browser.'; return; }
  try{
    const permission=await getAudioPermissionState();
    const devices=await navigator.mediaDevices.enumerateDevices();
    const inputs=devices.filter(function(d){return d.kind==='audioinput';});
    const previous=sel.value;
    sel.innerHTML='<option value="">Default input selected by browser/OS</option>'+inputs.map(function(d,i){return '<option value="'+escAttr(d.deviceId)+'">'+esc(d.label||('Browser audio input '+(i+1)+' - name hidden'))+'</option>';}).join('');
    if(previous && Array.prototype.some.call(sel.options,function(o){return o.value===previous;})) sel.value=previous;
    const systemInputs=await loadSystemAudioInputs();
    const hiddenLabels=inputs.filter(function(d){return !d.label;}).length;
    el.textContent=inputs.length?('Browser exposes '+inputs.length+' audio input(s); microphone permission: '+permission+'.'+(hiddenLabels?' Some names are hidden until permission is granted.':'')):'No browser audio inputs found.';
    const browserHtml='<div style="margin-top:8px"><b>Browser devices</b><br>'+(inputs.length?inputs.map(function(d,i){return esc(d.label||('Browser audio input '+(i+1)+' - hidden'))+' <span class="muted">['+esc(d.deviceId?d.deviceId.slice(0,12):'default')+']</span>';}).join('<br>'):'none')+'</div>';
    const systemHtml='<div style="margin-top:8px"><b>Windows recording/audio devices seen by Node</b><br>'+(systemInputs.length?systemInputs.map(function(d){return esc(d.name)+(d.status?' <span class="muted">('+esc(d.status)+')</span>':'');}).join('<br>'):'none or unavailable')+'</div>';
    const note='<div style="margin-top:8px">Only browser devices can be selected here. Windows may show devices that the browser refuses to expose or names differently.</div>';
    details.innerHTML=browserHtml+systemHtml+note;
  }catch(e){ el.textContent='Audio device list failed: '+e.message; }
}
async function stopMic(){
  micRun=false;
  try{ if(micStream) micStream.getTracks().forEach(function(t){t.stop();}); }catch(e){}
  try{ if(micCtx) await micCtx.close(); }catch(e){}
  micStream=null; micCtx=null;
  document.getElementById('rms').style.width='0%';
  document.getElementById('micStatus').textContent='Audio stopped.';
}
async function startMic(){
  const el=document.getElementById('micStatus'); const fill=document.getElementById('rms');
  try{
    await stopMic();
    const selected=document.getElementById('audioDevice').value;
    const audio={echoCancellation:false,noiseSuppression:false,autoGainControl:false};
    if(selected) audio.deviceId={exact:selected};
    const stream=await navigator.mediaDevices.getUserMedia({audio:audio});
    micStream=stream; micRun=true;
    await loadAudioDevices();
    const ctx=new AudioContext(); micCtx=ctx; const src=ctx.createMediaStreamSource(stream); const analyser=ctx.createAnalyser();
    analyser.fftSize=1024; src.connect(analyser); const data=new Float32Array(analyser.fftSize);
    let lastPost=0;
    async function postEntropy(raw,pct){
      const digest=await crypto.subtle.digest('SHA-256',raw);
      const bytes=new Uint8Array(digest); let s=''; for(let i=0;i<bytes.length;i++) s+=String.fromCharCode(bytes[i]);
      fetch('/api/audio-entropy',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({chunkBase64:btoa(s),rmsPercent:pct})}).catch(function(){});
    }
    function tick(){ if(!micRun) return; analyser.getFloatTimeDomainData(data); let sum=0; const raw=new Uint8Array(data.length*2); for(let i=0;i<data.length;i++){sum+=data[i]*data[i]; const v=Math.max(-32768,Math.min(32767,Math.round(data[i]*32767))); raw[i*2]=v&255; raw[i*2+1]=(v>>8)&255;} const rms=Math.sqrt(sum/data.length); const pct=Math.min(100,Math.round(rms*320)); fill.style.width=pct+'%'; el.textContent='RMS '+pct+'% - feeding audio entropy from selected input'; const now=performance.now(); if(now-lastPost>250){lastPost=now; postEntropy(raw,pct);} requestAnimationFrame(tick); }
    tick();
  }catch(e){ el.textContent='Microphone unavailable: '+e.message; }
}
function esc(s){return String(s||'').replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function escAttr(s){return esc(s).replace(/'/g,'&#39;');}
switchTab('status'); wireDirtyFields(); loadStatus(true); loadNodeAudioDevices(); loadAudioDevices(); setInterval(function(){loadStatus(false);},500);
</script>
</body>
</html>`;
}

function printStatus(args: ParsedArgs): void {
  const config = loadConfig(args);
  const selfTest = {
    type: "entropy-agent.self-test",
    agentId: config.agentId,
    createdAt: "self-test",
  };
  const signature = signCanonical(config.privateKey, selfTest);
  const ok = verifyCanonical(config.publicKey, selfTest, signature);
  console.log(`TSim entropy agent ${AGENT_VERSION}`);
  console.log(`Agent id: ${config.agentId}`);
  console.log(`Server URL: ${config.serverUrl || "(missing)"}`);
  console.log(`Fingerprint: ${publicKeyFingerprint(config.publicKey)}`);
  console.log(`Public key valid: ${ok ? "yes" : "no"}`);
  console.log(config.publicKey.trim());
}

function loadConfig(args: ParsedArgs): AgentConfig {
  const configPath = path.resolve(String(args.config || DEFAULT_CONFIG));
  if (!fs.existsSync(configPath)) {
    throw new Error(`${configPath} does not exist. Run: tsim-entropy-agent init --config ${configPath}`);
  }
  const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
  if (!parsed.agentId || !parsed.publicKey || !parsed.privateKey) {
    throw new Error(`${configPath} is missing agentId/publicKey/privateKey`);
  }
  return normalizeAgentConfig(parsed, configPath);
}

function toWebSocketUrl(value: string): string {
  let raw = String(value || "").trim();
  if (!raw) return "";
  if (raw.startsWith("http://")) raw = `ws://${raw.slice("http://".length)}`;
  else if (raw.startsWith("https://")) raw = `wss://${raw.slice("https://".length)}`;
  else if (!raw.startsWith("ws://") && !raw.startsWith("wss://")) raw = `ws://${raw}`;
  try {
    const parsed = new URL(raw);
    if ((parsed.protocol === "ws:" || parsed.protocol === "wss:") && (!parsed.pathname || parsed.pathname === "/")) {
      parsed.pathname = "/api/entropy/agent";
    }
    return parsed.toString();
  } catch {
    return raw;
  }
}

function requireServerUrl(value: unknown, label: string): string {
  const raw = String(value || "").trim();
  if (!raw) {
    throw new Error(`${label} is required. Use the real TSim server URL, for example ${SERVER_URL_HINT}. Do not use localhost unless TSim runs on this same PC.`);
  }
  if (/SERVER-IP|YOUR-TSIM-HOST/i.test(raw)) {
    throw new Error(`${label} still contains a placeholder: ${raw}`);
  }
  return raw;
}

function sanitizeAgentId(value: unknown): string {
  return String(value || "")
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
}

function isWssUrl(value: string): boolean {
  return String(value || "").toLowerCase().startsWith("wss://");
}

function isWsUrl(value: string): boolean {
  return String(value || "").toLowerCase().startsWith("ws://");
}

function upgradeWsToWssUrl(value: string): string {
  return isWsUrl(value) ? `wss://${String(value).slice("ws://".length)}` : value;
}

function buildWebSocketOptions(serverUrl: string, config: AgentConfig): ClientOptions {
  if (!isWssUrl(serverUrl)) return {};
  const options: ClientOptions = {};
  if (config.allowInsecureTls === true) {
    options.rejectUnauthorized = false;
  }
  if (config.caFile) {
    options.ca = fs.readFileSync(path.resolve(config.caFile));
  }
  return options;
}

function shouldRetryWithWssUpgrade(serverUrl: string, error: unknown): boolean {
  return isWsUrl(serverUrl) &&
    (messageOf(error) === WS_TO_WSS_RETRY_ERROR || isLikelyWsToWssMismatch(error));
}

function shouldRetryWithWssUpgradeClose(serverUrl: string, code: unknown): boolean {
  return isWsUrl(serverUrl) && Number(code) === 1006;
}

function isLikelyWsToWssMismatch(error: unknown): boolean {
  return /unexpected server response:\s*400|client network socket disconnected before secure tls connection|wrong version number|invalid http|parse error/i.test(messageOf(error));
}

function shouldRetryWithPrivateTls(serverUrl: string, config: AgentConfig, error: unknown): boolean {
  return isWssUrl(serverUrl) &&
    config.allowPrivateTlsAutoTrust !== false &&
    config.allowInsecureTls !== true &&
    !config.caFile &&
    (isTlsTrustError(error) || messageOf(error) === PRIVATE_TLS_RETRY_ERROR);
}

function shouldRetryWithPrivateTlsClose(serverUrl: string, config: AgentConfig, code: unknown): boolean {
  return isWssUrl(serverUrl) &&
    Number(code) === 1006 &&
    config.allowPrivateTlsAutoTrust !== false &&
    config.allowInsecureTls !== true &&
    !config.caFile;
}

function isTlsTrustError(error: unknown): boolean {
  return /verify|certificate|self[- ]?signed|unable to get|first certificate/i.test(messageOf(error));
}

function verifyOrPinServerFingerprint(config: AgentConfig, serverUrl: string, fingerprint: string): { ok: boolean; message?: string } {
  if (!isWssUrl(serverUrl) || !fingerprint) return { ok: true };
  const pinned = String(config.trustedServerFingerprint || "").trim();
  if (pinned && pinned !== fingerprint) {
    return {
      ok: false,
      message: `TSim server fingerprint mismatch: expected ${pinned}, received ${fingerprint}`,
    };
  }
  if (!pinned && config.allowPrivateTlsAutoTrust !== false && (config.allowInsecureTls === true || config.privateTlsFallbackActive === true)) {
    config.trustedServerFingerprint = fingerprint;
    persistAgentConfig(config);
    return {
      ok: true,
      message: `Trusted TSim server fingerprint pinned: ${fingerprint}`,
    };
  }
  return { ok: true };
}

function persistAgentConfig(config: AgentConfig): void {
  if (!config.configPath) return;
  writeAgentConfig(config.configPath, config, true);
}

function normalizeAgentConfig(config: AgentConfig, configPath?: string): AgentConfig {
  return {
    ...config,
    agentId: String(config.agentId || "").trim(),
    publicKey: normalizePublicKeyPem(config.publicKey),
    privateKey: String(config.privateKey || "").trim(),
    seedSourceMode: normalizeSeedSourceMode(config.seedSourceMode),
    audioFallbackMode: normalizeAudioFallbackMode(config.audioFallbackMode),
    minimumAudioQualityToCount: normalizeAudioQualityThreshold(config.minimumAudioQualityToCount),
    allowInsecureTls: config.allowInsecureTls === true,
    allowPrivateTlsAutoTrust: config.allowPrivateTlsAutoTrust === false ? false : true,
    caFile: config.caFile ? String(config.caFile).trim() : undefined,
    trustedServerFingerprint: config.trustedServerFingerprint ? String(config.trustedServerFingerprint).trim() : undefined,
    pairedAt: config.pairedAt ? String(config.pairedAt) : undefined,
    pairingId: config.pairingId ? String(config.pairingId) : undefined,
    agentLabel: config.agentLabel ? String(config.agentLabel) : undefined,
    pairedServerUrl: config.pairedServerUrl ? String(config.pairedServerUrl) : undefined,
    nodeAudioAutoStart: config.nodeAudioAutoStart === true,
    nodeAudioDeviceId: Number.isFinite(config.nodeAudioDeviceId) ? Math.floor(Number(config.nodeAudioDeviceId)) : undefined,
    nodeAudioDeviceName: config.nodeAudioDeviceName ? String(config.nodeAudioDeviceName) : undefined,
    configPath,
  };
}

function formatServerError(message: any): string {
  const parts = [String(message?.error || "server error")];
  if (message?.agentId) parts.push(`agent=${message.agentId}`);
  if (message?.expectedFingerprint) parts.push(`expected=${message.expectedFingerprint}`);
  if (message?.receivedFingerprint) parts.push(`received=${message.receivedFingerprint}`);
  return parts.join(" | ");
}

function formatCloseEvent(code: unknown, reason: unknown): string {
  const numericCode = Number(code) || 0;
  const text = Buffer.isBuffer(reason) ? reason.toString("utf8") : String(reason || "");
  const parts: string[] = [];
  if (numericCode) parts.push(`code=${numericCode}`);
  if (text) parts.push(`reason=${text}`);
  return parts.length ? ` (${parts.join(", ")})` : "";
}

function formatSocketError(error: unknown, serverUrl: string): string {
  const base = messageOf(error);
  const httpStatus = /Unexpected server response:\s*(\d+)/i.exec(base)?.[1];
  if (httpStatus) {
    return `${base}. WebSocket upgrade failed for ${serverUrl}. Check that the URL points to /api/entropy/agent and uses the correct ws/wss scheme and TSim port.`;
  }
  if (isWssUrl(serverUrl) && isTlsTrustError(error)) {
    return `${base}. TLS certificate was not trusted by Node. The agent will retry with private WSS server-key pinning unless disabled. For strict TLS use --caFile <root-ca.pem> or run Node with --use-system-ca.`;
  }
  return base;
}

function escapeHtml(value: string): string {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function contributionKey(rollId: string, roundIndex: number): string {
  return `${rollId}:${roundIndex}`;
}

function send(ws: WebSocket, payload: unknown): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(payload));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

type ParsedArgs = Record<string, string | boolean | string[] | undefined> & { _: string[] };

function parseArgs(argv: string[]): ParsedArgs {
  const result: ParsedArgs = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      result._.push(arg);
      continue;
    }
    const raw = arg.slice(2);
    const eq = raw.indexOf("=");
    if (eq >= 0) {
      result[raw.slice(0, eq)] = raw.slice(eq + 1);
      continue;
    }
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      result[raw] = next;
      i += 1;
    } else {
      result[raw] = true;
    }
  }
  return result;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function printHelp(): void {
  console.log(`TSim entropy agent

Commands:
  init --id <agent-id> [--config entropy-agent.json] [--server ws://host/api/entropy/agent] [--caFile root-ca.pem] [--allowInsecureTls] [--noPrivateTlsAutoTrust]
  pair --server ws://host/api/entropy/agent --pairing XXXX-XXXX [--label "SL laptop"] [--config entropy-agent.json] [--connect]
  connect [--config entropy-agent.json] [--server ws://host/api/entropy/agent] [--caFile root-ca.pem] [--allowInsecureTls] [--noPrivateTlsAutoTrust]
  diagnose [--config entropy-agent.json] [--server ws://host/api/entropy/agent] [--timeoutMs 5000] [--json]
  audio-diagnose
  debug-report [--config entropy-agent.json] [--out report.json] [--upload]
  web [--config entropy-agent.json] [--port 18190]
  status [--config entropy-agent.json]
  version
`);
}

main().catch((error) => {
  console.error(messageOf(error));
  process.exitCode = 1;
});
