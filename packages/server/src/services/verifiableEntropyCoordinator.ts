// @ts-nocheck
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { IncomingMessage } from "http";
import { Server as HttpServer } from "http";
import { WebSocket, WebSocketServer } from "ws";
import { getBrowserRequestPolicy } from "./browserRequestPolicy";
import {
  buildEntropyCommitment,
  canonicalize,
  DeterministicRngService,
  normalizePublicKeyPem,
  publicKeyFingerprint,
  publicKeysEqual,
  sha256Hex,
  signCanonical,
  generateDualKeys,
  verifyCanonical,
} from "../../../shared/src/index";
import {
  buildShakeClientCommitment,
  buildShakeRequestBindingHash,
  buildShakeServerCommitment,
  deriveShakeFinalSeed,
} from "./shakeEntropyService";
import type { ShakeEntropyProof } from "./shakeEntropyService";

export type EntropyAgentRole = "node-high" | "sl-node-high" | "browser-low";
export type EntropyAgentAssurance = "high" | "low";
type EntropyAudioQuality = "none" | "weak" | "usable" | "good";
type ServerSeedSourceMode = "crypto-plus-audio-preferred" | "crypto-only" | "audio-required";
type ServerAudioFallbackMode = "progressive" | "usable-only" | "good-only";
type VerificationCheckStatus = "pass" | "warn" | "fail";
type VerificationCheck = {
  id: string;
  label: string;
  status: VerificationCheckStatus;
  detail?: string;
};

type AgentConfig = {
  id: string;
  publicKey: string;
  enabled?: boolean;
  role?: EntropyAgentRole | string;
  assurance?: EntropyAgentAssurance | string;
  label?: string;
  pairedAt?: string;
  pairedBy?: string;
  pairingId?: string;
  agentVersion?: string;
  lastSeenHost?: string;
};

type EntropyPairingStatus = "pending" | "used" | "cancelled" | "expired";

type EntropyPairing = {
  pairingId: string;
  secretHash: string;
  role: EntropyAgentRole | string;
  assurance?: EntropyAgentAssurance | string;
  label: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  status: EntropyPairingStatus;
  claimedAgentId?: string;
  claimedFingerprint?: string;
  claimedAt?: string;
  agentVersion?: string;
  lastSeenHost?: string;
};

export interface VerifiableEntropyConfig {
  enabled: boolean;
  required: boolean;
  minSources: number;
  minExternalSources: number;
  allowDegradedSlFallback: boolean;
  allowCryptoOnlyFallback: boolean;
  minAudioQualityToCount: "none" | "weak" | "usable" | "good";
  serverSeedSourceMode: ServerSeedSourceMode;
  serverAudioFallbackMode: ServerAudioFallbackMode;
  commitTimeoutMs: number;
  revealTimeoutMs: number;
  maxRounds: number;
  contributionBytes: number;
  agents: AgentConfig[];
}

export interface VerifiableRollInput {
  player: string;
  loginUsername?: string;
  systemCode: number;
  system?: string;
  rawDiceExpr: string;
  normalizedDiceExpr: string;
  displayExpression?: string;
  query: Record<string, unknown>;
  supplementalEntropy?: {
    seed: Buffer;
    proof: ShakeEntropyProof;
  };
}

interface ConnectedAgent {
  id: string;
  publicKey: string;
  ws: WebSocket;
  connectedAt: number;
  lastSeen: number;
}

interface PendingAgentMessage {
  resolve: (message: any) => void;
  timer: NodeJS.Timeout;
}

type AgentAuthFailure = {
  at: string;
  reason: string;
  agentId: string;
  expectedFingerprint?: string;
  receivedFingerprint?: string;
  receivedPublicKey?: string;
};

type ServerEntropySourceOptions = {
  rngService?: RngServiceLike;
  audioEntropyService?: AudioEntropyServiceLike;
};

type RngServiceLike = {
  sliceRnd(min: number, max: number): number;
  takeBytes?(count: number): number[];
  bufferedBytes?: number;
  setEntropyRequired?(required: boolean): void;
  unpause?(): void;
  isPaused?: boolean;
};

type AudioEntropyServiceLike = {
  getStatus(): any;
};

export class VerifiableEntropyCoordinator {
  private readonly config: VerifiableEntropyConfig;
  private readonly dataRoot: string;
  private readonly runtimeConfigFile: string;
  private readonly pairingFile: string;
  private readonly pairingEventFile: string;
  private readonly runtimeAgentIds = new Set<string>();
  private readonly configuredAgents = new Map<string, AgentConfig>();
  private readonly agents = new Map<string, AgentConfig>();
  private readonly pairings = new Map<string, EntropyPairing>();
  private readonly connected = new Map<string, ConnectedAgent>();
  private readonly pending = new Map<string, PendingAgentMessage>();
  private readonly authFailures = new Map<string, AgentAuthFailure>();
  private readonly lastContributions = new Map<string, any>();
  private readonly serverEntropySources: ServerEntropySourceOptions;
  private lastServerContribution: any = null;
  private readonly serverKey: { publicKey: string; privateKey: string };
  private readonly legacyPublicKey: string;
  private readonly proofDir: string;
  private readonly debugReportDir: string;
  private readonly chainFile: string;
  private lastChainHash = "";

  constructor(config: Partial<VerifiableEntropyConfig> | undefined, dataRoot: string, serverEntropySources: ServerEntropySourceOptions = {}) {
    this.config = normalizeVerifiableEntropyConfig(config);
    this.serverEntropySources = serverEntropySources || {};
    this.dataRoot = dataRoot || "./data";
    this.proofDir = path.join(this.dataRoot, "entropy", "proofs");
    this.debugReportDir = path.join(this.dataRoot, "entropy", "agent-debug");
    this.chainFile = path.join(this.dataRoot, "entropy", "proof-chain.jsonl");
    this.runtimeConfigFile = path.join(this.dataRoot, "entropy", "runtime-config.json");
    this.pairingFile = path.join(this.dataRoot, "entropy", "pairings.json");
    this.pairingEventFile = path.join(this.dataRoot, "entropy", "pairing-events.jsonl");
    this.applyRuntimeOverrides();
    this.loadPairings();
    this.rebuildAgentMaps();
    this.syncSharedRngPolicy();
    const legacy = loadOrCreateServerKey(path.join(this.dataRoot, "entropy", "server-ed25519.json"));
    this.legacyPublicKey = legacy.publicKey;
    this.serverKey = process.env.TSIM_PQ_ENTROPY === "1"
      ? loadDualServerKey(path.join(this.dataRoot, "entropy", "server-dual-v2.json")) : legacy;
    this.lastChainHash = readLastChainHash(this.chainFile);
  }

  get enabled(): boolean {
    return this.config.enabled === true;
  }

  get required(): boolean {
    return this.enabled && this.config.required === true;
  }

  getStatus() {
    return {
      apiVersion: "entropy-primary-source-persistence-v2",
      enabled: this.enabled,
      required: this.required,
      runtimeConfigFile: this.runtimeConfigFile,
      runtimeConfigDiagnostics: this.getRuntimeConfigDiagnostics(),
      connectedAgents: Array.from(this.connected.keys()),
      configuredAgents: Array.from(this.configuredAgents.keys()),
      agentDetails: Array.from(this.configuredAgents.values()).map((agent) => ({
        id: agent.id,
        label: agent.label || agent.id,
        enabled: agent.enabled !== false && this.agents.has(agent.id),
        connected: this.connected.has(agent.id),
        fingerprint: publicKeyFingerprint(agent.publicKey),
        publicKey: agent.publicKey,
        role: normalizeAgentRole(agent.role),
        assurance: normalizeAgentAssurance(agent.assurance, normalizeAgentRole(agent.role)),
        highAssurance: isHighAssuranceAgent(agent),
        slFallbackEligible: isSlFallbackAgent(agent),
        pairedAt: agent.pairedAt || null,
        pairedBy: agent.pairedBy || null,
        pairingId: agent.pairingId || null,
        agentVersion: agent.agentVersion || null,
        lastSeenHost: agent.lastSeenHost || null,
        lastContribution: this.lastContributions.get(agent.id) || null,
        connectedAt: this.connected.get(agent.id)?.connectedAt || null,
        lastSeen: this.connected.get(agent.id)?.lastSeen || null,
        lastAuthFailure: this.authFailures.get(agent.id) || null,
      })),
      policy: this.getPolicy(),
      primarySource: {
        id: "server",
        label: "TSim primary source",
        entropySources: this.lastServerContribution?.entropySources || "os",
        fallbackTier: this.lastServerContribution?.fallbackTier || "crypto-only",
        audioQuality: this.lastServerContribution?.audioQuality || this.getServerAudioStatusSummary().audioQuality,
        audioStatus: this.getServerAudioStatusSummary(),
        lastContribution: this.lastServerContribution,
        seedPolicy: {
          seedSourceMode: this.config.serverSeedSourceMode,
          audioFallbackMode: this.config.serverAudioFallbackMode,
        },
      },
      serverPublicKey: this.serverKey.publicKey,
      serverPublicKeyFingerprint: publicKeyFingerprint(this.serverKey.publicKey),
      pairings: this.listPairings(),
      recentAuthFailures: Array.from(this.authFailures.values())
        .sort((a, b) => String(b.at).localeCompare(String(a.at)))
        .slice(0, 10),
      recentProofs: this.getRecentProofs(10),
      recentDebugReports: this.getRecentDebugReports(10),
    };
  }

  getPublicStatus(includeProofs = true) {
    const policy = this.getPolicy();
    const connectedAgents = Array.from(this.connected.keys());
    const configuredAgents = Array.from(this.configuredAgents.values());
    const highAssuranceConnectedCount = configuredAgents.filter((agent) => (
      agent.enabled !== false
      && this.connected.has(agent.id)
      && isHighAssuranceAgent(agent)
    )).length;
    return {
      apiVersion: "entropy-public-status-v1",
      enabled: this.enabled,
      required: this.required,
      connectedAgentCount: connectedAgents.length,
      configuredAgentCount: configuredAgents.length,
      highAssuranceConnectedCount,
      policy: {
        minExternalSources: policy.minExternalSources,
        allowDegradedSlFallback: policy.allowDegradedSlFallback,
        allowCryptoOnlyFallback: policy.allowCryptoOnlyFallback,
        minAudioQualityToCount: policy.minAudioQualityToCount,
      },
      primarySource: {
        id: "server",
        label: "TSim primary source",
        entropySources: this.lastServerContribution?.entropySources || "os",
        fallbackTier: this.lastServerContribution?.fallbackTier || "crypto-only",
        audioQuality: this.lastServerContribution?.audioQuality || this.getServerAudioStatusSummary().audioQuality,
      },
      recentProofs: includeProofs ? this.getRecentProofs(10).map((proof) => redactProofSummary(proof)) : [],
    };
  }

  getRuntimeConfigDiagnostics() {
    const memoryPolicy = this.getPolicyWithEnabled();
    const diagnostics: any = {
      apiVersion: "entropy-primary-source-persistence-v2",
      runtimeConfigFile: this.runtimeConfigFile,
      exists: false,
      readOk: false,
      readError: "",
      memoryPolicy,
      filePolicy: null,
      fileMatchesMemory: false,
      checkedAt: new Date().toISOString(),
    };
    try {
      diagnostics.exists = fs.existsSync(this.runtimeConfigFile);
      if (!diagnostics.exists) return diagnostics;
      const parsed = JSON.parse(fs.readFileSync(this.runtimeConfigFile, "utf8").replace(/^\uFEFF/, ""));
      diagnostics.readOk = true;
      diagnostics.filePolicy = parsed?.policy || null;
      diagnostics.fileMatchesMemory = policyMatches(memoryPolicy, diagnostics.filePolicy);
    } catch (error) {
      diagnostics.readError = messageOf(error);
    }
    return diagnostics;
  }

  attachToServer(server: HttpServer): void {
    const wss = new WebSocketServer({ noServer: true });
    server.on("upgrade", (req: IncomingMessage, socket: any, head: Buffer) => {
      const pathname = (req.url || "/").split("?", 1)[0];
      if (pathname !== "/api/entropy/agent") return;
      const browserPolicy = getBrowserRequestPolicy();
      if (browserPolicy.evaluate(browserPolicy.agentWsFindings(req), req)) {
        socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => this.handleAgentConnection(ws, req));
    });
  }

