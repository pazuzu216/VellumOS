import crypto from "crypto";
import fs from "fs";
import path from "path";
import { canonicalize, DeterministicRngService } from "../../../shared/src/index";
import { writeFileAtomically } from "./atomicFileWrite";

const SHAKE_PROTOCOL_VERSION = 1;
const DEFAULT_REQUEST_TIMEOUT_MS = 75_000;
const DEFAULT_TICKET_TTL_MS = 60_000;
const DEFAULT_MAX_QUEUED_PER_USER = 8;
const MIN_SAMPLE_COUNT = 8;
const MIN_SAMPLE_DURATION_MS = 180;
const MIN_SHAKE_PEAK = 0.75;
const MIN_SHAKE_ENERGY = 2;

export type ShakeEntropyMessage = Record<string, unknown> & { type: string };

export interface ShakeEntropyEndpoint {
  connectionId: string;
  username: string;
  label?: string;
  send: (message: ShakeEntropyMessage) => boolean;
}

export interface ShakeEntropyRollRequest {
  username: string;
  requesterConnectionId: string;
  rollId: string;
  expression: string;
  system: string;
  player: string;
  notify?: (message: ShakeEntropyMessage) => boolean;
}

export interface ShakeEntropyPreparedTicket {
  required: true;
  ticket: string;
  challengeId: string;
  rollId: string;
  sourceRole: "browser-low";
  assurance: "low";
  preparedAt: number;
}

export interface ShakeEntropyCommitInput {
  challengeId: string;
  commitment: string;
  motionDigest: string;
  sampleCount: number;
  durationMs: number;
  peak: number;
  energy: number;
}

export interface ShakeEntropyRevealInput {
  challengeId: string;
  seedBase64: string;
  nonceBase64: string;
  motionDigest: string;
}

export interface ShakeEntropyClaimInput {
  username: string;
  expression: string;
  system: string;
}

export interface ShakeEntropyProof {
  protocol: "tsim-shake-entropy-v1";
  proofVersion: 2;
  rollId: string;
  requestRollId: string;
  challengeId: string;
  status: "ready" | "completed" | "failed";
  securityLevel: "low-assurance";
  degradedReason: "BROWSER_MOTION_LOW_ASSURANCE";
  sourceRole: "browser-low";
  assurance: "low";
  transcript: Record<string, unknown>;
  transcriptHash: string;
  requestBindingHash: string;
  serverCommitment: string;
  clientCommitment: string;
  serverReveal: {
    seedBase64: string;
    nonceBase64: string;
  };
  clientReveal: {
    seedBase64: string;
    nonceBase64: string;
    motionDigest: string;
  };
  motionDigest: string;
  sampleCount: number;
  durationMs: number;
  peak: number;
  energy: number;
  finalSeedHash: string;
  validReveals: Array<Record<string, unknown>>;
  rounds: Array<Record<string, unknown>>;
  byteConsumption: number;
  result: string | null;
  resultHash: string | null;
  createdAt: string;
  preparedAt: number;
  completedAt: string | null;
  serverReceipt?: {
    body: Record<string, unknown>;
    signature: string;
    publicKey: string;
    fingerprint: string;
  };
}

export interface ShakeEntropyClaim {
  seed: Buffer;
  rngService: DeterministicRngService;
  proof: ShakeEntropyProof;
}

export class ShakeEntropyError extends Error {
  readonly code: string;

  constructor(code: string, message?: string) {
    super(message || code);
    this.name = "ShakeEntropyError";
    this.code = code;
  }
}

type DeviceRecord = ShakeEntropyEndpoint & {
  usernameKey: string;
  registeredAt: number;
  ready: boolean;
  sensorAvailable: boolean;
  deviceId: string;
};

type PendingShake = {
  challengeId: string;
  username: string;
  usernameKey: string;
  requesterConnectionId: string;
  rollId: string;
  expression: string;
  system: string;
  player: string;
  notify?: (message: ShakeEntropyMessage) => boolean;
  createdAt: number;
  activatedAt: number;
  serverSeed: Buffer;
  serverNonce: Buffer;
  requestBindingHash: string;
  serverCommitment: string;
  committedDeviceConnectionId: string;
  clientCommitment: string;
  motionDigest: string;
  sampleCount: number;
  durationMs: number;
  peak: number;
  energy: number;
  timer: ReturnType<typeof setTimeout> | null;
  resolve: (value: ShakeEntropyPreparedTicket) => void;
  reject: (error: ShakeEntropyError) => void;
  settled: boolean;
};