  async prepareRoll(input: VerifiableRollInput): Promise<{
    rngService: DeterministicRngService | null;
    proofId: string | null;
    fallbackReason?: string;
    complete: (result: string | null) => void;
  }> {
    this.syncSharedRngPolicy();
    if (!this.enabled) {
      return emptyRollPreparation("disabled");
    }
    const supplementalEntropy = normalizeShakeSupplement(input.supplementalEntropy);

    const connectedAgents = Array.from(this.connected.values()).filter((agent) => this.agents.has(agent.id));
    const highExternalConnected = connectedAgents.filter((agent) => this.isHighAssuranceSource(agent.id)).length;
    const hasConnectedSlFallback = connectedAgents.some((agent) => this.isSlFallbackSource(agent.id));
    const lacksExternalQuorum = highExternalConnected < this.config.minExternalSources && !(this.config.allowDegradedSlFallback && hasConnectedSlFallback);
    if ((!connectedAgents.length || lacksExternalQuorum) && !this.config.allowCryptoOnlyFallback) {
      const reason = `NO_VERIFIABLE_ENTROPY: need ${this.config.minExternalSources} high-assurance external entropy agent(s), have ${highExternalConnected}`;
      if (this.required) throw new Error(reason);
      return emptyRollPreparation(reason);
    }

    const rollId = crypto.randomUUID();
    const policy = this.getPolicy();
    const transcript = {
      version: "tsim-verifiable-entropy-v1",
      rollId,
      createdAt: new Date().toISOString(),
      player: String(input.player || ""),
      loginUsername: String(input.loginUsername || ""),
      systemCode: Number(input.systemCode || 0),
      system: String(input.system || ""),
      rawDiceExpr: String(input.rawDiceExpr || ""),
      normalizedDiceExpr: String(input.normalizedDiceExpr || ""),
      displayExpression: String(input.displayExpression || ""),
      query: sanitizeQuery(input.query || {}),
      policy,
      ...(supplementalEntropy ? {
        supplementalEntropy: shakeSupplementSummary(supplementalEntropy.proof),
      } : {}),
    };
    const transcriptHash = sha256Hex(canonicalize(transcript));
    const proof = {
      rollId,
      status: "started",
      transcript,
      transcriptHash,
      policy,
      rounds: [],
      validReveals: [],
      finalSeedHash: null,
      byteConsumption: 0,
      result: null,
      securityLevel: "pending",
      degradedReason: null,
      degradedSourceIds: [],
      quorumDiagnostics: null,
      createdAt: transcript.createdAt,
      completedAt: null,
      supplementalEntropy: supplementalEntropy?.proof || null,
      supplementalSourceIds: supplementalEntropy ? ["shake-browser"] : [],
    };
    if (supplementalEntropy) {
      const supplementalRound = this.createShakeSupplementalRound(transcriptHash, supplementalEntropy);
      proof.rounds.push(supplementalRound.proofRound);
      proof.validReveals.push(supplementalRound.reveal);
    }

    for (let roundIndex = 0; roundIndex < this.config.maxRounds; roundIndex += 1) {
      const round = await this.runRound(roundIndex, transcript, transcriptHash, connectedAgents);
      proof.rounds.push(round.proofRound);
      proof.validReveals.push(...round.validReveals);
      if (this.hasQuorum(proof.validReveals)) {
        const seed = deriveFinalSeed(transcriptHash, proof.validReveals);
        proof.finalSeedHash = sha256Hex(seed);
        proof.status = "ready";
        proof.securityLevel = "verified";
        proof.quorumDiagnostics = buildQuorumDiagnostics(proof.validReveals, this.getPolicy());
        return this.prepareProofRng(proof, seed);
      }
    }

    const slFallbackSourceIds = getDegradedSlFallbackSourceIds(proof.validReveals);
    if (this.config.allowDegradedSlFallback && slFallbackSourceIds.length) {
      const seed = deriveFinalSeed(transcriptHash, proof.validReveals);
      proof.finalSeedHash = sha256Hex(seed);
      proof.status = "ready";
      proof.securityLevel = "degraded";
      proof.degradedReason = "DEGRADED_SL_ONLY";
      proof.degradedSourceIds = slFallbackSourceIds;
      proof.quorumDiagnostics = buildQuorumDiagnostics(proof.validReveals, this.getPolicy());
      return this.prepareProofRng(proof, seed);
    }

    if (this.config.allowCryptoOnlyFallback && proof.validReveals.length) {
      const seed = deriveFinalSeed(transcriptHash, proof.validReveals);
      const sourceIds = Array.from(new Set(proof.validReveals.map((item: any) => String(item.sourceId || "")).filter(Boolean)));
      const baseSourceIds = Array.from(new Set(proof.validReveals
        .filter((item: any) => !isSupplementalReveal(item))
        .map((item: any) => String(item.sourceId || ""))
        .filter(Boolean)));
      proof.finalSeedHash = sha256Hex(seed);
      proof.status = "ready";
      proof.securityLevel = "degraded";
      proof.degradedReason = baseSourceIds.length === 1 && baseSourceIds[0] === "server"
        ? "DEGRADED_CRYPTO_ONLY"
        : "DEGRADED_PARTIAL_QUORUM";
      proof.degradedSourceIds = sourceIds;
      proof.quorumDiagnostics = buildQuorumDiagnostics(proof.validReveals, this.getPolicy());
      return this.prepareProofRng(proof, seed);
    }

    proof.status = "failed";
    proof.securityLevel = "failed";
    proof.quorumDiagnostics = buildQuorumDiagnostics(proof.validReveals, this.getPolicy());
    this.saveProof(proof);
    const reason = `NO_VERIFIABLE_ENTROPY: quorum not reached after ${this.config.maxRounds} round(s)`;
    if (this.required) throw new Error(reason);
    return emptyRollPreparation(reason);
  }

  completeShakeEntropyProof(
    proof: any,
    result: string | null,
    byteConsumption: number,
    options: { save?: boolean } = {},
  ): any {
    if (!proof || proof.protocol !== "tsim-shake-entropy-v1" || Number(proof.proofVersion) !== 2) {
      throw new Error("Invalid shake entropy proof");
    }
    const completedResult = result == null ? null : String(result);
    proof.status = completedResult == null ? "failed" : "completed";
    proof.result = completedResult;
    proof.resultHash = sha256Hex(canonicalize(completedResult));
    proof.byteConsumption = Math.max(0, Math.floor(Number(byteConsumption) || 0));
    proof.completedAt = new Date().toISOString();
    const receiptBody = shakeReceiptBodyFromProof(proof);
    proof.serverReceipt = {
      body: receiptBody,
      signature: signCanonical(this.serverKey.privateKey, receiptBody),
      publicKey: this.serverKey.publicKey,
      fingerprint: publicKeyFingerprint(this.serverKey.publicKey),
    };
    if (options.save !== false) this.saveProof(proof);
    return proof;
  }

  private prepareProofRng(proof: any, seed: Buffer) {
    this.saveProof(proof);
    const rngService = new DeterministicRngService(seed);
    return {
      rngService,
      proofId: proof.rollId,
      complete: (result: string | null) => {
        proof.status = "completed";
        proof.result = result;
        proof.byteConsumption = rngService.bytesConsumed;
        proof.completedAt = new Date().toISOString();
        if (proof.supplementalEntropy) {
          this.completeShakeEntropyProof(
            proof.supplementalEntropy,
            result,
            rngService.bytesConsumed,
            { save: false },
          );
        }
        this.saveProof(proof);
      },
    };
  }

  private createShakeSupplementalRound(
    transcriptHash: string,
    supplementalEntropy: { seed: Buffer; proof: ShakeEntropyProof },
  ) {
    const sourceId = "shake-browser";
    const roundIndex = 0;
    const seed = Buffer.from(supplementalEntropy.seed);
    const nonce = crypto.randomBytes(24).toString("base64url");
    const summary = shakeSupplementSummary(supplementalEntropy.proof);
    const commitBody = {
      type: "entropy.commit",
      sourceId,
      rollIdHash: transcriptHash,
      roundIndex,
      requestHash: transcriptHash,
      contributionBytes: seed.length,
      role: "browser-low",
      assurance: "low",
      entropySources: "shake-motion+browser-webcrypto+committed-server-crypto",
      fallbackTier: "supplemental-browser",
      supplementalProtocol: "tsim-shake-entropy-v1",
      supplementalProofId: supplementalEntropy.proof.rollId,
      supplementalBindingHash: summary.bindingHash,
      commitment: buildCommitment(transcriptHash, sourceId, roundIndex, nonce, seed),
    };
    const commitSignature = signCanonical(this.serverKey.privateKey, commitBody);
    const revealBody = {
      type: "entropy.reveal",
      sourceId,
      rollIdHash: transcriptHash,
      roundIndex,
      requestHash: transcriptHash,
      nonce,
      seedBytesBase64: seed.toString("base64"),
      role: "browser-low",
      assurance: "low",
      entropySources: commitBody.entropySources,
      fallbackTier: commitBody.fallbackTier,
      supplementalProtocol: commitBody.supplementalProtocol,
      supplementalProofId: commitBody.supplementalProofId,
      supplementalBindingHash: commitBody.supplementalBindingHash,
    };
    const revealSignature = signCanonical(this.serverKey.privateKey, revealBody);
    const reveal = {
      sourceId,
      roundIndex,
      seedBytesBase64: seed.toString("base64"),
      role: "browser-low",
      assurance: "low",
      sourcePublicKey: this.serverKey.publicKey,
      sourceFingerprint: publicKeyFingerprint(this.serverKey.publicKey),
      entropySources: commitBody.entropySources,
      fallbackTier: commitBody.fallbackTier,
      supplementalProtocol: commitBody.supplementalProtocol,
      supplementalProofId: commitBody.supplementalProofId,
      supplementalBindingHash: commitBody.supplementalBindingHash,
      commitBody,
      commitSignature,
      revealBody,
      revealSignature,
    };
    return {
      reveal,
      proofRound: {
        roundIndex,
        protocol: "tsim-shake-entropy-supplement-v1",
        startedAt: new Date().toISOString(),
        commits: [{
          sourceId,
          status: "accepted",
          role: "browser-low",
          assurance: "low",
          commitment: commitBody.commitment,
          supplementalBindingHash: summary.bindingHash,
        }],
        reveals: [{ sourceId, status: "accepted" }],
        notReady: [],
        timeouts: [],
        validReveals: [reveal],
      },
    };
  }