type PreparedTicket = {
  usernameKey: string;
  expression: string;
  system: string;
  seed: Buffer;
  expiresAt: number;
  proof: ShakeEntropyClaim["proof"];
};

export interface ShakeEntropyServiceOptions {
  dataRoot?: string;
  preferenceFilePath?: string;
  requestTimeoutMs?: number;
  ticketTtlMs?: number;
  maxQueuedPerUser?: number;
}

function usernameKey(value: unknown): string {
  return String(value || "").trim().toLocaleLowerCase("en-US");
}

function cleanText(value: unknown, maxLength: number): string {
  return String(value || "").trim().slice(0, maxLength);
}

function sha256Hex(...parts: Array<string | Buffer>): string {
  const hash = crypto.createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest("hex");
}

function decodeBase64Exact(value: string, bytes: number, code: string): Buffer {
  const text = cleanText(value, 256);
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) throw new ShakeEntropyError(code);
  const normalized = text.replace(/-/g, "+").replace(/_/g, "/");
  const decoded = Buffer.from(normalized, "base64");
  if (decoded.length !== bytes) throw new ShakeEntropyError(code);
  return decoded;
}

function normalizeMetric(value: unknown, maximum: number): number {
  const numberValue = Number(value);
  if (!Number.isFinite(numberValue) || numberValue < 0) return 0;
  return Math.min(maximum, Math.round(numberValue * 1000) / 1000);
}

export function buildShakeRequestBindingHash(input: {
  challengeId: string;
  username: string;
  requestRollId: string;
  expression: string;
  system: string;
}): string {
  return sha256Hex(canonicalize({
    protocol: "tsim-shake-entropy-v1",
    version: SHAKE_PROTOCOL_VERSION,
    challengeId: cleanText(input.challengeId, 160),
    username: usernameKey(input.username),
    requestRollId: cleanText(input.requestRollId, 160),
    expression: cleanText(input.expression, 240),
    system: cleanText(input.system, 80),
  }));
}

export function buildShakeServerCommitment(
  requestBindingHash: string,
  nonceBase64: string,
  seedBase64: string,
): string {
  return sha256Hex(
    "tsim-shake-server-v1\n",
    cleanText(requestBindingHash, 64).toLowerCase(),
    "\n",
    cleanText(nonceBase64, 256),
    "\n",
    cleanText(seedBase64, 256),
  );
}

export function buildShakeClientCommitment(
  challengeId: string,
  motionDigest: string,
  nonceBase64: string,
  seedBase64: string,
): string {
  return sha256Hex(
    "tsim-shake-client-v1\n",
    cleanText(challengeId, 160),
    "\n",
    cleanText(motionDigest, 64).toLowerCase(),
    "\n",
    cleanText(nonceBase64, 256),
    "\n",
    cleanText(seedBase64, 256),
  );
}

export function deriveShakeFinalSeed(transcriptHash: string, serverSeed: Buffer, clientSeed: Buffer): Buffer {
  const derived = crypto.hkdfSync(
    "sha256",
    Buffer.concat([serverSeed, clientSeed]),
    Buffer.from(cleanText(transcriptHash, 64), "hex"),
    Buffer.from("tsim-shake-entropy-final-v1", "utf8"),
    32,
  );
  return Buffer.isBuffer(derived) ? derived : Buffer.from(derived);
}

function buildShakeTranscript(pending: PendingShake): Record<string, unknown> {
  return {
    version: "tsim-shake-entropy-v1",
    proofVersion: 2,
    rollId: pending.challengeId,
    requestRollId: pending.rollId,
    challengeId: pending.challengeId,
    createdAt: new Date(pending.createdAt).toISOString(),
    player: pending.player,
    loginUsername: pending.usernameKey,
    system: pending.system,
    rawDiceExpr: pending.expression,
    normalizedDiceExpr: pending.expression,
    displayExpression: pending.expression,
    sourceRole: "browser-low",
    assurance: "low",
    requestBindingHash: pending.requestBindingHash,
    serverCommitment: pending.serverCommitment,
    clientCommitment: pending.clientCommitment,
    motionDigest: pending.motionDigest,
    sampleCount: pending.sampleCount,
    durationMs: pending.durationMs,
    peak: pending.peak,
    energy: pending.energy,
  };
}

function finalSeedFor(pending: PendingShake, clientSeed: Buffer): {
  seed: Buffer;
  transcript: Record<string, unknown>;
  transcriptHash: string;
} {
  const transcript = buildShakeTranscript(pending);
  const transcriptHash = sha256Hex(canonicalize(transcript));
  return {
    seed: deriveShakeFinalSeed(transcriptHash, pending.serverSeed, clientSeed),
    transcript,
    transcriptHash,
  };
}

export class ShakeEntropyService {
  private readonly requestTimeoutMs: number;
  private readonly ticketTtlMs: number;
  private readonly maxQueuedPerUser: number;
  private readonly dataRoot: string;
  private readonly preferenceFilePath: string;
  private readonly preferences = new Map<string, boolean>();
  private readonly devices = new Map<string, DeviceRecord>();
  private readonly queues = new Map<string, PendingShake[]>();
  private readonly active = new Map<string, PendingShake>();
  private readonly tickets = new Map<string, PreparedTicket>();
  private preferenceWriteQueue: Promise<unknown> = Promise.resolve();
  private readonly metrics = {
    requested: 0,
    queued: 0,
    activated: 0,
    completed: 0,
    timedOut: 0,
    cancelled: 0,
    invalidCommits: 0,
    invalidReveals: 0,
    ticketsClaimed: 0,
    ticketsRejected: 0,
  };

  constructor(options: ShakeEntropyServiceOptions = {}) {
    this.requestTimeoutMs = Math.max(5_000, Math.min(300_000, Number(options.requestTimeoutMs) || DEFAULT_REQUEST_TIMEOUT_MS));
    this.ticketTtlMs = Math.max(5_000, Math.min(300_000, Number(options.ticketTtlMs) || DEFAULT_TICKET_TTL_MS));
    this.maxQueuedPerUser = Math.max(1, Math.min(32, Number(options.maxQueuedPerUser) || DEFAULT_MAX_QUEUED_PER_USER));
    this.dataRoot = path.resolve(options.dataRoot || "./data");
    this.preferenceFilePath = path.resolve(
      options.preferenceFilePath || path.join(this.dataRoot, "runtime", "shake-entropy-preferences.json"),
    );
    this.loadPreferences();
  }

  isEnabled(username: string): boolean {
    return this.preferences.get(usernameKey(username)) === true;
  }

  setPreference(username: string, enabled: boolean): Record<string, unknown> {
    const key = usernameKey(username);
    if (!key) throw new ShakeEntropyError("SHAKE_IDENTITY_REQUIRED");
    this.preferences.set(key, enabled === true);
    this.persistPreferences();
    if (!enabled) this.cancelUserRequests(key, "SHAKE_DISABLED");
    return this.getStatus(username);
  }

  registerDevice(
    endpoint: ShakeEntropyEndpoint,
    input: { ready?: boolean; sensorAvailable?: boolean; deviceId?: string } = {},
  ): Record<string, unknown> {
    const key = usernameKey(endpoint.username);
    if (!key || !endpoint.connectionId || typeof endpoint.send !== "function") {
      throw new ShakeEntropyError("SHAKE_DEVICE_INVALID");
    }
    const record: DeviceRecord = {
      ...endpoint,
      usernameKey: key,
      label: cleanText(endpoint.label, 100),
      registeredAt: Date.now(),
      ready: input.ready === true,
      sensorAvailable: input.sensorAvailable !== false,
      deviceId: cleanText(input.deviceId, 120) || endpoint.connectionId,
    };
    this.devices.set(endpoint.connectionId, record);
    const pending = this.active.get(key);
    if (pending && record.ready) this.sendChallenge(record, pending);
    return this.getStatus(endpoint.username);
  }