  getProof(rollId: string): any | null {
    const safeId = String(rollId || "").replace(/[^a-zA-Z0-9._-]/g, "");
    if (!safeId) return null;
    const file = path.join(this.proofDir, `${safeId}.json`);
    if (!fs.existsSync(file)) return null;
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return null;
    }
  }

  getFullProofForResponse(proof: any): any {
    if (!proof || typeof proof !== "object") return proof;
    return { ...proof, proofView: "full", redacted: false };
  }

  getRedactedProofForResponse(proof: any): any {
    return redactProof(proof);
  }

  getRecentProofs(limit = 10): any[] {
    try {
      if (!fs.existsSync(this.proofDir)) return [];
      return fs.readdirSync(this.proofDir)
        .filter((name) => name.endsWith(".json"))
        .map((name) => {
          const file = path.join(this.proofDir, name);
          const stat = fs.statSync(file);
          return { file, mtimeMs: stat.mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, Math.max(1, Math.min(100, Number(limit) || 10)))
        .map((entry) => {
          try {
            const proof = JSON.parse(fs.readFileSync(entry.file, "utf8"));
            return {
              rollId: proof.rollId,
              requestRollId: proof.requestRollId || proof.transcript?.requestRollId || null,
              protocol: proof.protocol || proof.transcript?.version || "tsim-verifiable-entropy-v1",
              proofKind: proof.protocol === "tsim-shake-entropy-v1"
                ? "Shake to Roll"
                : (proof.supplementalEntropy ? "Multi-source + Shake" : "Multi-source"),
              status: proof.status,
              createdAt: proof.createdAt,
              completedAt: proof.completedAt,
              player: proof.transcript?.player || "",
              loginUsername: proof.transcript?.loginUsername || "",
              expression: proof.transcript?.displayExpression || proof.transcript?.normalizedDiceExpr || proof.transcript?.rawDiceExpr || "",
              sourceCount: new Set((proof.validReveals || []).map((item: any) => item.sourceId)).size,
              externalSourceCount: new Set((proof.validReveals || []).map((item: any) => item.sourceId).filter((id: string) => id !== "server")).size,
              highAssuranceExternalSourceCount: countHighAssuranceExternalSources(proof.validReveals || [], proof.policy || {}),
              securityLevel: proof.securityLevel || null,
              supplementalEntropy: !!proof.supplementalEntropy,
              degradedReason: proof.degradedReason || null,
              byteConsumption: proof.byteConsumption || 0,
              finalSeedHash: proof.finalSeedHash || null,
              chainEntryHash: proof.chain?.entryHash || null,
            };
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  updatePolicy(patch: Record<string, unknown>) {
    if (typeof patch.enabled === "boolean") this.config.enabled = patch.enabled;
    if (typeof patch.required === "boolean") this.config.required = patch.required;
    if (patch.minSources !== undefined) this.config.minSources = normalizeInt(patch.minSources, this.config.minSources, 1, 16);
    if (patch.minExternalSources !== undefined) this.config.minExternalSources = normalizeInt(patch.minExternalSources, this.config.minExternalSources, 0, 16);
    if (typeof patch.allowDegradedSlFallback === "boolean") this.config.allowDegradedSlFallback = patch.allowDegradedSlFallback;
    if (typeof patch.allowCryptoOnlyFallback === "boolean") this.config.allowCryptoOnlyFallback = patch.allowCryptoOnlyFallback;
    if (patch.minAudioQualityToCount !== undefined) this.config.minAudioQualityToCount = normalizeAudioQualityThreshold(patch.minAudioQualityToCount);
    if (patch.serverSeedSourceMode !== undefined) this.config.serverSeedSourceMode = normalizeServerSeedSourceMode(patch.serverSeedSourceMode);
    if (patch.serverAudioFallbackMode !== undefined) this.config.serverAudioFallbackMode = normalizeServerAudioFallbackMode(patch.serverAudioFallbackMode);
    if (patch.commitTimeoutMs !== undefined) this.config.commitTimeoutMs = normalizeInt(patch.commitTimeoutMs, this.config.commitTimeoutMs, 50, 30000);
    if (patch.revealTimeoutMs !== undefined) this.config.revealTimeoutMs = normalizeInt(patch.revealTimeoutMs, this.config.revealTimeoutMs, 50, 30000);
    if (patch.maxRounds !== undefined) this.config.maxRounds = normalizeInt(patch.maxRounds, this.config.maxRounds, 1, 10);
    if (patch.contributionBytes !== undefined) this.config.contributionBytes = normalizeInt(patch.contributionBytes, this.config.contributionBytes, 32, 4096);
    this.saveRuntimeOverrides();
    this.rebuildAgentMaps();
    this.syncSharedRngPolicy();
    return this.getStatus();
  }

  updatePrimarySourcePolicy(patch: Record<string, unknown>) {
    if (typeof patch.allowCryptoOnlyFallback !== "boolean") {
      throw new Error("Missing allowCryptoOnlyFallback");
    }
    if (patch.serverSeedSourceMode === undefined) {
      throw new Error("Missing serverSeedSourceMode");
    }
    if (patch.serverAudioFallbackMode === undefined) {
      throw new Error("Missing serverAudioFallbackMode");
    }
    this.config.allowCryptoOnlyFallback = patch.allowCryptoOnlyFallback;
    this.config.serverSeedSourceMode = normalizeServerSeedSourceMode(patch.serverSeedSourceMode);
    this.config.serverAudioFallbackMode = normalizeServerAudioFallbackMode(patch.serverAudioFallbackMode);
    this.saveRuntimeOverrides();
    this.syncSharedRngPolicy();
    return this.getStatus();
  }

  updateAgent(agentId: string, patch: { enabled?: boolean; role?: string; assurance?: string; publicKey?: string; label?: string }) {
    const agent = this.config.agents.find((entry) => entry.id === agentId);
    if (!agent) throw new Error("Unknown entropy agent");
    if (typeof patch.enabled === "boolean") agent.enabled = patch.enabled;
    if (patch.role !== undefined) agent.role = normalizeAgentRole(patch.role);
    if (patch.assurance !== undefined) agent.assurance = normalizeAgentAssurance(patch.assurance, normalizeAgentRole(agent.role));
    if (patch.label !== undefined) agent.label = String(patch.label || "").trim() || agent.id;
    if (patch.publicKey !== undefined) {
      const publicKey = normalizePublicKeyPem(patch.publicKey);
      if (!publicKey) throw new Error("Missing public key");
      if (agent.publicKey !== publicKey) {
        agent.publicKey = publicKey;
        const connected = this.connected.get(agent.id);
        if (connected?.ws) {
          try { connected.ws.close(); } catch {}
        }
        this.connected.delete(agent.id);
      }
    }
    this.enableCoordinatorForHighAssuranceAgent(agent);
    if (agent.enabled === false) {
      const connected = this.connected.get(agent.id);
      if (connected?.ws) {
        try { connected.ws.close(); } catch {}
      }
      this.connected.delete(agent.id);
    }
    this.saveRuntimeOverrides();
    this.rebuildAgentMaps();
    return this.getStatus();
  }

  setAgentEnabled(agentId: string, enabled: boolean) {
    return this.updateAgent(agentId, { enabled });
  }

  registerAgent(input: { id?: string; publicKey?: string; enabled?: boolean; role?: string; assurance?: string; label?: string }) {
    const id = sanitizeAgentId(input?.id);
    let publicKey = "";
    if (!id) throw new Error("Missing agent id");
    if (!String(input?.publicKey || "").trim()) throw new Error("Missing public key");
    try {
      publicKey = normalizePublicKeyPem(input?.publicKey);
    } catch {
      throw new Error("Invalid public key");
    }
    const existing = this.config.agents.find((agent) => agent.id === id);
    if (existing) {
      return this.updateAgent(id, {
        publicKey,
          role: input.role,
          assurance: input.assurance,
          enabled: input.enabled,
          label: input.label,
      });
    }
    const role = normalizeAgentRole(input.role);
    const agent = {
      id,
      publicKey,
      enabled: input.enabled !== false,
      role,
      assurance: normalizeAgentAssurance(input.assurance, role),
      label: String(input.label || "").trim() || id,
    };
    this.config.agents.push(agent);
    this.runtimeAgentIds.add(id);
    this.enableCoordinatorForHighAssuranceAgent(agent);
    this.saveRuntimeOverrides();
    this.rebuildAgentMaps();
    return this.getStatus();
  }

  createPairing(input: { role?: string; assurance?: string; label?: string; ttlMinutes?: number; createdBy?: string } = {}) {
    const role = normalizeAgentRole(input.role);
    const ttlMinutes = normalizeInt(input.ttlMinutes, 10, 1, 1440);
    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + ttlMinutes * 60_000).toISOString();
    const pairingId = `pair-${crypto.randomBytes(5).toString("hex")}`;
    const secret = formatPairingSecret(crypto.randomBytes(12).toString("hex"));
    const pairing: EntropyPairing = {
      pairingId,
      secretHash: sha256Hex(normalizePairingSecret(secret)),
      role,
      assurance: normalizeAgentAssurance(input.assurance, role),
      label: String(input.label || "").trim() || "Entropy Agent",
      createdBy: String(input.createdBy || "").trim() || "unknown",
      createdAt,
      expiresAt,
      status: "pending",
    };
    this.pairings.set(pairingId, pairing);
    this.savePairings();
    this.appendPairingEvent({ type: "pairing.created", pairing: sanitizePairing(pairing) });
    return {
      ok: true,
      pairing: sanitizePairing(pairing),
      pairingSecret: secret,
      pairingCode: secret,
      expiresAt,
    };
  }

  listPairings() {
    this.expirePairings();
    return Array.from(this.pairings.values())
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, 50)
      .map(sanitizePairing);
  }

  cancelPairing(pairingId: string, cancelledBy = "unknown") {
    const pairing = this.pairings.get(String(pairingId || "").trim());
    if (!pairing) throw new Error("Unknown pairing");
    if (pairing.status !== "pending") throw new Error(`Pairing is already ${pairing.status}`);
    pairing.status = "cancelled";
    this.savePairings();
    this.appendPairingEvent({ type: "pairing.cancelled", pairing: sanitizePairing(pairing), cancelledBy });
    return { ok: true, pairing: sanitizePairing(pairing), pairings: this.listPairings() };
  }

  claimPairing(input: {
    pairingSecret?: string;
    publicKey?: string;
    agentId?: string;
    agentLabel?: string;
    agentVersion?: string;
    lastSeenHost?: string;
    selfTest?: any;
    selfTestSignature?: string;
  } = {}) {
    const secret = normalizePairingSecret(input.pairingSecret);
    if (!secret) throw new Error("Missing pairing code");
    let publicKey = "";
    try {
      publicKey = normalizePublicKeyPem(input.publicKey || "");
    } catch {
      throw new Error("Invalid public key");
    }
    if (!publicKey) throw new Error("Missing public key");

    const pairing = this.findPendingPairingBySecret(secret);
    if (!pairing) throw new Error("Pairing code is invalid, expired, cancelled, or already used");

    if (input.selfTest || input.selfTestSignature) {
      if (!input.selfTest || !input.selfTestSignature || !verifyCanonical(publicKey, input.selfTest, String(input.selfTestSignature))) {
        throw new Error("Agent self-test signature failed");
      }
    }

    const label = String(input.agentLabel || pairing.label || "").trim() || "Entropy Agent";
    const requestedId = sanitizeAgentId(input.agentId) || sanitizeAgentId(label) || "agent";
    const agentId = this.allocatePairingAgentId(requestedId, publicKey);
    const existing = this.config.agents.find((agent) => agent.id === agentId);
    const role = normalizeAgentRole(pairing.role);
    const assurance = normalizeAgentAssurance(pairing.assurance, role);
    const pairedAt = new Date().toISOString();
    const agentPatch = {
      publicKey,
      enabled: true,
      role,
      assurance,
      label,
      pairedAt,
      pairedBy: pairing.createdBy,
      pairingId: pairing.pairingId,
      agentVersion: String(input.agentVersion || "").trim(),
      lastSeenHost: String(input.lastSeenHost || "").trim(),
    };
    if (existing) {
      Object.assign(existing, agentPatch);
      this.connected.delete(agentId);
      this.enableCoordinatorForHighAssuranceAgent(existing);
    } else {
      const agent = { id: agentId, ...agentPatch };
      this.config.agents.push(agent);
      this.runtimeAgentIds.add(agentId);
      this.enableCoordinatorForHighAssuranceAgent(agent);
    }

    pairing.status = "used";
    pairing.claimedAgentId = agentId;
    pairing.claimedFingerprint = publicKeyFingerprint(publicKey);
    pairing.claimedAt = pairedAt;
    pairing.agentVersion = String(input.agentVersion || "").trim();
    pairing.lastSeenHost = String(input.lastSeenHost || "").trim();
    this.authFailures.delete(agentId);
    this.saveRuntimeOverrides();
    this.savePairings();
    this.rebuildAgentMaps();
    this.appendPairingEvent({ type: "pairing.claimed", pairing: sanitizePairing(pairing), agentId, fingerprint: publicKeyFingerprint(publicKey) });
    return {
      ok: true,
      agentId,
      label,
      role,
      assurance,
      fingerprint: publicKeyFingerprint(publicKey),
      pairing: sanitizePairing(pairing),
      serverPublicKey: this.serverKey.publicKey,
      serverPublicKeyFingerprint: publicKeyFingerprint(this.serverKey.publicKey),
    };
  }

  trustRecentAuthFailure(agentId: string, input: { role?: string; assurance?: string } = {}) {
    const id = String(agentId || "").trim().replace(/[^a-zA-Z0-9._-]/g, "");
    if (!id) throw new Error("Missing agent id");
    const failure = this.authFailures.get(id);
    if (!failure?.receivedPublicKey) {
      throw new Error("No received public key for this agent. Start/reconnect the agent once, then try Trust again.");
    }
    const existing = this.config.agents.find((agent) => agent.id === id);
    const role = input.role ?? existing?.role ?? "node-high";
    const assurance = input.assurance ?? existing?.assurance;
    const status = existing
      ? this.updateAgent(id, {
          publicKey: failure.receivedPublicKey,
          enabled: true,
          role,
          assurance,
        })
      : this.registerAgent({
          id,
          publicKey: failure.receivedPublicKey,
          enabled: true,
          role,
          assurance,
        });
    this.authFailures.delete(id);
    this.saveRuntimeOverrides();
    this.rebuildAgentMaps();
    return status;
  }

  storeAgentDebugReport(input: any) {
    if (!input || typeof input !== "object") throw new Error("Missing debug report");
    if (input.type !== "agent.debugReport") throw new Error("Invalid debug report type");
    const agentId = String(input.agentId || "").trim();
    const publicKey = normalizePublicKeyPem(input.publicKey || "");
    const signature = String(input.signature || "");
    const agent = this.configuredAgents.get(agentId);
    if (!agent) throw new Error("Unknown entropy agent");
    if (!publicKeysEqual(agent.publicKey, publicKey)) throw new Error("Agent public key mismatch");
    const body = {
      type: "agent.debugReport",
      agentId,
      publicKey,
      createdAt: String(input.createdAt || ""),
      report: input.report || null,
    };
    if (!signature || !verifyCanonical(publicKey, body, signature)) throw new Error("Bad debug report signature");
    const reportId = `${new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14)}-${agentId}-${crypto.randomBytes(3).toString("hex")}`;
    const safeId = reportId.replace(/[^a-zA-Z0-9._-]/g, "");
    const report = input.report || {};
    const summary = {
      reportId: safeId,
      receivedAt: new Date().toISOString(),
      createdAt: body.createdAt,
      agentId,
      fingerprint: publicKeyFingerprint(publicKey),
      agentVersion: report.agentVersion || null,
      nodeVersion: report.process?.nodeVersion || null,
      nodeModulesAbi: report.process?.nodeModulesAbi || null,
      platform: report.process?.platform || null,
      arch: report.process?.arch || null,
      nodeAudioAvailable: report.nodeAudio?.available === true,
      nodeAudioError: report.nodeAudio?.errorMessage || null,
      nodeAudioDeviceCount: Array.isArray(report.nodeAudioDevices)
        ? report.nodeAudioDevices.length
        : Array.isArray(report.nodeAudioDevices?.devices)
          ? report.nodeAudioDevices.devices.length
          : 0,
    };
    fs.mkdirSync(this.debugReportDir, { recursive: true });
    const stored = {
      summary,
      payload: {
        ...body,
        signature,
      },
    };
    fs.writeFileSync(path.join(this.debugReportDir, `${safeId}.json`), JSON.stringify(stored, null, 2), "utf8");
    return { ok: true, reportId: safeId, summary };
  }

  getAgentDebugReport(reportId: string): any | null {
    const safeId = String(reportId || "").replace(/[^a-zA-Z0-9._-]/g, "");
    if (!safeId) return null;
    const file = path.join(this.debugReportDir, `${safeId}.json`);
    if (!fs.existsSync(file)) return null;
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return null;
    }
  }

  getRecentDebugReports(limit = 10): any[] {
    try {
      if (!fs.existsSync(this.debugReportDir)) return [];
      return fs.readdirSync(this.debugReportDir)
        .filter((name) => name.endsWith(".json"))
        .map((name) => {
          const file = path.join(this.debugReportDir, name);
          const stat = fs.statSync(file);
          return { file, mtimeMs: stat.mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, Math.max(1, Math.min(100, Number(limit) || 10)))
        .map((entry) => {
          try {
            const parsed = JSON.parse(fs.readFileSync(entry.file, "utf8"));
            return parsed.summary || null;
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  verifyProof(proof: any): {
    ok: boolean;
    errors: string[];
    finalSeedHash?: string | null;
    proofView?: "full" | "redacted";
    transcriptVerified?: boolean;
    checks: VerificationCheck[];
  } {
    if (proof?.protocol === "tsim-shake-entropy-v1") {
      return this.verifyShakeEntropyProof(proof);
    }
    const errors: string[] = [];
    const checks: VerificationCheck[] = [];
    const addCheck = (id: string, label: string, status: VerificationCheckStatus, detail?: string) => {
      checks.push(detail ? { id, label, status, detail } : { id, label, status });
    };
    if (!proof || typeof proof !== "object") {
      addCheck("proof", "Proof payload", "fail", "No proof object was provided.");
      return { ok: false, errors: ["missing proof"], checks };
    }
    let transcriptHash = String(proof.transcriptHash || "");
    const hasTranscript = !!(proof.transcript && typeof proof.transcript === "object");
    if (hasTranscript) {
      const computedTranscriptHash = sha256Hex(canonicalize(proof.transcript));
      if (computedTranscriptHash !== proof.transcriptHash) {
        errors.push("transcript hash mismatch");
        addCheck("transcript", "Roll transcript hash", "fail", "The visible roll details do not match the stored request hash.");
      } else {
        addCheck("transcript", "Roll transcript hash", "pass", "The visible roll details match the stored request hash.");
      }
      transcriptHash = computedTranscriptHash;
    } else if (!/^[a-f0-9]{64}$/i.test(transcriptHash)) {
      errors.push("missing transcript hash");
      addCheck("transcript", "Roll transcript hash", "fail", "The proof has no visible transcript and no valid request hash.");
    } else {
      addCheck("transcript", "Roll transcript hash", "warn", "Roll details are redacted; the proof can verify entropy against the stored request hash only.");
    }
    const validReveals: any[] = [];
    const signatureErrors: string[] = [];
    const commitmentErrors: string[] = [];
    let revealCount = 0;
    for (const round of Array.isArray(proof.rounds) ? proof.rounds : []) {
      for (const reveal of Array.isArray(round.validReveals) ? round.validReveals : []) {
        revealCount += 1;
        let publicKey = "";
        if (reveal.sourceId === "server" || isSupplementalReveal(reveal)) {
          publicKey = publicKeysEqual(reveal.sourcePublicKey, this.legacyPublicKey) ? this.legacyPublicKey : this.serverKey.publicKey;
          if (reveal.sourcePublicKey && !publicKeysEqual(reveal.sourcePublicKey, publicKey)) signatureErrors.push("server public key mismatch");
        } else {
          const configuredKey = this.agents.get(reveal.sourceId)?.publicKey;
          if (configuredKey) {
            publicKey = configuredKey;
            if (reveal.sourcePublicKey && !publicKeysEqual(reveal.sourcePublicKey, configuredKey)) signatureErrors.push(`public key mismatch ${reveal.sourceId}`);
          } else {
            publicKey = reveal.sourcePublicKey || "";
          }
        }
        if (!publicKey) {
          signatureErrors.push(`unknown source ${reveal.sourceId}`);
          continue;
        }
        const commitBody = reveal.commitBody;
        const revealBody = reveal.revealBody;
        if (!commitBody || !verifyCanonical(publicKey, commitBody, reveal.commitSignature)) {
          signatureErrors.push(`bad commit signature ${reveal.sourceId}:${reveal.roundIndex}`);
          continue;
        }
        if (!revealBody || !verifyCanonical(publicKey, revealBody, reveal.revealSignature)) {
          signatureErrors.push(`bad reveal signature ${reveal.sourceId}:${reveal.roundIndex}`);
          continue;
        }
        const commitment = buildCommitment(
          transcriptHash,
          reveal.sourceId,
          revealBody.roundIndex,
          revealBody.nonce,
          Buffer.from(revealBody.seedBytesBase64, "base64"),
        );
        if (commitment !== commitBody.commitment) {
          commitmentErrors.push(`commitment mismatch ${reveal.sourceId}:${reveal.roundIndex}`);
          continue;
        }
        validReveals.push(reveal);
      }
    }
    errors.push(...signatureErrors, ...commitmentErrors);
    const supplementalReveals = validReveals.filter((reveal) => isSupplementalReveal(reveal));
    const supplementalProof = proof.supplementalEntropy;
    if (supplementalProof || supplementalReveals.length) {
      const supplementErrors: string[] = [];
      if (!supplementalProof) {
        supplementErrors.push("supplemental proof missing");
      }
      if (supplementalReveals.length !== 1) {
        supplementErrors.push(`expected one supplemental reveal, found ${supplementalReveals.length}`);
      }
      if (supplementalProof && supplementalReveals.length === 1) {
        const reveal = supplementalReveals[0];
        const summary = shakeSupplementSummary(supplementalProof);
        const seed = Buffer.from(reveal.seedBytesBase64 || "", "base64");
        const metadataMatches = (
          String(reveal.role || "") === "browser-low"
          && String(reveal.assurance || "") === "low"
          && String(reveal.supplementalProofId || "") === String(supplementalProof.rollId || "")
          && String(reveal.supplementalBindingHash || "") === summary.bindingHash
          && String(reveal.commitBody?.supplementalBindingHash || "") === summary.bindingHash
          && String(reveal.revealBody?.supplementalBindingHash || "") === summary.bindingHash
        );
        if (!metadataMatches) supplementErrors.push("supplemental reveal binding mismatch");
        if (seed.length !== 32 || sha256Hex(seed) !== String(supplementalProof.finalSeedHash || "")) {
          supplementErrors.push("supplemental seed hash mismatch");
        }
        if (
          hasTranscript
          && canonicalize(proof.transcript?.supplementalEntropy || null) !== canonicalize(summary)
        ) {
          supplementErrors.push("supplemental transcript summary mismatch");
        }
        const nestedVerification = this.verifyShakeEntropyProof(supplementalProof);
        if (!nestedVerification.ok) {
          supplementErrors.push(...nestedVerification.errors.map((error) => `shake proof: ${error}`));
        }
      }
      if (supplementErrors.length) {
        errors.push(...supplementErrors);
        addCheck(
          "supplemental-entropy",
          "Supplemental browser entropy",
          "fail",
          supplementErrors.join("; "),
        );
      } else {
        addCheck(
          "supplemental-entropy",
          "Supplemental browser entropy",
          "pass",
          "The committed phone contribution verifies independently and is included as an additional one-time input in this roll's derivation without counting toward the trusted external quorum.",
        );
      }
    }
    if (!revealCount) {
      errors.push("no signed reveals in proof");
      addCheck("reveals", "Signed source reveals", "fail", "No signed entropy sources were present in the proof.");
    } else {
      const sourceCount = new Set(validReveals.map((item) => String(item.sourceId || "")).filter(Boolean)).size;
      addCheck(
        "reveals",
        "Signed source reveals",
        validReveals.length ? "pass" : "fail",
        `${validReveals.length}/${revealCount} reveal(s) verified from ${sourceCount} source(s).`,
      );
    }
    addCheck(
      "signatures",
      "Commit/reveal signatures",
      signatureErrors.length ? "fail" : (validReveals.length ? "pass" : "warn"),
      signatureErrors.length ? signatureErrors.join("; ") : "Every accepted commit and reveal signature verified against its public key.",
    );
    addCheck(
      "commitments",
      "Commitments match reveals",
      commitmentErrors.length ? "fail" : (validReveals.length ? "pass" : "warn"),
      commitmentErrors.length ? commitmentErrors.join("; ") : "Every revealed one-time contribution matched its earlier signed commitment.",
    );
    const finalSeed = validReveals.length ? deriveFinalSeed(transcriptHash, validReveals) : null;
    const finalSeedHash = finalSeed ? sha256Hex(finalSeed) : null;
    if (proof.finalSeedHash && finalSeedHash !== proof.finalSeedHash) {
      errors.push("final seed hash mismatch");
      addCheck("final-seed", "One-time roll derivation hash", "fail", "The recomputed roll derivation hash does not match the stored proof.");
    } else if (finalSeedHash) {
      addCheck("final-seed", "One-time roll derivation hash", "pass", "The roll derivation hash was recomputed from the valid one-time contributions.");
    } else {
      addCheck("final-seed", "One-time roll derivation hash", "fail", "No deterministic roll stream could be derived.");
    }
    const policy = proof.policy || {};
    const securityLevel = String(proof.securityLevel || "");
    if (securityLevel === "verified") {
      if (hasVerifiableEntropyQuorum(validReveals, policy)) {
        addCheck("quorum", "Verified quorum", "pass", "The valid source set satisfies the configured full-verification policy.");
      } else {
        errors.push("verified proof does not satisfy quorum policy");
        addCheck("quorum", "Verified quorum", "fail", "The proof is marked verified, but the valid source set does not satisfy the policy.");
      }
    } else if (securityLevel === "degraded") {
      addCheck("quorum", "Fallback / degraded mode", "warn", String(proof.degradedReason || "The roll completed with an allowed degraded policy."));
    } else if (securityLevel === "failed") {
      addCheck("quorum", "Proof status", "fail", "The proof is marked failed.");
    } else {
      addCheck("quorum", "Proof status", "warn", securityLevel ? `Proof security level is ${securityLevel}.` : "No security level was recorded.");
    }
    const byteConsumption = Number(proof.byteConsumption || 0);
    addCheck(
      "rng-bytes",
      "Dice byte consumption",
      byteConsumption > 0 ? "pass" : "warn",
      byteConsumption > 0 ? `${byteConsumption} deterministic RNG byte(s) were consumed by the roll.` : "No dice byte consumption was recorded yet.",
    );
    return { ok: errors.length === 0, errors, finalSeedHash, proofView: hasTranscript ? "full" : "redacted", transcriptVerified: hasTranscript, checks };
  }

  private verifyShakeEntropyProof(proof: any): {
    ok: boolean;
    errors: string[];
    finalSeedHash?: string | null;
    proofView?: "full" | "redacted";
    transcriptVerified?: boolean;
    checks: VerificationCheck[];
  } {
    const errors: string[] = [];
    const checks: VerificationCheck[] = [];
    const addCheck = (id: string, label: string, status: VerificationCheckStatus, detail?: string) => {
      checks.push(detail ? { id, label, status, detail } : { id, label, status });
    };
    const fail = (error: string, id: string, label: string, detail: string) => {
      errors.push(error);
      addCheck(id, label, "fail", detail);
    };

    if (Number(proof?.proofVersion) !== 2) {
      fail("unsupported shake proof version", "proof-version", "Shake proof version", "This Shake to Roll proof version is not supported.");
    } else {
      addCheck("proof-version", "Shake proof version", "pass", "The proof uses the auditable Shake to Roll v2 receipt format.");
    }

    const transcript = proof?.transcript;
    const hasTranscript = !!(transcript && typeof transcript === "object");
    let transcriptHash = String(proof?.transcriptHash || "");
    if (hasTranscript) {
      const computed = sha256Hex(canonicalize(transcript));
      if (computed !== transcriptHash) {
        fail("transcript hash mismatch", "transcript", "Roll transcript hash", "The visible roll request or motion summary was changed after the seed was derived.");
      } else {
        addCheck("transcript", "Roll transcript hash", "pass", "The roll request, commitments and motion summary match the stored transcript hash.");
      }
      transcriptHash = computed;
    } else if (!/^[a-f0-9]{64}$/i.test(transcriptHash)) {
      fail("missing transcript hash", "transcript", "Roll transcript hash", "The redacted proof has no valid transcript hash.");
    } else {
      addCheck("transcript", "Roll transcript hash", "warn", "Roll details are hidden, but the entropy can still be checked against their stored hash.");
    }

    const challengeId = String(proof?.challengeId || "");
    const requestBindingHash = String(proof?.requestBindingHash || "");
    if (hasTranscript) {
      const expectedBindingHash = buildShakeRequestBindingHash({
        challengeId: String(transcript.challengeId || ""),
        username: String(transcript.loginUsername || ""),
        requestRollId: String(transcript.requestRollId || ""),
        expression: String(transcript.rawDiceExpr || ""),
        system: String(transcript.system || ""),
      });
      const fieldsMatch = (
        String(transcript.rollId || "") === String(proof.rollId || "")
        && String(transcript.challengeId || "") === challengeId
        && String(transcript.requestRollId || "") === String(proof.requestRollId || "")
        && String(transcript.requestBindingHash || "") === requestBindingHash
        && String(transcript.serverCommitment || "") === String(proof.serverCommitment || "")
        && String(transcript.clientCommitment || "") === String(proof.clientCommitment || "")
        && String(transcript.motionDigest || "") === String(proof.motionDigest || "")
        && Number(transcript.sampleCount) === Number(proof.sampleCount)
        && Number(transcript.durationMs) === Number(proof.durationMs)
        && Number(transcript.peak) === Number(proof.peak)
        && Number(transcript.energy) === Number(proof.energy)
      );
      if (expectedBindingHash !== requestBindingHash || !fieldsMatch) {
        fail("shake request binding mismatch", "request-binding", "Roll request binding", "The proof no longer binds to the visible user, roll, expression, system and motion summary.");
      } else {
        addCheck("request-binding", "Roll request binding", "pass", "The entropy request is bound to this user, roll expression and system.");
      }
    } else if (!/^[a-f0-9]{64}$/i.test(requestBindingHash)) {
      fail("missing shake request binding", "request-binding", "Roll request binding", "The redacted proof has no valid request binding hash.");
    } else {
      addCheck("request-binding", "Roll request binding", "warn", "The request binding is present, but its user and expression are hidden from this viewer.");
    }

    const motionDigest = String(proof?.motionDigest || "").toLowerCase();
    const motionAccepted = (
      /^[a-f0-9]{64}$/.test(motionDigest)
      && Number(proof.sampleCount) >= 8
      && Number(proof.durationMs) >= 180
      && (Number(proof.peak) >= 0.75 || Number(proof.energy) >= 2)
    );
    if (!motionAccepted || String(proof?.clientReveal?.motionDigest || "").toLowerCase() !== motionDigest) {
      fail("invalid motion summary", "motion-summary", "Motion contribution summary", "The motion digest or accepted movement thresholds do not match the receipt.");
    } else {
      addCheck(
        "motion-summary",
        "Motion contribution summary",
        "pass",
        `${Number(proof.sampleCount)} samples over ${Number(proof.durationMs)} ms were committed as a SHA-256 digest.`,
      );
    }
    if (Object.prototype.hasOwnProperty.call(proof || {}, "samples") || (hasTranscript && Object.prototype.hasOwnProperty.call(transcript, "samples"))) {
      fail("raw motion samples present", "motion-privacy", "Raw movement privacy", "Raw movement samples must not be stored in an audit proof.");
    } else {
      addCheck("motion-privacy", "Raw movement privacy", "pass", "Only the motion digest and summary metrics are stored; raw sensor samples are absent.");
    }

    const serverSeed = decodeShakeAuditBase64(proof?.serverReveal?.seedBase64, 32);
    const serverNonce = decodeShakeAuditBase64(proof?.serverReveal?.nonceBase64, 24);
    const clientSeed = decodeShakeAuditBase64(proof?.clientReveal?.seedBase64, 32);
    const clientNonce = decodeShakeAuditBase64(proof?.clientReveal?.nonceBase64, 24);

    if (!serverSeed || !serverNonce) {
      fail("invalid server reveal", "server-commitment", "TSim commitment matches contribution", "The TSim one-time contribution or nonce is missing or malformed.");
    } else {
      const expected = buildShakeServerCommitment(
        requestBindingHash,
        serverNonce.toString("base64"),
        serverSeed.toString("base64"),
      );
      if (expected !== String(proof.serverCommitment || "")) {
        fail("server commitment mismatch", "server-commitment", "TSim commitment matches contribution", "The revealed TSim one-time contribution does not match the commitment sent before the phone revealed.");
      } else {
        addCheck("server-commitment", "TSim commitment matches contribution", "pass", "The TSim one-time contribution and nonce reproduce the earlier server commitment.");
      }
    }

    if (!clientSeed || !clientNonce) {
      fail("invalid browser reveal", "browser-commitment", "Phone commitment matches contribution", "The phone one-time contribution or nonce is missing or malformed.");
    } else {
      const expected = buildShakeClientCommitment(
        challengeId,
        motionDigest,
        clientNonce.toString("base64"),
        clientSeed.toString("base64"),
      );
      if (expected !== String(proof.clientCommitment || "")) {
        fail("browser commitment mismatch", "browser-commitment", "Phone commitment matches contribution", "The revealed phone one-time contribution does not match the bytes committed before reveal.");
      } else {
        addCheck("browser-commitment", "Phone commitment matches contribution", "pass", "The phone one-time contribution, nonce and motion digest reproduce the earlier phone commitment.");
      }
    }

    let finalSeedHash: string | null = null;
    if (serverSeed && clientSeed && /^[a-f0-9]{64}$/i.test(transcriptHash)) {
      finalSeedHash = sha256Hex(deriveShakeFinalSeed(transcriptHash, serverSeed, clientSeed));
      if (finalSeedHash !== String(proof.finalSeedHash || "")) {
        fail("final seed hash mismatch", "final-seed", "One-time roll derivation", "The TSim and phone contributions do not reproduce the stored deterministic roll derivation.");
      } else {
        addCheck("final-seed", "One-time roll derivation", "pass", "The roll derivation hash was recomputed from both one-time contributions and the roll transcript.");
      }
    } else {
      fail("final seed unavailable", "final-seed", "One-time roll derivation", "A deterministic roll stream cannot be derived from this proof.");
    }

    if (hasTranscript) {
      const expectedResultHash = sha256Hex(canonicalize(proof.result == null ? null : String(proof.result)));
      if (expectedResultHash !== String(proof.resultHash || "")) {
        fail("result hash mismatch", "result", "Stored roll result", "The visible roll result does not match the servers signed result hash.");
      } else {
        addCheck("result", "Stored roll result", proof.status === "completed" ? "pass" : "warn", proof.status === "completed"
          ? "The visible result matches the signed receipt."
          : "The entropy proof is intact, but the roll itself did not complete.");
      }
    } else {
      addCheck("result", "Stored roll result", "warn", "The result is hidden; its hash remains covered by the server receipt.");
    }

    const receipt = proof?.serverReceipt;
    const expectedReceiptBody = shakeReceiptBodyFromProof(proof);
    const receiptBodyMatches = receipt?.body && canonicalize(receipt.body) === canonicalize(expectedReceiptBody);
    const receiptKey = publicKeysEqual(receipt?.publicKey, this.legacyPublicKey) ? this.legacyPublicKey : this.serverKey.publicKey;
    const receiptKeyMatches = receipt?.publicKey && publicKeysEqual(receipt.publicKey, receiptKey);
    const receiptSignatureValid = receiptKeyMatches
      && verifyCanonical(receiptKey, expectedReceiptBody, String(receipt?.signature || ""));
    if (!receiptBodyMatches || !receiptKeyMatches || !receiptSignatureValid) {
      fail("server receipt signature mismatch", "server-receipt", "TSim signed receipt", "The completion status, result hash or entropy hashes are not covered by a valid signature from this TSim server.");
    } else {
      addCheck("server-receipt", "TSim signed receipt", "pass", `Receipt signature verified against ${publicKeyFingerprint(receiptKey)}.`);
    }

    const byteConsumption = Math.max(0, Math.floor(Number(proof?.byteConsumption) || 0));
    addCheck(
      "rng-bytes",
      "Dice byte consumption",
      byteConsumption > 0 ? "pass" : "warn",
      byteConsumption > 0
        ? `${byteConsumption} deterministic RNG byte(s) were consumed by the roll.`
        : "No deterministic dice bytes were recorded.",
    );
    if (proof?.securityLevel !== "low-assurance" || proof?.sourceRole !== "browser-low" || proof?.assurance !== "low") {
      fail("invalid shake assurance label", "assurance", "Supplemental browser source classification", "A Shake to Roll proof must remain classified as a supplemental, non-attested browser source.");
    } else {
      addCheck(
        "assurance",
        "Supplemental browser entropy",
        "pass",
        "The phone contribution was committed before the server reveal and included as an additional one-time input when this roll stream was derived. It cannot weaken the other contributions, but is not device-attested and therefore does not count toward the trusted external quorum.",
      );
    }

    return {
      ok: errors.length === 0,
      errors,
      finalSeedHash,
      proofView: hasTranscript ? "full" : "redacted",
      transcriptVerified: hasTranscript,
      checks,
    };
  }

  private async runRound(roundIndex: number, transcript: any, transcriptHash: string, agents: ConnectedAgent[]) {
    const contributionBytes = this.config.contributionBytes;
    const server = this.createServerContribution(roundIndex, transcriptHash, contributionBytes);
    const proofRound = {
      roundIndex,
      startedAt: new Date().toISOString(),
      commits: [server.commitLog],
      reveals: [],
      notReady: [],
      timeouts: [],
      validReveals: [],
    };

    const commitPromises = agents.map(async (agent) => {
      const key = pendingKey("commit", transcript.rollId, roundIndex, agent.id);
      const promise = this.waitFor(key, this.config.commitTimeoutMs).catch((error) => ({ type: "timeout", error: error.message, sourceId: agent.id }));
      this.send(agent.ws, {
        type: "entropy.request",
        rollId: transcript.rollId,
        roundIndex,
        requestHash: transcriptHash,
        contributionBytes,
      });
      return promise;
    });
    const commitMessages = await Promise.all(commitPromises);
    const acceptedAgents: ConnectedAgent[] = [];
    for (const message of commitMessages) {
      if (!message || message.type === "timeout") {
        proofRound.timeouts.push({ phase: "commit", sourceId: message?.sourceId || "unknown" });
        continue;
      }
      if (message.type === "entropy.notReady") {
        proofRound.notReady.push(message);
        continue;
      }
      const agent = this.connected.get(message.sourceId);
      const config = this.agents.get(message.sourceId);
      if (!agent || !config || !this.verifyCommit(message, config.publicKey, transcriptHash, roundIndex, contributionBytes)) {
        proofRound.commits.push({ sourceId: message.sourceId || "unknown", status: "invalid" });
        continue;
      }
      proofRound.commits.push({
        sourceId: message.sourceId,
        status: "accepted",
        role: normalizeAgentRole(config.role),
        assurance: normalizeAgentAssurance(config.assurance, normalizeAgentRole(config.role)),
        fingerprint: publicKeyFingerprint(config.publicKey),
        entropySources: message.body?.entropySources || null,
        fallbackTier: message.body?.fallbackTier || null,
        audioQuality: message.body?.audioQuality || null,
        audioNoisePercent: message.body?.audioNoisePercent ?? null,
        audioVolumeAverage: message.body?.audioVolumeAverage ?? null,
        audioQualityPaused: message.body?.audioQualityPaused ?? null,
        seedPolicy: message.body?.seedPolicy || null,
        commitBody: message.body,
        signature: message.signature,
      });
      this.lastContributions.set(message.sourceId, summarizeContributionMetadata(message.body));
      acceptedAgents.push(agent);
    }

    const revealPromises = acceptedAgents.map(async (agent) => {
      const key = pendingKey("reveal", transcript.rollId, roundIndex, agent.id);
      const promise = this.waitFor(key, this.config.revealTimeoutMs).catch((error) => ({ type: "timeout", error: error.message, sourceId: agent.id }));
      this.send(agent.ws, { type: "entropy.revealRequest", rollId: transcript.rollId, roundIndex, requestHash: transcriptHash });
      return promise;
    });
    const revealMessages = await Promise.all(revealPromises);

    const validReveals = [server.revealLog];
    proofRound.reveals.push({ sourceId: "server", status: "accepted" });
    proofRound.validReveals.push(server.revealLog);

    for (const message of revealMessages) {
      if (!message || message.type === "timeout") {
        proofRound.timeouts.push({ phase: "reveal", sourceId: message?.sourceId || "unknown" });
        continue;
      }
      const config = this.agents.get(message.sourceId);
      if (!config || !this.verifyReveal(message, config.publicKey, transcriptHash, roundIndex, contributionBytes)) {
        proofRound.reveals.push({ sourceId: message.sourceId || "unknown", status: "invalid" });
        continue;
      }
      const revealLog = {
        sourceId: message.sourceId,
        roundIndex,
        seedBytesBase64: message.body.seedBytesBase64,
        role: normalizeAgentRole(config.role),
        assurance: normalizeAgentAssurance(config.assurance, normalizeAgentRole(config.role)),
        sourcePublicKey: config.publicKey,
        sourceFingerprint: publicKeyFingerprint(config.publicKey),
        entropySources: message.commitBody?.entropySources || message.body?.entropySources || null,
        fallbackTier: message.commitBody?.fallbackTier || message.body?.fallbackTier || null,
        audioQuality: message.commitBody?.audioQuality || message.body?.audioQuality || null,
        audioEntropyStats: message.commitBody?.audioEntropyStats || message.body?.audioEntropyStats || null,
        audioRmsPercent: message.commitBody?.audioRmsPercent ?? message.body?.audioRmsPercent ?? null,
        audioNoisePercent: message.commitBody?.audioNoisePercent ?? message.body?.audioNoisePercent ?? null,
        audioVolumeAverage: message.commitBody?.audioVolumeAverage ?? message.body?.audioVolumeAverage ?? null,
        audioQualityPaused: message.commitBody?.audioQualityPaused ?? message.body?.audioQualityPaused ?? null,
        audioMixed: message.commitBody?.audioMixed ?? message.body?.audioMixed ?? null,
        seedPolicy: message.commitBody?.seedPolicy || message.body?.seedPolicy || null,
        commitBody: message.commitBody,
        commitSignature: message.commitSignature,
        revealBody: message.body,
        revealSignature: message.signature,
      };
      proofRound.reveals.push({ sourceId: message.sourceId, status: "accepted" });
      proofRound.validReveals.push(revealLog);
      validReveals.push(revealLog);
    }

    return { proofRound, validReveals };
  }

  private createServerContribution(roundIndex: number, transcriptHash: string, contributionBytes: number) {
    const mixed = this.buildServerSeed(contributionBytes);
    if (mixed.notReadyReason && !this.config.allowCryptoOnlyFallback) {
      throw new Error(`NO_VERIFIABLE_ENTROPY: TSim primary audio required but unavailable (${mixed.notReadyReason})`);
    }
    const seed = mixed.seed;
    const nonce = crypto.randomBytes(24).toString("base64url");
    const body = {
      type: "entropy.commit",
      sourceId: "server",
      rollIdHash: transcriptHash,
      roundIndex,
      requestHash: transcriptHash,
      contributionBytes,
      entropySources: mixed.entropySources,
      seedPolicy: mixed.seedPolicy,
      fallbackTier: mixed.fallbackTier,
      audioQuality: mixed.audioQuality,
      audioRmsPercent: mixed.audioRmsPercent,
      audioNoisePercent: mixed.audioNoisePercent,
      audioMixed: mixed.audioMixed,
      commitment: buildCommitment(transcriptHash, "server", roundIndex, nonce, seed),
    };
    const signature = signCanonical(this.serverKey.privateKey, body);
    const revealBody = {
      type: "entropy.reveal",
      sourceId: "server",
      rollIdHash: transcriptHash,
      roundIndex,
      requestHash: transcriptHash,
      nonce,
      entropySources: mixed.entropySources,
      seedPolicy: body.seedPolicy,
      fallbackTier: mixed.fallbackTier,
      audioQuality: mixed.audioQuality,
      audioRmsPercent: mixed.audioRmsPercent,
      audioNoisePercent: mixed.audioNoisePercent,
      audioMixed: mixed.audioMixed,
      seedBytesBase64: seed.toString("base64"),
    };
    const revealSignature = signCanonical(this.serverKey.privateKey, revealBody);
    return {
      commitLog: { sourceId: "server", status: "accepted", role: "server", assurance: "high", fingerprint: publicKeyFingerprint(this.serverKey.publicKey), commitBody: body, signature },
      revealLog: {
        sourceId: "server",
        roundIndex,
        seedBytesBase64: seed.toString("base64"),
        role: "server",
        assurance: "high",
        sourcePublicKey: this.serverKey.publicKey,
        sourceFingerprint: publicKeyFingerprint(this.serverKey.publicKey),
        entropySources: mixed.entropySources,
        fallbackTier: mixed.fallbackTier,
        audioQuality: mixed.audioQuality,
        audioRmsPercent: mixed.audioRmsPercent,
        audioNoisePercent: mixed.audioNoisePercent,
        audioMixed: mixed.audioMixed,
        seedPolicy: body.seedPolicy,
        commitBody: body,
        commitSignature: signature,
        revealBody,
        revealSignature,
      },
    };
  }

  private buildServerSeed(contributionBytes: number) {
    const seed = crypto.randomBytes(contributionBytes);
    const seedPolicy = {
      seedSourceMode: this.config.serverSeedSourceMode,
      audioFallbackMode: this.config.serverAudioFallbackMode,
    };
    const audio = this.getServerAudioStatusSummary();
    const base = {
      seed,
      entropySources: "os",
      seedPolicy,
      fallbackTier: "crypto-only",
      audioQuality: audio.audioQuality,
      audioRmsPercent: audio.volumePercent,
      audioNoisePercent: audio.noisePercent,
      audioMixed: false,
      notReadyReason: "",
    };
    if (this.config.serverSeedSourceMode === "crypto-only") {
      this.lastServerContribution = summarizeServerContribution(base, audio);
      return base;
    }
    const canUseAudio = audio.running && !audio.qualityPaused && audio.bufferLevel >= contributionBytes &&
      audioQualityRank(audio.audioQuality) >= requiredServerAudioRank(this.config.serverAudioFallbackMode);
    if (!canUseAudio) {
      const reason = audio.running
        ? `audio quality ${audio.audioQuality}, buffer ${audio.bufferLevel} bytes`
        : "TSim audio entropy is not running";
      const fallback = {
        ...base,
        notReadyReason: this.config.serverSeedSourceMode === "audio-required" ? reason : "",
      };
      this.lastServerContribution = summarizeServerContribution(fallback, audio);
      return fallback;
    }
    const audioBytes = Buffer.alloc(contributionBytes, 0);
    try {
      const taken = this.serverEntropySources.rngService?.takeBytes?.(contributionBytes);
      if (taken && taken.length >= contributionBytes) {
        for (let i = 0; i < audioBytes.length; i += 1) audioBytes[i] = taken[i] & 0xff;
      } else {
        for (let i = 0; i < audioBytes.length; i += 1) {
          audioBytes[i] = this.serverEntropySources.rngService!.sliceRnd(0, 254);
        }
      }
    } catch (error) {
      const fallback = {
        ...base,
        notReadyReason: this.config.serverSeedSourceMode === "audio-required" ? messageOf(error) : "",
      };
      this.lastServerContribution = summarizeServerContribution(fallback, audio);
      return fallback;
    }
    const digest = crypto.createHash("sha256")
      .update("tsim-server-audio-entropy-v1")
      .update(audioBytes)
      .update(JSON.stringify(audio))
      .update(String(Date.now()))
      .digest();
    const mixed = Buffer.from(seed);
    for (let i = 0; i < mixed.length; i += 1) {
      mixed[i] ^= digest[i % digest.length];
    }
    const result = {
      ...base,
      seed: mixed,
      entropySources: `os+tsim-audio-${audio.audioQuality}`,
      fallbackTier: `server-audio-${audio.audioQuality}`,
      audioMixed: true,
    };
    this.lastServerContribution = summarizeServerContribution(result, audio);
    return result;
  }

  private getServerAudioStatusSummary() {
    let status: any = null;
    try {
      status = this.serverEntropySources.audioEntropyService?.getStatus?.() || null;
    } catch {
      status = null;
    }
    const captureStalled = status?.captureStalled === true;
    const running = status?.running === true && !captureStalled;
    const volumePercent = Math.max(0, Math.min(100, Math.round(Number(status?.volumePercent) || 0)));
    const noisePercent = Math.max(0, Math.min(100, Math.round(Number(status?.noisePercent) || 0)));
    const qualityPaused = status?.qualityPaused === true;
    const bufferLevel = Math.max(0, Math.floor(Number(status?.bufferLevel ?? this.serverEntropySources.rngService?.bufferedBytes) || 0));
    let audioQuality: EntropyAudioQuality = "none";
    if (running && !qualityPaused && bufferLevel > 0) {
      if (volumePercent >= 50 && volumePercent <= 90 && noisePercent >= 80) audioQuality = "good";
      else if (volumePercent >= 25 && volumePercent <= 95 && noisePercent >= 50) audioQuality = "usable";
      else audioQuality = "weak";
    }
    return {
      running,
      captureStalled,
      sampleAgeMs: Number.isFinite(Number(status?.sampleAgeMs)) ? Number(status.sampleAgeMs) : null,
      deviceName: status?.deviceName || null,
      volumePercent,
      noisePercent,
      qualityPaused,
      bufferLevel,
      bytesExtracted: Number(status?.bytesExtracted) || 0,
      audioQuality,
      errorMessage: status?.errorMessage || null,
    };
  }

  private verifyCommit(message: any, publicKey: string, requestHash: string, roundIndex: number, contributionBytes: number): boolean {
    const body = message.body;
    if (!body || body.type !== "entropy.commit") return false;
    if (body.sourceId !== message.sourceId || body.roundIndex !== roundIndex || body.requestHash !== requestHash) return false;
    if (Number(body.contributionBytes) !== contributionBytes) return false;
    return verifyCanonical(publicKey, body, message.signature);
  }

  private verifyReveal(message: any, publicKey: string, requestHash: string, roundIndex: number, contributionBytes: number): boolean {
    const body = message.body;
    const commitBody = message.commitBody;
    if (!body || body.type !== "entropy.reveal" || !commitBody) return false;
    if (body.sourceId !== message.sourceId || body.roundIndex !== roundIndex || body.requestHash !== requestHash) return false;
    if (!verifyCanonical(publicKey, body, message.signature)) return false;
    if (!verifyCanonical(publicKey, commitBody, message.commitSignature)) return false;
    const seed = Buffer.from(body.seedBytesBase64 || "", "base64");
    if (seed.length !== contributionBytes) return false;
    return buildCommitment(requestHash, message.sourceId, roundIndex, body.nonce, seed) === commitBody.commitment;
  }

  private handleAgentConnection(ws: WebSocket, req?: IncomingMessage): void {
    const challenge = crypto.randomBytes(24).toString("base64url");
    let agentId = "";
    this.send(ws, { type: "agent.challenge", challenge, serverPublicKey: this.serverKey.publicKey });
    ws.on("message", (raw) => {
      let message: any;
      try {
        message = JSON.parse(String(raw));
      } catch {
        this.send(ws, { type: "error", error: "invalid json" });
        return;
      }
      if (!agentId) {
        if (message.type !== "agent.hello") {
          this.sendErrorAndClose(ws, { type: "error", error: "expected agent.hello" }, "expected agent.hello");
          return;
        }
        const requestedAgentId = String(message.agentId || "");
        const configured = this.agents.get(requestedAgentId);
        let publicKey = "";
        try {
          publicKey = normalizePublicKeyPem(message.publicKey);
        } catch {
          this.recordAgentAuthFailure(requestedAgentId || "unknown", {
            reason: "invalid public key",
            receivedFingerprint: publicKeyFingerprint(String(message.publicKey || "")),
          });
          this.sendErrorAndClose(ws, {
            type: "error",
            error: "agent authentication failed: invalid public key",
            agentId: requestedAgentId,
            receivedFingerprint: publicKeyFingerprint(String(message.publicKey || "")),
          }, "invalid public key");
          return;
        }
        const body = {
          type: "agent.hello",
          agentId: requestedAgentId,
          publicKey,
          challenge,
        };
        const legacyBody = {
          ...body,
          publicKey: String(message.publicKey || ""),
        };
        const keyMatches = !!configured && publicKeysEqual(configured.publicKey, publicKey);
        const signatureMatches = verifyCanonical(publicKey, body, message.signature) ||
          verifyCanonical(publicKey, legacyBody, message.signature);
        if (!configured) {
          const receivedFingerprint = publicKeyFingerprint(publicKey);
          this.recordAgentAuthFailure(requestedAgentId || "unknown", {
            reason: "unknown or disabled agent id",
            receivedFingerprint,
            receivedPublicKey: publicKey,
          });
          this.sendErrorAndClose(ws, {
            type: "error",
            error: "agent authentication failed: unknown or disabled agent id",
            agentId: requestedAgentId,
            receivedFingerprint,
            receivedPublicKey: publicKey,
          }, "unknown or disabled agent id");
          return;
        }
        if (!keyMatches) {
          const expectedFingerprint = publicKeyFingerprint(configured.publicKey);
          const receivedFingerprint = publicKeyFingerprint(publicKey);
          this.recordAgentAuthFailure(configured.id, {
            reason: "agent key changed",
            expectedFingerprint,
            receivedFingerprint,
            receivedPublicKey: publicKey,
          });
          this.sendErrorAndClose(ws, {
            type: "error",
            error: "agent authentication failed: agent key changed",
            agentId: requestedAgentId,
            expectedFingerprint,
            receivedFingerprint,
            receivedPublicKey: publicKey,
          }, "agent key changed");
          return;
        }
        if (!signatureMatches) {
          const receivedFingerprint = publicKeyFingerprint(publicKey);
          this.recordAgentAuthFailure(configured.id, {
            reason: "bad signature",
            expectedFingerprint: publicKeyFingerprint(configured.publicKey),
            receivedFingerprint,
            receivedPublicKey: publicKey,
          });
          this.sendErrorAndClose(ws, {
            type: "error",
            error: "agent authentication failed: bad signature",
            agentId: requestedAgentId,
            expectedFingerprint: publicKeyFingerprint(configured.publicKey),
            receivedFingerprint,
            receivedPublicKey: publicKey,
          }, "bad signature");
          return;
        }
        agentId = body.agentId;
        this.authFailures.delete(agentId);
        configured.lastSeenHost = String(req?.socket?.remoteAddress || "").trim() || configured.lastSeenHost;
        this.saveRuntimeOverrides();
        this.connected.set(agentId, { id: agentId, publicKey: body.publicKey, ws, connectedAt: Date.now(), lastSeen: Date.now() });
        this.send(ws, {
          type: "agent.accepted",
          agentId,
          role: normalizeAgentRole(configured.role),
          assurance: normalizeAgentAssurance(configured.assurance, normalizeAgentRole(configured.role)),
        });
        return;
      }
      const agent = this.connected.get(agentId);
      if (agent) agent.lastSeen = Date.now();
      if (message.type === "entropy.commit") {
        this.resolvePending(pendingKey("commit", message.rollId, message.roundIndex, agentId), { ...message, sourceId: agentId });
      } else if (message.type === "entropy.reveal") {
        this.resolvePending(pendingKey("reveal", message.rollId, message.roundIndex, agentId), { ...message, sourceId: agentId });
      } else if (message.type === "entropy.notReady") {
        this.resolvePending(pendingKey("commit", message.rollId, message.roundIndex, agentId), { ...message, sourceId: agentId });
      }
    });
    ws.on("close", () => {
      if (agentId && this.connected.get(agentId)?.ws === ws) {
        this.connected.delete(agentId);
      }
    });
  }

  private recordAgentAuthFailure(agentId: string, patch: Omit<AgentAuthFailure, "at" | "agentId">): void {
    this.authFailures.set(String(agentId || "unknown"), {
      at: new Date().toISOString(),
      agentId: String(agentId || "unknown"),
      ...patch,
    });
  }

  private waitFor(key: string, timeoutMs: number): Promise<any> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(new Error("timeout"));
      }, timeoutMs);
      this.pending.set(key, { resolve, timer });
    });
  }

  private resolvePending(key: string, message: any): void {
    const pending = this.pending.get(key);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(key);
    pending.resolve(message);
  }

  private findPendingPairingBySecret(secret: string): EntropyPairing | null {
    this.expirePairings();
    const hash = sha256Hex(normalizePairingSecret(secret));
    for (const pairing of this.pairings.values()) {
      if (pairing.status !== "pending") continue;
      if (safeEqualHex(pairing.secretHash, hash)) return pairing;
    }
    return null;
  }

  private allocatePairingAgentId(requestedId: string, publicKey: string): string {
    const base = sanitizeAgentId(requestedId) || `agent-${crypto.randomBytes(4).toString("hex")}`;
    const existing = this.config.agents.find((agent) => agent.id === base);
    if (!existing || publicKeysEqual(existing.publicKey, publicKey)) return base;
    for (let i = 0; i < 12; i += 1) {
      const candidate = `${base}-${crypto.randomBytes(3).toString("hex")}`;
      if (!this.config.agents.some((agent) => agent.id === candidate)) return candidate;
    }
    return `agent-${crypto.randomBytes(8).toString("hex")}`;
  }

  private loadPairings(): void {
    try {
      if (!fs.existsSync(this.pairingFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.pairingFile, "utf8").replace(/^\uFEFF/, ""));
      const entries = Array.isArray(parsed?.pairings) ? parsed.pairings : Array.isArray(parsed) ? parsed : [];
      for (const raw of entries) {
        const pairing = normalizePairing(raw);
        if (pairing.pairingId && pairing.secretHash) this.pairings.set(pairing.pairingId, pairing);
      }
      this.expirePairings(false);
    } catch (error) {
      console.warn("[verifiable-entropy] failed to load pairings:", messageOf(error));
    }
  }

  private savePairings(): void {
    fs.mkdirSync(path.dirname(this.pairingFile), { recursive: true });
    const body = {
      pairings: Array.from(this.pairings.values()).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))),
      savedAt: new Date().toISOString(),
    };
    const tmpFile = `${this.pairingFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpFile, `${JSON.stringify(body, null, 2)}\n`, "utf8");
    fs.renameSync(tmpFile, this.pairingFile);
  }

  private appendPairingEvent(event: any): void {
    try {
      fs.mkdirSync(path.dirname(this.pairingEventFile), { recursive: true });
      fs.appendFileSync(this.pairingEventFile, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`, "utf8");
    } catch {}
  }

  private expirePairings(save = true): void {
    const now = Date.now();
    let changed = false;
    for (const pairing of this.pairings.values()) {
      if (pairing.status === "pending" && Date.parse(pairing.expiresAt || "") <= now) {
        pairing.status = "expired";
        changed = true;
        this.appendPairingEvent({ type: "pairing.expired", pairing: sanitizePairing(pairing) });
      }
    }
    if (changed && save) this.savePairings();
  }

  private hasQuorum(validReveals: any[]): boolean {
    return hasVerifiableEntropyQuorum(validReveals, this.getPolicy());
  }

  private getPolicy() {
    return {
      minSources: this.config.minSources,
      minExternalSources: this.config.minExternalSources,
      allowDegradedSlFallback: this.config.allowDegradedSlFallback,
      allowCryptoOnlyFallback: this.config.allowCryptoOnlyFallback,
      minAudioQualityToCount: this.config.minAudioQualityToCount,
      serverSeedSourceMode: this.config.serverSeedSourceMode,
      serverAudioFallbackMode: this.config.serverAudioFallbackMode,
      commitTimeoutMs: this.config.commitTimeoutMs,
      revealTimeoutMs: this.config.revealTimeoutMs,
      maxRounds: this.config.maxRounds,
      contributionBytes: this.config.contributionBytes,
    };
  }

  private isHighAssuranceSource(sourceId: string): boolean {
    const agent = this.agents.get(sourceId);
    return !!agent && isHighAssuranceAgent(agent);
  }

  private isSlFallbackSource(sourceId: string): boolean {
    const agent = this.agents.get(sourceId);
    return !!agent && isSlFallbackAgent(agent);
  }

  private saveProof(proof: any): void {
    try {
      fs.mkdirSync(this.proofDir, { recursive: true });
      fs.mkdirSync(path.dirname(this.chainFile), { recursive: true });
      const chainBody = {
        previousHash: this.lastChainHash || null,
        rollId: proof.rollId,
        status: proof.status,
        savedAt: new Date().toISOString(),
        proofHash: sha256Hex(canonicalize(proof)),
      };
      const entryHash = sha256Hex(canonicalize(chainBody));
      this.lastChainHash = entryHash;
      proof.chain = { ...chainBody, entryHash };
      fs.writeFileSync(path.join(this.proofDir, `${proof.rollId}.json`), JSON.stringify(proof, null, 2), "utf8");
      fs.appendFileSync(this.chainFile, JSON.stringify({ ...chainBody, entryHash }) + "\n", "utf8");
    } catch (error) {
      console.warn("[verifiable-entropy] failed to save proof:", (error as Error).message);
    }
  }

  private send(ws: WebSocket, payload: any): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify(payload));
  }

  private sendErrorAndClose(ws: WebSocket, payload: any, closeReason?: string): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify(payload), () => {
      if (ws.readyState !== WebSocket.OPEN) return;
      try {
        ws.close(1008, truncateWebSocketReason(closeReason || payload?.error || "policy violation"));
      } catch {
        try { ws.close(); } catch {}
      }
    });
  }

  private rebuildAgentMaps(): void {
    this.configuredAgents.clear();
    this.agents.clear();
    for (const agent of this.config.agents) {
      if (!agent || !agent.id || !agent.publicKey) continue;
      this.configuredAgents.set(agent.id, agent);
      if (agent.enabled !== false) {
        this.agents.set(agent.id, agent);
      }
    }
    for (const id of Array.from(this.connected.keys())) {
      if (!this.agents.has(id)) {
        this.connected.delete(id);
      }
    }
  }

  private applyRuntimeOverrides(): void {
    try {
      if (!fs.existsSync(this.runtimeConfigFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.runtimeConfigFile, "utf8").replace(/^\uFEFF/, ""));
      if (parsed && typeof parsed === "object") {
        const merged = normalizeVerifiableEntropyConfig({ ...this.config, ...parsed.policy, agents: this.config.agents });
        this.config.enabled = merged.enabled;
        this.config.required = merged.required;
        this.config.minSources = merged.minSources;
        this.config.minExternalSources = merged.minExternalSources;
        this.config.allowDegradedSlFallback = merged.allowDegradedSlFallback;
        this.config.allowCryptoOnlyFallback = merged.allowCryptoOnlyFallback;
        this.config.minAudioQualityToCount = merged.minAudioQualityToCount;
        this.config.serverSeedSourceMode = merged.serverSeedSourceMode;
        this.config.serverAudioFallbackMode = merged.serverAudioFallbackMode;
        this.config.commitTimeoutMs = merged.commitTimeoutMs;
        this.config.revealTimeoutMs = merged.revealTimeoutMs;
        this.config.maxRounds = merged.maxRounds;
        this.config.contributionBytes = merged.contributionBytes;
        const runtimeAgents = Array.isArray(parsed.agents) ? parsed.agents : [];
        for (const agent of runtimeAgents) {
          if (agent && typeof agent.id === "string" && typeof agent.publicKey === "string" && !this.config.agents.some((entry) => entry.id === agent.id)) {
            const normalized = normalizeAgentConfig(agent);
            if (normalized.id && normalized.publicKey) {
              this.config.agents.push(normalized);
              this.runtimeAgentIds.add(normalized.id);
            }
          }
        }
        const agentEnabled = parsed.agentEnabled && typeof parsed.agentEnabled === "object" ? parsed.agentEnabled : {};
        for (const agent of this.config.agents) {
          if (Object.prototype.hasOwnProperty.call(agentEnabled, agent.id)) {
            agent.enabled = agentEnabled[agent.id] === true;
          }
        }
      }
    } catch (error) {
      console.warn("[verifiable-entropy] failed to load runtime config:", (error as Error).message);
    }
  }

  private saveRuntimeOverrides(): void {
    fs.mkdirSync(path.dirname(this.runtimeConfigFile), { recursive: true });
    const body = {
      policy: this.getPolicyWithEnabled(),
      agents: this.config.agents.filter((agent) => this.runtimeAgentIds.has(agent.id)),
      agentEnabled: Object.fromEntries(this.config.agents.map((agent) => [agent.id, agent.enabled !== false])),
      savedAt: new Date().toISOString(),
    };
    const json = JSON.stringify(body, null, 2);
    const tmpFile = `${this.runtimeConfigFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpFile, json, "utf8");
    fs.renameSync(tmpFile, this.runtimeConfigFile);
    const readBack = JSON.parse(fs.readFileSync(this.runtimeConfigFile, "utf8").replace(/^\uFEFF/, ""));
    const savedPolicy = readBack?.policy || {};
    const expected = body.policy;
    if (
      savedPolicy.allowCryptoOnlyFallback !== expected.allowCryptoOnlyFallback ||
      savedPolicy.serverSeedSourceMode !== expected.serverSeedSourceMode ||
      savedPolicy.serverAudioFallbackMode !== expected.serverAudioFallbackMode ||
      savedPolicy.enabled !== expected.enabled ||
      savedPolicy.required !== expected.required
    ) {
      throw new Error("Runtime entropy policy write verification failed");
    }
  }

  private getPolicyWithEnabled() {
    return {
      enabled: this.config.enabled,
      required: this.config.required,
      ...this.getPolicy(),
    };
  }

  private syncSharedRngPolicy(): void {
    const rng = this.serverEntropySources?.rngService;
    if (!rng) return;
    const allowCryptoFallback = this.config.allowCryptoOnlyFallback === true;
    if (typeof rng.setEntropyRequired === "function") {
      rng.setEntropyRequired(!allowCryptoFallback);
    }
    if (allowCryptoFallback && typeof rng.unpause === "function") {
      rng.unpause();
    }
  }

  private enableCoordinatorForHighAssuranceAgent(agent: AgentConfig): void {
    if (!agent || agent.enabled === false) return;
    if (!isHighAssuranceAgent(agent)) return;
    this.config.enabled = true;
    this.config.required = false;
  }
}

function emptyRollPreparation(reason?: string) {
  return {
    rngService: null,
    proofId: null,
    fallbackReason: reason,
    complete: () => undefined,
  };
}

function normalizeShakeSupplement(input: any): { seed: Buffer; proof: ShakeEntropyProof } | null {
  if (!input) return null;
  const proof = input.proof;
  if (!proof || proof.protocol !== "tsim-shake-entropy-v1" || Number(proof.proofVersion) !== 2) {
    throw new Error("SHAKE_ENTROPY_PROOF_INVALID");
  }
  const seed = Buffer.isBuffer(input.seed) ? Buffer.from(input.seed) : Buffer.from(input.seed || []);
  if (seed.length !== 32 || sha256Hex(seed) !== String(proof.finalSeedHash || "")) {
    throw new Error("SHAKE_ENTROPY_SEED_MISMATCH");
  }
  const serverSeed = decodeShakeAuditBase64(proof.serverReveal?.seedBase64, 32);
  const clientSeed = decodeShakeAuditBase64(proof.clientReveal?.seedBase64, 32);
  const transcriptHash = String(proof.transcriptHash || "");
  if (!serverSeed || !clientSeed || !/^[a-f0-9]{64}$/i.test(transcriptHash)) {
    throw new Error("SHAKE_ENTROPY_REVEAL_INVALID");
  }
  const derived = deriveShakeFinalSeed(transcriptHash, serverSeed, clientSeed);
  if (!crypto.timingSafeEqual(seed, derived)) {
    throw new Error("SHAKE_ENTROPY_DERIVATION_MISMATCH");
  }
  return { seed, proof };
}

function shakeSupplementSummary(proof: ShakeEntropyProof) {
  const body = {
    protocol: "tsim-shake-entropy-v1",
    proofVersion: Number(proof?.proofVersion || 0),
    challengeId: String(proof?.challengeId || ""),
    requestRollId: String(proof?.requestRollId || ""),
    transcriptHash: String(proof?.transcriptHash || ""),
    requestBindingHash: String(proof?.requestBindingHash || ""),
    serverCommitment: String(proof?.serverCommitment || ""),
    clientCommitment: String(proof?.clientCommitment || ""),
    motionDigest: String(proof?.motionDigest || ""),
    finalSeedHash: String(proof?.finalSeedHash || ""),
    sourceRole: "browser-low",
    assurance: "low",
  };
  return {
    ...body,
    bindingHash: sha256Hex(canonicalize(body)),
  };
}

function isSupplementalReveal(reveal: any): boolean {
  return reveal?.supplementalProtocol === "tsim-shake-entropy-v1"
    || reveal?.commitBody?.supplementalProtocol === "tsim-shake-entropy-v1"
    || reveal?.revealBody?.supplementalProtocol === "tsim-shake-entropy-v1";
}

function policyMatches(expected: any, actual: any): boolean {
  if (!expected || !actual) return false;
  const keys = [
    "enabled",
    "required",
    "minSources",
    "minExternalSources",
    "allowDegradedSlFallback",
    "allowCryptoOnlyFallback",
    "minAudioQualityToCount",
    "serverSeedSourceMode",
    "serverAudioFallbackMode",
    "commitTimeoutMs",
    "revealTimeoutMs",
    "maxRounds",
    "contributionBytes",
  ];
  return keys.every((key) => actual[key] === expected[key]);
}

export function normalizeVerifiableEntropyConfig(input: Partial<VerifiableEntropyConfig> | undefined): VerifiableEntropyConfig {
  const source = input || {};
  return {
    enabled: source.enabled === true,
    required: source.required === true,
    minSources: normalizeInt(source.minSources, 2, 1, 16),
    minExternalSources: normalizeInt(source.minExternalSources, 1, 0, 16),
    allowDegradedSlFallback: source.allowDegradedSlFallback === true,
    allowCryptoOnlyFallback: source.allowCryptoOnlyFallback === true,
    minAudioQualityToCount: normalizeAudioQualityThreshold(source.minAudioQualityToCount),
    serverSeedSourceMode: normalizeServerSeedSourceMode(source.serverSeedSourceMode),
    serverAudioFallbackMode: normalizeServerAudioFallbackMode(source.serverAudioFallbackMode),
    commitTimeoutMs: normalizeInt(source.commitTimeoutMs, 1000, 50, 30000),
    revealTimeoutMs: normalizeInt(source.revealTimeoutMs, 1000, 50, 30000),
    maxRounds: normalizeInt(source.maxRounds, 3, 1, 10),
    contributionBytes: normalizeInt(source.contributionBytes, 32, 32, 4096),
    agents: Array.isArray(source.agents) ? source.agents.map(normalizeAgentConfig) : [],
  };
}

function normalizeAgentConfig(agent: any): AgentConfig {
  const role = normalizeAgentRole(agent?.role);
  let publicKey = String(agent?.publicKey || "").trim();
  if (publicKey) {
    try {
      publicKey = normalizePublicKeyPem(publicKey);
    } catch {
      // Keep the trimmed value so status/debug output can still show the bad entry.
    }
  }
  return {
    id: sanitizeAgentId(agent?.id),
    publicKey,
    enabled: agent?.enabled !== false,
    role,
    assurance: normalizeAgentAssurance(agent?.assurance, role),
    label: String(agent?.label || "").trim() || sanitizeAgentId(agent?.id),
    pairedAt: agent?.pairedAt ? String(agent.pairedAt) : undefined,
    pairedBy: agent?.pairedBy ? String(agent.pairedBy) : undefined,
    pairingId: agent?.pairingId ? String(agent.pairingId) : undefined,
    agentVersion: agent?.agentVersion ? String(agent.agentVersion) : undefined,
    lastSeenHost: agent?.lastSeenHost ? String(agent.lastSeenHost) : undefined,
  };
}

function normalizePairing(raw: any): EntropyPairing {
  const role = normalizeAgentRole(raw?.role);
  return {
    pairingId: String(raw?.pairingId || "").trim(),
    secretHash: String(raw?.secretHash || "").trim(),
    role,
    assurance: normalizeAgentAssurance(raw?.assurance, role),
    label: String(raw?.label || "").trim() || "Entropy Agent",
    createdBy: String(raw?.createdBy || "").trim() || "unknown",
    createdAt: String(raw?.createdAt || "").trim() || new Date().toISOString(),
    expiresAt: String(raw?.expiresAt || "").trim() || new Date(Date.now() + 10 * 60_000).toISOString(),
    status: normalizePairingStatus(raw?.status),
    claimedAgentId: raw?.claimedAgentId ? String(raw.claimedAgentId) : undefined,
    claimedFingerprint: raw?.claimedFingerprint ? String(raw.claimedFingerprint) : undefined,
    claimedAt: raw?.claimedAt ? String(raw.claimedAt) : undefined,
    agentVersion: raw?.agentVersion ? String(raw.agentVersion) : undefined,
    lastSeenHost: raw?.lastSeenHost ? String(raw.lastSeenHost) : undefined,
  };
}

function normalizePairingStatus(value: unknown): EntropyPairingStatus {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "used" || raw === "cancelled" || raw === "expired") return raw;
  return "pending";
}

function sanitizePairing(pairing: EntropyPairing) {
  const { secretHash: _secretHash, ...safe } = pairing;
  return safe;
}

function shakeReceiptBodyFromProof(proof: any): Record<string, unknown> {
  return {
    type: "shake.auditReceipt",
    protocol: String(proof?.protocol || ""),
    proofVersion: Number(proof?.proofVersion || 0),
    rollId: String(proof?.rollId || ""),
    requestRollId: String(proof?.requestRollId || ""),
    challengeId: String(proof?.challengeId || ""),
    status: String(proof?.status || ""),
    securityLevel: String(proof?.securityLevel || ""),
    sourceRole: String(proof?.sourceRole || ""),
    assurance: String(proof?.assurance || ""),
    transcriptHash: String(proof?.transcriptHash || ""),
    requestBindingHash: String(proof?.requestBindingHash || ""),
    serverCommitment: String(proof?.serverCommitment || ""),
    clientCommitment: String(proof?.clientCommitment || ""),
    motionDigest: String(proof?.motionDigest || ""),
    sampleCount: Number(proof?.sampleCount || 0),
    durationMs: Number(proof?.durationMs || 0),
    peak: Number(proof?.peak || 0),
    energy: Number(proof?.energy || 0),
    finalSeedHash: String(proof?.finalSeedHash || ""),
    byteConsumption: Math.max(0, Math.floor(Number(proof?.byteConsumption) || 0)),
    resultHash: String(proof?.resultHash || ""),
    createdAt: String(proof?.createdAt || ""),
    preparedAt: Number(proof?.preparedAt || 0),
    completedAt: String(proof?.completedAt || ""),
  };
}

function decodeShakeAuditBase64(value: unknown, expectedBytes: number): Buffer | null {
  const text = String(value || "").trim();
  if (!text || text.length > 256 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) return null;
  try {
    const decoded = Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    return decoded.length === expectedBytes ? decoded : null;
  } catch {
    return null;
  }
}

function redactProofSummary(summary: any): any {
  if (!summary || typeof summary !== "object") return summary;
  const {
    player: _player,
    loginUsername: _loginUsername,
    expression: _expression,
    ...rest
  } = summary;
  return {
    ...rest,
    proofView: "redacted",
    redacted: true,
  };
}

function redactProof(proof: any): any {
  if (!proof || typeof proof !== "object") return proof;
  const clone = JSON.parse(JSON.stringify(proof));
  delete clone.transcript;
  delete clone.result;
  if (clone.supplementalEntropy && typeof clone.supplementalEntropy === "object") {
    delete clone.supplementalEntropy.transcript;
    delete clone.supplementalEntropy.result;
    clone.supplementalEntropy.proofView = "redacted";
    clone.supplementalEntropy.redacted = true;
    clone.supplementalEntropy.redactedFields = ["transcript", "result"];
    clone.supplementalEntropy.transcriptVerified = false;
  }
  clone.proofView = "redacted";
  clone.redacted = true;
  clone.redactedFields = ["transcript", "result"];
  clone.transcriptVerified = false;
  return clone;
}

function sanitizeAgentId(value: unknown): string {
  return String(value || "").trim().replace(/[^a-zA-Z0-9._-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
}

function formatPairingSecret(secret: string): string {
  const compact = String(secret || "").replace(/[^A-Za-z0-9]/g, "").slice(0, 24).toUpperCase();
  return compact.replace(/(.{4})(?=.)/g, "$1-");
}

function normalizePairingSecret(secret: unknown): string {
  const compact = String(secret || "").trim().replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  return compact.replace(/(.{4})(?=.)/g, "$1-");
}

function safeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(String(a || ""), "utf8");
  const right = Buffer.from(String(b || ""), "utf8");
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function normalizeAgentRole(value: unknown): EntropyAgentRole {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "sl-node-high" || raw === "browser-low" || raw === "node-high") return raw;
  return "node-high";
}

function normalizeAgentAssurance(value: unknown, role: EntropyAgentRole): EntropyAgentAssurance {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "low" || role === "browser-low") return "low";
  return "high";
}

function isHighAssuranceAgent(agent: AgentConfig): boolean {
  const role = normalizeAgentRole(agent.role);
  return normalizeAgentAssurance(agent.assurance, role) === "high" && role !== "browser-low";
}

function isSlFallbackAgent(agent: AgentConfig): boolean {
  return normalizeAgentRole(agent.role) === "sl-node-high" && isHighAssuranceAgent(agent);
}

export function countHighAssuranceExternalSources(validReveals: any[], policy: { minAudioQualityToCount?: string } = {}): number {
  const highExternal = new Set<string>();
  for (const reveal of Array.isArray(validReveals) ? validReveals : []) {
    const sourceId = String(reveal?.sourceId || "");
    if (!sourceId || sourceId === "server") continue;
    const role = normalizeAgentRole(reveal?.role);
    const assurance = normalizeAgentAssurance(reveal?.assurance, role);
    if (assurance === "high" && role !== "browser-low" && revealMeetsAudioPolicy(reveal, policy)) highExternal.add(sourceId);
  }
  return highExternal.size;
}

export function hasVerifiableEntropyQuorum(validReveals: any[], policy: { minSources?: number; minExternalSources?: number; minAudioQualityToCount?: string }): boolean {
  const sources = getQuorumEligibleSourceIds(validReveals, policy);
  return sources.size >= normalizeInt(policy?.minSources, 2, 1, 16) &&
    countHighAssuranceExternalSources(validReveals, policy) >= normalizeInt(policy?.minExternalSources, 1, 0, 16);
}

function getQuorumEligibleSourceIds(
  validReveals: any[],
  policy: { minAudioQualityToCount?: string } = {},
): Set<string> {
  const sources = new Set<string>();
  for (const reveal of Array.isArray(validReveals) ? validReveals : []) {
    const sourceId = String(reveal?.sourceId || "");
    if (!sourceId) continue;
    if (sourceId === "server") {
      sources.add(sourceId);
      continue;
    }
    const role = normalizeAgentRole(reveal?.role);
    const assurance = normalizeAgentAssurance(reveal?.assurance, role);
    if (assurance === "high" && role !== "browser-low" && revealMeetsAudioPolicy(reveal, policy)) {
      sources.add(sourceId);
    }
  }
  return sources;
}

function summarizeContributionMetadata(body: any) {
  return {
    at: new Date().toISOString(),
    entropySources: body?.entropySources || "unknown",
    fallbackTier: body?.fallbackTier || null,
    audioQuality: body?.audioQuality || null,
    audioRmsPercent: body?.audioRmsPercent ?? null,
    audioNoisePercent: body?.audioNoisePercent ?? null,
    audioVolumeAverage: body?.audioVolumeAverage ?? null,
    audioQualityPaused: body?.audioQualityPaused ?? null,
    audioMixed: body?.audioMixed ?? null,
    seedPolicy: body?.seedPolicy || null,
  };
}

function normalizeAudioQualityThreshold(value: unknown): "none" | "weak" | "usable" | "good" {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "weak" || raw === "usable" || raw === "good" || raw === "none") return raw;
  return "none";
}

function normalizeServerSeedSourceMode(value: unknown): ServerSeedSourceMode {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "crypto-plus-audio-preferred" || raw === "crypto-only" || raw === "audio-required") return raw;
  return "crypto-plus-audio-preferred";
}

function normalizeServerAudioFallbackMode(value: unknown): ServerAudioFallbackMode {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "progressive" || raw === "usable-only" || raw === "good-only") return raw;
  return "progressive";
}

function audioQualityRank(value: unknown): number {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "good") return 3;
  if (raw === "usable") return 2;
  if (raw === "weak") return 1;
  return 0;
}

function requiredServerAudioRank(mode: ServerAudioFallbackMode): number {
  if (mode === "good-only") return 3;
  if (mode === "usable-only") return 2;
  return 1;
}

function summarizeServerContribution(result: any, audio: any) {
  return {
    at: new Date().toISOString(),
    entropySources: result?.entropySources || "os",
    fallbackTier: result?.fallbackTier || "crypto-only",
    audioQuality: result?.audioQuality || "none",
    audioRmsPercent: result?.audioRmsPercent ?? audio?.volumePercent ?? null,
    audioNoisePercent: result?.audioNoisePercent ?? audio?.noisePercent ?? null,
    audioMixed: result?.audioMixed === true,
    seedPolicy: result?.seedPolicy || null,
    audioStatus: audio || null,
    notReadyReason: result?.notReadyReason || "",
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function revealMeetsAudioPolicy(reveal: any, policy: { minAudioQualityToCount?: string }): boolean {
  const threshold = normalizeAudioQualityThreshold(policy?.minAudioQualityToCount);
  if (threshold === "none") return true;
  return audioQualityRank(reveal?.audioQuality || reveal?.commitBody?.audioQuality || reveal?.revealBody?.audioQuality) >= audioQualityRank(threshold);
}

function buildQuorumDiagnostics(validReveals: any[], policy: { minSources?: number; minExternalSources?: number; minAudioQualityToCount?: string }) {
  const reveals = Array.isArray(validReveals) ? validReveals : [];
  const sourceIds = Array.from(new Set(reveals.map((entry) => String(entry?.sourceId || "")).filter(Boolean))).sort();
  const quorumSourceIds = Array.from(getQuorumEligibleSourceIds(reveals, policy)).sort();
  const ignoredForAudioQuality: any[] = [];
  for (const reveal of reveals) {
    const sourceId = String(reveal?.sourceId || "");
    if (!sourceId || sourceId === "server") continue;
    const role = normalizeAgentRole(reveal?.role);
    const assurance = normalizeAgentAssurance(reveal?.assurance, role);
    if (assurance !== "high" || role === "browser-low") continue;
    if (!revealMeetsAudioPolicy(reveal, policy)) {
      ignoredForAudioQuality.push({
        sourceId,
        audioQuality: reveal?.audioQuality || reveal?.commitBody?.audioQuality || reveal?.revealBody?.audioQuality || "none",
        required: normalizeAudioQualityThreshold(policy?.minAudioQualityToCount),
      });
    }
  }
  return {
    sourceCount: quorumSourceIds.length,
    totalSourceCount: sourceIds.length,
    quorumSourceIds,
    supplementalSourceIds: sourceIds.filter((sourceId) => !quorumSourceIds.includes(sourceId)),
    highAssuranceExternalSourceCount: countHighAssuranceExternalSources(reveals, policy),
    requiredSourceCount: normalizeInt(policy?.minSources, 2, 1, 16),
    requiredHighExternalSourceCount: normalizeInt(policy?.minExternalSources, 1, 0, 16),
    minAudioQualityToCount: normalizeAudioQualityThreshold(policy?.minAudioQualityToCount),
    ignoredForAudioQuality,
  };
}

export function getDegradedSlFallbackSourceIds(validReveals: any[]): string[] {
  const ids = new Set<string>();
  for (const reveal of Array.isArray(validReveals) ? validReveals : []) {
    const sourceId = String(reveal?.sourceId || "");
    if (!sourceId || sourceId === "server") continue;
    const role = normalizeAgentRole(reveal?.role);
    const assurance = normalizeAgentAssurance(reveal?.assurance, role);
    if (role === "sl-node-high" && assurance === "high") ids.add(sourceId);
  }
  return Array.from(ids).sort();
}

export function buildCommitment(transcriptHash: string, sourceId: string, roundIndex: number, nonce: string, seed: Buffer): string {
  return buildEntropyCommitment(transcriptHash, sourceId, roundIndex, nonce, seed);
}

export function deriveFinalSeed(transcriptHash: string, validReveals: any[]): Buffer {
  const sorted = [...validReveals].sort((a, b) => {
    const ak = `${a.sourceId}:${String(a.roundIndex).padStart(6, "0")}`;
    const bk = `${b.sourceId}:${String(b.roundIndex).padStart(6, "0")}`;
    return ak.localeCompare(bk);
  });
  const maxLen = Math.max(32, ...sorted.map((entry) => Buffer.from(entry.seedBytesBase64 || "", "base64").length));
  const xored = Buffer.alloc(maxLen, 0);
  for (const entry of sorted) {
    const seed = Buffer.from(entry.seedBytesBase64 || "", "base64");
    for (let i = 0; i < seed.length; i += 1) {
      xored[i % maxLen] ^= seed[i];
    }
  }
  const derived = crypto.hkdfSync("sha256", xored, Buffer.from(transcriptHash, "utf8"), Buffer.from("tsim-verifiable-entropy-v1", "utf8"), 32);
  return Buffer.isBuffer(derived) ? derived : Buffer.from(derived);
}

function loadDualServerKey(file: string) {
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, JSON.stringify(generateDualKeys()), { flag: "wx", mode: 0o600 });
  }
  const keys = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!keys.publicKey.startsWith("TSIM2:") || !verifyCanonical(keys.publicKey, {}, signCanonical(keys.privateKey, {}))) {
    throw new Error("Invalid dual server key");
  }
  return { publicKey: String(keys.publicKey), privateKey: String(keys.privateKey) };
}

function loadOrCreateServerKey(file: string): { publicKey: string; privateKey: string } {
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (parsed.publicKey && parsed.privateKey) {
        return {
          publicKey: normalizePublicKeyPem(parsed.publicKey),
          privateKey: String(parsed.privateKey || "").trim(),
        };
      }
    }
  } catch {
    // Regenerate below.
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const key = {
    publicKey: publicKey.export({ type: "spki", format: "pem" }).toString().trim(),
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString().trim(),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(key, null, 2), "utf8");
  return key;
}

function readLastChainHash(file: string): string {
  try {
    if (!fs.existsSync(file)) return "";
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
    if (!lines.length) return "";
    const last = JSON.parse(lines[lines.length - 1]);
    return String(last.entryHash || "");
  } catch {
    return "";
  }
}

function pendingKey(phase: string, rollId: string, roundIndex: number, sourceId: string): string {
  return `${phase}:${rollId}:${roundIndex}:${sourceId}`;
}

function sanitizeQuery(query: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const key of Object.keys(query || {}).sort()) {
    if (key.toLowerCase() === "shakeentropyticket") continue;
    const value = query[key];
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      output[key] = value;
    } else if (Array.isArray(value)) {
      output[key] = value.map((item) => String(item));
    }
  }
  return output;
}

function truncateWebSocketReason(value: unknown): string {
  const text = String(value || "").replace(/[^\x20-\x7E]/g, "").trim() || "closed";
  return Buffer.byteLength(text, "utf8") <= 120 ? text : text.slice(0, 120);
}

function normalizeInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}