  updateDevice(
    connectionId: string,
    username: string,
    input: { ready?: boolean; sensorAvailable?: boolean } = {},
  ): Record<string, unknown> {
    const device = this.requireDevice(connectionId, username);
    if (typeof input.ready === "boolean") device.ready = input.ready;
    if (typeof input.sensorAvailable === "boolean") device.sensorAvailable = input.sensorAvailable;
    const pending = this.active.get(device.usernameKey);
    if (pending && device.ready) this.sendChallenge(device, pending);
    return this.getStatus(username);
  }

  disconnect(connectionId: string): void {
    this.devices.delete(connectionId);
    for (const [key, pending] of this.active) {
      if (pending.requesterConnectionId === connectionId) {
        this.failPending(key, pending, "SHAKE_REQUESTER_DISCONNECTED");
      } else if (pending.committedDeviceConnectionId === connectionId) {
        pending.committedDeviceConnectionId = "";
        pending.clientCommitment = "";
        this.broadcastChallenge(pending);
      }
    }
    for (const [key, queue] of this.queues) {
      const retained = queue.filter((pending) => {
        if (pending.requesterConnectionId !== connectionId) return true;
        this.rejectPending(pending, "SHAKE_REQUESTER_DISCONNECTED");
        return false;
      });
      if (retained.length) this.queues.set(key, retained);
      else this.queues.delete(key);
    }
  }

  getStatus(username: string): Record<string, unknown> {
    const key = usernameKey(username);
    const devices = Array.from(this.devices.values()).filter((device) => device.usernameKey === key);
    const active = this.active.get(key);
    return {
      type: "SHAKE_STATUS",
      protocolVersion: SHAKE_PROTOCOL_VERSION,
      enabled: this.preferences.get(key) === true,
      sourceRole: "browser-low",
      assurance: "low",
      registeredDevices: devices.length,
      readyDevices: devices.filter((device) => device.ready && device.sensorAvailable).length,
      activeChallengeId: active?.challengeId || "",
      activeRollId: active?.rollId || "",
      activeExpression: active?.expression || "",
      queuedRolls: (this.queues.get(key) || []).length,
      requestTimeoutMs: this.requestTimeoutMs,
    };
  }

  requestRoll(input: ShakeEntropyRollRequest): Promise<ShakeEntropyPreparedTicket> {
    const key = usernameKey(input.username);
    if (!key) return Promise.reject(new ShakeEntropyError("SHAKE_IDENTITY_REQUIRED"));
    if (!this.isEnabled(key)) return Promise.reject(new ShakeEntropyError("SHAKE_NOT_ENABLED"));
    const queue = this.queues.get(key) || [];
    if ((this.active.has(key) ? 1 : 0) + queue.length >= this.maxQueuedPerUser) {
      return Promise.reject(new ShakeEntropyError("SHAKE_QUEUE_FULL"));
    }

    this.metrics.requested += 1;
    return new Promise<ShakeEntropyPreparedTicket>((resolve, reject) => {
      const challengeId = `shake-${Date.now().toString(36)}-${crypto.randomBytes(18).toString("base64url")}`;
      const serverSeed = crypto.randomBytes(32);
      const serverNonce = crypto.randomBytes(24);
      const expression = cleanText(input.expression, 240);
      const system = cleanText(input.system, 80);
      const rollId = cleanText(input.rollId, 160) || `roll-${crypto.randomUUID()}`;
      const requestBindingHash = buildShakeRequestBindingHash({
        challengeId,
        username: key,
        requestRollId: rollId,
        expression,
        system,
      });
      const pending: PendingShake = {
        challengeId,
        username: cleanText(input.username, 160),
        usernameKey: key,
        requesterConnectionId: cleanText(input.requesterConnectionId, 160),
        rollId,
        expression,
        system,
        player: cleanText(input.player, 160),
        notify: input.notify,
        createdAt: Date.now(),
        activatedAt: 0,
        serverSeed,
        serverNonce,
        requestBindingHash,
        serverCommitment: buildShakeServerCommitment(
          requestBindingHash,
          serverNonce.toString("base64"),
          serverSeed.toString("base64"),
        ),
        committedDeviceConnectionId: "",
        clientCommitment: "",
        motionDigest: "",
        sampleCount: 0,
        durationMs: 0,
        peak: 0,
        energy: 0,
        timer: null,
        resolve,
        reject,
        settled: false,
      };
      queue.push(pending);
      this.queues.set(key, queue);
      this.metrics.queued += 1;
      this.pump(key);
    });
  }

  acceptCommit(connectionId: string, username: string, input: ShakeEntropyCommitInput): Record<string, unknown> {
    const device = this.requireDevice(connectionId, username);
    const pending = this.requireActive(device.usernameKey, input.challengeId);
    if (!device.ready || !device.sensorAvailable) throw new ShakeEntropyError("SHAKE_DEVICE_NOT_READY");
    if (pending.committedDeviceConnectionId && pending.committedDeviceConnectionId !== connectionId) {
      throw new ShakeEntropyError("SHAKE_ALREADY_COMMITTED");
    }

    const commitment = cleanText(input.commitment, 64).toLowerCase();
    const motionDigest = cleanText(input.motionDigest, 64).toLowerCase();
    const sampleCount = Math.max(0, Math.min(4096, Math.floor(Number(input.sampleCount) || 0)));
    const durationMs = Math.max(0, Math.min(30_000, Math.floor(Number(input.durationMs) || 0)));
    const peak = normalizeMetric(input.peak, 1_000);
    const energy = normalizeMetric(input.energy, 100_000);
    if (!/^[a-f0-9]{64}$/.test(commitment) || !/^[a-f0-9]{64}$/.test(motionDigest)) {
      this.metrics.invalidCommits += 1;
      throw new ShakeEntropyError("SHAKE_COMMIT_INVALID");
    }
    if (
      sampleCount < MIN_SAMPLE_COUNT
      || durationMs < MIN_SAMPLE_DURATION_MS
      || (peak < MIN_SHAKE_PEAK && energy < MIN_SHAKE_ENERGY)
    ) {
      this.metrics.invalidCommits += 1;
      throw new ShakeEntropyError("SHAKE_MOTION_INSUFFICIENT");
    }

    pending.committedDeviceConnectionId = connectionId;
    pending.clientCommitment = commitment;
    pending.motionDigest = motionDigest;
    pending.sampleCount = sampleCount;
    pending.durationMs = durationMs;
    pending.peak = peak;
    pending.energy = energy;
    device.send({
      type: "SHAKE_ENTROPY_REVEAL_REQUEST",
      protocolVersion: SHAKE_PROTOCOL_VERSION,
      challengeId: pending.challengeId,
      rollId: pending.rollId,
    });
    return {
      type: "SHAKE_ENTROPY_COMMIT_ACCEPTED",
      challengeId: pending.challengeId,
      rollId: pending.rollId,
    };
  }

  acceptReveal(connectionId: string, username: string, input: ShakeEntropyRevealInput): Record<string, unknown> {
    const device = this.requireDevice(connectionId, username);
    const pending = this.requireActive(device.usernameKey, input.challengeId);
    if (pending.committedDeviceConnectionId !== connectionId || !pending.clientCommitment) {
      this.metrics.invalidReveals += 1;
      throw new ShakeEntropyError("SHAKE_REVEAL_NOT_EXPECTED");
    }
    const motionDigest = cleanText(input.motionDigest, 64).toLowerCase();
    if (motionDigest !== pending.motionDigest) {
      this.metrics.invalidReveals += 1;
      this.failPending(device.usernameKey, pending, "SHAKE_MOTION_DIGEST_MISMATCH");
      throw new ShakeEntropyError("SHAKE_MOTION_DIGEST_MISMATCH");
    }
    const clientSeed = decodeBase64Exact(input.seedBase64, 32, "SHAKE_SEED_INVALID");
    const clientNonce = decodeBase64Exact(input.nonceBase64, 24, "SHAKE_NONCE_INVALID");
    const seedBase64 = clientSeed.toString("base64");
    const nonceBase64 = clientNonce.toString("base64");
    const expectedCommitment = buildShakeClientCommitment(
      pending.challengeId,
      pending.motionDigest,
      nonceBase64,
      seedBase64,
    );
    if (!crypto.timingSafeEqual(Buffer.from(expectedCommitment, "hex"), Buffer.from(pending.clientCommitment, "hex"))) {
      this.metrics.invalidReveals += 1;
      this.failPending(device.usernameKey, pending, "SHAKE_COMMITMENT_MISMATCH");
      throw new ShakeEntropyError("SHAKE_COMMITMENT_MISMATCH");
    }

    const final = finalSeedFor(pending, clientSeed);
    const ticket = crypto.randomBytes(32).toString("base64url");
    const preparedAt = Date.now();
    const createdAt = new Date(pending.createdAt).toISOString();
    const proof: ShakeEntropyProof = {
      protocol: "tsim-shake-entropy-v1",
      proofVersion: 2,
      rollId: pending.challengeId,
      requestRollId: pending.rollId,
      challengeId: pending.challengeId,
      status: "ready",
      securityLevel: "low-assurance",
      degradedReason: "BROWSER_MOTION_LOW_ASSURANCE",
      sourceRole: "browser-low",
      assurance: "low",
      transcript: final.transcript,
      transcriptHash: final.transcriptHash,
      requestBindingHash: pending.requestBindingHash,
      serverCommitment: pending.serverCommitment,
      clientCommitment: pending.clientCommitment,
      serverReveal: {
        seedBase64: pending.serverSeed.toString("base64"),
        nonceBase64: pending.serverNonce.toString("base64"),
      },
      clientReveal: {
        seedBase64,
        nonceBase64,
        motionDigest: pending.motionDigest,
      },
      motionDigest: pending.motionDigest,
      sampleCount: pending.sampleCount,
      durationMs: pending.durationMs,
      peak: pending.peak,
      energy: pending.energy,
      finalSeedHash: sha256Hex(final.seed),
      validReveals: [
        {
          sourceId: "server",
          role: "server",
          assurance: "high",
          entropySources: "os-crypto",
          fallbackTier: "crypto-only",
        },
        {
          sourceId: "shake-browser",
          role: "browser-low",
          assurance: "low",
          entropySources: "motion-digest+webcrypto",
          fallbackTier: "browser-motion",
          motionDigest: pending.motionDigest,
        },
      ],
      rounds: [{
        roundIndex: 0,
        protocol: "tsim-shake-entropy-v1",
        commits: [
          { sourceId: "server", commitment: pending.serverCommitment, status: "accepted" },
          { sourceId: "shake-browser", commitment: pending.clientCommitment, status: "accepted" },
        ],
        reveals: [
          { sourceId: "server", status: "accepted" },
          { sourceId: "shake-browser", status: "accepted" },
        ],
        validReveals: [],
      }],
      byteConsumption: 0,
      result: null,
      resultHash: null,
      createdAt,
      preparedAt,
      completedAt: null,
    };
    this.tickets.set(ticket, {
      usernameKey: pending.usernameKey,
      expression: pending.expression,
      system: pending.system,
      seed: final.seed,
      expiresAt: preparedAt + this.ticketTtlMs,
      proof,
    });
    this.pruneTickets();
    this.completePending(device.usernameKey, pending, {
      required: true,
      ticket,
      challengeId: pending.challengeId,
      rollId: pending.rollId,
      sourceRole: "browser-low",
      assurance: "low",
      preparedAt,
    });
    return {
      type: "SHAKE_ENTROPY_ACCEPTED",
      challengeId: pending.challengeId,
      rollId: pending.rollId,
      preparedAt,
    };
  }

  claimTicket(ticketValue: unknown, input: ShakeEntropyClaimInput): ShakeEntropyClaim {
    const ticket = cleanText(ticketValue, 128);
    this.pruneTickets();
    const prepared = this.tickets.get(ticket);
    if (!prepared) {
      this.metrics.ticketsRejected += 1;
      throw new ShakeEntropyError("SHAKE_TICKET_INVALID");
    }
    this.tickets.delete(ticket);
    if (
      prepared.usernameKey !== usernameKey(input.username)
      || prepared.expression !== cleanText(input.expression, 240)
      || prepared.system !== cleanText(input.system, 80)
      || prepared.expiresAt <= Date.now()
    ) {
      this.metrics.ticketsRejected += 1;
      throw new ShakeEntropyError("SHAKE_TICKET_MISMATCH");
    }
    this.metrics.ticketsClaimed += 1;
    return {
      seed: Buffer.from(prepared.seed),
      rngService: new DeterministicRngService(prepared.seed, "tsim-shake-rng-v1"),
      proof: prepared.proof,
    };
  }

  getDebugState(): Record<string, unknown> {
    this.pruneTickets();
    return {
      protocolVersion: SHAKE_PROTOCOL_VERSION,
      enabledUsers: Array.from(this.preferences.values()).filter(Boolean).length,
      devices: this.devices.size,
      readyDevices: Array.from(this.devices.values()).filter((device) => device.ready && device.sensorAvailable).length,
      activeRequests: this.active.size,
      queuedRequests: Array.from(this.queues.values()).reduce((sum, queue) => sum + queue.length, 0),
      preparedTickets: this.tickets.size,
      requestTimeoutMs: this.requestTimeoutMs,
      ticketTtlMs: this.ticketTtlMs,
      metrics: { ...this.metrics },
    };
  }

  async flushPersistence(): Promise<void> {
    await this.preferenceWriteQueue;
  }

  private requireDevice(connectionId: string, username: string): DeviceRecord {
    const device = this.devices.get(connectionId);
    if (!device || device.usernameKey !== usernameKey(username)) {
      throw new ShakeEntropyError("SHAKE_DEVICE_NOT_REGISTERED");
    }
    return device;
  }

  private requireActive(key: string, challengeIdValue: unknown): PendingShake {
    const pending = this.active.get(key);
    const challengeId = cleanText(challengeIdValue, 160);
    if (!pending || pending.challengeId !== challengeId) {
      throw new ShakeEntropyError("SHAKE_CHALLENGE_NOT_FOUND");
    }
    return pending;
  }

  private pump(key: string): void {
    if (this.active.has(key) || !this.isEnabled(key)) return;
    const queue = this.queues.get(key) || [];
    const pending = queue.shift();
    if (!pending) {
      this.queues.delete(key);
      return;
    }
    if (queue.length) this.queues.set(key, queue);
    else this.queues.delete(key);
    pending.activatedAt = Date.now();
    this.active.set(key, pending);
    this.metrics.activated += 1;
    pending.timer = setTimeout(() => {
      this.metrics.timedOut += 1;
      this.failPending(key, pending, "SHAKE_TIMEOUT");
    }, this.requestTimeoutMs);
    pending.timer.unref?.();
    this.notifyRequester(pending, {
      type: "ROLL_WAITING_FOR_SHAKE",
      protocolVersion: SHAKE_PROTOCOL_VERSION,
      challengeId: pending.challengeId,
      rollId: pending.rollId,
      expression: pending.expression,
      player: pending.player,
      serverCommitment: pending.serverCommitment,
      timeoutMs: this.requestTimeoutMs,
      readyDevices: this.readyDevicesFor(key).length,
      sourceRole: "browser-low",
      assurance: "low",
    });
    this.broadcastChallenge(pending);
  }

  private broadcastChallenge(pending: PendingShake): void {
    for (const device of this.readyDevicesFor(pending.usernameKey)) {
      this.sendChallenge(device, pending);
    }
  }

  private sendChallenge(device: DeviceRecord, pending: PendingShake): void {
    device.send({
      type: "SHAKE_ENTROPY_REQUEST",
      protocolVersion: SHAKE_PROTOCOL_VERSION,
      challengeId: pending.challengeId,
      rollId: pending.rollId,
      expression: pending.expression,
      system: pending.system,
      player: pending.player,
      serverCommitment: pending.serverCommitment,
      requestedAt: pending.activatedAt,
      timeoutAt: pending.activatedAt + this.requestTimeoutMs,
      sourceRole: "browser-low",
      assurance: "low",
    });
  }

  private readyDevicesFor(key: string): DeviceRecord[] {
    return Array.from(this.devices.values()).filter((device) => (
      device.usernameKey === key
      && device.ready
      && device.sensorAvailable
    ));
  }

  private completePending(key: string, pending: PendingShake, result: ShakeEntropyPreparedTicket): void {
    if (pending.settled) return;
    pending.settled = true;
    if (pending.timer) clearTimeout(pending.timer);
    pending.timer = null;
    if (this.active.get(key) === pending) this.active.delete(key);
    this.metrics.completed += 1;
    const accepted: ShakeEntropyMessage = {
      type: "SHAKE_ENTROPY_ACCEPTED",
      challengeId: pending.challengeId,
      rollId: pending.rollId,
      preparedAt: result.preparedAt,
    };
    this.notifyRequester(pending, accepted);
    for (const device of this.devices.values()) {
      if (device.usernameKey === key) device.send(accepted);
    }
    pending.resolve(result);
    this.pump(key);
  }

  private failPending(key: string, pending: PendingShake, code: string): void {
    if (pending.settled) return;
    if (this.active.get(key) === pending) this.active.delete(key);
    this.rejectPending(pending, code);
    this.pump(key);
  }

  private rejectPending(pending: PendingShake, code: string): void {
    if (pending.settled) return;
    pending.settled = true;
    if (pending.timer) clearTimeout(pending.timer);
    pending.timer = null;
    this.metrics.cancelled += code === "SHAKE_TIMEOUT" ? 0 : 1;
    const message: ShakeEntropyMessage = {
      type: "SHAKE_ENTROPY_FAILED",
      challengeId: pending.challengeId,
      rollId: pending.rollId,
      error: code,
    };
    this.notifyRequester(pending, message);
    for (const device of this.devices.values()) {
      if (device.usernameKey === pending.usernameKey) device.send(message);
    }
    pending.reject(new ShakeEntropyError(code));
  }

  private cancelUserRequests(key: string, code: string): void {
    const active = this.active.get(key);
    if (active) this.failPending(key, active, code);
    const queue = this.queues.get(key) || [];
    this.queues.delete(key);
    for (const pending of queue) this.rejectPending(pending, code);
  }

  private notifyRequester(pending: PendingShake, message: ShakeEntropyMessage): void {
    try {
      pending.notify?.(message);
    } catch {
      // The roll promise still resolves or rejects if the initiating tab has gone away.
    }
  }

  private pruneTickets(): void {
    const now = Date.now();
    for (const [ticket, prepared] of this.tickets) {
      if (prepared.expiresAt <= now) this.tickets.delete(ticket);
    }
  }

  private loadPreferences(): void {
    try {
      if (!fs.existsSync(this.preferenceFilePath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.preferenceFilePath, "utf8"));
      const users = parsed?.users && typeof parsed.users === "object" ? parsed.users : {};
      for (const [username, enabled] of Object.entries(users)) {
        const key = usernameKey(username);
        if (key) this.preferences.set(key, enabled === true);
      }
    } catch (error) {
      console.warn("[shake-entropy] Failed to read preferences:", error instanceof Error ? error.message : error);
    }
  }

  private persistPreferences(): void {
    const users: Record<string, boolean> = {};
    for (const [username, enabled] of this.preferences) users[username] = enabled;
    const buffer = Buffer.from(JSON.stringify({
      version: 1,
      updatedAt: new Date().toISOString(),
      users,
    }, null, 2), "utf8");
    this.preferenceWriteQueue = this.preferenceWriteQueue
      .catch(() => undefined)
      .then(async () => {
        await fs.promises.mkdir(path.dirname(this.preferenceFilePath), { recursive: true });
        return writeFileAtomically({
          targetPath: this.preferenceFilePath,
          transactionRoot: this.dataRoot,
          buffer,
          expectedSize: buffer.length,
          priority: "critical",
          integrity: "sha256",
          recordDiagnostics: false,
        });
      })
      .catch((error) => {
        console.warn("[shake-entropy] Failed to save preferences:", error instanceof Error ? error.message : error);
      });
  }
}
