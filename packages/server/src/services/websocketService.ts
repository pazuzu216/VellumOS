// @ts-nocheck
import { WebSocketServer, WebSocket, RawData } from "ws";
import { IncomingMessage } from "http";
import { Server as HttpServer } from "http";
import http from "http";
import fs from "fs";
import os from "os";
import path from "path";
import { createHash, randomUUID } from "crypto";
import { brotliDecompress } from "zlib";
import { promisify } from "util";
import { QueueDeliveryMeta, SessionStore } from "../../../shared/src/sessions/session.service";
import cookie from "cookie";
import signature from "cookie-signature";
import { classifyLegacyCommand, getBrowserRequestPolicy, getInternalHttpHeaders } from "./browserRequestPolicy";
import { openUploadSpace, saveUploadedFile, UploadSaveError } from "./uploadSaveService";
import { activeUploadTempFiles, UploadSpace, UploadSpaceError } from "./uploadSpace";
import { isPathInside, requirePortableRelativePath } from "./hostileContentPolicy";
import {
  getPublicFileOperationQueueState,
  getWebSocketFileOperationQueueState,
  PublicFileOperationQueueError,
  runWebSocketFileOperation,
} from "./publicFileOperationQueue";
import {
  AtomicFileWriteError,
  ensureAtomicFileRecovery,
  getAtomicFileStorageState,
  writeFileAtomically,
} from "./atomicFileWrite";
import { TransferLimitStore } from "./transferLimitStore";
import { authorizeRealtimeRelay, isReliableSharedStateRelay, parseCocAppRelay } from "./realtimeAuthorization";
import { getAppMessageRegistrySnapshot } from "./appMessageRegistry";
import {
  aggregateServerAppProtocolRanges,
  ClientProtocolCompatibility,
  clientSupportsAppMessage,
  clientSupportsCapability,
  negotiateClientCompatibility,
  WS_PROTOCOL_CURRENT_VERSION,
  WS_PROTOCOL_MAXIMUM_VERSION,
  WS_PROTOCOL_MINIMUM_VERSION,
} from "./protocolNegotiation";
import { ReliableRelayEntry, ReliableRelayJournal } from "./reliableRelayJournal";
import {
  ControlledShutdownCheckpoint,
  createShutdownReconnectToken,
  loadControlledShutdownCheckpoint,
  saveControlledShutdownCheckpoint,
  verifyShutdownReconnectToken,
} from "./controlledShutdownState";
import { ResourceClass, ResourceIsolationManager, ResourceScope } from "./resourceIsolation";
import { StateConsistencyService } from "./stateConsistencyService";
import {
  DeterministicNetworkFaultProfile,
  DeterministicNetworkLab,
  DeterministicServerLoadProfile,
} from "./deterministicNetworkLab";
import {
  getProductionDiagnosticTimeline,
  recordProductionDiagnostic,
  restoreProductionDiagnosticCheckpoint,
  restoreProductionDiagnosticTimeline,
  subscribeProductionDiagnostics,
} from "./productionDiagnosticTimeline";
import {
  ReproducibleEventLog,
  ReproducibleIdentity,
} from "./reproducibleEventLog";
import { MonotonicTimeStamp, serverMonotonicTime } from "./monotonicTimebase";
import {
  getJournalCompactionCheckpointPath,
  JournalCompactionService,
  loadJournalCompactionCheckpoint,
} from "./journalCompactionService";
import { AssetCleanupService } from "./assetCleanupService";
import { ClientMatrixIdentity, ClientMatrixMetrics } from "./clientMatrixMetrics";
import { VfsIntegrityService } from "./vfsIntegrityService";
import {
  ShakeEntropyError,
  ShakeEntropyService,
} from "./shakeEntropyService";
import {
  getDirectoryListErrorCode,
  getFsErrorCode,
  isExpectedDirectoryListError,
  listDirectoryForClient,
  makeFsCodeError,
  runDirectoryListOperation,
  withFsTimeout,
} from "./safeDirectoryList";
const permSvc = require("../services/permissionService");
import { openGeneralShake } from "./generalShakePreparation";
const brotliDecompressAsync = promisify(brotliDecompress);
const {
  getUserGroups,
  getPrimaryGroup,
  getActiveGameContext,
  activeSheetMembers,
  isKeeperUsername,
  canKeeperReadUserDiagnostics,
  getRecentUserOperationAgeMs,
  getGeneralRollSyntaxError,
  usesGeneralArithmetic,
  RECENT_USER_OPERATION_WINDOW_MS,
} = require("../routes/terningRouter");

const INTERNAL_HTTP_TIMEOUT_MS = 90000;
const INTERNAL_SESSION_STATE_CACHE_MS = 1000;
const STALE_CONNECTION_TIMEOUT_MS = 180000;
const FILE_LIST_STAT_CONCURRENCY = 16;
const FILE_LIST_NEGATIVE_CACHE_TTL_MS = 30000;
const FILE_LIST_NEGATIVE_CACHE_MAX = 200;
const DIRECT_FILE_MISSING_CACHE_TTL_MS = 5 * 60 * 1000;
const FILE_OPERATION_TEST_DELAY_MS = readIntegerEnv("TSIM_TEST_FILE_OPERATION_DELAY_MS", 0, 0, 30000);
const WS_MAX_PAYLOAD_BYTES = readIntegerEnv("TSIM_WS_MAX_PAYLOAD_BYTES", 8 * 1024 * 1024, 64 * 1024, 64 * 1024 * 1024);
const WS_MAX_CONTROL_JSON_BYTES = readIntegerEnv("TSIM_WS_MAX_CONTROL_JSON_BYTES", 512 * 1024, 16 * 1024, 8 * 1024 * 1024);
const WS_MAX_RELAY_PAYLOAD_BYTES = readIntegerEnv("TSIM_WS_MAX_RELAY_PAYLOAD_BYTES", 128 * 1024, 1024, 2 * 1024 * 1024);
const WS_RELIABLE_RELAY_TTL_MS = readIntegerEnv("TSIM_WS_RELIABLE_RELAY_TTL_MS", 15 * 60 * 1000, 30 * 1000, 24 * 60 * 60 * 1000);
const WS_RELIABLE_RELAY_MAX_ENTRIES = readIntegerEnv("TSIM_WS_RELIABLE_RELAY_MAX_ENTRIES", 20000, 100, 100000);
const WS_RELIABLE_RELAY_MAX_BYTES = readIntegerEnv("TSIM_WS_RELIABLE_RELAY_MAX_BYTES", 32 * 1024 * 1024, 1024 * 1024, 256 * 1024 * 1024);
const WS_RELIABLE_RELAY_REPLAY_BATCH = readIntegerEnv("TSIM_WS_RELIABLE_RELAY_REPLAY_BATCH", 1000, 10, 5000);
const WS_RELIABLE_RELAY_RETRY_BASE_MS = readIntegerEnv("TSIM_WS_RELIABLE_RELAY_RETRY_BASE_MS", 750, 100, 30000);
const WS_RELIABLE_RELAY_RETRY_MAX_MS = readIntegerEnv("TSIM_WS_RELIABLE_RELAY_RETRY_MAX_MS", 10000, 500, 120000);
const WS_RELIABLE_RELAY_RETRY_BATCH = readIntegerEnv("TSIM_WS_RELIABLE_RELAY_RETRY_BATCH", 100, 1, 1000);
const WS_RELIABLE_RELAY_RESUME_ENVELOPE_BYTES = readIntegerEnv(
  "TSIM_WS_RELIABLE_RELAY_RESUME_ENVELOPE_BYTES",
  2 * 1024 * 1024,
  256 * 1024,
  6 * 1024 * 1024,
);
const WS_STATE_REPAIR_BATCH = readIntegerEnv("TSIM_WS_STATE_REPAIR_BATCH", 256, 10, 1000);
const WS_STATE_REPAIR_ENVELOPE_BYTES = readIntegerEnv(
  "TSIM_WS_STATE_REPAIR_ENVELOPE_BYTES",
  512 * 1024,
  64 * 1024,
  2 * 1024 * 1024,
);
const WS_MAX_BUFFERED_BYTES = readIntegerEnv("TSIM_WS_MAX_BUFFERED_BYTES", 8 * 1024 * 1024, 64 * 1024, 64 * 1024 * 1024);
const WS_BACKPRESSURE_EVENT_SAMPLE_MS = readIntegerEnv("TSIM_WS_BACKPRESSURE_EVENT_SAMPLE_MS", 5000, 250, 60000);
const WS_BACKPRESSURE_RECENT_LIMIT = 80;
const WS_MAX_DIAGNOSTIC_ECHO_BYTES = 64 * 1024;
const WS_MAX_DIAGNOSTIC_ECHO_RESPONSE_MULTIPLIER = 5;
const WS_REPRODUCIBLE_HIGH_VOLUME_JSON = /(?:CHUNK|FRAME|DIAGNOSTIC_(?:ECHO|ASYMMETRIC|DIRECTIONAL)|FILE_DATA|MIRROR_FILE_DATA)/;
const WS_REPRODUCIBLE_AGGREGATED_TRANSPORT_JSON = /^(?:PING|PONG|RELAY|RELIABLE_RELAY(?:_ACCEPTED|_ACK|_RESUME|_RESUMED)?|STATE_HASH_(?:REPORT|RESULT)|QUEUE_MESSAGE_ACK|ROLL_RESULT_ACK(?:ED)?|SERVER_SHUTDOWN_ACK|DIAGNOSTIC_TIMELINE_ACK)$/;
const WS_MAX_CONNECTIONS_TOTAL = readIntegerEnv("TSIM_WS_MAX_CONNECTIONS_TOTAL", 300, 1, 5000);
const WS_MAX_CONNECTIONS_PER_IP = readIntegerEnv("TSIM_WS_MAX_CONNECTIONS_PER_IP", 64, 1, 1000);
const WS_MAX_CONNECTIONS_PER_USER = readIntegerEnv("TSIM_WS_MAX_CONNECTIONS_PER_USER", 24, 1, 500);
const WS_SERVER_CAPABILITIES = ["roll-result-v1", "roll-result-recovery-v1", "roll-result-journal-v2", "roll-result-ack-v1", "queue-message-ack-v1", "diagnostic-echo-v1", "diagnostic-asymmetric-load-v1", "diagnostic-directional-probe-v1", "diagnostic-multiuser-load-v1", "diagnostic-roll-witness-v1", "diagnostic-report-br-v1", "diagnostic-watchdog-v1", "diagnostic-report-persistence-v1", "diagnostic-client-matrix-v1", "production-diagnostic-timeline-v1", "reproducible-event-log-v1", "relay-authorization-v1", "reliable-relay-v1", "state-consistency-repair-v1", "resource-isolation-v1", "app-message-registry-v1", "client-backpressure-v1", "mixed-client-negotiation-v1", "controlled-shutdown-v1", "monotonic-time-v1", "shake-entropy-v1"];
const WS_SERVER_APP_PROTOCOLS = aggregateServerAppProtocolRanges(
  getAppMessageRegistrySnapshot().definitions,
);
const WS_DIAGNOSTIC_SCHEMA_VERSION = 9;
const WS_ROLL_UNACKNOWLEDGED_MS = readIntegerEnv("TSIM_ROLL_UNACKNOWLEDGED_MS", 15000, 1000, 120000);
const WS_MAX_CLIENT_TIMELINE_EVENTS = 40;
const WS_DIAGNOSTIC_SCENARIO_MIN_MS = 5000;
const WS_DIAGNOSTIC_SCENARIO_MAX_MS = 300000;
const WS_DIAGNOSTIC_IDENTITY_METRIC_LIMIT = 500;
const WS_UPGRADE_BURST = readIntegerEnv("TSIM_WS_UPGRADE_BURST", 30, 1, 1000);
const WS_UPGRADE_PER_SECOND = readIntegerEnv("TSIM_WS_UPGRADE_PER_SECOND", 5, 1, 1000);
const WS_RELAY_BURST = readIntegerEnv("TSIM_WS_RELAY_BURST", 180, 1, 10000);
const WS_RELAY_PER_SECOND = readIntegerEnv("TSIM_WS_RELAY_PER_SECOND", 60, 1, 10000);
const WS_MESSAGE_BURST = readIntegerEnv("TSIM_WS_MESSAGE_BURST", 240, 1, 10000);
const WS_MESSAGE_PER_SECOND = readIntegerEnv("TSIM_WS_MESSAGE_PER_SECOND", 120, 1, 10000);
const WS_IP_FAIR_SHARE_ENABLED = readBooleanEnv("TSIM_WS_IP_FAIR_SHARE_ENABLED", true);
const WS_IP_PENALTY_DECAY_PER_MINUTE = readIntegerEnv("TSIM_WS_IP_PENALTY_DECAY_PER_MINUTE", 60, 0, 10000);
const WS_IP_QUICK_CLOSE_WINDOW_MS = readIntegerEnv("TSIM_WS_IP_QUICK_CLOSE_WINDOW_MS", 10000, 1000, 10 * 60 * 1000);
const WS_IP_HEALTH_TTL_MS = readIntegerEnv("TSIM_WS_IP_HEALTH_TTL_MS", 15 * 60 * 1000, 60 * 1000, 24 * 60 * 60 * 1000);
const WS_IP_MIN_CONNECTIONS_PER_IP = readIntegerEnv("TSIM_WS_IP_MIN_CONNECTIONS_PER_IP", 16, 1, 1000);
const WS_IP_MIN_UPGRADE_BURST = readIntegerEnv("TSIM_WS_IP_MIN_UPGRADE_BURST", 12, 1, 1000);
const WS_IP_MIN_UPGRADE_PER_SECOND = readNumberEnv("TSIM_WS_IP_MIN_UPGRADE_PER_SECOND", 2, 0.05, 1000);
const WS_IP_MIN_MESSAGE_BURST = readIntegerEnv("TSIM_WS_IP_MIN_MESSAGE_BURST", 180, 1, 10000);
const WS_IP_MIN_MESSAGE_PER_SECOND = readNumberEnv("TSIM_WS_IP_MIN_MESSAGE_PER_SECOND", 80, 0.05, 10000);
const WS_IP_MIN_RELAY_BURST = readIntegerEnv("TSIM_WS_IP_MIN_RELAY_BURST", 45, 1, 10000);
const WS_IP_MIN_RELAY_PER_SECOND = readNumberEnv("TSIM_WS_IP_MIN_RELAY_PER_SECOND", 15, 0.05, 10000);
const WS_MAX_EMPTY_BROWSERTAG_CONNECTIONS_PER_USER = readIntegerEnv("TSIM_WS_MAX_EMPTY_BROWSERTAG_CONNECTIONS_PER_USER", 2, 1, 24);
const WS_SUBSCRIBE_TIMEOUT_MS = readIntegerEnv("TSIM_WS_SUBSCRIBE_TIMEOUT_MS", 60000, 1000, 120000);
const WS_PROVISIONAL_SUBSCRIBE_TIMEOUT_MS = readIntegerEnv("TSIM_WS_PROVISIONAL_SUBSCRIBE_TIMEOUT_MS", 300000, 30000, 900000);
const WS_RELAY_DEBUG_DETAIL = readBooleanEnv("TSIM_WS_RELAY_DEBUG_DETAIL", false);
const WS_VERBOSE_TRANSPORT_LOGS = readBooleanEnv("TSIM_WS_VERBOSE_TRANSPORT_LOGS", false);
const WS_DEBUG_STATE_FLUSH_MS = readIntegerEnv("TSIM_WS_DEBUG_STATE_FLUSH_MS", 5000, 250, 60000);
const WS_DEBUG_STATE_FLUSH_JITTER_MS = readIntegerEnv("TSIM_WS_DEBUG_STATE_FLUSH_JITTER_MS", 1000, 0, 10000);
const WS_DEBUG_STATE_BUSY_FLUSH_MS = readIntegerEnv("TSIM_WS_DEBUG_STATE_BUSY_FLUSH_MS", 30000, 1000, 300000);
const WS_DEBUG_STATE_MAX_BACKOFF_MS = readIntegerEnv("TSIM_WS_DEBUG_STATE_MAX_BACKOFF_MS", 120000, 5000, 600000);
const WS_DEBUG_STATE_PERSISTED_TIMELINE_LIMIT = readIntegerEnv(
  "TSIM_WS_DEBUG_STATE_PERSISTED_TIMELINE_LIMIT",
  300,
  50,
  1200,
);
const WS_DEBUG_STATE_PERSISTED_RECENT_LIMIT = readIntegerEnv(
  "TSIM_WS_DEBUG_STATE_PERSISTED_RECENT_LIMIT",
  60,
  20,
  120,
);
const WS_QUEUE_RETRY_TICK_MS = readIntegerEnv("TSIM_WS_QUEUE_RETRY_TICK_MS", 500, 100, 10000);
const WS_QUEUE_RETRY_BASE_MS = readIntegerEnv("TSIM_WS_QUEUE_RETRY_BASE_MS", 750, 100, 30000);
const WS_QUEUE_RETRY_MAX_MS = readIntegerEnv("TSIM_WS_QUEUE_RETRY_MAX_MS", 10000, 500, 120000);
const WS_QUEUE_RETRY_BATCH = readIntegerEnv("TSIM_WS_QUEUE_RETRY_BATCH", 100, 1, 1000);
const WS_SHUTDOWN_DRAIN_TIMEOUT_MS = readIntegerEnv("TSIM_SHUTDOWN_DRAIN_TIMEOUT_MS", 90000, 1000, 10 * 60 * 1000);
const WS_SHUTDOWN_NOTICE_GRACE_MS = readIntegerEnv("TSIM_SHUTDOWN_NOTICE_GRACE_MS", 500, 0, 10000);
const WS_SHUTDOWN_RECONNECT_AFTER_MS = readIntegerEnv("TSIM_SHUTDOWN_RECONNECT_AFTER_MS", 3000, 250, 60000);
const WS_SHUTDOWN_RECONNECT_TOKEN_TTL_MS = readIntegerEnv(
  "TSIM_SHUTDOWN_RECONNECT_TOKEN_TTL_MS",
  10 * 60 * 1000,
  60 * 1000,
  60 * 60 * 1000,
);
const WS_SHUTDOWN_FINALIZER_TIMEOUT_MS = readIntegerEnv(
  "TSIM_SHUTDOWN_FINALIZER_TIMEOUT_MS",
  15000,
  1000,
  120000,
);
const WS_DRAIN_ALLOWED_MESSAGES = new Set([
  "SUBSCRIBE",
  "PING",
  "SERVER_SHUTDOWN_ACK",
  "RELIABLE_RELAY_ACK",
  "RELIABLE_RELAY_RESUME",
  "QUEUE_MESSAGE_ACK",
  "ROLL_RESULT_ACK",
  "ROLL_RESULT_RECOVER",
  "ROLL_RESULT_STATUS",
  "DIAGNOSTIC_TIMELINE_EVENTS",
]);

// --- Types ---

interface WsClient {
  ws: WebSocket;
  connectionId: string;
  userId: string;       // Authoritative login username
  username: string;     // Login username from session
  aliases: Set<string>; // Every identity key this socket is registered under
  browsertag: string;   // Unique per-tab identifier
  provisionalBrowserTag?: string; // Authenticated upgrade hint, finalized by SUBSCRIBE
  isGM: boolean;
  port: "player" | "gm";
  lastPing: number;
  heartbeatSentAt?: number;
  remoteIp: string;
  connectedAt: number;
  relayTokens: number;
  relayLastRefill: number;
  messageTokens: number;
  messageLastRefill: number;
  sessionCookie: string;     // Raw signed tsim.sid for internal HTTP routing
  sessionId?: string;        // Unsigned express-session id for direct validation
  disconnecting?: boolean;
  disconnected?: boolean;
  subscribed?: boolean;
  pendingUpload?: {          // Pending FILE_UPLOAD metadata (binary follows)
    requestId: number;
    filename: string;
    path: string;
    compressed: boolean;
    navn: string;
  };
  pendingUploadChunk?: {
    requestId: number;
    uploadId: string;
    offset: number;
    chunkSize: number;
  };
  diagnosticSynthetic?: boolean;
  diagnosticScenarioRunId?: string;
  diagnosticRole?: "gm" | "player";
  queueDeliveryAttempts: Map<string, {
    targetId: string;
    lastSentAt: number;
    attempts: number;
  }>;
  activeGameName?: string;
  activeGameIsGM?: boolean;
  chatPublicBundle?: string;
  outboundBackpressure?: ClientBackpressureState;
  protocolCompatibility?: ClientProtocolCompatibility;
  shutdownAckAt?: number;
  shutdownReconnectToken?: string;
  reconnectVerification?: Record<string, unknown>;
}

interface ClientBackpressureState {
  softDrops: number;
  hardDisconnects: number;
  droppedBytes: number;
  maxBufferedBytes: number;
  lastBufferedBytes: number;
  firstPressureAt: number;
  lastPressureAt: number;
  lastContext: string;
  lastResource: string;
  lastLimitBytes: number;
  lastEventAt: number;
}

interface PendingRollResult {
  client: WsClient;
  requestId: number;
  expression: string;
  recoveryToken: string;
  recoveryOwner: string;
  identities: Set<string>;
  createdAt: number;
  timer: ReturnType<typeof setTimeout>;
  settled: boolean;
  waiters: Array<{ client: WsClient; requestId: number }>;
}

interface CachedRollResult {
  recoveryToken: string;
  recoveryOwner: string;
  originalRequestId: number;
  expression: string;
  response: Record<string, unknown>;
  createdAt: number;
  expiresAt: number;
  acknowledgedAt: number;
  lastSentAt: number;
  lastSendSucceeded: boolean;
  unacknowledgedReportedAt: number;
  username: string;
  roomId: string;
  browsertag: string;
  connectionId: string;
}

interface InternalRollHttpQueueItem<T = unknown> {
  id: number;
  task: () => Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
  clientKey: string;
  enqueuedAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  resourceScope: ResourceScope;
}

type FileTaskPriority = "critical" | "normal" | "background";

interface FileRequestHints {
  filePriority?: FileTaskPriority;
  fileOrigin?: string;
  fileDeadlineMs?: number;
}

interface InternalFileTaskContext {
  clientKey: string;
  username: string;
  priority: FileTaskPriority;
  origin: string;
  deadlineMs: number;
  roomId: string;
  appId: string;
}

interface InternalFileHttpQueueItem<T = unknown> {
  id: number;
  task: () => Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
  priority: FileTaskPriority;
  clientKey: string;
  clientKeys: Set<string>;
  dedupeKey: string;
  username: string;
  origin: string;
  command: string;
  path: string;
  enqueuedAt: number;
  deadlineAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  meta?: Record<string, unknown>;
  resourceScope: ResourceScope;
}

interface FileQueueMetricBucket {
  submitted: number;
  started: number;
  completed: number;
  failed: number;
  rejected: number;
  cancelled: number;
  expired: number;
  coalesced: number;
}

interface DiagnosticScenarioState {
  id: string;
  runId: string;
  owner: string;
  startedAt: number;
  expiresAt: number;
  stoppedAt: number;
  stopReason: string;
  actors: WsClient[];
  actorUsers: string[];
  timer: ReturnType<typeof setInterval> | null;
  relaySequence: number;
  fileSequence: number;
  rollSequence: number;
  lastRelayAt: number;
  lastFileAt: number;
  lastRollAt: number;
  metrics: Record<string, number>;
  recentRolls: Array<Record<string, unknown>>;
}

interface ChunkedUploadSession {
  uploadId: string;
  username: string;
  kind: "file" | "mirror";
  filename: string;
  path: string;
  compressed: boolean;
  rootPath?: string;
  relPath?: string;
  mimeType?: string;
  modified?: number;
  totalSize: number;
  receivedBytes: number;
  space?: UploadSpace;
  busy?: boolean;
  tempPath?: string;
  memoryChunks?: Buffer[];
  memoryBytes?: number;
  createdAt: number;
  lastTouched: number;
}

interface StreamMetadata {
  streamId: string;
  streamType: string;
  contentType: string;
  senderId: string;
  recipients: string[] | "ALL" | "SERVER";
  metadata: Record<string, unknown>;
  startedAt: number;
  roomId: string;
  appId: string;
  ownerConnectionId: string;
}

// Client → Server
type ClientMessage =
  | {
      type: "SUBSCRIBE";
      browsertag: string;
      navn: string;
      protocol?: unknown;
      capabilities?: unknown;
      vellumVersion?: unknown;
      buildId?: unknown;
      appProtocols?: unknown;
      reconnectToken?: unknown;
    }
  | {
      type: "COMPATIBILITY_UPDATE";
      requestId?: number;
      protocol?: unknown;
      capabilities?: unknown;
      vellumVersion?: unknown;
      buildId?: unknown;
      appProtocols?: unknown;
    }
  | { type: "DIAGNOSTIC_TIMELINE_EVENTS"; batchId: string; events: Array<Record<string, unknown>> }
  | {
      type: "STREAM_START";
      streamId: string;
      streamType: string;
      contentType: string;
      recipients: string[] | "ALL" | "SERVER";
      metadata?: Record<string, unknown>;
      timestamp?: number;
    }
  | { type: "STREAM_END"; streamId: string }
  | { type: "PING"; requestId?: number; timeSyncId?: string; clientMonoMs?: number; clientTimeMs?: number }
  | { type: "RELAY"; recipient: string; payload: string }
  | { type: "RELIABLE_RELAY"; requestId: number; messageId: string; recipient: string; payload: string; createdAt?: number }
  | { type: "RELIABLE_RELAY_ACK"; messageId: string; sequence: number; epoch?: string }
  | { type: "QUEUE_MESSAGE_ACK"; messageId: string }
  | { type: "SERVER_SHUTDOWN_ACK"; shutdownId: string; receivedAt?: number; pendingRequests?: number; pendingRelays?: number }
  | { type: "RELIABLE_RELAY_RESUME"; requestId: number; epoch?: string; afterSequence?: number }
  | {
      type: "STATE_HASH_REPORT";
      requestId: number;
      appId: string;
      channel: string;
      scopeId: string;
      hash: string;
      epoch?: string;
      sequence?: number;
      authoritative?: boolean;
      repairAfterSequence?: number;
      checkpoints?: Array<{ sequence: number; hash: string }>;
    }
  // Fire-and-forget commands
  | { type: "ROLL"; requestId?: number; rollId?: string; recoveryToken?: string; expression: string; system: string; navn: string; browsertag: string; targetdefault?: number; pid?: number; statestik?: string; passord?: string }
  | { type: "CHAT"; to: string; msg: string; system?: string; navn: string; browsertag: string }
  | { type: "CHAT_DEVICE_KEYS"; requestId: number; logins: string[] }
  | { type: "CHAT_DIRECT"; requestId: number; chatId: string; to: string; msg: string; game: string }
  | { type: "CHAT_RECEIPT"; chatId: string; status: "rendered" | "failed" }
  | { type: "BROADCAST"; from: string; to: string; browsertag: string }
  | { type: "GAME_BROADCAST"; from: string; to: string; on?: boolean; name?: string; gameName?: string }
  | { type: "GAME_ENTER"; requestId?: number; name?: string }
  | { type: "RESET"; system?: string; navn: string; browsertag: string; targetdefault?: number }
  | { type: "LOG_CLEAR"; system?: string; navn: string; browsertag: string }
  | { type: "LOGOUT"; alsoKeeper?: boolean }
  // Request-response commands
  | { type: "USER_LIST"; requestId: number; system?: string; navn: string; browsertag: string; detailed?: number }
  | { type: "VERIFY"; requestId: number; navn: string }
  | { type: "HISTORY"; requestId: number; system?: string; navn: string; browsertag: string; targetdefault?: number; pid?: number }
  | { type: "CHECK_SESSION"; requestId: number }
  | { type: "DIAGNOSTIC_STATUS"; requestId: number }
  | { type: "DIAGNOSTIC_CLIENT_MATRIX"; requestId: number }
  | { type: "SHEET_ROSTER"; game: string; requestId: number }
  | { type: "DIAGNOSTIC_SCENARIO_START"; requestId: number; runId: string; durationMs?: number }
  | { type: "DIAGNOSTIC_SCENARIO_STATUS"; requestId: number; runId?: string }
  | { type: "DIAGNOSTIC_SCENARIO_STOP"; requestId: number; runId?: string }
  | { type: "DIAGNOSTIC_ECHO"; requestId: number; sequence?: number; payload: string; responseBytes?: number }
  | { type: "DIAGNOSTIC_DIRECTIONAL_PROBE"; requestId: number; runId: string; lane: number; sequence: number; payload: string; responseBytes?: number }
  | { type: "ROLL_RESULT_RECOVER"; requestId: number; recoveryToken: string; expression?: string }
  | { type: "ROLL_RESULT_STATUS"; requestId: number; rollId?: string; recoveryToken?: string; expression?: string }
  | { type: "ROLL_RESULT_ACK"; requestId: number; rollId?: string; recoveryToken?: string }
  | { type: "SHAKE_DEVICE_REGISTER"; requestId: number; deviceId?: string; label?: string; ready?: boolean; sensorAvailable?: boolean }
  | { type: "SHAKE_DEVICE_UPDATE"; requestId: number; ready?: boolean; sensorAvailable?: boolean }
  | { type: "SHAKE_PREFERENCE_SET"; requestId: number; enabled: boolean }
  | { type: "SHAKE_STATUS_GET"; requestId: number }
  | { type: "SHAKE_ENTROPY_COMMIT"; requestId: number; challengeId: string; commitment: string; motionDigest: string; sampleCount: number; durationMs: number; peak: number; energy: number }
  | { type: "SHAKE_ENTROPY_REVEAL"; requestId: number; challengeId: string; seedBase64: string; nonceBase64: string; motionDigest: string }
  | { type: "DIAGNOSTIC_REPORT"; requestId: number; report: Record<string, unknown> }
  | { type: "DIAGNOSTIC_REPORT_LIST"; requestId: number }
  | { type: "DIAGNOSTIC_REPORT_GET"; requestId: number; reportId: string }
  | { type: "TRANSFER_LIMITS_GET"; requestId: number; scope?: "file+mirror" }
  | { type: "TRANSFER_LIMITS_SET"; requestId: number; scope?: "file+mirror"; serverBytesPerSecond: number }
  | ({ type: "FILE_LIST"; requestId: number; path?: string; showall?: number; navn: string } & FileRequestHints)
  | ({ type: "FILE_MKDIR"; requestId: number; path: string; navn: string } & FileRequestHints)
  | ({ type: "FILE_DELETE"; requestId: number; path: string; navn: string } & FileRequestHints)
  | ({ type: "FILE_DOWNLOAD"; requestId: number; path: string; navn: string; decompress?: number } & FileRequestHints)
  | ({ type: "FILE_DOWNLOAD_START"; requestId: number; downloadId: string; path: string; navn: string; chunkSize?: number; decompress?: number } & FileRequestHints)
  | ({ type: "FILE_DOWNLOAD_CHUNK"; requestId: number; downloadId: string; path: string; navn: string; offset: number; chunkSize: number; decompress?: number } & FileRequestHints)
  | ({ type: "FILE_MOVE"; requestId: number; src: string; dst: string; navn: string } & FileRequestHints)
  | ({ type: "FILE_RMDIR"; requestId: number; path: string; navn: string } & FileRequestHints)
  | ({ type: "FILE_CHMOD"; requestId: number; path: string; mode: string; navn: string } & FileRequestHints)
  | ({ type: "FILE_CHOWN"; requestId: number; path: string; owner: string; navn: string } & FileRequestHints)
  | ({ type: "FILE_CHGRP"; requestId: number; path: string; group: string; navn: string } & FileRequestHints)
  | { type: "FILE_UPLOAD"; requestId: number; filename: string; path: string; compressed?: number; navn: string; binaryFollows: boolean }
  | { type: "FILE_UPLOAD_START"; requestId: number; uploadId: string; filename: string; path: string; compressed?: number; navn: string; totalSize: number; chunkSize?: number }
  | { type: "FILE_UPLOAD_CHUNK"; requestId: number; uploadId: string; offset: number; chunkSize: number; binaryFollows: boolean }
  | { type: "FILE_UPLOAD_FINISH"; requestId: number; uploadId: string }
  | { type: "FILE_UPLOAD_CANCEL"; requestId: number; uploadId: string }
  | ({ type: "QUOTA"; requestId: number; target?: string; navn: string } & FileRequestHints)
  | { type: "MIRROR_MANIFEST_GET"; requestId: number; rootPath: string }
  | { type: "MIRROR_FILE_GET"; requestId: number; rootPath: string; relPath: string }
  | { type: "MIRROR_FILE_GET_START"; requestId: number; downloadId: string; rootPath: string; relPath: string; chunkSize?: number }
  | { type: "MIRROR_FILE_GET_CHUNK"; requestId: number; downloadId: string; rootPath: string; relPath: string; offset: number; chunkSize: number }
  | { type: "MIRROR_FILE_PUT"; requestId: number; rootPath: string; relPath: string; isDir?: number; mimeType?: string; modified?: number; contentBase64?: string }
  | { type: "MIRROR_FILE_PUT_START"; requestId: number; uploadId: string; rootPath: string; relPath: string; mimeType?: string; modified?: number; totalSize: number; chunkSize?: number }
  | { type: "MIRROR_FILE_PUT_CHUNK"; requestId: number; uploadId: string; offset: number; chunkSize: number; binaryFollows: boolean }
  | { type: "MIRROR_FILE_PUT_FINISH"; requestId: number; uploadId: string }
  | { type: "MIRROR_FILE_DELETE"; requestId: number; rootPath: string; relPath: string; recursive?: number }
  | { type: "MIRROR_FLUSH"; requestId: number; rootPath: string }
  | { type: "MIRROR_SUBSCRIBE"; requestId: number; rootPath: string }
  | { type: "MIRROR_EXCLUDE_SET"; requestId: number; rootPath: string; excludes?: string[] }
  | { type: "MIRROR_ROOT_STATUS"; requestId: number; rootPath: string };

// Server → Client
interface QueueMessage { type: "QUEUE_MESSAGE"; messageId?: string; payload: string; userId: string; sourceLogin?: string; serverClock?: MonotonicTimeStamp }
interface StreamStartMsg { type: "STREAM_START"; streamId: string; streamType: string; contentType: string; senderId: string; metadata: Record<string, unknown>; timestamp: number }
interface StreamEndMsg { type: "STREAM_END"; streamId: string }
interface ConnectedMsg {
  type: "CONNECTED";
  userId: string;
  browsertag: string;
  connectionId?: string;
  capabilities?: string[];
  serverCapabilities?: string[];
  protocol?: Record<string, unknown>;
  protocolCompatibility?: ClientProtocolCompatibility;
  serverAppProtocols?: typeof WS_SERVER_APP_PROTOCOLS;
  reliableRelayEpoch?: string;
  reliableRelayLatestSequence?: number;
  reconnect?: Record<string, unknown>;
  serverClock?: MonotonicTimeStamp;
}
interface ErrorMsg { type: "ERROR"; code: string; message: string }
interface PongMsg {
  type: "PONG";
  requestId?: number;
  timeSyncId?: string;
  clientMonoMs?: number;
  clientTimeMs?: number;
  serverReceiveTimeMs?: number;
  serverSendTimeMs?: number;
  serverClock?: MonotonicTimeStamp;
}
interface RelayMsg { type: "RELAY"; from: string; fromLogin?: string; payload: string; serverClock?: MonotonicTimeStamp }
interface ReliableRelayMsg extends RelayMsg {
  type: "RELIABLE_RELAY";
  messageId: string;
  sequence: number;
  epoch: string;
  replayed?: boolean;
}
type ServerMessage = QueueMessage | StreamStartMsg | StreamEndMsg | ConnectedMsg | ErrorMsg | PongMsg | RelayMsg | ReliableRelayMsg;

interface RelayEnvelopeDebugInfo {
  protocol: string;
  appId: string;
  manifestUrl: string;
  channel: string;
  payloadType: string;
}

interface RelayRecentDebugEntry extends RelayEnvelopeDebugInfo {
  ts: number;
  from: string;
  fromLogin: string;
  recipient: string;
  mode: "broadcast" | "direct";
  delivered: number;
  payloadBytes: number;
  wireBytes: number;
}

interface RelayFanoutDebugState {
  total: number;
  payloadBytes: number;
  wireBytes: number;
  maxPayloadBytes: number;
  maxWireBytes: number;
  broadcast: number;
  direct: number;
  delivered: number;
  noRecipients: number;
  maxFanout: number;
  bySender: Record<string, number>;
  byRecipient: Record<string, number>;
  byMode: Record<string, number>;
  byProtocol: Record<string, number>;
  byAppId: Record<string, number>;
  byChannel: Record<string, number>;
  byPayloadType: Record<string, number>;
  byFanout: Record<string, number>;
  recent: RelayRecentDebugEntry[];
}

type TransferWaitDetails = {
  bytes: number;
  waitMs: number;
  rateBytesPerSecond: number;
  label: string;
};

type IpThrottleTier = "normal" | "limited-50" | "limited-20" | "limited-5";

interface IpHealthState {
  remoteIp: string;
  openAttempts: number;
  accepted: number;
  refused: number;
  closedQuickly: number;
  dropped: number;
  rateLimited: number;
  sendFailures: number;
  activeConnections: number;
  penaltyScore: number;
  lastPenaltyUpdate: number;
  lastSeen: number;
}

function readIntegerEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(raw)));
}

function readNumberEnv(name: string, fallback: number, min: number, max: number): number {
  const parsed = Number(process.env[name]);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function readBooleanEnv(name: string, fallback: boolean): boolean {
  const raw = String(process.env[name] || "").trim().toLowerCase();
  if (!raw) return fallback;
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  if (["0", "false", "no", "off"].includes(raw)) return false;
  return fallback;
}

function normalizeWsIp(ip: unknown): string {
  const value = String(ip || "").trim();
  if (!value) return "-";
  const withoutMapped = value.startsWith("::ffff:") ? value.slice("::ffff:".length) : value;
  const normalized = withoutMapped.toLowerCase();
  if (normalized === "127.0.0.1" || normalized === "::1" || normalized === "localhost") {
    return "localhost";
  }
  return withoutMapped;
}

function getUpgradeRemoteIp(req: IncomingMessage): string {
  const socketIp = normalizeWsIp(req.socket?.remoteAddress || "");
  if (socketIp === "localhost") {
    const forwardedFor = String(req.headers["x-forwarded-for"] || "").split(",")[0]?.trim();
    const realIp = String(req.headers["x-real-ip"] || "").trim();
    return normalizeWsIp(forwardedFor || realIp || socketIp);
  }
  return socketIp;
}

function getRawDataByteLength(data: RawData): number {
  if (Buffer.isBuffer(data)) return data.length;
  if (data instanceof ArrayBuffer) return data.byteLength;
  if (ArrayBuffer.isView(data)) return data.byteLength;
  if (Array.isArray(data)) return data.reduce((sum, item) => sum + getRawDataByteLength(item as any), 0);
  return Buffer.byteLength(String(data || ""), "utf8");
}

function normalizeTransferBytesPerSecond(value: unknown): number {
  const numeric = Number(value || 0);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return 0;
  }
  return Math.max(0, Math.round(numeric));
}

function getUpgradeBrowserTag(req: IncomingMessage): string {
  try {
    const value = String(new URL(req.url || "/", "http://local").searchParams.get("browsertag") || "").trim();
    if (!value || value.length > 120 || !/^[A-Za-z0-9._:-]+$/.test(value)) return "";
    return value;
  } catch {
    return "";
  }
}

function getWsMemoryUploadMaxBytes(): number {
  const value = Number(process.env.TSIM_WS_MEMORY_UPLOAD_MAX_BYTES);
  if (Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return 1024 * 1024;
}

class SharedTokenBucket {
  private rateBytesPerSecond = 0;
  private tokens = 0;
  private lastRefillAt = Date.now();
  private queue: Promise<void> = Promise.resolve();
  private queuedOperations = 0;
  private totalWaitMs = 0;
  private waitCount = 0;
  private totalBytes = 0;
  private lastWaitMs = 0;
  private lastBytes = 0;

  constructor(
    private readonly label: string,
    private readonly onWait?: (details: TransferWaitDetails) => void
  ) {}

  setRate(rateBytesPerSecond: number): void {
    const now = Date.now();
    this.refill(now);
    this.rateBytesPerSecond = normalizeTransferBytesPerSecond(rateBytesPerSecond);
    const bucketBytes = this.getBucketSize(this.rateBytesPerSecond, 0);
    if (this.rateBytesPerSecond <= 0) {
      this.tokens = 0;
    } else {
      this.tokens = Math.max(0, Math.min(bucketBytes, this.tokens || bucketBytes));
    }
    this.lastRefillAt = now;
  }

  getRate(): number {
    return this.rateBytesPerSecond;
  }

  async consume(bytes: number): Promise<void> {
    const normalizedBytes = Math.max(0, Math.round(Number(bytes) || 0));
    if (normalizedBytes <= 0 || this.rateBytesPerSecond <= 0) {
      this.totalBytes += normalizedBytes;
      return;
    }
    const work = this.queue.then(async () => {
      while (true) {
        const now = Date.now();
        this.refill(now, normalizedBytes);
        if (this.tokens >= normalizedBytes) {
          this.tokens -= normalizedBytes;
          this.totalBytes += normalizedBytes;
          this.lastBytes = normalizedBytes;
          return;
        }
        const waitMs = Math.max(1, Math.ceil(((normalizedBytes - this.tokens) / this.rateBytesPerSecond) * 1000));
        this.waitCount += 1;
        this.totalWaitMs += waitMs;
        this.lastWaitMs = waitMs;
        if (this.onWait) {
          this.onWait({
            bytes: normalizedBytes,
            waitMs,
            rateBytesPerSecond: this.rateBytesPerSecond,
            label: this.label,
          });
        }
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    });
    this.queuedOperations += 1;
    this.queue = work
      .catch(() => {})
      .finally(() => {
        this.queuedOperations = Math.max(0, this.queuedOperations - 1);
      });
    return work;
  }

  getDebugState() {
    this.refill(Date.now());
    return {
      rateBytesPerSecond: this.rateBytesPerSecond,
      tokens: Math.max(0, Math.round(this.tokens)),
      queuedOperations: this.queuedOperations,
      waitCount: this.waitCount,
      totalWaitMs: this.totalWaitMs,
      totalBytes: this.totalBytes,
      lastWaitMs: this.lastWaitMs,
      lastBytes: this.lastBytes,
    };
  }

  private refill(now: number, minBucketBytes?: number): void {
    if (this.rateBytesPerSecond <= 0) {
      this.lastRefillAt = now;
      return;
    }
    const elapsedMs = Math.max(0, now - this.lastRefillAt);
    const bucketBytes = this.getBucketSize(this.rateBytesPerSecond, minBucketBytes || 0);
    if (this.tokens <= 0) {
      this.tokens = bucketBytes;
    } else if (elapsedMs > 0) {
      this.tokens = Math.min(bucketBytes, this.tokens + ((elapsedMs / 1000) * this.rateBytesPerSecond));
    }
    this.lastRefillAt = now;
  }

  private getBucketSize(rateBytesPerSecond: number, minBytes: number): number {
    return Math.max(
      1024,
      normalizeTransferBytesPerSecond(rateBytesPerSecond),
      Math.max(0, Math.round(minBytes || 0))
    );
  }
}

// --- Session cookie parsing ---

function parseSessionFromUpgrade(
  req: IncomingMessage,
  sessionSecret: string,
  httpSessionStore: any,
  cookieName = "tsim.sid"
): Promise<{ userId: string; username: string; isGM: boolean; isPlayer: boolean; sessionId: string } | null> {
  return new Promise((resolve) => {
    try {
      const cookies = cookie.parse(req.headers.cookie || "");
      const signedSid = cookies[cookieName];
      if (!signedSid?.startsWith("s:")) return resolve(null);

      // express-session prefixes signed cookies with 's:'
      const sid = signature.unsign(signedSid.slice(2), sessionSecret);

      if (!sid) return resolve(null);

      httpSessionStore.get(sid, (err: Error | null, session: any) => {
        if (err || !session) return resolve(null);
        if (!session.isGM && !session.isPlayer) return resolve(null);
        const username = session.username || "unknown";
        resolve({
          userId: username,
          username,
          isGM: !!session.isGM,
          isPlayer: !!session.isPlayer,
          sessionId: String(sid),
        });
      });
    } catch {
      resolve(null);
    }
  });
}

// --- WebSocketService ---

export interface WebSocketServiceOptions {
  network?: { playerHost: string; adminHost: string };
  browserRequestPolicy?: import("./browserRequestPolicy").BrowserRequestPolicy;
  playerServer: HttpServer;
  gmServer: HttpServer;
  sessionStore: SessionStore;
  httpSessionStore: any;
  sessionSecret: string;
  playerPort: number;
  gmPort: number;
  legacyRoot?: string;
  dataRoot?: string;
  usersRoot?: string;
  debugStateFilePath?: string;
  watchdogStateFilePath?: string;
  diagnosticReportStorePath?: string;
  shutdownStateFilePath?: string;
  transferLimitStore?: TransferLimitStore;
  rollLogDiagnosticsProvider?: () => unknown;
  rollLogCompactionProvider?: () => Promise<unknown>;
  shakeEntropyService?: ShakeEntropyService;
  deterministicNetworkLab?: {
    enabled: boolean;
    profile?: DeterministicNetworkFaultProfile;
  };
  backgroundMaintenance?: boolean;
}

export interface ControlledShutdownOptions {
  reason?: string;
  drainTimeoutMs?: number;
  reconnectAfterMs?: number;
  reconnectTokenTtlMs?: number;
  noticeGraceMs?: number;
}

export interface ControlledShutdownResult {
  shutdownId: string;
  reason: string;
  startedAt: number;
  completedAt: number;
  deadline: number;
  drained: boolean;
  clientsNotified: number;
  clientsAcknowledged: number;
  checkpointSaved: boolean;
  checkpointBytes: number;
  checkpointCompressedBytes: number;
  remaining: Record<string, number>;
}

export class WebSocketService {
  private static readonly CHUNK_UPLOAD_SESSION_TTL_MS = 60 * 60 * 1000;
  private static readonly INTERNAL_FILE_HTTP_CONCURRENCY = 4;
  private static readonly INTERNAL_FILE_HTTP_MAX_QUEUE = 100;
  private static readonly INTERNAL_FILE_HTTP_MAX_QUEUE_PER_CLIENT = 8;
  private static readonly INTERNAL_FILE_HTTP_MAX_BACKGROUND_PER_CLIENT = 2;
  private static readonly INTERNAL_FILE_HTTP_PRESSURE_HIGH_WATERMARK = 60;
  private static readonly INTERNAL_FILE_HTTP_PRESSURE_LOW_WATERMARK = 20;
  private static readonly INTERNAL_FILE_HTTP_PRESSURE_OLDEST_MS = 10000;
  private static readonly INTERNAL_FILE_HTTP_PRESSURE_CLEAR_MS = 5000;
  private static readonly INTERNAL_FILE_HTTP_RESULT_CACHE_MAX = 240;
  private static readonly DEBUG_TRACE_LIMIT = 240;
  private static readonly DIAGNOSTIC_REPORT_LIMIT = 20;
  private static readonly DIAGNOSTIC_REPORT_MAX_BYTES = 64 * 1024;
  private static readonly DIAGNOSTIC_REPORT_MAX_EXPANDED_BYTES = 1024 * 1024;
  private static readonly DIAGNOSTIC_REPORT_MAX_STORED_BYTES = 1152 * 1024;
  private static readonly ROLL_RESULT_TIMEOUT_MS = 3 * 60 * 1000;
  private static readonly ROLL_RESULT_RECOVERY_TTL_MS = 10 * 60 * 1000;
  private static readonly ROLL_RESULT_RECOVERY_MAX = 1000;
  private static readonly ROLL_RESULT_RECOVERY_MAX_PAYLOAD_BYTES = 64 * 1024;
  private static readonly INTERNAL_ROLL_HTTP_CONCURRENCY = readIntegerEnv("TSIM_ROLL_HTTP_CONCURRENCY", 2, 1, 4);
  private static readonly INTERNAL_ROLL_HTTP_MAX_QUEUE = 64;
  private static readonly INTERNAL_ROLL_HTTP_MAX_QUEUE_PER_CLIENT = 16;
  private static readonly INTERNAL_ROLL_HTTP_QUEUE_TIMEOUT_MS = 120000;
  private readonly wss: WebSocketServer;
  private readonly clients = new Map<WebSocket, WsClient>();
  private readonly chatReceipts = new Map<string, (peer: WsClient, rendered: boolean) => void>();
  private readonly userClients = new Map<string, Set<WebSocket>>();
  private readonly clientMatrixMetrics = new ClientMatrixMetrics();
  private readonly resourceIsolation = new ResourceIsolationManager();
  private readonly stateConsistency = new StateConsistencyService();
  private readonly deterministicNetworkLab: DeterministicNetworkLab | null;
  private readonly reproducibleEventLog: ReproducibleEventLog;
  private readonly reliableRelayJournal: ReliableRelayJournal;
  private readonly journalCompaction: JournalCompactionService;
  private readonly assetCleanup: AssetCleanupService;
  private readonly vfsIntegrity: VfsIntegrityService;
  private readonly shakeEntropyService?: ShakeEntropyService;
  private readonly streams = new Map<string, StreamMetadata>();
  private readonly uploadSessions = new Map<string, ChunkedUploadSession>();
  private readonly latestChunkedUploadFinishByTarget = new Map<string, string>();
  private readonly latestMirrorUploadFinishByTarget = new Map<string, string>();
  private readonly mirrorSubscriptions = new Map<string, Set<WebSocket>>();
  private readonly upgradeBuckets = new Map<string, { tokens: number; lastRefill: number; lastSeen: number }>();
  private readonly ipHealth = new Map<string, IpHealthState>();
  private readonly internalFileHttpQueue: InternalFileHttpQueueItem<any>[] = [];
  private readonly internalFileHttpActiveByClient = new Map<string, number>();
  private readonly internalFileHttpMaxQueuedByClient = new Map<string, number>();
  private readonly internalFileHttpInFlightDedupe = new Map<string, Promise<any>>();
  private readonly internalFileHttpResultCache = new Map<string, { expiresAt: number; result: any }>();
  private readonly internalFileHttpLastClientByPriority: Record<FileTaskPriority, string> = {
    critical: "",
    normal: "",
    background: "",
  };
  private readonly internalFileHttpLastScopeByPriority: Record<FileTaskPriority, string> = {
    critical: "",
    normal: "",
    background: "",
  };
  private readonly internalFileHttpLastRoomByPriority: Record<FileTaskPriority, string> = {
    critical: "",
    normal: "",
    background: "",
  };
  private readonly internalFileHttpActiveByPriority: Record<FileTaskPriority, number> = {
    critical: 0,
    normal: 0,
    background: 0,
  };
  private readonly internalFileHttpMetrics: FileQueueMetricBucket = {
    submitted: 0,
    started: 0,
    completed: 0,
    failed: 0,
    rejected: 0,
    cancelled: 0,
    expired: 0,
    coalesced: 0,
  };
  private readonly internalFileHttpMetricsByCommand = new Map<string, FileQueueMetricBucket>();
  private readonly internalFileHttpMetricsByUser = new Map<string, FileQueueMetricBucket>();
  private readonly internalFileHttpMetricsByOrigin = new Map<string, FileQueueMetricBucket>();
  private readonly internalFileHttpMetricsByPriority = new Map<string, FileQueueMetricBucket>();
  private readonly internalFileHttpErrorsByCode = new Map<string, number>();
  private readonly internalFileHttpErrorsByKind = new Map<string, number>();
  private readonly internalFileHttpErrorsByCommand = new Map<string, Record<string, number>>();
  private readonly internalFileHttpErrorSamples: Array<Record<string, unknown>> = [];
  private readonly internalFileMkdirOutcomes = {
    created: 0,
    alreadyExists: 0,
    failed: 0,
  };
  private readonly internalFileHttpWaitDurations: number[] = [];
  private readonly internalFileHttpExecutionDurations: number[] = [];
  private readonly fileListInFlight = new Map<string, Promise<any[]>>();
  private readonly fileListNegativeCache = new Map<string, { expiresAt: number; error: string }>();
  private readonly directFileMissingCache = new Map<string, number>();
  private readonly debugTrace: Array<Record<string, unknown>> = [];
  private readonly connectionDiagnosticReports: Array<Record<string, any>> = [];
  private readonly pendingRollResults = new Set<PendingRollResult>();
  private readonly recentRollResults = new Map<string, CachedRollResult>();
  private readonly rollHttpInFlight = new Map<number, { startedAt: number; username: string; port: string }>();
  private readonly rollHttpDurations: number[] = [];
  private readonly internalRollHttpQueue: InternalRollHttpQueueItem<any>[] = [];
  private readonly internalRollHttpActiveByClient = new Map<string, number>();
  private readonly serviceStartedAt = Date.now();
  private readonly eventLoopLagSamples: number[] = [];
  private readonly eventLoopLagPeaks: Array<{ at: number; lagMs: number; operations?: string[] }> = [];
  private readonly activeServerOperations = new Map<number, { label: string; startedAt: number }>();
  private readonly recentServerOperations: Array<{ label: string; startedAt: number; endedAt: number; durationMs: number }> = [];
  private readonly queueDeliveryByIdentity = new Map<string, Record<string, number>>();
  private readonly queueDeliveryRecent: Array<Record<string, unknown>> = [];
  private readonly queueDeliveryTotals: Record<string, number> = {
    pushes: 0,
    candidateSockets: 0,
    openSockets: 0,
    sentSockets: 0,
    noMatch: 0,
    sendShortfall: 0,
    reliableSent: 0,
    reliableRetries: 0,
    reliableAcknowledged: 0,
    reliableUnknownAcks: 0,
  };
  private readonly reliableRelayDeliveryAttempts = new Map<string, {
    sequence: number;
    messageId: string;
    identityKey: string;
    lastSentAt: number;
    attempts: number;
  }>();
  private reliableRelayRetryScanCursor = 0;
  private readonly reliableRelayDeliveryTotals = {
    tracked: 0,
    sent: 0,
    retries: 0,
    acknowledged: 0,
    stale: 0,
    noConnectedRecipient: 0,
  };
  private readonly rollCorrelationTotals: Record<string, number> = {
    registered: 0,
    resolved: 0,
    timeouts: 0,
    errors: 0,
    cancelled: 0,
    responseSendFailed: 0,
    recoveryRequests: 0,
    recoveryHits: 0,
    recoveryMisses: 0,
    accepted: 0,
    duplicatePending: 0,
    duplicateCompleted: 0,
    statusRequests: 0,
    acknowledgements: 0,
    unacknowledgedSuspected: 0,
    lateAcknowledgements: 0,
  };
  private readonly relayFanout: RelayFanoutDebugState = {
    total: 0,
    payloadBytes: 0,
    wireBytes: 0,
    maxPayloadBytes: 0,
    maxWireBytes: 0,
    broadcast: 0,
    direct: 0,
    delivered: 0,
    noRecipients: 0,
    maxFanout: 0,
    bySender: {},
    byRecipient: {},
    byMode: {},
    byProtocol: {},
    byAppId: {},
    byChannel: {},
    byPayloadType: {},
    byFanout: {},
    recent: [],
  };
  private readonly appMessageRegistryMetrics = {
    inspected: 0,
    validated: 0,
    authorized: 0,
    registryRejected: 0,
    authorizationRejected: 0,
    legacyVersionDefaulted: 0,
    legacyTypeInferred: 0,
    byType: {} as Record<string, number>,
    byRejectionCode: {} as Record<string, number>,
    recentRejections: [] as Array<Record<string, unknown>>,
  };
  private readonly transferThrottle: SharedTokenBucket;
  private readonly wsCounters: Record<string, number> = {
    refusedUpgradeRate: 0,
    refusedConnectionCap: 0,
    droppedStale: 0,
    droppedClosed: 0,
    droppedSendError: 0,
    droppedBackpressure: 0,
    droppedDuplicateTab: 0,
    droppedError: 0,
    rateLimitedMessages: 0,
    rateLimitedRelay: 0,
    rejectedOversizedMessage: 0,
    rejectedOversizedRelay: 0,
    ipThrottledUpgrades: 0,
    ipThrottledMessages: 0,
    ipThrottledRelay: 0,
    diagnosticEchoRequests: 0,
    diagnosticEchoBytesIn: 0,
    diagnosticEchoBytesOut: 0,
    diagnosticEchoSendFailures: 0,
    diagnosticDirectionalProbes: 0,
    diagnosticDirectionalBytesIn: 0,
    diagnosticDirectionalBytesOut: 0,
    diagnosticDirectionalSourceSendFailures: 0,
    diagnosticDirectionalWitnessesSent: 0,
    resourceBudgetRejected: 0,
    droppedResourceBackpressure: 0,
    compatibilityDowngradedRelay: 0,
    compatibilitySkippedAppMessage: 0,
    reliableDeferredUntilSubscribed: 0,
  };
  private readonly backpressureTotals = {
    softDrops: 0,
    hardDisconnects: 0,
    droppedBytes: 0,
    maxBufferedBytes: 0,
  };
  private readonly backpressureRecent: Array<Record<string, unknown>> = [];
  private internalFileHttpActive = 0;
  private internalFileHttpRejected = 0;
  private internalFileHttpSequence = 0;
  private internalFileHttpPriorityCursor = 0;
  private internalFileHttpMaxQueued = 0;
  private internalFileHttpPressure = false;
  private internalFileHttpPressureSince = 0;
  private internalFileHttpPressureReason = "";
  private internalFileHttpPressureRejected = 0;
  private realtimePressureUntil = 0;
  private readonly realtimePressureByRoom = new Map<string, number>();
  private realtimePressureActivations = 0;
  private lastEventLoopLagMs = 0;
  private internalFileHttpPressureCheckTimer: ReturnType<typeof setTimeout> | null = null;
  private internalFileHttpPressureClearTimer: ReturnType<typeof setTimeout> | null = null;
  private fileListDedupeHits = 0;
  private fileListNegativeCacheHits = 0;
  private directFileMissingCacheHits = 0;
  private rollHttpSequence = 0;
  private connectionSequence = 0;
  private internalRollHttpSequence = 0;
  private internalRollHttpActive = 0;
  private internalRollHttpStarted = 0;
  private internalRollHttpLastClient = "";
  private internalRollHttpLastScope = "";
  private internalRollHttpLastRoom = "";
  private internalRollHttpDrainScheduled = false;
  private internalRollHttpRejected = 0;
  private internalRollHttpExpired = 0;
  private internalRollHttpMaxQueued = 0;
  private internalRollHttpTotalWaitMs = 0;
  private internalRollHttpMaxWaitMs = 0;
  private diagnosticReportSequence = 0;
  private diagnosticScenarioSequence = 0;
  private diagnosticScenario: DiagnosticScenarioState | null = null;
  private rollHttpCompleted = 0;
  private rollHttpErrors = 0;
  private rollHttpTimeouts = 0;
  private rollHttpMaxActive = 0;
  private serverOperationSequence = 0;
  private readonly sessionStore: SessionStore;
  private readonly httpSessionStore: any;
  private readonly directSessionStateCache = new Map<string, {
    expiresAt: number;
    value: {
      valid: boolean;
      isGM: boolean;
      displayName: string;
      loginUsername: string;
      role: string;
      accountGM: string;
    };
  }>();
  private readonly directSessionStateInFlight = new Map<string, Promise<{
    valid: boolean;
    isGM: boolean;
    displayName: string;
    loginUsername: string;
    role: string;
    accountGM: string;
  } | null>>();
  private readonly directSessionStateMetrics = {
    lookups: 0,
    cacheHits: 0,
    coalesced: 0,
    fallbacks: 0,
    errors: 0,
  };
  private readonly internalUserListInFlight = new Map<string, Promise<{ status: number; body: string }>>();
  private internalUserListCoalesced = 0;
  private readonly internalHttpAgents = new Map<string, http.Agent>();
  private readonly pingInterval: ReturnType<typeof setInterval>;
  private readonly queueRetryInterval: ReturnType<typeof setInterval>;
  private readonly diagnosticsProbeInterval: ReturnType<typeof setInterval>;
  private readonly playerPort: number;
  private readonly gmPort: number;
  private readonly legacyRoot?: string;
  private readonly dataRoot?: string;
  private readonly usersRoot?: string;
  private readonly debugStateFilePath?: string;
  private readonly watchdogStateFilePath?: string;
  private readonly diagnosticReportStorePath?: string;
  private readonly shutdownStateFilePath?: string;
  private readonly sessionSecret: string;
  private readonly network: WebSocketServiceOptions["network"];
  private readonly transferLimitStore?: TransferLimitStore;
  private readonly rollLogDiagnosticsProvider?: () => unknown;
  private debugFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private debugFlushPromise: Promise<void> | null = null;
  private debugFlushStartedAt = 0;
  private debugStateDirty = false;
  private debugStateDirectoryReady = false;
  private shuttingDown = false;
  private draining = false;
  private controlledShutdownPromise: Promise<ControlledShutdownResult> | null = null;
  private controlledShutdownState: ControlledShutdownResult | null = null;
  private restoredShutdownState: Record<string, unknown> | null = null;
  private shutdownCheckpointPromise: Promise<{ bytes: number; compressedBytes: number }> | null = null;
  private productionDiagnosticUnsubscribe: (() => void) | null = null;
  private readonly debugPersistenceMetrics = {
    scheduled: 0,
    coalesced: 0,
    deferredForActiveSessions: 0,
    writeAttempts: 0,
    writes: 0,
    errors: 0,
    lastDurationMs: 0,
    maxDurationMs: 0,
    lastSerializeDurationMs: 0,
    maxSerializeDurationMs: 0,
    lastWriteDurationMs: 0,
    maxWriteDurationMs: 0,
    lastScheduledDelayMs: 0,
    lastBytes: 0,
    maxBytes: 0,
    lastSuccessAt: 0,
    lastErrorAt: 0,
    lastError: "",
  };
  private diagnosticsProbeExpectedAt = Date.now() + 1000;
  private diagnosticsCpuUsage = process.cpuUsage();
  private diagnosticsCpuSampleAt = Date.now();
  private diagnosticsCpuPercent = 0;
  private watchdogStateCache: { readAt: number; value: Record<string, unknown> } | null = null;
  private watchdogStateReadPromise: Promise<Record<string, unknown>> | null = null;
  private readonly diagnosticReportLoadPromise: Promise<void>;
  private diagnosticReportWriteQueue: Promise<void> = Promise.resolve();
  private diagnosticReportStorageReady = false;
  private diagnosticReportStorageLoadError = "";
  private readonly diagnosticReportPersistenceMetrics = {
    loaded: 0,
    invalidFiles: 0,
    writeAttempts: 0,
    writes: 0,
    duplicateSubmissions: 0,
    evicted: 0,
    deleteErrors: 0,
    errors: 0,
    writeInFlight: 0,
    lastWriteDurationMs: 0,
    maxWriteDurationMs: 0,
    lastSuccessAt: 0,
    lastErrorAt: 0,
    lastError: "",
  };

  constructor(opts: WebSocketServiceOptions) {
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: WS_MAX_PAYLOAD_BYTES,
      clientTracking: false,
    });
    this.sessionStore = opts.sessionStore;
    this.httpSessionStore = opts.httpSessionStore;
    if (!opts.sessionSecret?.trim()) throw new Error("WebSocket session secret is required.");
    this.sessionSecret = opts.sessionSecret;
    this.network = opts.network;
    this.playerPort = opts.playerPort;
    this.gmPort = opts.gmPort;
    this.legacyRoot = opts.legacyRoot;
    this.dataRoot = opts.dataRoot;
    this.usersRoot = opts.usersRoot;
    this.debugStateFilePath = opts.debugStateFilePath;
    this.watchdogStateFilePath = opts.watchdogStateFilePath;
    this.diagnosticReportStorePath = opts.diagnosticReportStorePath;
    this.shutdownStateFilePath = opts.shutdownStateFilePath || (
      opts.dataRoot ? path.join(opts.dataRoot, "runtime", "controlled-shutdown.json.br") : undefined
    );
    this.transferLimitStore = opts.transferLimitStore;
    this.rollLogDiagnosticsProvider = opts.rollLogDiagnosticsProvider;
    this.shakeEntropyService = opts.shakeEntropyService;
    const shutdownCheckpoint = loadControlledShutdownCheckpoint(this.shutdownStateFilePath);
    const journalCheckpoint = loadJournalCompactionCheckpoint(
      getJournalCompactionCheckpointPath(this.dataRoot),
    );
    const useJournalCheckpoint = Boolean(
      journalCheckpoint
      && (
        !shutdownCheckpoint
        || Number(journalCheckpoint.createdAt || 0) >= Number(shutdownCheckpoint.createdAt || 0)
      )
    );
    const restoredRelaySnapshot = useJournalCheckpoint
      ? journalCheckpoint?.reliableRelayJournal
      : shutdownCheckpoint?.reliableRelayJournal;
    const restoredRollSnapshot = useJournalCheckpoint
      ? journalCheckpoint?.recentRollResults
      : shutdownCheckpoint?.recentRollResults;
    this.reliableRelayJournal = new ReliableRelayJournal({
      ttlMs: WS_RELIABLE_RELAY_TTL_MS,
      maxEntries: WS_RELIABLE_RELAY_MAX_ENTRIES,
      maxBytes: WS_RELIABLE_RELAY_MAX_BYTES,
      snapshot: restoredRelaySnapshot,
    });
    for (const pending of this.reliableRelayJournal.getPendingDeliveries()) {
      this.reliableRelayDeliveryAttempts.set(
        this.getReliableRelayDeliveryAttemptKey(pending.entry, pending.identityKey),
        {
          sequence: pending.entry.sequence,
          messageId: pending.entry.messageId,
          identityKey: pending.identityKey,
          lastSentAt: 0,
          attempts: 0,
        },
      );
    }
    if (restoredRelaySnapshot) {
      const restoredRollResults = this.restoreRecentRollResults(restoredRollSnapshot || []);
      this.restoredShutdownState = {
        source: useJournalCheckpoint ? "journal-checkpoint" : "controlled-shutdown",
        shutdownId: useJournalCheckpoint
          ? `journal-${journalCheckpoint?.generation || 0}`
          : shutdownCheckpoint?.shutdownId,
        reason: useJournalCheckpoint ? journalCheckpoint?.reason : shutdownCheckpoint?.reason,
        createdAt: useJournalCheckpoint ? journalCheckpoint?.createdAt : shutdownCheckpoint?.createdAt,
        reconnectUntil: useJournalCheckpoint ? 0 : shutdownCheckpoint?.reconnectUntil,
        restoredRollResults,
        restoredRelayEntries: this.reliableRelayJournal.getState().entries,
      };
    }
    this.reproducibleEventLog = new ReproducibleEventLog({
      storagePath: this.dataRoot
        ? path.join(this.dataRoot, "diagnostics", "reproducible-event-log.json.br")
        : undefined,
    });
    this.deterministicNetworkLab = opts.deterministicNetworkLab?.enabled
      ? new DeterministicNetworkLab()
      : null;
    if (opts.deterministicNetworkLab?.profile) {
      this.deterministicNetworkLab?.configure(opts.deterministicNetworkLab.profile);
    }
    if (this.debugStateFilePath) ensureAtomicFileRecovery(path.dirname(this.debugStateFilePath));
    const restoredTimelineEvents = (
      restoreProductionDiagnosticCheckpoint(journalCheckpoint?.productionTimeline)
      + (this.debugStateFilePath ? restoreProductionDiagnosticTimeline(this.debugStateFilePath) : 0)
    );
    this.journalCompaction = new JournalCompactionService({
      dataRoot: this.dataRoot,
      usersRoot: this.usersRoot,
      reliableSnapshotProvider: () => this.reliableRelayJournal.snapshot(),
      recentRollResultsProvider: () => this.snapshotRecentRollResults(),
      rollLogCompactionProvider: opts.rollLogCompactionProvider,
      diagnosticsFlushProvider: () => this.reproducibleEventLog.flush(),
      scheduledRunGate: () => this.getScheduledMaintenanceDeferReason("journal-compaction"),
      autoStart: opts.backgroundMaintenance !== false,
    });
    this.assetCleanup = new AssetCleanupService({
      dataRoot: this.dataRoot,
      usersRoot: this.usersRoot,
      scheduledRunGate: () => this.getScheduledMaintenanceDeferReason("asset-cleanup"),
      autoStart: opts.backgroundMaintenance !== false,
    });
    this.vfsIntegrity = new VfsIntegrityService({
      dataRoot: this.dataRoot,
      usersRoot: this.usersRoot,
      scheduledRunGate: () => this.getScheduledMaintenanceDeferReason("vfs-integrity"),
      autoStart: opts.backgroundMaintenance !== false,
    });
    this.productionDiagnosticUnsubscribe = subscribeProductionDiagnostics(() => {
      this.scheduleDebugStateFlush();
    });
    this.transferThrottle = new SharedTokenBucket("file+mirror", (details) => {
      this.recordDebug("transfer:wait", details);
    });
    this.transferThrottle.setRate(this.getServerTransferBytesPerSecond());
    this.diagnosticReportLoadPromise = this.initializeConnectionDiagnosticReportStore();

    // Handle HTTP upgrade on both ports (noServer mode)
    opts.playerServer.on("upgrade", (req, socket, head) => {
      this.handleUpgrade(req, socket, head, "player", opts);
    });
    opts.gmServer.on("upgrade", (req, socket, head) => {
      this.handleUpgrade(req, socket, head, "gm", opts);
    });

    // Listen for queue messages from SessionStore EventEmitter
    opts.sessionStore.on("handoutNamesChanged", this.onHandoutNamesChanged);
    opts.sessionStore.on("message", (userId: string, payload: string, meta?: QueueDeliveryMeta) => {
      this.pushToUser(userId, payload, meta);
    });

    // Heartbeat ping every 30 seconds
    this.pingInterval = setInterval(() => this.heartbeat(), 30000);
    try { (this.pingInterval as any).unref?.(); } catch {}

    this.queueRetryInterval = setInterval(() => {
      this.retryUnacknowledgedQueueMessages();
      this.retryUnacknowledgedReliableRelays();
    }, WS_QUEUE_RETRY_TICK_MS);
    try { (this.queueRetryInterval as any).unref?.(); } catch {}

    // A one-second, unref'ed probe gives diagnostics a low-cost view of event-loop
    // delay and process CPU without running a profiler in production.
    this.diagnosticsProbeExpectedAt = Date.now() + 1000;
    this.diagnosticsProbeInterval = setInterval(() => this.sampleDiagnosticsProbe(), 1000);
    try { (this.diagnosticsProbeInterval as any).unref?.(); } catch {}

    this.recordDebug("runtime:server-start", {
      startedAt: this.serviceStartedAt,
      processId: process.pid,
      nodeVersion: process.version,
      restoredTimelineEvents,
      restoredControlledShutdown: this.restoredShutdownState,
      playerPort: this.playerPort,
      gmPort: this.gmPort,
    });

    console.log("[websocket] Service initialized on player and GM ports");
  }

  private recordDebug(event: string, details?: Record<string, unknown>) {
    const timelineEntry = recordProductionDiagnostic(event, details || {});
    this.reproducibleEventLog.recordDiagnostic(event, details || {});
    const entry: Record<string, unknown> = timelineEntry ? {
      ts: timelineEntry.ts,
      iso: timelineEntry.iso,
      event: timelineEntry.event,
      eventId: timelineEntry.eventId,
      category: timelineEntry.category,
      severity: timelineEntry.severity,
      correlationId: timelineEntry.correlationId,
      ...timelineEntry.details,
    } : {
      ts: Date.now(),
      iso: new Date().toISOString(),
      event,
    };
    this.debugTrace.push(entry);
    if (this.debugTrace.length > WebSocketService.DEBUG_TRACE_LIMIT) {
      this.debugTrace.splice(0, this.debugTrace.length - WebSocketService.DEBUG_TRACE_LIMIT);
    }
    this.scheduleDebugStateFlush();
  }

  private reproducibleIdentity(client: WsClient): ReproducibleIdentity {
    return {
      username: client.username || client.userId,
      userId: client.userId,
      connectionId: client.connectionId,
      browsertag: client.browsertag,
      roomId: client.activeGameName,
      isGM: !!client.isGM || client.activeGameIsGM === true,
      port: client.port,
    };
  }

  private recordAppMessageRegistryDecision(
    authorization: ReturnType<typeof authorizeRealtimeRelay>,
    client: WsClient,
    recipient: unknown,
    reliable: boolean,
    payloadBytes: number,
  ): void {
    if (!authorization.inspected) return;
    const metrics = this.appMessageRegistryMetrics;
    metrics.inspected += 1;
    const payloadType = String(authorization.payloadType || "unknown");
    if (authorization.registryStatus === "accepted") {
      metrics.validated += 1;
      metrics.byType[payloadType] = (metrics.byType[payloadType] || 0) + 1;
      if (authorization.allowed) metrics.authorized += 1;
      else metrics.authorizationRejected += 1;
      if (authorization.legacyVersionDefaulted) metrics.legacyVersionDefaulted += 1;
      if (authorization.legacyTypeInferred) metrics.legacyTypeInferred += 1;
      return;
    }

    metrics.registryRejected += 1;
    const code = String(authorization.code || "APP_MESSAGE_UNKNOWN");
    metrics.byRejectionCode[code] = (metrics.byRejectionCode[code] || 0) + 1;
    const rejection = {
      ts: Date.now(),
      reliable,
      username: client.username,
      userId: client.userId,
      recipient: String(recipient || "").trim(),
      payloadBytes,
      code,
      reason: authorization.reason || "",
      schemaError: authorization.schemaError || "",
      appId: authorization.appId || "",
      channel: authorization.channel || "",
      payloadType,
      registryId: authorization.registryId || "",
      messageVersion: authorization.messageVersion || 0,
      maxBytes: authorization.maxBytes || 0,
    };
    metrics.recentRejections.push(rejection);
    if (metrics.recentRejections.length > 120) {
      metrics.recentRejections.splice(0, metrics.recentRejections.length - 120);
    }
    this.recordDebug("relay:registry-rejected", rejection);
  }

  private getAppMessageRegistryDebugState() {
    return {
      ...getAppMessageRegistrySnapshot(),
      metrics: {
        ...this.appMessageRegistryMetrics,
        byType: { ...this.appMessageRegistryMetrics.byType },
        byRejectionCode: { ...this.appMessageRegistryMetrics.byRejectionCode },
        recentRejections: this.appMessageRegistryMetrics.recentRejections.slice(-120),
      },
    };
  }

  private sampleDiagnosticsProbe(): void {
    const now = Date.now();
    const lagMs = Math.max(0, now - this.diagnosticsProbeExpectedAt);
    this.lastEventLoopLagMs = lagMs;
    this.diagnosticsProbeExpectedAt = now + 1000;
    this.eventLoopLagSamples.push(lagMs);
    if (this.eventLoopLagSamples.length > 120) {
      this.eventLoopLagSamples.splice(0, this.eventLoopLagSamples.length - 120);
    }
    if (lagMs >= 250) {
      const stallStartedAt = now - lagMs;
      const overlapping = new Set<string>();
      for (const operation of this.activeServerOperations.values()) {
        if (operation.startedAt <= now) overlapping.add(operation.label);
      }
      for (const operation of this.recentServerOperations) {
        if (operation.startedAt <= now && operation.endedAt >= stallStartedAt) overlapping.add(operation.label);
      }
      this.eventLoopLagPeaks.push({
        at: now,
        lagMs: Math.round(lagMs),
        operations: Array.from(overlapping).slice(0, 12),
      });
      if (this.eventLoopLagPeaks.length > 60) {
        this.eventLoopLagPeaks.splice(0, this.eventLoopLagPeaks.length - 60);
      }
      const publicFileQueue = getPublicFileOperationQueueState();
      const webSocketFileQueue = getWebSocketFileOperationQueueState();
      this.recordDebug("runtime:event-loop-stall", {
        lagMs: Math.round(lagMs),
        operations: Array.from(overlapping).slice(0, 12),
        publicFileActive: publicFileQueue.active,
        publicFileQueued: publicFileQueue.queued,
        webSocketFileActive: webSocketFileQueue.active,
        webSocketFileQueued: webSocketFileQueue.queued,
        internalFileActive: this.internalFileHttpActive,
        internalFileQueued: this.internalFileHttpQueue.length,
        rollActive: this.internalRollHttpActive,
        rollQueued: this.internalRollHttpQueue.length,
        pendingRollResults: this.pendingRollResults.size,
      });
      this.markRealtimePressure(Math.max(5000, Math.min(30000, Math.round(lagMs * 2))), "event-loop-lag");
    }

    this.auditUnacknowledgedRollResults(now);

    const elapsedMicros = Math.max(1, (now - this.diagnosticsCpuSampleAt) * 1000);
    const currentCpu = process.cpuUsage();
    const usedMicros = Math.max(0,
      (currentCpu.user - this.diagnosticsCpuUsage.user) +
      (currentCpu.system - this.diagnosticsCpuUsage.system)
    );
    this.diagnosticsCpuPercent = Math.round((usedMicros / elapsedMicros) * 1000) / 10;
    this.diagnosticsCpuUsage = currentCpu;
    this.diagnosticsCpuSampleAt = now;
  }

  private startServerOperation(label: string): () => void {
    const id = ++this.serverOperationSequence;
    const startedAt = Date.now();
    const normalizedLabel = String(label || "unknown").slice(0, 120);
    this.activeServerOperations.set(id, { label: normalizedLabel, startedAt });
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      this.activeServerOperations.delete(id);
      const endedAt = Date.now();
      const durationMs = Math.max(0, endedAt - startedAt);
      if (durationMs < 50) return;
      this.recentServerOperations.push({ label: normalizedLabel, startedAt, endedAt, durationMs });
      if (this.recentServerOperations.length > 160) {
        this.recentServerOperations.splice(0, this.recentServerOperations.length - 160);
      }
    };
  }

  private markRealtimePressure(durationMs: number, reason: string): void {
    const until = Date.now() + Math.max(250, durationMs);
    if (until > this.realtimePressureUntil) this.realtimePressureUntil = until;
    this.realtimePressureActivations += 1;
    if (!this.internalFileHttpPressure) {
      this.setInternalFileHttpPressure(true, reason);
    }
    this.updateInternalFileHttpPressure();
  }

  private markRealtimeRollPressure(scope: ResourceScope): void {
    const roomId = this.resourceIsolation.normalizeScope(scope).roomId;
    const until = Date.now() + 2500;
    this.realtimePressureByRoom.set(roomId, Math.max(until, this.realtimePressureByRoom.get(roomId) || 0));
    this.realtimePressureActivations += 1;
    const wakeTimer = setTimeout(() => {
      if ((this.realtimePressureByRoom.get(roomId) || 0) <= Date.now()) {
        this.realtimePressureByRoom.delete(roomId);
      }
      this.drainInternalFileHttpQueue();
    }, 2550);
    try { (wakeTimer as any).unref?.(); } catch {}
  }

  private isRealtimePressureActive(now = Date.now(), roomId?: string): boolean {
    if (now < this.realtimePressureUntil) return true;
    if (!roomId) return false;
    const normalizedRoom = this.normalizeResourcePart(roomId, "__lobby__");
    const roomUntil = this.realtimePressureByRoom.get(normalizedRoom) || 0;
    if (roomUntil > now) return true;
    if (roomUntil) this.realtimePressureByRoom.delete(normalizedRoom);
    return false;
  }

  private percentileNumber(values: number[], ratio: number): number {
    const sorted = values.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    if (!sorted.length) return 0;
    const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1));
    return Math.round(sorted[index] * 10) / 10;
  }

  private getRuntimeDiagnosticState() {
    const memory = process.memoryUsage();
    return {
      startedAt: this.serviceStartedAt,
      uptimeMs: Math.max(0, Date.now() - this.serviceStartedAt),
      nodeVersion: process.version,
      processId: process.pid,
      buildId: String(process.env.TSIM_BUILD_ID || process.env.APP_BUILD_ID || process.env.npm_package_version || ""),
      cpuPercent: this.diagnosticsCpuPercent,
      memory: {
        rssBytes: memory.rss,
        heapUsedBytes: memory.heapUsed,
        heapTotalBytes: memory.heapTotal,
        externalBytes: memory.external,
      },
      eventLoopLag: {
        currentMs: this.eventLoopLagSamples.length ? this.eventLoopLagSamples[this.eventLoopLagSamples.length - 1] : 0,
        p95Ms: this.percentileNumber(this.eventLoopLagSamples, 0.95),
        maxMs: this.eventLoopLagSamples.length ? Math.max(...this.eventLoopLagSamples) : 0,
        samples: this.eventLoopLagSamples.length,
        recentPeaks: this.eventLoopLagPeaks.slice(-20),
      },
      operations: {
        active: Array.from(this.activeServerOperations.values()).slice(0, 20).map((operation) => ({
          label: operation.label,
          ageMs: Math.max(0, Date.now() - operation.startedAt),
        })),
        recentSlow: this.recentServerOperations.slice(-30),
      },
      reliableRelay: this.reliableRelayJournal.getState(),
      stateConsistency: this.stateConsistency.getState(),
      internalHttp: {
        sessionChecks: { ...this.directSessionStateMetrics },
        userListInFlight: this.internalUserListInFlight.size,
        userListCoalesced: this.internalUserListCoalesced,
        pools: Array.from(this.internalHttpAgents.entries()).map(([key, agent]) => ({
          key,
          activeSockets: Object.values(agent.sockets || {}).reduce(
            (sum: number, sockets: any) => sum + (Array.isArray(sockets) ? sockets.length : 0),
            0
          ),
          freeSockets: Object.values(agent.freeSockets || {}).reduce(
            (sum: number, sockets: any) => sum + (Array.isArray(sockets) ? sockets.length : 0),
            0
          ),
          queuedRequests: Object.values(agent.requests || {}).reduce(
            (sum: number, requests: any) => sum + (Array.isArray(requests) ? requests.length : 0),
            0
          ),
        })),
      },
    };
  }

  private getConnectionDiagnosticState(currentClient?: WsClient) {
    const now = Date.now();
    const activeClients = Array.from(this.clients.values()).filter((item) => !item.disconnected);
    const realClients = activeClients.filter((item) => !item.diagnosticSynthetic);
    const syntheticClients = activeClients.filter((item) => item.diagnosticSynthetic);
    const uniqueUsers = new Set(activeClients.map((item) => this.aliasKey(item.username)).filter(Boolean));
    const realUsers = new Set(realClients.map((item) => this.aliasKey(item.username)).filter(Boolean));
    const syntheticUsers = new Set(syntheticClients.map((item) => this.aliasKey(item.username)).filter(Boolean));
    const gmUsers = new Set(activeClients.filter((item) => item.isGM).map((item) => this.aliasKey(item.username)).filter(Boolean));
    const nonGmUsers = new Set(activeClients.filter((item) => !item.isGM).map((item) => this.aliasKey(item.username)).filter(Boolean));
    const realGmUsers = new Set(realClients.filter((item) => item.isGM).map((item) => this.aliasKey(item.username)).filter(Boolean));
    const realNonGmUsers = new Set(realClients.filter((item) => !item.isGM).map((item) => this.aliasKey(item.username)).filter(Boolean));
    const syntheticGmUsers = new Set(syntheticClients.filter((item) => item.isGM).map((item) => this.aliasKey(item.username)).filter(Boolean));
    const syntheticNonGmUsers = new Set(syntheticClients.filter((item) => !item.isGM).map((item) => this.aliasKey(item.username)).filter(Boolean));
    const currentKey = currentClient ? this.aliasKey(currentClient.username) : "";
    const currentSockets = currentKey
      ? activeClients.filter((item) => this.aliasKey(item.username) === currentKey)
      : [];
    const tagCounts = new Map<string, number>();
    for (const item of activeClients) {
      const tag = String(item.browsertag || "").trim();
      if (!tag) continue;
      const key = `${this.aliasKey(item.username)}|${item.port}|${tag}`;
      tagCounts.set(key, Number(tagCounts.get(key) || 0) + 1);
    }
    const totalBufferedBytes = activeClients.reduce((sum, item) => sum + Number((item.ws as any).bufferedAmount || 0), 0);
    const maxBufferedBytes = activeClients.reduce((max, item) => Math.max(max, Number((item.ws as any).bufferedAmount || 0)), 0);
    return {
      total: activeClients.length,
      open: activeClients.filter((item) => item.ws.readyState === WebSocket.OPEN).length,
      subscribed: activeClients.filter((item) => item.subscribed).length,
      unsubscribed: activeClients.filter((item) => !item.subscribed).length,
      authenticatedUsers: uniqueUsers.size,
      realAuthenticatedUsers: realUsers.size,
      syntheticUsers: syntheticUsers.size,
      syntheticSockets: syntheticClients.length,
      gmUsers: gmUsers.size,
      nonGmUsers: nonGmUsers.size,
      hasThreePlayersAndGm: gmUsers.size >= 1 && nonGmUsers.size >= 3,
      realHasThreePlayersAndGm: realGmUsers.size >= 1 && realNonGmUsers.size >= 3,
      syntheticHasThreePlayersAndGm: syntheticGmUsers.size >= 1 && syntheticNonGmUsers.size >= 3,
      byPort: {
        player: activeClients.filter((item) => item.port === "player").length,
        gm: activeClients.filter((item) => item.port === "gm").length,
      },
      emptyBrowserTags: activeClients.filter((item) => !String(item.browsertag || "").trim()).length,
      duplicateBrowserTags: Array.from(tagCounts.values()).filter((count) => count > 1).length,
      staleConnections: activeClients.filter((item) => now - Number(item.lastPing || item.connectedAt || now) > 65000).length,
      bufferedConnections: activeClients.filter((item) => Number((item.ws as any).bufferedAmount || 0) > 0).length,
      totalBufferedBytes,
      maxBufferedBytes,
      currentUser: {
        sockets: currentSockets.length,
        open: currentSockets.filter((item) => item.ws.readyState === WebSocket.OPEN).length,
        subscribed: currentSockets.filter((item) => item.subscribed).length,
        browserTags: new Set(currentSockets.map((item) => String(item.browsertag || "").trim()).filter(Boolean)).size,
        maxBufferedBytes: currentSockets.reduce((max, item) => Math.max(max, Number((item.ws as any).bufferedAmount || 0)), 0),
        oldestConnectionMs: currentSockets.length
          ? Math.max(...currentSockets.map((item) => Math.max(0, now - Number(item.connectedAt || now))))
          : 0,
      },
    };
  }

  private getClientProductionTimeline(client: WsClient) {
    const snapshot = getProductionDiagnosticTimeline({
      limit: client.isGM ? 180 : 100,
      since: Date.now() - 30 * 60 * 1000,
      username: client.isGM ? undefined : client.username,
    });
    if (client.isGM) return snapshot;
    const ownUsername = this.aliasKey(client.username);
    return {
      ...snapshot,
      events: snapshot.events.map((entry) => {
        const ownEvent = !entry.username || this.aliasKey(entry.username) === ownUsername;
        const details = { ...(entry.details || {}) } as Record<string, unknown>;
        for (const key of ["remoteIp", "path", "target", "clientKey", "aliases", "userId", "username", "browsertag"]) {
          delete details[key];
        }
        return {
          ...entry,
          username: ownEvent ? entry.username : "",
          browsertag: ownEvent ? entry.browsertag : "",
          connectionId: ownEvent ? entry.connectionId : "",
          details,
        };
      }),
    };
  }

  private getDiagnosticScenarioOwner(client: WsClient): string {
    return `${client.port}|${this.aliasKey(client.username || client.userId)}`;
  }

  private getDiagnosticScenarioPublicState(client?: WsClient, state = this.diagnosticScenario) {
    if (!state) {
      return {
        active: false,
        supported: true,
      };
    }
    const now = Date.now();
    return {
      active: state.stoppedAt === 0 && now < state.expiresAt,
      supported: true,
      id: state.id,
      runId: state.runId,
      ownerMatches: client ? state.owner === this.getDiagnosticScenarioOwner(client) : undefined,
      startedAt: state.startedAt,
      expiresAt: state.expiresAt,
      stoppedAt: state.stoppedAt,
      stopReason: state.stopReason,
      remainingMs: state.stoppedAt ? 0 : Math.max(0, state.expiresAt - now),
      actorUsers: 4,
      actorSockets: state.actors.filter((actor) => !actor.disconnected).length,
      roles: {
        gm: 1,
        players: 3,
        appsPerUser: 2,
      },
      metrics: { ...state.metrics },
      recentRolls: state.recentRolls.slice(-20),
    };
  }

  private createDiagnosticSyntheticClient(
    state: DiagnosticScenarioState,
    username: string,
    role: "gm" | "player",
    app: "skokk" | "map",
    port: "player" | "gm"
  ): WsClient {
    const now = Date.now();
    const ws: any = {
      readyState: WebSocket.OPEN,
      bufferedAmount: 0,
      send: (data: any, callback?: (error?: Error) => void) => {
        if (ws.readyState !== WebSocket.OPEN) {
          if (callback) callback(new Error("DIAGNOSTIC_SYNTHETIC_CLOSED"));
          return;
        }
        const bytes = getRawDataByteLength(data);
        state.metrics.syntheticMessagesReceived += 1;
        state.metrics.syntheticBytesReceived += bytes;
        try {
          const parsed = JSON.parse(Buffer.isBuffer(data) ? data.toString("utf8") : String(data || ""));
          if (parsed && parsed.type === "RELAY") state.metrics.relayDeliveries += 1;
          if (parsed && parsed.type === "DIAGNOSTIC_SCENARIO_ROLL_WITNESS") {
            state.metrics.rollWitnessDeliveries += 1;
          }
        } catch {
          // Binary and non-JSON frames are still counted by byte size.
        }
        if (callback) callback();
      },
      ping: () => {},
      close: () => { ws.readyState = WebSocket.CLOSED; },
      terminate: () => { ws.readyState = WebSocket.CLOSED; },
    };
    const client: WsClient = {
      ws,
      connectionId: `diagnostic-${state.id}-${role}-${app}`,
      userId: username,
      username,
      aliases: new Set<string>(),
      browsertag: `diagnostic-${state.id}-${role}-${app}`,
      isGM: role === "gm",
      port,
      lastPing: now,
      remoteIp: "diagnostic-synthetic",
      connectedAt: now,
      relayTokens: WS_RELAY_BURST,
      relayLastRefill: now,
      messageTokens: WS_MESSAGE_BURST,
      messageLastRefill: now,
      sessionCookie: "",
      subscribed: true,
      diagnosticSynthetic: true,
      diagnosticScenarioRunId: state.runId,
      diagnosticRole: role,
      activeGameName: `__diagnostics__:${state.runId}`,
    };
    this.clients.set(ws, client);
    this.registerClientAlias(client, username);
    return client;
  }

  private startDiagnosticScenario(client: WsClient, runIdValue: string, durationValue?: number) {
    if (client.diagnosticSynthetic) {
      return { success: false, error: "DIAGNOSTIC_SCENARIO_FORBIDDEN", scenario: null };
    }
    const owner = this.getDiagnosticScenarioOwner(client);
    if (this.diagnosticScenario) {
      if (this.diagnosticScenario.owner !== owner) {
        return {
          success: false,
          error: "DIAGNOSTIC_SCENARIO_BUSY",
          scenario: this.getDiagnosticScenarioPublicState(client),
        };
      }
      this.stopDiagnosticScenario("owner-restarted", owner);
    }
    const now = Date.now();
    const runId = String(runIdValue || `run-${now}`)
      .replace(/[^a-zA-Z0-9._-]/g, "-")
      .slice(0, 40) || `run-${now}`;
    const durationMs = Math.max(
      WS_DIAGNOSTIC_SCENARIO_MIN_MS,
      Math.min(WS_DIAGNOSTIC_SCENARIO_MAX_MS, Math.round(Number(durationValue) || 30000))
    );
    const id = `${(++this.diagnosticScenarioSequence).toString(36)}-${createHash("sha256")
      .update(`${owner}|${runId}|${now}`)
      .digest("hex")
      .slice(0, 10)}`;
    const state: DiagnosticScenarioState = {
      id,
      runId,
      owner,
      startedAt: now,
      expiresAt: now + durationMs,
      stoppedAt: 0,
      stopReason: "",
      actors: [],
      actorUsers: [],
      timer: null,
      relaySequence: 0,
      fileSequence: 0,
      rollSequence: 0,
      lastRelayAt: 0,
      lastFileAt: 0,
      lastRollAt: 0,
      metrics: {
        syntheticMessagesReceived: 0,
        syntheticBytesReceived: 0,
        relayAttempts: 0,
        relayCompleted: 0,
        relayFailed: 0,
        relayDeliveries: 0,
        fileSubmitted: 0,
        fileCompleted: 0,
        fileFailed: 0,
        rollQueueSubmitted: 0,
        rollQueueCompleted: 0,
        rollQueueFailed: 0,
        realRollsObserved: 0,
        realRollsResolved: 0,
        realRollErrors: 0,
        realRollResponsesSent: 0,
        rollWitnessDeliveries: 0,
        controlRollWitnessDeliveries: 0,
      },
      recentRolls: [],
    };
    const actorDefinitions: Array<{ suffix: string; role: "gm" | "player" }> = [
      { suffix: "gm", role: "gm" },
      { suffix: "p1", role: "player" },
      { suffix: "p2", role: "player" },
      { suffix: "p3", role: "player" },
    ];
    for (const definition of actorDefinitions) {
      const username = `__vdiag_${id}_${definition.suffix}`;
      state.actorUsers.push(username);
      state.actors.push(this.createDiagnosticSyntheticClient(
        state,
        username,
        definition.role,
        "skokk",
        definition.role === "gm" ? "gm" : "player"
      ));
      state.actors.push(this.createDiagnosticSyntheticClient(state, username, definition.role, "map", "player"));
    }
    this.diagnosticScenario = state;
    state.timer = setInterval(() => this.runDiagnosticScenarioTick(state), 50);
    try { (state.timer as any).unref?.(); } catch {}
    this.recordDebug("diagnosticScenario:start", {
      id: state.id,
      runId: state.runId,
      owner: state.owner,
      durationMs,
      actorUsers: 4,
      actorSockets: state.actors.length,
    });
    this.runDiagnosticScenarioTick(state);
    return {
      success: true,
      scenario: this.getDiagnosticScenarioPublicState(client, state),
    };
  }

  private runDiagnosticScenarioTick(state: DiagnosticScenarioState): void {
    if (this.diagnosticScenario !== state || state.stoppedAt) return;
    const now = Date.now();
    if (now >= state.expiresAt) {
      this.stopDiagnosticScenario("expired", state.owner);
      return;
    }
    if (now - state.lastRelayAt >= 125) {
      state.lastRelayAt = now;
      const sequence = ++state.relaySequence;
      const sender = state.actors[(sequence - 1) % state.actors.length];
      const recipient = state.actorUsers[sequence % state.actorUsers.length];
      const payload = JSON.stringify({
        protocol: "vellum-map-overlay-v1",
        appId: "connection-diagnostics",
        channel: "synthetic-map-state",
        type: "token-state",
        runId: state.runId,
        sequence,
        padding: "m".repeat(768),
      });
      state.metrics.relayAttempts += 1;
      void this.onMessage(sender, Buffer.from(JSON.stringify({
        type: "RELAY",
        recipient,
        payload,
      }), "utf8"), false).then(() => {
        state.metrics.relayCompleted += 1;
      }).catch(() => {
        state.metrics.relayFailed += 1;
      });
    }
    if (now - state.lastRollAt >= 180) {
      state.lastRollAt = now;
      const sequence = ++state.rollSequence;
      const actor = state.actors[(sequence - 1) % state.actors.length];
      state.metrics.rollQueueSubmitted += 1;
      void this.runInternalRollHttpTask(
        () => new Promise((resolve) => setTimeout(() => resolve(sequence), 24)),
        `diagnostic|${actor.username}`,
        this.getResourceScope(actor, "connection-diagnostics"),
      ).then(() => {
        state.metrics.rollQueueCompleted += 1;
      }).catch(() => {
        state.metrics.rollQueueFailed += 1;
      });
    }
    if (now - state.lastFileAt >= 350) {
      state.lastFileAt = now;
      const sequence = ++state.fileSequence;
      const actor = state.actors[(sequence - 1) % state.actors.length];
      state.metrics.fileSubmitted += 1;
      const meta = {
        kom: "FDOWNLOAD",
        path: "apps/catalog.json",
        clientKey: this.getInternalFileClientKey(actor),
        username: actor.username,
        origin: "diagnostic:server-actor",
        roomId: this.getClientResourceRoom(actor),
        appId: "connection-diagnostics",
        priority: sequence % 4 === 0 ? "normal" : "background",
        deadlineMs: 10000,
      };
      void this.runInternalFileHttpTask(async () => {
        if (this.legacyRoot) {
          await fs.promises.readFile(path.join(this.legacyRoot, "apps", "catalog.json"));
        } else {
          await new Promise((resolve) => setTimeout(resolve, 2));
        }
        return { status: 200, body: "OK" };
      }, meta).then(() => {
        state.metrics.fileCompleted += 1;
      }).catch(() => {
        state.metrics.fileFailed += 1;
      });
    }
  }

  private stopDiagnosticScenario(reason: string, owner?: string) {
    const state = this.diagnosticScenario;
    if (!state || (owner && state.owner !== owner)) return null;
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
    state.stoppedAt = Date.now();
    state.stopReason = String(reason || "stopped").slice(0, 80);
    this.diagnosticScenario = null;
    for (const actor of state.actors) {
      this.dropClient(actor, "diagnostic-scenario-stop");
    }
    const snapshot = this.getDiagnosticScenarioPublicState(undefined, state);
    this.recordDebug("diagnosticScenario:stop", {
      id: state.id,
      runId: state.runId,
      reason: state.stopReason,
      durationMs: Math.max(0, state.stoppedAt - state.startedAt),
      metrics: { ...state.metrics },
    });
    return snapshot;
  }

  private recordDiagnosticScenarioRollResult(
    pending: PendingRollResult,
    response: Record<string, unknown>,
    responseSent: boolean
  ): void {
    const state = this.diagnosticScenario;
    if (!state || pending.client.diagnosticSynthetic || state.stoppedAt) return;
    const isError = Boolean(response && response.error);
    state.metrics.realRollsObserved += 1;
    if (isError) state.metrics.realRollErrors += 1;
    else state.metrics.realRollsResolved += 1;
    if (responseSent) state.metrics.realRollResponsesSent += 1;
    const expression = String(pending.expression || "");
    const markerMatch = expression.match(/VDIAG-[A-Z0-9-]+/i);
    const marker = markerMatch ? markerMatch[0].toUpperCase() : "";
    const entry = {
      at: Date.now(),
      durationMs: Math.max(0, Date.now() - pending.createdAt),
      expressionHash: createHash("sha256").update(expression, "utf8").digest("hex").slice(0, 16),
      marker,
      error: String(response && response.error || "").slice(0, 100),
      responseSent,
    };
    state.recentRolls.push(entry);
    if (state.recentRolls.length > 40) state.recentRolls.splice(0, state.recentRolls.length - 40);
    for (const actor of state.actors) {
      this.safeSendJson(actor.ws, {
        type: "DIAGNOSTIC_SCENARIO_ROLL_WITNESS",
        runId: state.runId,
        at: entry.at,
        durationMs: entry.durationMs,
        expressionHash: entry.expressionHash,
        marker: entry.marker,
        error: entry.error,
        responseSent: entry.responseSent,
      }, "diagnostic:scenario-roll-witness");
    }
    for (const controlClient of this.clients.values()) {
      if (controlClient.ws === pending.client.ws || controlClient.diagnosticSynthetic) continue;
      if (controlClient.disconnected || controlClient.disconnecting) continue;
      if (this.aliasKey(controlClient.username) !== this.aliasKey(pending.client.username)) continue;
      if (!String(controlClient.browsertag || "").startsWith("diag-shadow-")) continue;
      if (this.safeSendJson(controlClient.ws, {
        type: "DIAGNOSTIC_SCENARIO_ROLL_WITNESS",
        runId: state.runId,
        at: entry.at,
        durationMs: entry.durationMs,
        expressionHash: entry.expressionHash,
        marker: entry.marker,
        error: entry.error,
        responseSent: entry.responseSent,
      }, "diagnostic:scenario-roll-control-witness")) {
        state.metrics.controlRollWitnessDeliveries += 1;
      }
    }
  }

  private emptyQueueDeliveryMetric(): Record<string, number> {
    return {
      pushes: 0,
      candidateSockets: 0,
      openSockets: 0,
      sentSockets: 0,
      noMatch: 0,
      sendShortfall: 0,
    };
  }

  private recordQueueDelivery(aliases: string[], details: Record<string, number>, payload: string): void {
    for (const key of Object.keys(this.queueDeliveryTotals)) {
      this.queueDeliveryTotals[key] = Number(this.queueDeliveryTotals[key] || 0) + Number(details[key] || 0);
    }
    const identityKeys = Array.from(new Set(aliases.map((value) => this.aliasKey(value)).filter(Boolean)));
    for (const identity of identityKeys) {
      if (!this.queueDeliveryByIdentity.has(identity) && this.queueDeliveryByIdentity.size >= WS_DIAGNOSTIC_IDENTITY_METRIC_LIMIT) {
        const oldestIdentity = this.queueDeliveryByIdentity.keys().next().value;
        if (oldestIdentity) this.queueDeliveryByIdentity.delete(oldestIdentity);
      }
      const metric = this.queueDeliveryByIdentity.get(identity) || this.emptyQueueDeliveryMetric();
      for (const key of Object.keys(metric)) {
        metric[key] = Number(metric[key] || 0) + Number(details[key] || 0);
      }
      this.queueDeliveryByIdentity.set(identity, metric);
    }
    this.queueDeliveryRecent.push({
      at: Date.now(),
      identityKeys,
      candidateSockets: Number(details.candidateSockets || 0),
      openSockets: Number(details.openSockets || 0),
      sentSockets: Number(details.sentSockets || 0),
      noMatch: Number(details.noMatch || 0) > 0,
      sendShortfall: Number(details.sendShortfall || 0) > 0,
      marker: String(payload || "").match(/VDIAG-[A-Z0-9-]+/i)?.[0]?.slice(0, 100) || "",
    });
    if (this.queueDeliveryRecent.length > 120) {
      this.queueDeliveryRecent.splice(0, this.queueDeliveryRecent.length - 120);
    }
  }

  private getQueueDeliveryDiagnosticState(currentClient?: WsClient) {
    const currentKey = currentClient ? this.aliasKey(currentClient.username) : "";
    return {
      totals: { ...this.queueDeliveryTotals },
      currentUser: { ...(currentKey && this.queueDeliveryByIdentity.get(currentKey) || this.emptyQueueDeliveryMetric()) },
      currentUserRecent: this.queueDeliveryRecent
        .filter((item: any) => currentKey && Array.isArray(item.identityKeys) && item.identityKeys.includes(currentKey))
        .slice(-30)
        .map((item: any) => ({
          at: item.at,
          candidateSockets: item.candidateSockets,
          openSockets: item.openSockets,
          sentSockets: item.sentSockets,
          noMatch: item.noMatch,
          sendShortfall: item.sendShortfall,
          marker: item.marker,
        })),
    };
  }

  private getRollCorrelationDiagnosticState(currentClient?: WsClient) {
    const now = Date.now();
    this.pruneRecentRollResults(now);
    const currentKey = currentClient ? this.aliasKey(currentClient.username) : "";
    const currentPending = currentKey
      ? Array.from(this.pendingRollResults).filter((item) => this.aliasKey(item.client.username) === currentKey)
      : [];
    return {
      pending: this.pendingRollResults.size,
      cachedResults: this.recentRollResults.size,
      currentUserCachedResults: currentKey
        ? Array.from(this.recentRollResults.values()).filter((item) => item.recoveryOwner === currentKey).length
        : 0,
      currentUserPending: currentPending.length,
      oldestPendingMs: this.pendingRollResults.size
        ? Math.max(...Array.from(this.pendingRollResults).map((item) => Math.max(0, now - item.createdAt)))
        : 0,
      currentUserOldestPendingMs: currentPending.length
        ? Math.max(...currentPending.map((item) => Math.max(0, now - item.createdAt)))
        : 0,
      totals: { ...this.rollCorrelationTotals },
    };
  }

  private scheduleDebugStateFlush() {
    if (!this.debugStateFilePath || this.shuttingDown) return;
    this.debugStateDirty = true;
    if (this.debugFlushTimer || this.debugFlushPromise) {
      this.debugPersistenceMetrics.coalesced += 1;
      return;
    }
    this.debugPersistenceMetrics.scheduled += 1;
    const jitterMs = WS_DEBUG_STATE_FLUSH_JITTER_MS > 0
      ? Math.floor(Math.random() * (WS_DEBUG_STATE_FLUSH_JITTER_MS + 1))
      : 0;
    const scheduledDelayMs = this.getDebugStateFlushDelayMs() + jitterMs;
    this.debugPersistenceMetrics.lastScheduledDelayMs = scheduledDelayMs;
    this.debugFlushTimer = setTimeout(() => {
      this.debugFlushTimer = null;
      void this.flushDebugStateNow();
    }, scheduledDelayMs);
    try { (this.debugFlushTimer as any).unref?.(); } catch {}
  }

  private getRealOpenClientCount(): number {
    let count = 0;
    for (const client of this.clients.values()) {
      if (!client.diagnosticSynthetic && client.ws.readyState === WebSocket.OPEN) count += 1;
    }
    return count;
  }

  private getScheduledMaintenanceDeferReason(
    requestingService?: "journal-compaction" | "asset-cleanup" | "vfs-integrity",
  ): string {
    if (this.shuttingDown || this.draining) return "controlled-shutdown";

    const maintenanceServices = [
      { name: "journal-compaction", service: this.journalCompaction },
      { name: "asset-cleanup", service: this.assetCleanup },
      { name: "vfs-integrity", service: this.vfsIntegrity },
    ];
    const otherMaintenanceRunning = maintenanceServices.some(({ name, service }) => (
      name !== requestingService && service?.getState().running
    ));
    if (otherMaintenanceRunning) return "other-maintenance-running";

    const realOpenClients = this.getRealOpenClientCount();
    if (realOpenClients >= 1) return `active-session:${realOpenClients}-clients`;

    const recentUserOperationAgeMs = Number(getRecentUserOperationAgeMs?.(Date.now()));
    const userOperationWindowMs = Math.max(1_000, Number(RECENT_USER_OPERATION_WINDOW_MS) || 60_000);
    if (Number.isFinite(recentUserOperationAgeMs) && recentUserOperationAgeMs <= userOperationWindowMs) {
      return `recent-user-operation:${Math.round(recentUserOperationAgeMs)}ms`;
    }

    const publicFiles = getPublicFileOperationQueueState();
    const webSocketFiles = getWebSocketFileOperationQueueState();
    const interactiveWork = (
      this.pendingRollResults.size
      + this.internalRollHttpQueue.length
      + this.internalRollHttpActive
      + this.rollHttpInFlight.size
      + this.internalFileHttpQueue.length
      + this.internalFileHttpActive
      + Math.max(0, Number(publicFiles.queued) || 0)
      + Math.max(0, Number(publicFiles.active) || 0)
      + Math.max(0, Number(webSocketFiles.queued) || 0)
      + Math.max(0, Number(webSocketFiles.active) || 0)
      + this.uploadSessions.size
      + this.fileListInFlight.size
    );
    if (interactiveWork > 0) return `interactive-work:${interactiveWork}`;
    if (this.isRealtimePressureActive(Date.now())) return "realtime-pressure";
    if (this.lastEventLoopLagMs >= 250) return `event-loop-lag:${Math.round(this.lastEventLoopLagMs)}ms`;
    if (this.debugFlushPromise) return "diagnostic-persistence";
    return "";
  }

  private getDebugStateFlushDelayMs(): number {
    const activeSession = this.getRealOpenClientCount() >= 2;
    const underPressure = this.isRealtimePressureActive(Date.now()) || this.lastEventLoopLagMs >= 250;
    const previousDurationMs = Math.max(
      this.debugPersistenceMetrics.lastDurationMs,
      this.debugPersistenceMetrics.lastWriteDurationMs,
    );
    let delayMs = WS_DEBUG_STATE_FLUSH_MS;
    if (activeSession || underPressure) delayMs = Math.max(delayMs, WS_DEBUG_STATE_BUSY_FLUSH_MS);
    if (previousDurationMs > delayMs) {
      delayMs = Math.min(WS_DEBUG_STATE_MAX_BACKOFF_MS, previousDurationMs);
    }
    return delayMs;
  }

  private async flushDebugStateNow(): Promise<void> {
    if (!this.debugStateFilePath) return;
    if (this.debugFlushTimer) {
      clearTimeout(this.debugFlushTimer);
      this.debugFlushTimer = null;
    }
    if (this.debugFlushPromise) {
      const inFlight = this.debugFlushPromise;
      this.debugStateDirty = true;
      this.debugPersistenceMetrics.coalesced += 1;
      // The owning flush records the failure. A coalesced caller must not
      // inherit the raw rejection and turn an orderly shutdown into an
      // unhandled promise rejection.
      try { await inFlight; } catch {}
      return;
    }
    // This snapshot is diagnostic, not game state. Avoid competing with app,
    // map and sheet files in libuv's filesystem pool during an active session.
    if (!this.shuttingDown && this.getRealOpenClientCount() > 0) {
      this.debugStateDirty = true;
      this.debugPersistenceMetrics.deferredForActiveSessions += 1;
      this.scheduleDebugStateFlush();
      return;
    }
    if (!this.debugStateDirty && !this.shuttingDown) return;

    this.debugStateDirty = false;
    const startedAt = Date.now();
    this.debugFlushStartedAt = startedAt;
    let serialized: string;
    const serializeStartedAt = Date.now();
    try {
      serialized = JSON.stringify(this.getDebugState({
        timelineLimit: WS_DEBUG_STATE_PERSISTED_TIMELINE_LIMIT,
        recentEventLimit: WS_DEBUG_STATE_PERSISTED_RECENT_LIMIT,
      }));
    } catch (error) {
      this.recordDebugPersistenceError(error, startedAt);
      this.debugFlushStartedAt = 0;
      return;
    }
    const serializeDurationMs = Date.now() - serializeStartedAt;
    this.debugPersistenceMetrics.lastSerializeDurationMs = serializeDurationMs;
    this.debugPersistenceMetrics.maxSerializeDurationMs = Math.max(
      this.debugPersistenceMetrics.maxSerializeDurationMs,
      serializeDurationMs
    );

    const bytes = Buffer.byteLength(serialized, "utf8");
    this.debugPersistenceMetrics.writeAttempts += 1;
    this.debugPersistenceMetrics.lastBytes = bytes;
    this.debugPersistenceMetrics.maxBytes = Math.max(this.debugPersistenceMetrics.maxBytes, bytes);
    const writeStartedAt = Date.now();
    const writePromise = (async () => {
      if (!this.debugStateDirectoryReady) {
        await fs.promises.mkdir(path.dirname(this.debugStateFilePath!), { recursive: true });
        this.debugStateDirectoryReady = true;
      }
      await writeFileAtomically({
        targetPath: this.debugStateFilePath!,
        transactionRoot: path.dirname(this.debugStateFilePath!),
        buffer: Buffer.from(serialized, "utf8"),
        expectedSize: bytes,
        recordDiagnostics: false,
        priority: "background",
      });
    })();
    this.debugFlushPromise = writePromise;

    try {
      await writePromise;
      this.debugPersistenceMetrics.writes += 1;
      this.debugPersistenceMetrics.lastSuccessAt = Date.now();
    } catch (error) {
      this.debugStateDirectoryReady = false;
      this.recordDebugPersistenceError(error, startedAt);
    } finally {
      const writeDurationMs = Date.now() - writeStartedAt;
      this.debugPersistenceMetrics.lastWriteDurationMs = writeDurationMs;
      this.debugPersistenceMetrics.maxWriteDurationMs = Math.max(
        this.debugPersistenceMetrics.maxWriteDurationMs,
        writeDurationMs
      );
      const durationMs = Date.now() - startedAt;
      this.debugPersistenceMetrics.lastDurationMs = durationMs;
      this.debugPersistenceMetrics.maxDurationMs = Math.max(
        this.debugPersistenceMetrics.maxDurationMs,
        durationMs
      );
      this.debugFlushPromise = null;
      this.debugFlushStartedAt = 0;
      if (this.debugStateDirty && !this.shuttingDown) {
        this.scheduleDebugStateFlush();
      }
    }
  }

  private recordDebugPersistenceError(error: unknown, startedAt: number): void {
    const durationMs = Date.now() - startedAt;
    this.debugPersistenceMetrics.errors += 1;
    this.debugPersistenceMetrics.lastErrorAt = Date.now();
    this.debugPersistenceMetrics.lastError = error instanceof Error ? error.message : String(error);
    this.debugPersistenceMetrics.lastDurationMs = durationMs;
    this.debugPersistenceMetrics.maxDurationMs = Math.max(
      this.debugPersistenceMetrics.maxDurationMs,
      durationMs
    );
  }

  private compactWatchdogProbeGroup(group: any) {
    const source = group && typeof group === "object" ? group : {};
    return {
      healthy: source.healthy === true,
      skipped: source.skipped === true,
      reason: String(source.reason || "").slice(0, 320),
      probes: (Array.isArray(source.probes) ? source.probes : []).slice(0, 8).map((probe: any) => ({
        url: String(probe && probe.url || "").slice(0, 240),
        ok: probe && probe.ok === true,
        statusCode: Number(probe && probe.statusCode) || 0,
        elapsedMs: Number(probe && probe.elapsedMs) || 0,
        status: String(probe && probe.status || "").slice(0, 80),
        error: String(probe && probe.error || "").slice(0, 320),
        processId: Number(probe && probe.processId) || 0,
        startedAt: Number(probe && probe.startedAt) || 0,
      })),
    };
  }

  private compactWatchdogEvent(item: any) {
    const source = item && typeof item === "object" ? item : {};
    return {
      id: String(source.id || "").slice(0, 100),
      sequence: Number(source.sequence) || 0,
      at: Number(source.at) || 0,
      target: String(source.target || "").slice(0, 32),
      type: String(source.type || "").slice(0, 80),
      attempt: Number(source.attempt) || 0,
      reason: String(source.reason || "").slice(0, 320),
      error: String(source.error || "").slice(0, 1000),
      pid: Number(source.pid) || 0,
      processExited: source.processExited === true,
      matchedPids: (Array.isArray(source.matchedPids) ? source.matchedPids : [])
        .slice(0, 32).map((pid: unknown) => Number(pid) || 0).filter(Boolean),
      code: source.code === null ? null : (Number.isFinite(Number(source.code)) ? Number(source.code) : null),
      signal: String(source.signal || "").slice(0, 80),
      lifetimeMs: Number(source.lifetimeMs) || 0,
      outageStartedAt: Number(source.outageStartedAt) || 0,
      outageDurationMs: Number(source.outageDurationMs) || 0,
      stdoutLog: source.stdoutLog ? path.basename(String(source.stdoutLog)) : "",
      stderrLog: source.stderrLog ? path.basename(String(source.stderrLog)) : "",
      probes: this.compactWatchdogProbeGroup({ probes: source.probes }).probes,
    };
  }

  private async getWatchdogDiagnosticState(): Promise<Record<string, unknown>> {
    const now = Date.now();
    if (!this.watchdogStateFilePath) {
      return { available: false, readAt: now, error: "watchdog-state-not-configured" };
    }
    if (this.watchdogStateCache && now - this.watchdogStateCache.readAt < 2000) {
      return this.watchdogStateCache.value;
    }
    if (this.watchdogStateReadPromise) return this.watchdogStateReadPromise;

    const readPromise = (async () => {
      try {
        const stat = await fs.promises.stat(this.watchdogStateFilePath!);
        if (stat.size > 2 * 1024 * 1024) throw new Error("watchdog state exceeds 2 MiB");
        const parsed = JSON.parse(await fs.promises.readFile(this.watchdogStateFilePath!, "utf8"));
        const lastTickAt = Number(parsed && parsed.lastTickAt) || 0;
        const checkIntervalMs = Number(parsed && parsed.config && parsed.config.checkIntervalMs) || 10000;
        const value = {
          available: true,
          readAt: Date.now(),
          stateUpdatedAt: Number(parsed && parsed.now) || 0,
          watchdogStartedAt: Number(parsed && parsed.startedAt) || 0,
          lastTickAt,
          stale: !lastTickAt || Date.now() - lastTickAt > Math.max(30000, checkIntervalMs * 4),
          tsimFailureSince: Number(parsed && parsed.tsimFailureSince) || 0,
          tsimOutageSince: Number(parsed && parsed.tsimOutageSince) || 0,
          lastTsimRestartAt: Number(parsed && parsed.lastTsimRestartAt) || 0,
          lastTsimRestartReason: String(parsed && parsed.lastTsimRestartReason || "").slice(0, 320),
          restartAttempts: {
            tsim: Number(parsed && parsed.restartAttempts && parsed.restartAttempts.tsim) || 0,
            caddy: Number(parsed && parsed.restartAttempts && parsed.restartAttempts.caddy) || 0,
          },
          lastTsimProbe: this.compactWatchdogProbeGroup(parsed && parsed.lastTsimProbe),
          healthEvents: (Array.isArray(parsed && parsed.healthEvents) ? parsed.healthEvents : [])
            .slice(-120).map((event: any) => this.compactWatchdogEvent(event)),
        };
        this.watchdogStateCache = { readAt: Date.now(), value };
        return value;
      } catch (error) {
        const value = {
          available: false,
          readAt: Date.now(),
          error: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500),
        };
        this.watchdogStateCache = { readAt: Date.now(), value };
        return value;
      } finally {
        this.watchdogStateReadPromise = null;
      }
    })();
    this.watchdogStateReadPromise = readPromise;
    return readPromise;
  }

  private getPersistenceDiagnosticState() {
    let rollLog: unknown = null;
    try {
      rollLog = this.rollLogDiagnosticsProvider ? this.rollLogDiagnosticsProvider() : null;
    } catch (error) {
      rollLog = {
        error: error instanceof Error ? error.message : String(error),
      };
    }
    return {
      rollLog,
      websocketDebug: {
        enabled: Boolean(this.debugStateFilePath),
        flushIntervalMs: WS_DEBUG_STATE_FLUSH_MS,
        busyFlushIntervalMs: WS_DEBUG_STATE_BUSY_FLUSH_MS,
        maximumBackoffMs: WS_DEBUG_STATE_MAX_BACKOFF_MS,
        flushJitterMs: WS_DEBUG_STATE_FLUSH_JITTER_MS,
        persistedTimelineLimit: WS_DEBUG_STATE_PERSISTED_TIMELINE_LIMIT,
        persistedRecentEventLimit: WS_DEBUG_STATE_PERSISTED_RECENT_LIMIT,
        timerScheduled: this.debugFlushTimer !== null,
        flushInFlight: this.debugFlushPromise !== null,
        currentFlushDurationMs: this.debugFlushStartedAt > 0 ? Date.now() - this.debugFlushStartedAt : 0,
        dirty: this.debugStateDirty,
        ...this.debugPersistenceMetrics,
      },
      connectionDiagnosticReports: {
        enabled: Boolean(this.diagnosticReportStorePath),
        ready: this.diagnosticReportStorageReady,
        loading: !this.diagnosticReportStorageReady && !this.diagnosticReportStorageLoadError,
        loadError: this.diagnosticReportStorageLoadError,
        directory: this.diagnosticReportStorePath || "",
        retained: this.connectionDiagnosticReports.length,
        limit: WebSocketService.DIAGNOSTIC_REPORT_LIMIT,
        ...this.diagnosticReportPersistenceMetrics,
      },
    };
  }

  private incrementRelayBucket(bucket: Record<string, number>, key: unknown, amount = 1) {
    const normalized = String(key || "").trim() || "unknown";
    bucket[normalized] = (bucket[normalized] || 0) + amount;
  }

  private relayBucketSnapshot(bucket: Record<string, number>): Record<string, number> {
    const entries = Object.entries(bucket).sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return a[0].localeCompare(b[0]);
    });
    return Object.fromEntries(entries);
  }

  private normalizeResourcePart(value: unknown, fallback: string): string {
    const normalized = String(value == null ? "" : value)
      .trim()
      .toLocaleLowerCase("en-US")
      .replace(/[^a-z0-9._:/-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 120);
    return normalized || fallback;
  }

  private getClientResourceRoom(client?: WsClient): string {
    return this.normalizeResourcePart(client?.activeGameName, "__lobby__");
  }

  private getClientMatrixIdentity(client: WsClient, roomId?: unknown): ClientMatrixIdentity {
    return {
      connectionId: client.connectionId,
      userId: client.userId,
      username: client.username,
      roomId: this.normalizeResourcePart(
        roomId === undefined ? client.activeGameName : roomId,
        "__lobby__",
      ),
      isGM: !!client.isGM || client.activeGameIsGM === true || isKeeperUsername(client.username),
      browsertag: client.browsertag,
      connectedAt: client.connectedAt,
    };
  }

  private canReadClientMatrix(client: WsClient): boolean {
    return !!(
      client &&
      (
        client.activeGameIsGM === true ||
        (client.port === "gm" && client.isGM) ||
        isKeeperUsername(client.username)
      )
    );
  }

  private getClientMatrixSnapshot(requester: WsClient) {
    const roomId = this.getClientResourceRoom(requester);
    const snapshot = this.clientMatrixMetrics.snapshot(roomId);
    const activeClients = Array.from(this.clients.values()).filter((candidate) => (
      !candidate.diagnosticSynthetic &&
      !candidate.disconnected &&
      !candidate.disconnecting &&
      this.getClientResourceRoom(candidate) === roomId
    ));
    const pendingRollAcks = new Map<string, number>();
    for (const cached of this.recentRollResults.values()) {
      if (
        cached.acknowledgedAt ||
        !cached.lastSentAt ||
        this.normalizeResourcePart(cached.roomId, "__lobby__") !== roomId
      ) continue;
      const key = this.aliasKey(cached.username);
      pendingRollAcks.set(key, (pendingRollAcks.get(key) || 0) + 1);
    }

    return {
      ...snapshot,
      serverStartedAt: this.serviceStartedAt,
      rows: snapshot.rows.map((row) => {
        const matches = activeClients.filter(
          (candidate) => this.aliasKey(candidate.username || candidate.userId) === row.id,
        );
        const pendingQueueAcks = matches.reduce(
          (total, candidate) => total + this.getQueueDeliveryAttempts(candidate).size,
          0,
        );
        const bufferedBytes = matches.reduce(
          (total, candidate) => total + Math.max(0, Number((candidate.ws as any).bufferedAmount || 0)),
          0,
        );
        return {
          ...row,
          online: matches.length > 0,
          activeConnections: matches.length,
          subscribedConnections: matches.filter((candidate) => candidate.subscribed).length,
          pendingAcks: pendingQueueAcks + (pendingRollAcks.get(row.id) || 0),
          bufferedBytes,
        };
      }),
    };
  }

  private setActiveGameForUser(client: WsClient, gameName: unknown, activeGameIsGM: boolean): string {
    const normalizedGame = this.normalizeResourcePart(gameName, "__lobby__");
    const loginKey = this.aliasKey(client.username || client.userId);
    const updatedClients: WsClient[] = [];
    for (const candidate of this.clients.values()) {
      if (this.aliasKey(candidate.username || candidate.userId) === loginKey) {
        const previousGame = this.getClientResourceRoom(candidate);
        candidate.activeGameName = normalizedGame;
        candidate.activeGameIsGM = activeGameIsGM;
        updatedClients.push(candidate);
        if (!candidate.diagnosticSynthetic) {
          this.clientMatrixMetrics.move(
            this.getClientMatrixIdentity(candidate),
            previousGame,
          );
        }
      }
    }
    for (const candidate of updatedClients) {
      this.replayNewlyEligibleReliableRelays(candidate, "active-game-changed");
    }
    return normalizedGame;
  }

  private getResourceScope(client: WsClient | undefined, appId: unknown, roomId?: unknown): ResourceScope {
    const activeRoom = this.getClientResourceRoom(client);
    const declaredRoom = this.normalizeResourcePart(roomId, activeRoom);
    return {
      roomId: activeRoom !== "__lobby__" ? activeRoom : declaredRoom,
      appId: this.normalizeResourcePart(appId, "unknown"),
    };
  }

  private getRelayResourceScope(client: WsClient, payload: unknown): ResourceScope {
    try {
      const parsed = parseCocAppRelay(payload);
      if (parsed) {
        const inner = parsed.payload || {};
        const roomId = inner.gameId || inner.gameName || inner.roomId || inner.room || inner.campaignId;
        return this.getResourceScope(client, parsed.appId || parsed.channel || "coc-app-relay", roomId);
      }
    } catch {
      // Invalid envelopes are rejected by the authorization layer below.
    }
    const prefix = typeof payload === "string" ? payload.match(/^([A-Za-z0-9_-]+)[:|]/)?.[1] : "";
    return this.getResourceScope(client, prefix || "raw-relay");
  }

  private getFileResourceScope(client: WsClient, msg: Record<string, any>): ResourceScope {
    const origin = String(msg?.fileOrigin || "websocket:file").trim();
    const appId = origin.split(":", 1)[0] || "files";
    return this.getResourceScope(client, appId);
  }

  private getStreamResourceScope(client: WsClient, msg: Record<string, any>): ResourceScope {
    const metadata = msg?.metadata && typeof msg.metadata === "object" ? msg.metadata : {};
    const appId = metadata.appId || metadata.applicationId || metadata.sourceApp || msg.streamType || "video";
    const roomId = metadata.gameId || metadata.gameName || metadata.roomId || metadata.room;
    return this.getResourceScope(client, appId, roomId);
  }

  private classifyIsolatedMessage(client: WsClient, msg: ClientMessage): { resource: ResourceClass; scope: ResourceScope } | null {
    const type = String(msg?.type || "").toUpperCase();
    if (client.diagnosticSynthetic || type.startsWith("DIAGNOSTIC_")) {
      return {
        resource: "diagnostics",
        scope: this.getResourceScope(client, "connection-diagnostics"),
      };
    }
    if (type === "RELAY" || type === "RELIABLE_RELAY" || type === "RELIABLE_RELAY_RESUME" || type === "STATE_HASH_REPORT") {
      return {
        resource: "maps",
        scope: type === "RELIABLE_RELAY_RESUME"
          ? this.getResourceScope(client, "reliable-relay-resume")
          : type === "STATE_HASH_REPORT"
            ? this.getResourceScope(client, (msg as any).appId || "state-consistency", (msg as any).scopeId)
            : this.getRelayResourceScope(client, (msg as any).payload),
      };
    }
    if (type === "STREAM_START" || type === "STREAM_END") {
      return { resource: "video", scope: this.getStreamResourceScope(client, msg as any) };
    }
    if (type === "ROLL" || type.startsWith("ROLL_RESULT_")) {
      return {
        resource: "dice",
        scope: this.getResourceScope(client, (msg as any).system || "dice"),
      };
    }
    if (type.startsWith("FILE_") || type.startsWith("MIRROR_") || type.startsWith("TRANSFER_LIMITS_")) {
      return { resource: "files", scope: this.getFileResourceScope(client, msg as any) };
    }
    return null;
  }

  private rejectResourceMessage(
    client: WsClient,
    msg: ClientMessage,
    admission: { code?: string; retryAfterMs?: number; reason?: string },
  ): void {
    const code = admission.code || "RESOURCE_BUDGET_EXHAUSTED";
    const requestId = Number.isFinite(Number((msg as any).requestId)) ? Number((msg as any).requestId) : undefined;
    const retryAfterMs = Math.max(0, Number(admission.retryAfterMs) || 0);
    const details = { code, error: code, retryAfterMs, resourceReason: admission.reason || "budget" };
    if (msg.type === "RELIABLE_RELAY") {
      this.safeSendJson(client.ws, {
        type: "RELIABLE_RELAY_ACCEPTED",
        requestId,
        messageId: String(msg.messageId || ""),
        ...details,
      }, "maps:budget-rejected");
      return;
    }
    if (msg.type === "ROLL" && requestId !== undefined) {
      this.safeSendJson(client.ws, { type: "ROLL_RESULT", requestId, ...details }, "roll:budget-rejected");
      return;
    }
    this.safeSendJson(client.ws, {
      type: "ERROR",
      ...(requestId !== undefined ? { requestId } : {}),
      message: "The room or app resource budget is temporarily exhausted",
      ...details,
    }, "resource:budget-rejected");
  }

  private parseRelayEnvelope(payload: unknown): RelayEnvelopeDebugInfo {
    const fallback: RelayEnvelopeDebugInfo = {
      protocol: "raw",
      appId: "unknown",
      manifestUrl: "",
      channel: "unknown",
      payloadType: "unknown",
    };
    if (typeof payload !== "string") {
      return { ...fallback, protocol: typeof payload || "unknown" };
    }
    const text = payload.trim();
    if (!text) {
      return fallback;
    }
    const cocPrefix = "COC_APP_RELAY:";
    if (text.startsWith(cocPrefix)) {
      if (!WS_RELAY_DEBUG_DETAIL) {
        return { ...fallback, protocol: "COC_APP_RELAY" };
      }
      try {
        const envelope = JSON.parse(text.slice(cocPrefix.length));
        const innerPayload = envelope && envelope.payload;
        let payloadType = "unknown";
        if (innerPayload && typeof innerPayload === "object") {
          payloadType = String(innerPayload.type || "unknown").trim() || "unknown";
        } else if (typeof innerPayload === "string") {
          const prefix = innerPayload.match(/^([A-Za-z0-9_-]+)[:|]/);
          payloadType = prefix ? prefix[1] : "string";
        }
        return {
          protocol: "COC_APP_RELAY",
          appId: String(envelope?.appId || "unknown").trim() || "unknown",
          manifestUrl: String(envelope?.manifestUrl || "").trim(),
          channel: String(envelope?.channel || "unknown").trim() || "unknown",
          payloadType,
        };
      } catch {
        return { ...fallback, protocol: "COC_APP_RELAY", payloadType: "parse-error" };
      }
    }
    const prefix = text.match(/^([A-Z0-9_]+):/);
    return {
      ...fallback,
      protocol: prefix ? prefix[1] : "raw-string",
      payloadType: prefix ? prefix[1] : "string",
    };
  }

  private recordRelayFanout(
    client: WsClient,
    recipient: string,
    payloadBytes: number,
    relayWireBytes: number,
    broadcastRelay: boolean,
    delivered: number,
    envelope: RelayEnvelopeDebugInfo,
  ) {
    const mode = broadcastRelay ? "broadcast" : "direct";
    const wireBytes = relayWireBytes;
    this.relayFanout.total += 1;
    this.relayFanout.payloadBytes += payloadBytes;
    this.relayFanout.wireBytes += wireBytes;
    this.relayFanout.maxPayloadBytes = Math.max(this.relayFanout.maxPayloadBytes, payloadBytes);
    this.relayFanout.maxWireBytes = Math.max(this.relayFanout.maxWireBytes, wireBytes);
    this.relayFanout[mode] += 1;
    this.relayFanout.delivered += delivered;
    if (delivered === 0) {
      this.relayFanout.noRecipients += 1;
    }
    this.relayFanout.maxFanout = Math.max(this.relayFanout.maxFanout, delivered);
    this.incrementRelayBucket(this.relayFanout.bySender, client.username || client.userId);
    this.incrementRelayBucket(this.relayFanout.byRecipient, recipient || "unknown");
    this.incrementRelayBucket(this.relayFanout.byMode, mode);
    this.incrementRelayBucket(this.relayFanout.byProtocol, envelope.protocol);
    this.incrementRelayBucket(this.relayFanout.byAppId, envelope.appId);
    this.incrementRelayBucket(this.relayFanout.byChannel, envelope.channel);
    this.incrementRelayBucket(this.relayFanout.byPayloadType, envelope.payloadType);
    this.incrementRelayBucket(this.relayFanout.byFanout, String(delivered));
    this.relayFanout.recent.push({
      ts: Date.now(),
      from: client.userId,
      fromLogin: client.username,
      recipient: recipient || "unknown",
      mode,
      delivered,
      payloadBytes,
      wireBytes,
      ...envelope,
    });
    if (this.relayFanout.recent.length > 120) {
      this.relayFanout.recent.splice(0, this.relayFanout.recent.length - 120);
    }
    this.scheduleDebugStateFlush();
  }

  private getRelayFanoutDebugState() {
    return {
      total: this.relayFanout.total,
      payloadBytes: this.relayFanout.payloadBytes,
      wireBytes: this.relayFanout.wireBytes,
      maxPayloadBytes: this.relayFanout.maxPayloadBytes,
      maxWireBytes: this.relayFanout.maxWireBytes,
      broadcast: this.relayFanout.broadcast,
      direct: this.relayFanout.direct,
      delivered: this.relayFanout.delivered,
      noRecipients: this.relayFanout.noRecipients,
      maxFanout: this.relayFanout.maxFanout,
      bySender: this.relayBucketSnapshot(this.relayFanout.bySender),
      byRecipient: this.relayBucketSnapshot(this.relayFanout.byRecipient),
      byMode: this.relayBucketSnapshot(this.relayFanout.byMode),
      byProtocol: this.relayBucketSnapshot(this.relayFanout.byProtocol),
      byAppId: this.relayBucketSnapshot(this.relayFanout.byAppId),
      byChannel: this.relayBucketSnapshot(this.relayFanout.byChannel),
      byPayloadType: this.relayBucketSnapshot(this.relayFanout.byPayloadType),
      byFanout: this.relayBucketSnapshot(this.relayFanout.byFanout),
      recent: this.relayFanout.recent.slice(-120),
      detailEnabled: WS_RELAY_DEBUG_DETAIL,
    };
  }

  private canSetServerTransferLimit(client: WsClient): boolean {
    return !!(client && client.isGM && client.port === "gm");
  }

  private canReadConnectionDiagnosticReports(client: WsClient): boolean {
    return !!(client && isKeeperUsername(client.username));
  }

  private canReadConnectionDiagnosticReport(client: WsClient, storedReport: Record<string, any>): boolean {
    return this.canReadConnectionDiagnosticReports(client)
      && canKeeperReadUserDiagnostics(client.username, storedReport?.username);
  }

  private getServerTransferBytesPerSecond(): number {
    return this.transferLimitStore ? normalizeTransferBytesPerSecond(this.transferLimitStore.getServerBytesPerSecond()) : 0;
  }

  private getTransferLimitStatus(client: WsClient, requestId?: number) {
    const snapshot = this.transferLimitStore
      ? this.transferLimitStore.getSnapshot()
      : {
          scope: "file+mirror" as const,
          serverBytesPerSecond: 0,
          updatedAt: 0,
        };
    const payload: Record<string, unknown> = {
      type: "TRANSFER_LIMITS_STATUS",
      scope: "file+mirror",
      serverBytesPerSecond: normalizeTransferBytesPerSecond(snapshot.serverBytesPerSecond),
      updatedAt: Number(snapshot.updatedAt || 0) || 0,
      canSetServerCap: this.canSetServerTransferLimit(client) ? 1 : 0,
      modeLabel: "Global Shared",
    };
    if (typeof requestId === "number" && Number.isFinite(requestId)) {
      payload.requestId = requestId;
    }
    return payload;
  }

  private notifyTransferLimitsChanged(): void {
    for (const ws of this.clients.keys()) {
      const client = this.clients.get(ws);
      if (!client) continue;
      this.sendJson(ws, {
        ...this.getTransferLimitStatus(client),
        type: "TRANSFER_LIMITS_CHANGED",
      });
    }
  }

  private getRecommendedTransferChunkSize(requestedChunkSize: unknown): number {
    const requested = Math.max(1024, Math.min(Number(requestedChunkSize || 0) || (1024 * 1024), 4 * 1024 * 1024));
    const rate = this.getServerTransferBytesPerSecond();
    if (rate <= 0) {
      return requested;
    }
    return Math.max(1024, Math.min(requested, rate));
  }

  // --- Upgrade & auth ---

  private async handleUpgrade(
    req: IncomingMessage,
    socket: any,
    head: Buffer,
    port: "player" | "gm",
    opts: WebSocketServiceOptions
  ) {
    const upgradePath = (req.url || "/").split("?", 1)[0];
    if (upgradePath === "/api/entropy/agent") {
      return;
    }
    const browserPolicy = opts.browserRequestPolicy ?? getBrowserRequestPolicy();
    if (browserPolicy.evaluate(browserPolicy.wsFindings(req, upgradePath), req)) {
      this.refuseUpgrade(socket, 403, "Forbidden", "Browser origin or WebSocket path is not allowed");
      return;
    }
    if (req.headers.origin?.trim().toLowerCase() === "null" || req.headers["sec-fetch-site"] === "cross-site") {
      this.refuseUpgrade(socket, 403, "Forbidden", "Browser origin is not allowed");
      return;
    }
    if (this.draining || this.shuttingDown) {
      this.refuseUpgrade(socket, 503, "Service Unavailable", "Server restart in progress");
      return;
    }
    const remoteIp = getUpgradeRemoteIp(req);
    this.recordIpHealthEvent(remoteIp, "openAttempt");
    try {
      socket.on?.("error", () => {});
    } catch {
      // Ignore socket error-listener failures.
    }
    if (!this.consumeUpgradeToken(remoteIp)) {
      this.wsCounters.refusedUpgradeRate += 1;
      if (this.getIpThrottle(remoteIp).multiplier < 1) {
        this.wsCounters.ipThrottledUpgrades += 1;
      }
      this.recordDebug("connection:refused:upgrade-rate", { remoteIp, port });
      this.refuseUpgrade(socket, 429, "Too Many Requests", "Retry later");
      return;
    }
    if (this.clients.size >= WS_MAX_CONNECTIONS_TOTAL) {
      this.wsCounters.refusedConnectionCap += 1;
      this.recordIpHealthEvent(remoteIp, "refused");
      this.recordDebug("connection:refused:total-cap", {
        remoteIp,
        port,
        connections: this.clients.size,
        max: WS_MAX_CONNECTIONS_TOTAL,
      });
      this.refuseUpgrade(socket, 503, "Service Unavailable", "WebSocket connection limit reached");
      return;
    }
    // Capture raw session cookie for internal HTTP proxying
    const cookies = cookie.parse(req.headers.cookie || "");
    const cookieName = this.network && port === "gm" ? "tsim.admin.sid" : "tsim.sid";
    const rawSessionCookie = cookies[cookieName] || "";

    const sessionInfo = await parseSessionFromUpgrade(
      req,
      opts.sessionSecret,
      opts.httpSessionStore, cookieName
    );

    if (!sessionInfo) {
      this.recordIpHealthEvent(remoteIp, "refused");
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    // GM port requires GM session
    if ((port === "gm" && !sessionInfo.isGM) || (this.network && port === "player" && sessionInfo.isGM)) {
      this.recordIpHealthEvent(remoteIp, "refused");
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }

    const cap = this.checkConnectionCaps(remoteIp, sessionInfo.username || sessionInfo.userId);
    if (!cap.allowed) {
      this.wsCounters.refusedConnectionCap += 1;
      this.recordIpHealthEvent(remoteIp, "refused");
      if (cap.reason === "ip-fair-share") {
        this.wsCounters.ipThrottledUpgrades += 1;
      }
      this.recordDebug("connection:refused:cap", {
        remoteIp,
        username: sessionInfo.username,
        reason: cap.reason,
        count: cap.count,
        max: cap.max,
      });
      this.refuseUpgrade(socket, 503, "Service Unavailable", "WebSocket connection limit reached");
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.onConnection(ws, sessionInfo, port, rawSessionCookie, remoteIp, getUpgradeBrowserTag(req));
    });
  }

  // --- Connection lifecycle ---

  private onConnection(
    ws: WebSocket,
    sessionInfo: { userId: string; username: string; isGM: boolean; sessionId?: string },
    port: "player" | "gm",
    sessionCookie: string,
    remoteIp: string,
    provisionalBrowserTag: string
  ) {
    const now = Date.now();
    const connectionId = `ws-${now.toString(36)}-${(++this.connectionSequence).toString(36)}`;
    const loginKey = this.aliasKey(sessionInfo.username || sessionInfo.userId);
    const activePeer = Array.from(this.clients.values()).find((candidate) => (
      this.aliasKey(candidate.username || candidate.userId) === loginKey && candidate.activeGameName
    ));
    const activeGameContext = typeof getActiveGameContext === "function"
      ? getActiveGameContext(sessionInfo.username)
      : null;
    this.recordIpHealthEvent(remoteIp, "accepted");
    const client: WsClient = {
      ws,
      connectionId,
      userId: sessionInfo.userId,
      username: sessionInfo.username,
      aliases: new Set<string>(),
      browsertag: "",
      provisionalBrowserTag,
      isGM: sessionInfo.isGM,
      port,
      lastPing: now,
      remoteIp,
      connectedAt: now,
      relayTokens: WS_RELAY_BURST,
      relayLastRefill: now,
      messageTokens: WS_MESSAGE_BURST,
      messageLastRefill: now,
      sessionCookie,
      sessionId: sessionInfo.sessionId,
      subscribed: false,
      queueDeliveryAttempts: new Map(),
      activeGameName: activeGameContext?.name || activePeer?.activeGameName || "__lobby__",
      activeGameIsGM: activeGameContext
        ? activeGameContext.isGM === true
        : activePeer?.activeGameIsGM === true,
      protocolCompatibility: negotiateClientCompatibility(
        null,
        WS_SERVER_CAPABILITIES,
        WS_SERVER_APP_PROTOCOLS,
      ),
    };
    this.clients.set(ws, client);
    this.clientMatrixMetrics.connect(this.getClientMatrixIdentity(client), now);
    this.reproducibleEventLog.recordConnection("open", this.reproducibleIdentity(client), {
      connections: this.clients.size,
      isGM: sessionInfo.isGM,
      port,
    });
    this.recordDebug("connection:open", {
      connectionId,
      userId: sessionInfo.userId,
      username: sessionInfo.username,
      isGM: sessionInfo.isGM,
      activeGameName: client.activeGameName,
      activeGameIsGM: client.activeGameIsGM,
      port,
      connections: this.clients.size,
    });

    // Pre-register in user lookup (may be updated by SUBSCRIBE)
    this.registerClientAlias(client, client.userId);
    this.registerClientAlias(client, client.username);
    // Some broken/half-loaded clients never reach SUBSCRIBE, so they never
    // provide a browsertag. Prune older empty-tag sockets here as well as on
    // SUBSCRIBE, otherwise a reload loop can leave many open pre-subscribe
    // sockets for the same login.
    this.dropDuplicateTabConnections(client);

    this.sendJson(ws, {
      type: "CONNECTED",
      userId: sessionInfo.userId,
      browsertag: "",
      connectionId,
      capabilities: WS_SERVER_CAPABILITIES,
      serverCapabilities: WS_SERVER_CAPABILITIES,
      protocol: {
        minimumVersion: WS_PROTOCOL_MINIMUM_VERSION,
        maximumVersion: WS_PROTOCOL_MAXIMUM_VERSION,
        currentVersion: WS_PROTOCOL_CURRENT_VERSION,
      },
      serverAppProtocols: WS_SERVER_APP_PROTOCOLS,
      relayLimits: { maxControlJsonBytes: WS_MAX_CONTROL_JSON_BYTES, maxRelayPayloadBytes: WS_MAX_RELAY_PAYLOAD_BYTES },
      reliableRelayEpoch: this.reliableRelayJournal.epoch,
      reliableRelayLatestSequence: this.reliableRelayJournal.getState().latestSequence,
      serverClock: serverMonotonicTime.stamp(),
    });

    console.log(
      `[websocket] Connected on ${port} port (${this.clients.size} total)`
    );

    ws.on("message", (data: RawData, isBinary: boolean) => {
      if (!client.diagnosticSynthetic) {
        this.clientMatrixMetrics.recordTraffic(
          this.getClientMatrixIdentity(client),
          "from-client",
          getRawDataByteLength(data),
        );
      }
      const handleMessage = () => this.onMessage(client, data, isBinary).catch(err => {
        console.error("[websocket] Message processing failed");
      });
      const handledByLab = this.deterministicNetworkLab?.dispatch({
        direction: "inbound",
        messageType: this.getNetworkLabMessageType(data, isBinary),
        connectionKey: `${client.port}:${client.username}`,
        context: "message",
        bytes: getRawDataByteLength(data),
      }, handleMessage);
      if (!handledByLab) handleMessage();
    });

    ws.on("close", () => {
      this.onDisconnect(client);
    });

    ws.on("error", (err) => {
      this.wsCounters.droppedError += 1;
      console.warn("[websocket] Client error");
      this.dropClient(client, "error", 1011);
    });

    ws.on("pong", () => {
      const receivedAt = Date.now();
      client.lastPing = receivedAt;
      if (!client.diagnosticSynthetic && client.heartbeatSentAt) {
        this.clientMatrixMetrics.recordLatency(
          this.getClientMatrixIdentity(client),
          Math.max(0, receivedAt - client.heartbeatSentAt),
          receivedAt,
        );
      }
      client.heartbeatSentAt = 0;
    });
    this.sendClientHeartbeatPing(client);

    const subscribeTimer = setTimeout(() => {
      if (!client.disconnected && !client.subscribed) {
        this.dropClient(client, "subscribe-timeout", 1001);
      }
    }, provisionalBrowserTag ? WS_PROVISIONAL_SUBSCRIBE_TIMEOUT_MS : WS_SUBSCRIBE_TIMEOUT_MS);
    try { (subscribeTimer as any).unref?.(); } catch {}
  }

  private onDisconnect(client: WsClient) {
    this.dropClient(client, "close");
  }

  private dropClient(client: WsClient, reason: string, closeCode?: number) {
    if (client.disconnected) {
      return;
    }
    client.disconnecting = true;
    client.disconnected = true;
    if (!client.diagnosticSynthetic) this.recordIpDrop(client, reason);
    if (!client.diagnosticSynthetic) {
      this.clientMatrixMetrics.disconnect(
        this.getClientMatrixIdentity(client),
        reason,
      );
    }

    this.clients.delete(client.ws);
    this.stateConsistency.removeConnection(client.connectionId);
    this.reproducibleEventLog.recordConnection("close", this.reproducibleIdentity(client), {
      reason,
      connections: this.clients.size,
    });
    this.recordDebug("connection:close", {
      connectionId: client.connectionId,
      userId: client.userId,
      username: client.username,
      port: client.port,
      remoteIp: client.remoteIp,
      reason,
      connections: this.clients.size,
    });
    this.unregisterAllClientAliases(client);
    this.shakeEntropyService?.disconnect(client.connectionId);
    this.removeSocketFromMirrorSubscriptions(client.ws);
    this.cancelQueuedInternalFileHttpForClient(this.getInternalFileClientKey(client), "CLIENT_DISCONNECTED");
    this.cancelPendingRollResultsForClient(client);

    // Clean up streams owned by this client
    for (const [streamId, stream] of this.streams) {
      if (stream.ownerConnectionId === client.connectionId) {
        this.broadcastToStreamRecipients(streamId, {
          type: "STREAM_END",
          streamId,
        });
        this.resourceIsolation.finishActive("video", stream);
        this.streams.delete(streamId);
      }
    }

    try {
      if (reason !== "close") {
        if (client.ws.readyState === WebSocket.OPEN) {
          client.ws.close(closeCode || 1011, reason.slice(0, 120));
          const terminateTimer = setTimeout(() => {
            try {
              if (client.ws.readyState !== WebSocket.CLOSED) {
                client.ws.terminate();
              }
            } catch {
              // Ignore forced-close failures.
            }
          }, 1000);
          try { (terminateTimer as any).unref?.(); } catch {}
        } else if (client.ws.readyState === WebSocket.CONNECTING) {
          client.ws.terminate();
        }
      }
    } catch {
      try { client.ws.terminate(); } catch {}
    }

    if (!client.diagnosticSynthetic) {
      console.log(
        `[websocket] Disconnected (${this.clients.size} remaining)`
      );
    }
  }

  // --- Message handling ---

  private ingestClientDiagnosticTimelineEvents(
    client: WsClient,
    batchIdValue: unknown,
    values: Array<Record<string, unknown>>,
  ): void {
    const batchId = String(batchIdValue || "").replace(/[^a-zA-Z0-9._:-]/g, "").slice(0, 100);
    let accepted = 0;
    let duplicates = 0;
    let rejected = 0;
    for (const value of (Array.isArray(values) ? values : []).slice(0, WS_MAX_CLIENT_TIMELINE_EVENTS)) {
      const event = String(value?.event || "").trim().slice(0, 120);
      if (!/^client:(websocket|roll):[a-z0-9:_-]+$/i.test(event)) {
        rejected += 1;
        continue;
      }
      const clientEventIdRaw = String(value?.id || value?.clientEventId || "")
        .replace(/[^a-zA-Z0-9._:-]/g, "")
        .slice(0, 120);
      if (!clientEventIdRaw) {
        rejected += 1;
        continue;
      }
      const clientEventId = `${this.aliasKey(client.username)}|${client.browsertag}|${clientEventIdRaw}`;
      const clientTimestamp = Number(value?.ts || value?.at || 0);
      const details = value?.details && typeof value.details === "object"
        ? value.details as Record<string, unknown>
        : {};
      const eventConnectionId = String(details.connectionId || client.connectionId || "").trim().slice(0, 120);
      const explicitCorrelationId = String(details.correlationId || "").trim().slice(0, 120);
      const rollReference = String(details.rollId || details.recoveryToken || "").trim().slice(0, 100);
      const correlationId = explicitCorrelationId || (rollReference
        ? (rollReference.startsWith("roll:") ? rollReference : `roll:${rollReference}`)
        : "");
      const recorded = recordProductionDiagnostic(event, {
        ...details,
        username: client.username,
        browsertag: client.browsertag,
        port: client.port,
        connectionId: eventConnectionId,
        reportingConnectionId: client.connectionId,
        clientTimestamp,
        receivedDelayMs: Number.isFinite(clientTimestamp) && clientTimestamp > 0
          ? Math.max(0, Date.now() - clientTimestamp)
          : 0,
      }, {
        source: "client",
        category: event.toLowerCase().startsWith("client:roll:") ? "roll" : "websocket",
        timestamp: clientTimestamp,
        clientEventId,
        correlationId,
      });
      if (recorded) accepted += 1;
      else duplicates += 1;
    }
    this.sendJson(client.ws, {
      type: "DIAGNOSTIC_TIMELINE_ACK",
      batchId,
      accepted,
      duplicates,
      rejected,
    });
  }

  private async onMessage(client: WsClient, data: RawData, isBinary: boolean) {
    if (client.disconnected || client.disconnecting) {
      return;
    }
    if (isBinary) {
      this.reproducibleEventLog.recordTraffic(
        "inbound",
        this.reproducibleIdentity(client),
        "binary-frame",
        getRawDataByteLength(data),
      );
      await this.routeBinaryFrame(client, data as Buffer);
      return;
    }

    let parsedMessage: unknown;
    try {
      parsedMessage = JSON.parse(data.toString());
    } catch {
      this.sendJson(client.ws, {
        type: "ERROR",
        code: "PARSE_ERROR",
        message: "Invalid JSON",
      });
      return;
    }
    if (!parsedMessage || typeof parsedMessage !== "object" || Array.isArray(parsedMessage)) {
      this.sendJson(client.ws, {
        type: "ERROR",
        code: "INVALID_MESSAGE",
        message: "WebSocket message must be a JSON object",
      });
      return;
    }
    const msg = parsedMessage as ClientMessage;

    const rawBytes = getRawDataByteLength(data);
    const lightweightTransportAck = msg.type === "RELIABLE_RELAY_ACK"
      || msg.type === "QUEUE_MESSAGE_ACK"
      || msg.type === "ROLL_RESULT_ACK"
      || msg.type === "SERVER_SHUTDOWN_ACK"
      || msg.type === "STREAM_END"
      || msg.type === "FILE_UPLOAD_FINISH"
      || msg.type === "MIRROR_FILE_PUT_FINISH"
      || msg.type === "DIAGNOSTIC_SCENARIO_STOP";
    const isolatedMessage = lightweightTransportAck ? null : this.classifyIsolatedMessage(client, msg);
    if (isolatedMessage) {
      const admission = this.resourceIsolation.admitRealtime(isolatedMessage.resource, isolatedMessage.scope, {
        messages: 1,
        bytes: rawBytes,
      });
      if (!admission.allowed) {
        this.wsCounters.resourceBudgetRejected += 1;
        if (!client.diagnosticSynthetic) {
          this.clientMatrixMetrics.recordLoss(
            this.getClientMatrixIdentity(client),
            `resource-budget-${isolatedMessage.resource}`,
            1,
            rawBytes,
          );
        }
        this.recordDebug("resourceIsolation:rejected", {
          resource: isolatedMessage.resource,
          roomId: admission.roomId,
          appId: admission.appId,
          code: admission.code,
          reason: admission.reason,
          retryAfterMs: admission.retryAfterMs,
          messageType: msg.type,
          bytes: rawBytes,
        });
        this.rejectResourceMessage(client, msg, admission);
        return;
      }
    } else if (!lightweightTransportAck && !this.consumeClientTokens(client, "message", 1, WS_MESSAGE_PER_SECOND, WS_MESSAGE_BURST)) {
      this.wsCounters.rateLimitedMessages += 1;
      if (!client.diagnosticSynthetic) {
        this.clientMatrixMetrics.recordLoss(
          this.getClientMatrixIdentity(client),
          "message-rate-limit",
          1,
          rawBytes,
        );
      }
      if (this.getIpThrottle(client.remoteIp).multiplier < 1) {
        this.wsCounters.ipThrottledMessages += 1;
      }
      this.sendJson(client.ws, {
        type: "ERROR",
        code: "RATE_LIMITED",
        message: "Too many WebSocket messages",
      });
      this.dropClient(client, "message-rate-limit", 1013);
      return;
    }
    if (rawBytes > WS_MAX_CONTROL_JSON_BYTES && !this.isLargeJsonCommandAllowed(msg)) {
      const rawMessage = msg as any;
      let relayMetadata: ReturnType<typeof parseCocAppRelay> = null;
      try {
        relayMetadata = parseCocAppRelay(rawMessage.payload);
      } catch {
        relayMetadata = null;
      }
      const oversizedMetadata = {
        username: client.username,
        connectionId: client.connectionId,
        messageType: String(msg.type || "").slice(0, 80),
        requestId: Math.max(0, Number(rawMessage.requestId) || 0),
        recipient: String(rawMessage.recipient || "").trim().slice(0, 120),
        messageId: String(rawMessage.messageId || "").trim().slice(0, 160),
        bytes: rawBytes,
        maxBytes: WS_MAX_CONTROL_JSON_BYTES,
        appId: String(relayMetadata?.appId || "").slice(0, 120),
        channel: String(relayMetadata?.channel || "").slice(0, 120),
        payloadType: String(relayMetadata?.payloadType || "").slice(0, 120),
        operationKind: String(relayMetadata?.payload?.kind || "").slice(0, 96),
        operationId: String(relayMetadata?.payload?.operationId || "").slice(0, 160),
      };
      this.wsCounters.rejectedOversizedMessage += 1;
      if (!client.diagnosticSynthetic) {
        this.clientMatrixMetrics.recordLoss(
          this.getClientMatrixIdentity(client),
          "message-too-large",
          1,
          rawBytes,
        );
      }
      this.recordDebug("websocket:message-too-large", oversizedMetadata);
      console.warn(
        "[websocket] Rejected oversized control message: "
        + `type=${oversizedMetadata.messageType || "unknown"} `
        + `bytes=${rawBytes}/${WS_MAX_CONTROL_JSON_BYTES}`
        + (oversizedMetadata.appId ? ` app=${oversizedMetadata.appId}` : "")
        + (oversizedMetadata.channel ? ` channel=${oversizedMetadata.channel}` : "")
        + (oversizedMetadata.payloadType ? ` payloadType=${oversizedMetadata.payloadType}` : ""),
      );
      this.sendJson(client.ws, {
        type: msg.type === "RELIABLE_RELAY" ? "RELIABLE_RELAY_ACCEPTED" : "ERROR",
        requestId: rawMessage.requestId,
        messageId: oversizedMetadata.messageId,
        code: "MESSAGE_TOO_LARGE",
        error: "MESSAGE_TOO_LARGE",
        bytes: rawBytes,
        maxBytes: WS_MAX_CONTROL_JSON_BYTES,
        message: "WebSocket control message is too large",
      });
      if (!client.subscribed || !relayMetadata || (msg.type !== "RELIABLE_RELAY" && msg.type !== "RELAY")) {
        this.dropClient(client, "message-too-large", 1009);
      }
      return;
    }
    if (this.draining && !WS_DRAIN_ALLOWED_MESSAGES.has(String(msg.type || ""))) {
      const requestId = Number((msg as any).requestId);
      this.sendJson(client.ws, {
        type: "SERVER_DRAINING",
        ...(Number.isFinite(requestId) ? { requestId } : {}),
        code: "SERVER_DRAINING",
        error: "SERVER_DRAINING",
        message: "Server restart in progress; retry after reconnect",
        retryAfterMs: WS_SHUTDOWN_RECONNECT_AFTER_MS,
        shutdownId: this.controlledShutdownState?.shutdownId || "",
      });
      this.recordDebug("runtime:operation-deferred-for-restart", {
        connectionId: client.connectionId,
        username: client.username,
        messageType: String(msg.type || ""),
        requestId: Number.isFinite(requestId) ? requestId : 0,
      });
      return;
    }

    this.recordReproducibleInbound(client, msg, rawBytes);

    switch (msg.type) {
      case "SUBSCRIBE": {
        if (msg.navn && msg.navn !== client.username) {
          console.warn("[websocket] SUBSCRIBE ignored non-account identity");
        }
        client.userId = client.username;
        this.registerClientAlias(client, client.username);
        client.browsertag = msg.browsertag || "";
        client.provisionalBrowserTag = undefined;
        client.protocolCompatibility = negotiateClientCompatibility(
          msg,
          WS_SERVER_CAPABILITIES,
          WS_SERVER_APP_PROTOCOLS,
        );
        const reconnectToken = String(msg.reconnectToken || "").trim();
        if (reconnectToken) {
          const verification = verifyShutdownReconnectToken(
            this.sessionSecret,
            reconnectToken,
            {
              username: client.username,
              sessionId: client.sessionId,
            },
          );
          client.reconnectVerification = verification.valid && verification.payload
            ? {
                accepted: true,
                shutdownId: verification.payload.shutdownId,
                issuedAt: verification.payload.issuedAt,
                expiresAt: verification.payload.expiresAt,
              }
            : {
                accepted: false,
                reason: verification.reason,
              };
          this.recordDebug(
            verification.valid ? "connection:shutdown-resume-accepted" : "connection:shutdown-resume-rejected",
            {
              connectionId: client.connectionId,
              username: client.username,
              shutdownId: verification.payload?.shutdownId || "",
              reason: verification.reason,
            },
          );
        } else {
          client.reconnectVerification = { accepted: false, reason: "not-supplied" };
        }
        client.subscribed = true;
        if (!client.diagnosticSynthetic) {
          this.clientMatrixMetrics.subscribe(this.getClientMatrixIdentity(client));
        }
        this.reproducibleEventLog.recordConnection("subscribe", this.reproducibleIdentity(client), {
          activeGame: client.activeGameName,
          protocolMode: client.protocolCompatibility.mode,
          protocolVersion: client.protocolCompatibility.protocol.selectedVersion,
          vellumVersion: client.protocolCompatibility.vellumVersion,
          buildId: client.protocolCompatibility.buildId,
        });
        this.dropDuplicateTabConnections(client);
        // Ensure WS client has an HTTP session entry so they appear in
        // sessionStore.has() / listNames().  Without this, WRITE messages
        // sent by non-SL keepers (GM on player port) with TO=ALL skip
        // WS-only recipients because resolveRecipients uses sessionStore.
        this.sessionStore.heartbeat(client.userId, {
          username: client.username,
          browsertag: client.browsertag,
          isActivity: false,
        });
        this.sendJson(client.ws, {
          type: "CONNECTED",
          userId: client.userId,
          browsertag: client.browsertag,
          chatDeviceKeys: true,
          chatReceipts: true,
          connectionId: client.connectionId,
          capabilities: client.protocolCompatibility.capabilities,
          serverCapabilities: WS_SERVER_CAPABILITIES,
          protocol: {
            minimumVersion: WS_PROTOCOL_MINIMUM_VERSION,
            maximumVersion: WS_PROTOCOL_MAXIMUM_VERSION,
            currentVersion: WS_PROTOCOL_CURRENT_VERSION,
          },
          protocolCompatibility: client.protocolCompatibility,
          serverAppProtocols: WS_SERVER_APP_PROTOCOLS,
          relayLimits: { maxControlJsonBytes: WS_MAX_CONTROL_JSON_BYTES, maxRelayPayloadBytes: WS_MAX_RELAY_PAYLOAD_BYTES },
          reliableRelayEpoch: this.reliableRelayJournal.epoch,
          reliableRelayLatestSequence: this.reliableRelayJournal.getState().latestSequence,
          reconnect: client.reconnectVerification,
          serverClock: serverMonotonicTime.stamp(),
        });
        this.sendJson(client.ws, {
          type: "FILE_PRESSURE",
          active: this.internalFileHttpPressure ? 1 : 0,
          reason: this.internalFileHttpPressure ? "current-state" : "none",
          queued: this.internalFileHttpQueue.length,
          retryAfterMs: this.internalFileHttpPressure ? 5000 : 0,
        });
        this.replayQueuedMessages(client);
        break;
      }

      case "COMPATIBILITY_UPDATE": {
        if (!client.subscribed) {
          this.sendJson(client.ws, {
            type: "COMPATIBILITY_UPDATED",
            requestId: msg.requestId,
            error: "COMPATIBILITY_NOT_SUBSCRIBED",
            reloadRequired: false,
          });
          break;
        }
        client.protocolCompatibility = negotiateClientCompatibility(
          msg,
          WS_SERVER_CAPABILITIES,
          WS_SERVER_APP_PROTOCOLS,
        );
        this.recordDebug("connection:compatibility-updated", {
          connectionId: client.connectionId,
          username: client.username,
          mode: client.protocolCompatibility.mode,
          selectedVersion: client.protocolCompatibility.protocol.selectedVersion,
          appProtocols: Object.keys(client.protocolCompatibility.appProtocols).length,
        });
        this.sendJson(client.ws, {
          type: "COMPATIBILITY_UPDATED",
          requestId: msg.requestId,
          capabilities: client.protocolCompatibility.capabilities,
          serverCapabilities: WS_SERVER_CAPABILITIES,
          protocolCompatibility: client.protocolCompatibility,
          serverAppProtocols: WS_SERVER_APP_PROTOCOLS,
          relayLimits: { maxControlJsonBytes: WS_MAX_CONTROL_JSON_BYTES, maxRelayPayloadBytes: WS_MAX_RELAY_PAYLOAD_BYTES },
          reloadRequired: false,
        });
        break;
      }

      case "DIAGNOSTIC_TIMELINE_EVENTS": {
        this.ingestClientDiagnosticTimelineEvents(client, msg.batchId, msg.events);
        break;
      }

      case "STREAM_START": {
        const existingStream = this.streams.get(msg.streamId);
        if (existingStream && existingStream.ownerConnectionId !== client.connectionId) {
          this.safeSendJson(client.ws, {
            type: "ERROR",
            code: "STREAM_ID_IN_USE",
            error: "STREAM_ID_IN_USE",
            message: "Stream ID is already active",
          }, "video:stream-id-in-use");
          break;
        }
        if (existingStream) {
          this.resourceIsolation.finishActive("video", existingStream);
          this.streams.delete(msg.streamId);
        }
        const streamScope = this.getStreamResourceScope(client, msg);
        const streamAdmission = this.resourceIsolation.tryStart("video", streamScope);
        if (!streamAdmission.allowed) {
          this.rejectResourceMessage(client, msg, streamAdmission);
          break;
        }
        const stream: StreamMetadata = {
          streamId: msg.streamId,
          streamType: msg.streamType,
          contentType: msg.contentType,
          senderId: client.userId,
          recipients: msg.recipients,
          metadata: msg.metadata || {},
          startedAt: msg.timestamp || Date.now(),
          roomId: streamAdmission.roomId,
          appId: streamAdmission.appId,
          ownerConnectionId: client.connectionId,
        };
        this.streams.set(msg.streamId, stream);

        // Notify recipients about the incoming stream
        const notification: StreamStartMsg = {
          type: "STREAM_START",
          streamId: stream.streamId,
          streamType: stream.streamType,
          contentType: stream.contentType,
          senderId: stream.senderId,
          metadata: stream.metadata,
          timestamp: stream.startedAt,
        };
        this.broadcastToStreamRecipients(msg.streamId, notification);
        console.log(
          "[websocket] Stream started"
        );
        break;
      }

      case "STREAM_END": {
        const stream = this.streams.get(msg.streamId);
        if (stream && stream.ownerConnectionId === client.connectionId) {
          this.broadcastToStreamRecipients(msg.streamId, {
            type: "STREAM_END",
            streamId: msg.streamId,
          });
          this.resourceIsolation.finishActive("video", stream);
          this.streams.delete(msg.streamId);
          console.log("[websocket] Stream ended");
        }
        break;
      }

      case "PING": {
        client.lastPing = Date.now();
        const receivedClock = serverMonotonicTime.stamp();
        const sentClock = serverMonotonicTime.stamp();
        this.sendJson(client.ws, {
          type: "PONG",
          requestId: msg.requestId,
          timeSyncId: String(msg.timeSyncId || ""),
          clientMonoMs: Number(msg.clientMonoMs) || 0,
          clientTimeMs: Number(msg.clientTimeMs) || 0,
          serverReceiveTimeMs: receivedClock.timeMs,
          serverSendTimeMs: sentClock.timeMs,
          serverClock: sentClock,
        });
        break;
      }

      case "SERVER_SHUTDOWN_ACK": {
        const shutdownId = String(msg.shutdownId || "").trim();
        if (shutdownId && shutdownId === this.controlledShutdownState?.shutdownId) {
          client.shutdownAckAt = Date.now();
          this.recordDebug("runtime:shutdown-client-ack", {
            shutdownId,
            connectionId: client.connectionId,
            username: client.username,
            pendingRequests: Math.max(0, Math.floor(Number(msg.pendingRequests) || 0)),
            pendingRelays: Math.max(0, Math.floor(Number(msg.pendingRelays) || 0)),
          });
        }
        break;
      }

      case "DIAGNOSTIC_ECHO": {
        const payload = typeof msg.payload === "string" ? msg.payload : "";
        const payloadBytes = Buffer.byteLength(payload, "utf8");
        if (payloadBytes > WS_MAX_DIAGNOSTIC_ECHO_BYTES) {
          this.sendJson(client.ws, {
            type: "ERROR",
            requestId: msg.requestId,
            code: "DIAGNOSTIC_ECHO_TOO_LARGE",
            message: "Diagnostic echo payload is too large",
          });
          break;
        }
        const requestedResponseBytes = Math.max(payloadBytes, Math.floor(Number(msg.responseBytes) || payloadBytes));
        const responseBytes = Math.min(
          WS_MAX_DIAGNOSTIC_ECHO_BYTES,
          Math.max(payloadBytes, payloadBytes * WS_MAX_DIAGNOSTIC_ECHO_RESPONSE_MULTIPLIER),
          requestedResponseBytes,
        );
        const responsePayload = responseBytes > payloadBytes && payloadBytes > 0
          ? payload.repeat(Math.ceil(responseBytes / payloadBytes)).slice(0, responseBytes)
          : payload;
        this.wsCounters.diagnosticEchoRequests += 1;
        this.wsCounters.diagnosticEchoBytesIn += payloadBytes;
        const sent = this.sendJson(client.ws, {
          type: "DIAGNOSTIC_ECHO",
          requestId: msg.requestId,
          sequence: Number.isFinite(Number(msg.sequence)) ? Number(msg.sequence) : undefined,
          payload: responsePayload,
          requestPayloadBytes: payloadBytes,
          responsePayloadBytes: responseBytes,
        });
        if (sent) {
          this.wsCounters.diagnosticEchoBytesOut += responseBytes;
        } else {
          this.wsCounters.diagnosticEchoSendFailures += 1;
        }
        break;
      }

      case "DIAGNOSTIC_DIRECTIONAL_PROBE": {
        const runId = String(msg.runId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
        const lane = Math.max(0, Math.min(31, Math.floor(Number(msg.lane) || 0)));
        const sequence = Math.max(0, Math.floor(Number(msg.sequence) || 0));
        const payload = typeof msg.payload === "string" ? msg.payload : "";
        const payloadBytes = Buffer.byteLength(payload, "utf8");
        if (!runId || payloadBytes > WS_MAX_DIAGNOSTIC_ECHO_BYTES) {
          this.sendJson(client.ws, {
            type: "ERROR",
            requestId: msg.requestId,
            code: !runId ? "DIAGNOSTIC_DIRECTIONAL_RUN_ID_REQUIRED" : "DIAGNOSTIC_DIRECTIONAL_PROBE_TOO_LARGE",
            message: !runId ? "Directional probe run ID is required" : "Directional probe payload is too large",
          });
          break;
        }

        const requestedResponseBytes = Math.max(payloadBytes, Math.floor(Number(msg.responseBytes) || payloadBytes));
        const responseBytes = Math.min(
          WS_MAX_DIAGNOSTIC_ECHO_BYTES,
          Math.max(payloadBytes, payloadBytes * WS_MAX_DIAGNOSTIC_ECHO_RESPONSE_MULTIPLIER),
          requestedResponseBytes,
        );
        const responsePayload = responseBytes > payloadBytes && payloadBytes > 0
          ? payload.repeat(Math.ceil(responseBytes / payloadBytes)).slice(0, responseBytes)
          : payload;
        const serverReceivedAt = Date.now();
        const sourceBufferedBefore = Number((client.ws as any).bufferedAmount || 0);

        this.wsCounters.diagnosticDirectionalProbes += 1;
        this.wsCounters.diagnosticDirectionalBytesIn += payloadBytes;
        const sourceSendAccepted = this.safeSendJson(client.ws, {
          type: "DIAGNOSTIC_DIRECTIONAL_PROBE",
          requestId: msg.requestId,
          runId,
          lane,
          sequence,
          serverReceivedAt,
          serverSentAt: Date.now(),
          payload: responsePayload,
          requestPayloadBytes: payloadBytes,
          responsePayloadBytes: responseBytes,
        }, "diagnostic:directional-source");
        if (sourceSendAccepted) {
          this.wsCounters.diagnosticDirectionalBytesOut += responseBytes;
        } else {
          this.wsCounters.diagnosticDirectionalSourceSendFailures += 1;
        }

        const sourceBufferedAfter = Number((client.ws as any).bufferedAmount || 0);
        const witness = {
          type: "DIAGNOSTIC_DIRECTIONAL_WITNESS",
          requestId: msg.requestId,
          runId,
          lane,
          sequence,
          serverReceivedAt,
          witnessSentAt: Date.now(),
          sourceSendAccepted,
          sourceBufferedBefore,
          sourceBufferedAfter,
          sourceBrowserTag: String(client.browsertag || "").slice(0, 100),
        };
        for (const otherClient of this.clients.values()) {
          if (otherClient.ws === client.ws || otherClient.disconnected || otherClient.disconnecting) continue;
          if (this.aliasKey(otherClient.username) !== this.aliasKey(client.username)) continue;
          if (!String(otherClient.browsertag || "").startsWith("diag-shadow-")) continue;
          if (this.safeSendJson(otherClient.ws, witness, "diagnostic:directional-witness")) {
            this.wsCounters.diagnosticDirectionalWitnessesSent += 1;
          }
        }
        break;
      }

      case "ROLL_RESULT_RECOVER": {
        this.rollCorrelationTotals.recoveryRequests += 1;
        const recoveryToken = this.normalizeRollRecoveryToken(msg.recoveryToken);
        const recoveryOwner = this.getRollRecoveryOwner(client);
        const recoveryKey = this.getRollRecoveryKey(recoveryOwner, recoveryToken);
        this.pruneRecentRollResults();
        const cached = recoveryKey ? this.recentRollResults.get(recoveryKey) : undefined;
        const pending = this.findPendingRollResult(recoveryOwner, recoveryToken);
        const cachedExpressionMatches = cached && this.rollExpressionMatches(msg.expression, cached.expression);
        const pendingExpressionMatches = pending && this.rollExpressionMatches(msg.expression, pending.expression);

        if (pending && pendingExpressionMatches && !cached) {
          this.sendJson(client.ws, {
            type: "ROLL_RESULT_PENDING",
            requestId: msg.requestId,
            rollId: recoveryToken,
            recoveryToken,
            status: "pending",
            acceptedAt: pending.createdAt,
          });
          break;
        }

        if (!cached || !cachedExpressionMatches) {
          this.rollCorrelationTotals.recoveryMisses += 1;
          this.recordDebug("roll:recovery-miss", {
            requestId: msg.requestId,
            username: client.username,
            recoveryToken: recoveryToken.substring(0, 32),
            reason: !recoveryToken ? "invalid-token" : !cached ? "not-found" : "expression-mismatch",
          });
          this.sendJson(client.ws, {
            type: "ROLL_RESULT",
            requestId: msg.requestId,
            rollId: recoveryToken,
            recoveryToken,
            error: "ROLL_RESULT_NOT_FOUND",
          });
          break;
        }

        this.rollCorrelationTotals.recoveryHits += 1;
        this.recordDebug("roll:recovery-hit", {
          requestId: msg.requestId,
          originalRequestId: cached.originalRequestId,
          username: client.username,
          recoveryToken: recoveryToken.substring(0, 32),
          ageMs: Math.max(0, Date.now() - cached.createdAt),
        });
        this.sendCachedRollResult(client, msg.requestId, cached, { recovered: true });
        break;
      }

      case "ROLL_RESULT_STATUS": {
        this.rollCorrelationTotals.statusRequests += 1;
        const recoveryToken = this.normalizeRollRecoveryToken(msg.rollId || msg.recoveryToken);
        const recoveryOwner = this.getRollRecoveryOwner(client);
        const recoveryKey = this.getRollRecoveryKey(recoveryOwner, recoveryToken);
        this.pruneRecentRollResults();
        const cached = recoveryKey ? this.recentRollResults.get(recoveryKey) : undefined;
        const pending = this.findPendingRollResult(recoveryOwner, recoveryToken);
        if (cached && this.rollExpressionMatches(msg.expression, cached.expression)) {
          this.sendJson(client.ws, {
            ...cached.response,
            type: "ROLL_RESULT_STATUS",
            requestId: msg.requestId,
            originalRequestId: cached.originalRequestId,
            rollId: recoveryToken,
            recoveryToken,
            status: "completed",
            completedAt: cached.createdAt,
          });
        } else if (pending && this.rollExpressionMatches(msg.expression, pending.expression)) {
          this.sendJson(client.ws, {
            type: "ROLL_RESULT_STATUS",
            requestId: msg.requestId,
            rollId: recoveryToken,
            recoveryToken,
            status: "pending",
            acceptedAt: pending.createdAt,
          });
        } else {
          this.sendJson(client.ws, {
            type: "ROLL_RESULT_STATUS",
            requestId: msg.requestId,
            rollId: recoveryToken || undefined,
            recoveryToken: recoveryToken || undefined,
            status: "not-found",
          });
        }
        break;
      }

      case "ROLL_RESULT_ACK": {
        const recoveryToken = this.normalizeRollRecoveryToken(msg.rollId || msg.recoveryToken);
        const recoveryOwner = this.getRollRecoveryOwner(client);
        const recoveryKey = this.getRollRecoveryKey(recoveryOwner, recoveryToken);
        this.pruneRecentRollResults();
        const cached = recoveryKey ? this.recentRollResults.get(recoveryKey) : undefined;
        if (cached) {
          const acknowledgedAt = Date.now();
          cached.acknowledgedAt = acknowledgedAt;
          if (!client.diagnosticSynthetic && cached.lastSentAt) {
            this.clientMatrixMetrics.recordAck(
              this.getClientMatrixIdentity(client),
              "roll-result",
              Math.max(0, acknowledgedAt - cached.lastSentAt),
              acknowledgedAt,
            );
          }
          this.rollCorrelationTotals.acknowledgements += 1;
          if (cached.unacknowledgedReportedAt) {
            this.rollCorrelationTotals.lateAcknowledgements += 1;
            this.recordDebug("roll:result-late-ack", {
              username: client.username,
              browsertag: client.browsertag,
              connectionId: client.connectionId,
              requestId: cached.originalRequestId,
              recoveryToken: recoveryToken.substring(0, 48),
              ageMs: Math.max(0, acknowledgedAt - cached.lastSentAt),
            });
          }
        }
        this.sendJson(client.ws, {
          type: "ROLL_RESULT_ACKED",
          requestId: msg.requestId,
          rollId: recoveryToken || undefined,
          recoveryToken: recoveryToken || undefined,
          acknowledged: Boolean(cached),
        });
        break;
      }

      case "DIAGNOSTIC_STATUS": {
        const ipHealth = this.getOrCreateIpHealth(client.remoteIp, Date.now(), false);
        const throttle = this.getIpThrottle(client.remoteIp);
        const connectionState = this.getConnectionDiagnosticState(client);
        const watchdog = await this.getWatchdogDiagnosticState();
        const diagnosticClock = serverMonotonicTime.stamp();
        this.sendJson(client.ws, {
          type: "DIAGNOSTIC_STATUS",
          requestId: msg.requestId,
          diagnosticSchemaVersion: WS_DIAGNOSTIC_SCHEMA_VERSION,
          serverTime: diagnosticClock.timeMs,
          serverClock: diagnosticClock,
          capabilities: WS_SERVER_CAPABILITIES,
          runtime: this.getRuntimeDiagnosticState(),
          watchdog,
          connection: {
            connectionId: client.connectionId,
            userId: client.userId,
            username: client.username,
            browsertag: client.browsertag,
            port: client.port,
            isGM: client.isGM,
            subscribed: client.subscribed,
            connectedAt: client.connectedAt,
            lastPing: client.lastPing,
            bufferedAmount: Number((client.ws as any).bufferedAmount || 0),
            protocolCompatibility: client.protocolCompatibility || null,
          },
          sharedIp: {
            activeConnections: this.countActiveConnectionsForIp(client.remoteIp),
            throttleTier: throttle.tier,
            throttleMultiplier: throttle.multiplier,
            penaltyScore: Math.round(throttle.score * 100) / 100,
            openAttempts: ipHealth.openAttempts,
            accepted: ipHealth.accepted,
            refused: ipHealth.refused,
            closedQuickly: ipHealth.closedQuickly,
            dropped: ipHealth.dropped,
            rateLimited: ipHealth.rateLimited,
            sendFailures: ipHealth.sendFailures,
          },
          server: {
            connections: this.clients.size,
            users: this.userClients.size,
            streams: this.streams.size,
            connectionState,
            rollHttp: this.getRollHttpDebugState(),
            rollCorrelation: this.getRollCorrelationDiagnosticState(client),
            queueDelivery: this.getQueueDeliveryDiagnosticState(client),
            wsCounters: { ...this.wsCounters },
            internalFileHttp: this.getInternalFileHttpDebugState(),
            resourceIsolation: this.resourceIsolation.getState(),
            diagnosticScenario: this.getDiagnosticScenarioPublicState(client),
            persistence: this.getPersistenceDiagnosticState(),
            productionTimeline: this.getClientProductionTimeline(client),
            fileList: {
              inFlight: this.fileListInFlight.size,
              negativeCached: this.fileListNegativeCache.size,
            },
          },
        });
        break;
      }

      case "SHEET_ROSTER": {
        const game = getActiveGameContext(client.username);
        const reply = { type: "SHEET_ROSTER_RESULT", requestId: msg.requestId };
        if (!client.subscribed || client.port !== "player" || !game?.isGM || game.name !== msg.game) {
          this.sendJson(client.ws, { ...reply, error: "SHEET_SCOPE_DENIED" });
          break;
        }
        const online = new Set(this.chatPeers(client).map(peer => peer.username));
        const rows = activeSheetMembers(client.username).map(login => ({ login, online: online.has(login) }));
        this.sendJson(client.ws, { ...reply, game: game.name, rows });
        break;
      }

      case "DIAGNOSTIC_CLIENT_MATRIX": {
        if (!this.canReadClientMatrix(client)) {
          this.safeSendJson(client.ws, {
            type: "ERROR",
            requestId: msg.requestId,
            code: "DIAGNOSTIC_CLIENT_MATRIX_DENIED",
            error: "DIAGNOSTIC_CLIENT_MATRIX_DENIED",
            message: "Only the GM for the active game can read the client matrix",
          }, "diagnostic:client-matrix-denied");
          break;
        }
        this.safeSendJson(client.ws, {
          type: "DIAGNOSTIC_CLIENT_MATRIX",
          requestId: msg.requestId,
          ...this.getClientMatrixSnapshot(client),
        }, "diagnostic:client-matrix");
        break;
      }

      case "DIAGNOSTIC_SCENARIO_START": {
        const result = this.startDiagnosticScenario(client, msg.runId, msg.durationMs);
        this.sendJson(client.ws, {
          type: "DIAGNOSTIC_SCENARIO_STATUS",
          requestId: msg.requestId,
          ...result,
        });
        break;
      }

      case "DIAGNOSTIC_SCENARIO_STATUS": {
        this.sendJson(client.ws, {
          type: "DIAGNOSTIC_SCENARIO_STATUS",
          requestId: msg.requestId,
          success: true,
          scenario: this.getDiagnosticScenarioPublicState(client),
        });
        break;
      }

      case "DIAGNOSTIC_SCENARIO_STOP": {
        const owner = this.getDiagnosticScenarioOwner(client);
        const active = this.diagnosticScenario;
        const runId = String(msg.runId || "").trim();
        if (active && active.owner === owner && runId && active.runId !== runId) {
          this.sendJson(client.ws, {
            type: "DIAGNOSTIC_SCENARIO_STATUS",
            requestId: msg.requestId,
            success: false,
            error: "DIAGNOSTIC_SCENARIO_RUN_MISMATCH",
            scenario: this.getDiagnosticScenarioPublicState(client),
          });
          break;
        }
        const stopped = this.stopDiagnosticScenario("owner-stopped", owner);
        this.sendJson(client.ws, {
          type: "DIAGNOSTIC_SCENARIO_STATUS",
          requestId: msg.requestId,
          success: Boolean(stopped || !active),
          error: active && !stopped ? "DIAGNOSTIC_SCENARIO_NOT_OWNER" : "",
          scenario: stopped || this.getDiagnosticScenarioPublicState(client),
        });
        break;
      }

      case "DIAGNOSTIC_REPORT": {
        let wireSerialized = "";
        try {
          wireSerialized = JSON.stringify(msg.report || {});
        } catch {
          this.sendJson(client.ws, { type: "DIAGNOSTIC_REPORT_SAVED", requestId: msg.requestId, error: "Invalid diagnostic report" });
          break;
        }
        const wireBytes = Buffer.byteLength(wireSerialized, "utf8");
        if (wireBytes > WebSocketService.DIAGNOSTIC_REPORT_MAX_BYTES) {
          this.sendJson(client.ws, { type: "DIAGNOSTIC_REPORT_SAVED", requestId: msg.requestId, error: "Diagnostic report is too large" });
          break;
        }
        let decodedReport: Record<string, unknown>;
        let transport = { encoding: "json", wireBytes, compressedBytes: 0, expandedBytes: wireBytes };
        const submittedReport = msg.report && typeof msg.report === "object" && !Array.isArray(msg.report) ? msg.report : null;
        if (!submittedReport) {
          this.sendJson(client.ws, { type: "DIAGNOSTIC_REPORT_SAVED", requestId: msg.requestId, error: "Invalid diagnostic report" });
          break;
        }
        if (submittedReport.schema === "vellum-diagnostic-report-transport-v1") {
          const base64 = typeof submittedReport.payload === "string" ? submittedReport.payload : "";
          if (submittedReport.encoding !== "br+base64" || !base64 || base64.length % 4 !== 0 ||
              !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
            this.sendJson(client.ws, { type: "DIAGNOSTIC_REPORT_SAVED", requestId: msg.requestId, error: "Invalid compressed diagnostic report" });
            break;
          }
          try {
            const compressed = Buffer.from(base64, "base64");
            const claimedCompressedBytes = Number(submittedReport.compressedBytes || 0);
            if (!compressed.length || compressed.length > WebSocketService.DIAGNOSTIC_REPORT_MAX_BYTES ||
                (claimedCompressedBytes > 0 && claimedCompressedBytes !== compressed.length)) {
              throw new Error("compressed size mismatch");
            }
            const expanded = await brotliDecompressAsync(compressed, {
              maxOutputLength: WebSocketService.DIAGNOSTIC_REPORT_MAX_EXPANDED_BYTES,
            }) as Buffer;
            const expandedBytes = expanded.length;
            const claimedOriginalBytes = Number(submittedReport.originalBytes || 0);
            if (!expandedBytes || expandedBytes > WebSocketService.DIAGNOSTIC_REPORT_MAX_EXPANDED_BYTES ||
                (claimedOriginalBytes > 0 && claimedOriginalBytes !== expandedBytes)) {
              throw new Error("expanded size mismatch");
            }
            const parsed = JSON.parse(expanded.toString("utf8"));
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid expanded report");
            decodedReport = parsed;
            transport = {
              encoding: "br+base64",
              wireBytes,
              compressedBytes: compressed.length,
              expandedBytes,
            };
          } catch {
            this.sendJson(client.ws, { type: "DIAGNOSTIC_REPORT_SAVED", requestId: msg.requestId, error: "Invalid compressed diagnostic report" });
            break;
          }
        } else {
          decodedReport = JSON.parse(wireSerialized);
        }
        const reportId = `diag-${Date.now().toString(36)}-${(++this.diagnosticReportSequence).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        const storedReport = {
          id: reportId,
          receivedAt: Date.now(),
          username: client.username,
          userId: client.userId,
          browsertag: client.browsertag,
          port: client.port,
          remoteIp: client.remoteIp,
          transport,
          report: decodedReport,
        };
        let saved: { report: Record<string, any>; duplicate: boolean };
        try {
          saved = await this.enqueueConnectionDiagnosticReport(storedReport);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.recordDebug("diagnosticReport:saveFailed", {
            username: client.username,
            browsertag: client.browsertag,
            error: message.slice(0, 500),
          });
          console.error("[websocket] Failed to persist connection diagnostic report:", message);
          this.sendJson(client.ws, {
            type: "DIAGNOSTIC_REPORT_SAVED",
            requestId: msg.requestId,
            error: "Diagnostic report could not be saved safely",
          });
          break;
        }
        const savedReport = saved.report;
        this.recordDebug(saved.duplicate ? "diagnosticReport:duplicate" : "diagnosticReport:saved", {
          reportId: savedReport.id,
          username: client.username,
          browsertag: client.browsertag,
          encoding: transport.encoding,
          wireBytes: transport.wireBytes,
          expandedBytes: transport.expandedBytes,
        });
        this.sendJson(client.ws, {
          type: "DIAGNOSTIC_REPORT_SAVED",
          requestId: msg.requestId,
          reportId: savedReport.id,
          receivedAt: savedReport.receivedAt,
          durable: Boolean(this.diagnosticReportStorePath),
          duplicate: saved.duplicate,
        });
        break;
      }

      case "DIAGNOSTIC_REPORT_LIST": {
        if (!this.canReadConnectionDiagnosticReports(client)) {
          this.sendJson(client.ws, {
            type: "DIAGNOSTIC_REPORT_LIST",
            requestId: msg.requestId,
            error: "GM/SL access required",
          });
          break;
        }
        try {
          await this.waitForConnectionDiagnosticReportStore();
        } catch {
          this.sendJson(client.ws, {
            type: "DIAGNOSTIC_REPORT_LIST",
            requestId: msg.requestId,
            error: "Diagnostic report storage unavailable",
          });
          break;
        }
        this.sendJson(client.ws, {
          type: "DIAGNOSTIC_REPORT_LIST",
          requestId: msg.requestId,
          reports: this.connectionDiagnosticReports.slice().reverse()
            .filter((stored) => this.canReadConnectionDiagnosticReport(client, stored))
            .map((stored) => ({
            id: stored.id,
            receivedAt: stored.receivedAt,
            username: stored.username,
            userId: stored.userId,
            browsertag: stored.browsertag,
            port: stored.port,
            mode: stored.report?.mode || "",
            startedAt: stored.report?.startedAt || 0,
            durationMs: stored.report?.durationMs || 0,
            summary: stored.report?.summary || null,
            rollTests: Array.isArray(stored.report?.rollTests) ? stored.report.rollTests.length : 0,
            })),
        });
        break;
      }

      case "DIAGNOSTIC_REPORT_GET": {
        if (!this.canReadConnectionDiagnosticReports(client)) {
          this.sendJson(client.ws, {
            type: "DIAGNOSTIC_REPORT_GET",
            requestId: msg.requestId,
            error: "GM/SL access required",
          });
          break;
        }
        try {
          await this.waitForConnectionDiagnosticReportStore();
        } catch {
          this.sendJson(client.ws, {
            type: "DIAGNOSTIC_REPORT_GET",
            requestId: msg.requestId,
            error: "Diagnostic report storage unavailable",
          });
          break;
        }
        const stored = this.getConnectionDiagnosticReport(msg.reportId);
        if (!stored || !this.canReadConnectionDiagnosticReport(client, stored)) {
          this.sendJson(client.ws, {
            type: "DIAGNOSTIC_REPORT_GET",
            requestId: msg.requestId,
            error: "Diagnostic report not found",
          });
          break;
        }
        this.sendJson(client.ws, {
          type: "DIAGNOSTIC_REPORT_GET",
          requestId: msg.requestId,
          storedReport: stored,
        });
        break;
      }

      case "RELIABLE_RELAY": {
        const rejectReliableRelay = (code: string, message: string, size?: { bytes: number; maxBytes: number }) => {
          this.sendJson(client.ws, {
            type: "RELIABLE_RELAY_ACCEPTED",
            requestId: msg.requestId,
            messageId: String(msg.messageId || "").trim(),
            error: code,
            ...size,
            message,
          });
        };
        if (!clientSupportsCapability(client.protocolCompatibility, "reliable-relay-v1")) {
          rejectReliableRelay(
            "RELIABLE_RELAY_FEATURE_UNAVAILABLE",
            "Reliable relay is disabled for this client version",
          );
          break;
        }
        if (!this.consumeClientTokens(client, "relay", 1, WS_RELAY_PER_SECOND, WS_RELAY_BURST)) {
          this.wsCounters.rateLimitedRelay += 1;
          rejectReliableRelay("RELAY_RATE_LIMITED", "Too many relay messages");
          break;
        }
        const messageId = String(msg.messageId || "").trim();
        if (!/^[A-Za-z0-9._:-]{8,160}$/.test(messageId)) {
          rejectReliableRelay("RELIABLE_RELAY_INVALID_ID", "Reliable relay messageId is invalid");
          break;
        }
        const relayPayload = String(msg.payload || "");
        const relayPayloadBytes = Buffer.byteLength(relayPayload, "utf8");
        if (relayPayloadBytes > WS_MAX_RELAY_PAYLOAD_BYTES) {
          this.wsCounters.rejectedOversizedRelay += 1;
          rejectReliableRelay("RELAY_TOO_LARGE", "Relay payload is too large", {
            bytes: relayPayloadBytes, maxBytes: WS_MAX_RELAY_PAYLOAD_BYTES,
          });
          break;
        }
        const relayAuthorization = authorizeRealtimeRelay(relayPayload, msg.recipient, {
          username: client.username,
          userId: client.userId,
          isGM: !!client.isGM || client.activeGameIsGM === true || isKeeperUsername(client.username),
        }, {
          reliable: true,
          payloadBytes: relayPayloadBytes,
        });
        this.recordAppMessageRegistryDecision(relayAuthorization, client, msg.recipient, true, relayPayloadBytes);
        if (!relayAuthorization.allowed) {
          if (relayAuthorization.code === "APP_MESSAGE_TOO_LARGE") this.wsCounters.rejectedOversizedRelay += 1;
          if (relayAuthorization.registryStatus !== "rejected") {
            this.recordDebug("relay:authorization-rejected", {
              reliable: true,
              username: client.username,
              userId: client.userId,
              recipient: String(msg.recipient || "").trim(),
              code: relayAuthorization.code,
              reason: relayAuthorization.reason,
              appId: relayAuthorization.appId,
              channel: relayAuthorization.channel,
              payloadType: relayAuthorization.payloadType,
            });
          }
          rejectReliableRelay(
            relayAuthorization.code || "RELAY_FORBIDDEN",
            "Reliable relay message was rejected by the app message policy",
          );
          break;
        }
        try {
          const parsedRelay = parseCocAppRelay(relayPayload);
          if (
            parsedRelay
            && !clientSupportsAppMessage(
              client.protocolCompatibility,
              parsedRelay.appId,
              parsedRelay.messageVersion,
            )
          ) {
            rejectReliableRelay(
              "APP_PROTOCOL_INCOMPATIBLE",
              "This app version has no compatible shared message protocol",
            );
            break;
          }
        } catch {
          rejectReliableRelay("RELAY_INVALID_ENVELOPE", "Relay envelope could not be parsed");
          break;
        }
        if (!isReliableSharedStateRelay(relayPayload)) {
          rejectReliableRelay("RELIABLE_RELAY_UNSUPPORTED", "Payload is not a reliable shared-state relay type");
          break;
        }

        const recipient = String(msg.recipient || "").trim();
        const roomId = this.getClientResourceRoom(client);
        const appended = this.reliableRelayJournal.append({
          messageId,
          senderKey: this.aliasKey(client.username),
          senderUserId: client.userId,
          senderLogin: client.username,
          senderConnectionId: client.connectionId,
          roomId,
          recipient,
          payload: relayPayload,
          payloadBytes: relayPayloadBytes,
          createdAt: Date.now(),
          serverClock: serverMonotonicTime.stamp(),
        });
        if (
          appended.duplicate &&
          (
            appended.entry.recipient !== recipient
            || appended.entry.payload !== relayPayload
            || appended.entry.roomId !== roomId
          )
        ) {
          rejectReliableRelay("RELIABLE_RELAY_ID_CONFLICT", "messageId was already used for different relay content");
          break;
        }

        let delivered = 0;
        let downgraded = 0;
        let compatibilitySkipped = 0;
        let reliableDeferred = 0;
        if (!appended.duplicate) {
          const reliableMessage: ReliableRelayMsg = {
            type: "RELIABLE_RELAY",
            from: client.userId,
            fromLogin: client.username,
            payload: relayPayload,
            messageId,
            sequence: appended.entry.sequence,
            epoch: this.reliableRelayJournal.epoch,
            replayed: false,
            serverClock: appended.entry.serverClock,
          };
          const delivery = this.deliverRelayMessage(client, recipient, reliableMessage, "reliable-relay");
          const deliveredIdentities = new Set<string>();
          for (const targetWs of delivery.reliableSent) {
            const targetClient = this.clients.get(targetWs);
            if (targetClient) deliveredIdentities.add(this.aliasKey(targetClient.username));
          }
          for (const identityKey of deliveredIdentities) {
            this.recordReliableRelayDelivery(appended.entry, identityKey, false);
          }
          delivered = delivery.sent.size;
          downgraded = delivery.downgraded;
          compatibilitySkipped = delivery.compatibilitySkipped;
          reliableDeferred = delivery.reliableDeferred;
          this.recordRelayFanout(
            client,
            recipient,
            relayPayloadBytes,
            delivery.wireBytes,
            delivery.broadcast,
            delivered,
            this.parseRelayEnvelope(relayPayload),
          );
        }
        try {
          const parsedRelay = parseCocAppRelay(relayPayload);
          this.reproducibleEventLog.recordRelay(this.reproducibleIdentity(client), {
            reliable: true,
            recipient,
            payload: parsedRelay?.payload,
            appId: parsedRelay?.appId,
            channel: parsedRelay?.channel,
            payloadType: parsedRelay?.payloadType,
            messageId,
            sequence: appended.entry.sequence,
            delivered,
            duplicate: appended.duplicate,
            bytes: relayPayloadBytes,
          });
        } catch {
          // Authorization already validated the envelope; recording must not affect delivery.
        }

        this.sendJson(client.ws, {
          type: "RELIABLE_RELAY_ACCEPTED",
          requestId: msg.requestId,
          messageId,
          sequence: appended.entry.sequence,
          epoch: this.reliableRelayJournal.epoch,
          duplicate: appended.duplicate,
          delivered,
          reliableDelivered: Math.max(0, delivered - downgraded),
          downgraded,
          compatibilitySkipped,
          reliableDeferred,
          acceptedAt: Date.now(),
          serverClock: appended.entry.serverClock,
        });
        break;
      }

      case "RELIABLE_RELAY_ACK": {
        if (String(msg.epoch || "").trim() !== this.reliableRelayJournal.epoch) break;
        const entry = this.reliableRelayJournal.getEntry(msg.sequence, msg.messageId);
        if (!entry || !this.clientCanReceiveReliableRelayEntry(client, entry)) break;
        const identityKey = this.aliasKey(client.username);
        const acknowledged = this.reliableRelayJournal.acknowledge(
          msg.sequence,
          msg.messageId,
          identityKey,
        );
        if (acknowledged) {
          this.reliableRelayDeliveryAttempts.delete(
            this.getReliableRelayDeliveryAttemptKey(entry, identityKey),
          );
          this.reliableRelayDeliveryTotals.acknowledged += 1;
        }
        if (acknowledged && !client.diagnosticSynthetic) {
          this.clientMatrixMetrics.recordAck(
            this.getClientMatrixIdentity(client),
            "reliable-relay",
            Math.max(0, Date.now() - entry.createdAt),
          );
        }
        break;
      }

      case "STATE_HASH_REPORT": {
        const sendStateHashResult = (result: Record<string, unknown>) => {
          this.sendJson(client.ws, {
            type: "STATE_HASH_RESULT",
            requestId: msg.requestId,
            epoch: this.reliableRelayJournal.epoch,
            ...result,
          });
        };
        if (!client.subscribed) {
          sendStateHashResult({ error: "STATE_HASH_NOT_SUBSCRIBED" });
          break;
        }
        if (!clientSupportsCapability(client.protocolCompatibility, "state-consistency-repair-v1")) {
          sendStateHashResult({
            error: "STATE_HASH_FEATURE_UNAVAILABLE",
            reloadRequired: false,
          });
          break;
        }
        const requestedEpoch = String(msg.epoch || "").trim();
        if (requestedEpoch && requestedEpoch !== this.reliableRelayJournal.epoch) {
          sendStateHashResult({
            status: "reset",
            observedSequence: 0,
            repairEvents: [],
            hasMore: false,
          });
          break;
        }
        const activeScope = this.getClientResourceRoom(client);
        const requestedScope = this.normalizeResourcePart(msg.scopeId, "__invalid__");
        if (activeScope === "__lobby__" || requestedScope !== activeScope) {
          sendStateHashResult({
            error: "STATE_HASH_SCOPE_MISMATCH",
            activeScope,
            requestedScope,
          });
          break;
        }
        const appId = this.normalizeResourcePart(msg.appId, "unknown");
        const channel = this.normalizeResourcePart(msg.channel, "default");
        const hash = String(msg.hash || "").trim();
        if (!/^[A-Za-z0-9._:-]{8,160}$/.test(hash)) {
          sendStateHashResult({ error: "STATE_HASH_INVALID" });
          break;
        }
        const journalState = this.reliableRelayJournal.getState();
        const observedSequence = Math.min(
          journalState.latestSequence,
          Math.max(0, Math.floor(Number(msg.sequence) || 0)),
        );
        const checkpoints = (Array.isArray(msg.checkpoints) ? msg.checkpoints : [])
          .slice(-16)
          .map((checkpoint) => ({
            sequence: Math.min(
              observedSequence,
              Math.max(0, Math.floor(Number(checkpoint && checkpoint.sequence) || 0)),
            ),
            hash: String(checkpoint && checkpoint.hash || "").trim(),
          }));
        const groupKey = this.getStateConsistencyGroupKey(requestedScope, appId, channel);
        let decision;
        try {
          decision = this.stateConsistency.report({
            groupKey,
            connectionId: client.connectionId,
            identityKey: this.aliasKey(client.username || client.userId),
            sequence: observedSequence,
            hash,
            checkpoints,
            authoritative: msg.authoritative === true && client.activeGameIsGM === true,
          });
        } catch (error) {
          sendStateHashResult({
            error: error instanceof Error ? error.message : "INVALID_STATE_HASH_REPORT",
          });
          break;
        }

        const baseResult: Record<string, unknown> = {
          status: decision.status,
          observedSequence,
          canonicalHash: decision.referenceHash,
          targetSequence: decision.referenceSequence,
          lastCommonSequence: decision.lastCommonSequence,
          peerCount: decision.peerCount,
          authoritativeReference: decision.authoritativeReference,
          repairEvents: [],
          repairThroughSequence: 0,
          hasMore: false,
          gap: false,
        };
        if (decision.status !== "repair") {
          sendStateHashResult(baseResult);
          break;
        }

        const targetSequence = Math.max(0, decision.referenceSequence);
        const requestedRepairAfter = Math.max(0, Math.floor(Number(msg.repairAfterSequence) || 0));
        const repairAfterSequence = Math.min(
          targetSequence,
          Math.max(decision.lastCommonSequence, requestedRepairAfter),
        );
        const replay = this.reliableRelayJournal.replayAfter(
          repairAfterSequence,
          (entry) => entry.sequence <= targetSequence &&
            this.clientCanReceiveReliableRelayEntry(client, entry) &&
            this.reliableRelayEntryMatchesStateScope(entry, requestedScope, appId, channel),
          WS_STATE_REPAIR_BATCH,
        );
        const repairEvents: Record<string, unknown>[] = [];
        let envelopeBytes = 512;
        let repairThroughSequence = repairAfterSequence;
        let envelopeTruncated = false;
        for (const entry of replay.entries) {
          const event = this.createStateConsistencyRepairEvent(entry);
          if (!event) continue;
          const eventBytes = Buffer.byteLength(JSON.stringify(event), "utf8") + 1;
          if (repairEvents.length > 0 && envelopeBytes + eventBytes > WS_STATE_REPAIR_ENVELOPE_BYTES) {
            envelopeTruncated = true;
            break;
          }
          repairEvents.push(event);
          envelopeBytes += eventBytes;
          repairThroughSequence = entry.sequence;
        }
        const hasMore = envelopeTruncated || replay.hasMore;
        if (!hasMore) repairThroughSequence = targetSequence;
        sendStateHashResult({
          ...baseResult,
          repairAfterSequence,
          repairEvents,
          repairThroughSequence,
          hasMore,
          gap: replay.gap,
          earliestSequence: replay.earliestSequence,
          latestSequence: replay.latestSequence,
          retryAfterMs: hasMore ? 25 : 0,
        });
        this.recordDebug("relay:state-consistency-repair", {
          username: client.username,
          scopeId: requestedScope,
          appId,
          channel,
          observedSequence,
          targetSequence,
          lastCommonSequence: decision.lastCommonSequence,
          repairAfterSequence,
          repairThroughSequence,
          repairEvents: repairEvents.length,
          hasMore,
          gap: replay.gap,
          envelopeBytes,
        });
        break;
      }

      case "QUEUE_MESSAGE_ACK": {
        const messageId = String(msg.messageId || "").trim();
        if (!messageId || !client.browsertag) break;
        const attempts = this.getQueueDeliveryAttempts(client);
        const attempt = attempts.get(messageId);
        const targetId = attempt?.targetId || client.username || client.userId;
        const acknowledged = this.sessionStore.markMessageDeliveredByIdForLogin(
          client.username,
          messageId,
          client.browsertag,
        ) || this.sessionStore.markMessageDeliveredById(
          targetId,
          messageId,
          client.browsertag,
        );
        if (acknowledged) {
          attempts.delete(messageId);
          if (attempt && !client.diagnosticSynthetic) {
            this.clientMatrixMetrics.recordAck(
              this.getClientMatrixIdentity(client),
              "queue",
              Math.max(0, Date.now() - attempt.lastSentAt),
            );
          }
          this.queueDeliveryTotals.reliableAcknowledged += 1;
          this.recordDebug("queue:ack", {
            username: client.username,
            browsertag: client.browsertag,
            messageId,
            targetId,
            attempts: attempt?.attempts || 0,
          });
        } else {
          this.queueDeliveryTotals.reliableUnknownAcks += 1;
        }
        break;
      }

      case "RELIABLE_RELAY_RESUME": {
        if (!client.subscribed) {
          this.sendJson(client.ws, {
            type: "RELIABLE_RELAY_RESUMED",
            requestId: msg.requestId,
            error: "RELIABLE_RELAY_NOT_SUBSCRIBED",
          });
          break;
        }
        if (!clientSupportsCapability(client.protocolCompatibility, "reliable-relay-v1")) {
          this.sendJson(client.ws, {
            type: "RELIABLE_RELAY_RESUMED",
            requestId: msg.requestId,
            error: "RELIABLE_RELAY_FEATURE_UNAVAILABLE",
            replayed: 0,
            replayEntries: [],
            hasMore: false,
            reloadRequired: false,
          });
          break;
        }
        const requestedEpoch = String(msg.epoch || "").trim();
        const reset = !!requestedEpoch && requestedEpoch !== this.reliableRelayJournal.epoch;
        const requestedAfterSequence = reset ? 0 : Math.max(0, Math.floor(Number(msg.afterSequence) || 0));
        const replay = this.reliableRelayJournal.replayAfter(
          requestedAfterSequence,
          (entry) => this.clientCanReceiveReliableRelayEntry(client, entry),
          WS_RELIABLE_RELAY_REPLAY_BATCH,
        );
        const pageEntries: Array<{ entry: ReliableRelayEntry; message: Record<string, unknown>; bytes: number }> = [];
        let pageBytes = 256;
        for (const entry of replay.entries) {
          const message = this.createReliableRelayMessage(entry, true);
          const bytes = Buffer.byteLength(JSON.stringify(message), "utf8") + 1;
          if (pageEntries.length > 0 && pageBytes + bytes > WS_RELIABLE_RELAY_RESUME_ENVELOPE_BYTES) break;
          pageEntries.push({ entry, message, bytes });
          pageBytes += bytes;
        }
        const pageTruncated = pageEntries.length < replay.entries.length;
        let replayed = 0;
        let deliveredThroughSequence = requestedAfterSequence;
        let replayBackpressured = false;
        const replayEntries: Record<string, unknown>[] = [];
        for (const pageEntry of pageEntries) {
          if (!this.sendReliableRelayEntry(client, pageEntry.entry, true)) {
            replayBackpressured = true;
            break;
          }
          replayEntries.push(pageEntry.message);
          replayed += 1;
          deliveredThroughSequence = pageEntry.entry.sequence;
        }
        const throughSequence = replayBackpressured || pageTruncated
          ? deliveredThroughSequence
          : replay.throughSequence;
        const hasMore = replayBackpressured || pageTruncated || replay.hasMore;
        this.sendJson(client.ws, {
          type: "RELIABLE_RELAY_RESUMED",
          requestId: msg.requestId,
          epoch: this.reliableRelayJournal.epoch,
          requestedAfterSequence,
          earliestSequence: replay.earliestSequence,
          latestSequence: replay.latestSequence,
          throughSequence,
          replayed,
          replayEntries,
          hasMore,
          retryAfterMs: replayBackpressured ? 250 : 0,
          gap: replay.gap,
          reset,
        });
        this.recordDebug("relay:reliable-resume", {
          username: client.username,
          requestedAfterSequence,
          throughSequence,
          latestSequence: replay.latestSequence,
          replayed,
          replayEnvelopeBytes: pageBytes,
          pageTruncated,
          hasMore,
          gap: replay.gap,
          reset,
          replayBackpressured,
        });
        break;
      }

      case "RELAY": {
        // Forward a message from one client to another via WebSocket
        // Used for low-latency signaling (remote desktop input, etc.)
        if (!this.consumeClientTokens(client, "relay", 1, WS_RELAY_PER_SECOND, WS_RELAY_BURST)) {
          this.wsCounters.rateLimitedRelay += 1;
          if (this.getIpThrottle(client.remoteIp).multiplier < 1) {
            this.wsCounters.ipThrottledRelay += 1;
          }
          this.sendJson(client.ws, {
            type: "ERROR",
            code: "RELAY_RATE_LIMITED",
            message: "Too many relay messages",
          });
          break;
        }
        const relayPayloadBytes = Buffer.byteLength(String(msg.payload || ""), "utf8");
        if (relayPayloadBytes > WS_MAX_RELAY_PAYLOAD_BYTES) {
          this.wsCounters.rejectedOversizedRelay += 1;
          this.sendJson(client.ws, {
            type: "ERROR",
            code: "RELAY_TOO_LARGE",
            requestId: (msg as any).requestId,
            messageId: (msg as any).messageId,
            error: "RELAY_TOO_LARGE",
            bytes: relayPayloadBytes,
            maxBytes: WS_MAX_RELAY_PAYLOAD_BYTES,
            message: "Relay payload is too large",
          });
          break;
        }
        const relayAuthorization = authorizeRealtimeRelay(msg.payload, msg.recipient, {
          username: client.username,
          userId: client.userId,
          isGM: !!client.isGM || client.activeGameIsGM === true || isKeeperUsername(client.username),
        }, {
          reliable: false,
          payloadBytes: relayPayloadBytes,
        });
        this.recordAppMessageRegistryDecision(relayAuthorization, client, msg.recipient, false, relayPayloadBytes);
        if (!relayAuthorization.allowed) {
          if (relayAuthorization.code === "APP_MESSAGE_TOO_LARGE") this.wsCounters.rejectedOversizedRelay += 1;
          if (relayAuthorization.registryStatus !== "rejected") {
            this.recordDebug("relay:authorization-rejected", {
              username: client.username,
              userId: client.userId,
              recipient: String(msg.recipient || "").trim(),
              code: relayAuthorization.code,
              reason: relayAuthorization.reason,
              appId: relayAuthorization.appId,
              channel: relayAuthorization.channel,
              payloadType: relayAuthorization.payloadType,
            });
          }
          this.sendJson(client.ws, {
            type: "ERROR",
            code: relayAuthorization.code || "RELAY_FORBIDDEN",
            message: "Relay message was rejected by the app message policy",
            relayType: relayAuthorization.payloadType || "unknown",
          });
          break;
        }
        try {
          const parsedRelay = parseCocAppRelay(msg.payload);
          if (
            parsedRelay
            && !clientSupportsAppMessage(
              client.protocolCompatibility,
              parsedRelay.appId,
              parsedRelay.messageVersion,
            )
          ) {
            this.sendJson(client.ws, {
              type: "ERROR",
              code: "APP_PROTOCOL_INCOMPATIBLE",
              message: "This app version has no compatible shared message protocol",
              relayType: parsedRelay.payloadType || "unknown",
              reloadRequired: false,
            });
            break;
          }
        } catch {
          this.sendJson(client.ws, {
            type: "ERROR",
            code: "RELAY_INVALID_ENVELOPE",
            message: "Relay envelope could not be parsed",
            reloadRequired: false,
          });
          break;
        }
        const relayMsg: RelayMsg = {
          type: "RELAY",
          from: client.userId,
          fromLogin: client.username,
          payload: msg.payload,
          serverClock: serverMonotonicTime.stamp(),
        };
        const recipient = String(msg.recipient || "").trim();
        const relayEnvelope = this.parseRelayEnvelope(msg.payload);
        const delivery = this.deliverRelayMessage(client, recipient, relayMsg, "relay");
        this.recordRelayFanout(
          client,
          recipient,
          relayPayloadBytes,
          delivery.wireBytes,
          delivery.broadcast,
          delivery.sent.size,
          relayEnvelope,
        );
        try {
          const parsedRelay = parseCocAppRelay(msg.payload);
          this.reproducibleEventLog.recordRelay(this.reproducibleIdentity(client), {
            reliable: false,
            recipient,
            payload: parsedRelay?.payload,
            appId: parsedRelay?.appId,
            channel: parsedRelay?.channel,
            payloadType: parsedRelay?.payloadType,
            delivered: delivery.sent.size,
            bytes: relayPayloadBytes,
          });
        } catch {
          // Authorization already validated the envelope; recording must not affect delivery.
        }
        break;
      }

      case "SHAKE_DEVICE_REGISTER": {
        try {
          if (!this.shakeEntropyService) throw new ShakeEntropyError("SHAKE_ENTROPY_UNAVAILABLE");
          const status = this.shakeEntropyService.registerDevice({
            connectionId: client.connectionId,
            username: client.username,
            label: String(msg.label || "").slice(0, 100),
            send: (message) => this.safeSendJson(client.ws, message, "shake:device"),
          }, {
            deviceId: msg.deviceId,
            ready: msg.ready === true,
            sensorAvailable: msg.sensorAvailable !== false,
          });
          this.sendJson(client.ws, { ...status, requestId: msg.requestId });
        } catch (error) {
          const code = error instanceof ShakeEntropyError ? error.code : "SHAKE_DEVICE_REGISTER_FAILED";
          this.sendJson(client.ws, { type: "SHAKE_ERROR", requestId: msg.requestId, error: code });
        }
        break;
      }

      case "SHAKE_DEVICE_UPDATE": {
        try {
          if (!this.shakeEntropyService) throw new ShakeEntropyError("SHAKE_ENTROPY_UNAVAILABLE");
          const status = this.shakeEntropyService.updateDevice(client.connectionId, client.username, {
            ready: typeof msg.ready === "boolean" ? msg.ready : undefined,
            sensorAvailable: typeof msg.sensorAvailable === "boolean" ? msg.sensorAvailable : undefined,
          });
          this.sendJson(client.ws, { ...status, requestId: msg.requestId });
        } catch (error) {
          const code = error instanceof ShakeEntropyError ? error.code : "SHAKE_DEVICE_UPDATE_FAILED";
          this.sendJson(client.ws, { type: "SHAKE_ERROR", requestId: msg.requestId, error: code });
        }
        break;
      }

      case "SHAKE_PREFERENCE_SET": {
        try {
          if (!this.shakeEntropyService) throw new ShakeEntropyError("SHAKE_ENTROPY_UNAVAILABLE");
          const status = this.shakeEntropyService.setPreference(client.username, msg.enabled === true);
          this.sendJson(client.ws, { ...status, requestId: msg.requestId });
        } catch (error) {
          const code = error instanceof ShakeEntropyError ? error.code : "SHAKE_PREFERENCE_FAILED";
          this.sendJson(client.ws, { type: "SHAKE_ERROR", requestId: msg.requestId, error: code });
        }
        break;
      }

      case "SHAKE_STATUS_GET": {
        if (!this.shakeEntropyService) {
          this.sendJson(client.ws, {
            type: "SHAKE_ERROR",
            requestId: msg.requestId,
            error: "SHAKE_ENTROPY_UNAVAILABLE",
          });
          break;
        }
        this.sendJson(client.ws, {
          ...this.shakeEntropyService.getStatus(client.username),
          requestId: msg.requestId,
        });
        break;
      }

      case "SHAKE_ENTROPY_COMMIT": {
        try {
          if (!this.shakeEntropyService) throw new ShakeEntropyError("SHAKE_ENTROPY_UNAVAILABLE");
          const result = this.shakeEntropyService.acceptCommit(client.connectionId, client.username, {
            challengeId: msg.challengeId,
            commitment: msg.commitment,
            motionDigest: msg.motionDigest,
            sampleCount: msg.sampleCount,
            durationMs: msg.durationMs,
            peak: msg.peak,
            energy: msg.energy,
          });
          this.sendJson(client.ws, { ...result, requestId: msg.requestId });
        } catch (error) {
          const code = error instanceof ShakeEntropyError ? error.code : "SHAKE_COMMIT_FAILED";
          this.sendJson(client.ws, { type: "SHAKE_ERROR", requestId: msg.requestId, error: code });
        }
        break;
      }

      case "SHAKE_ENTROPY_REVEAL": {
        try {
          if (!this.shakeEntropyService) throw new ShakeEntropyError("SHAKE_ENTROPY_UNAVAILABLE");
          const result = this.shakeEntropyService.acceptReveal(client.connectionId, client.username, {
            challengeId: msg.challengeId,
            seedBase64: msg.seedBase64,
            nonceBase64: msg.nonceBase64,
            motionDigest: msg.motionDigest,
          });
          this.sendJson(client.ws, { ...result, requestId: msg.requestId });
        } catch (error) {
          const code = error instanceof ShakeEntropyError ? error.code : "SHAKE_REVEAL_FAILED";
          this.sendJson(client.ws, { type: "SHAKE_ERROR", requestId: msg.requestId, error: code });
        }
        break;
      }

      // =============================================
      // Fire-and-forget commands (no WS response)
      // =============================================

      case "ROLL": {
        const resolvedNavn = msg.navn || client.userId;
        const requestId = typeof msg.requestId === "number" && Number.isFinite(msg.requestId)
          ? msg.requestId
          : undefined;
        const recoveryToken = this.normalizeRollRecoveryToken(msg.rollId || msg.recoveryToken);
        const recoveryOwner = this.getRollRecoveryOwner(client);
        const recoveryKey = this.getRollRecoveryKey(recoveryOwner, recoveryToken);
        this.pruneRecentRollResults();

        if (requestId !== undefined && recoveryKey) {
          const cached = this.recentRollResults.get(recoveryKey);
          if (cached) {
            if (!this.rollExpressionMatches(msg.expression, cached.expression)) {
              this.sendJson(client.ws, {
                type: "ROLL_RESULT",
                requestId,
                rollId: recoveryToken,
                recoveryToken,
                error: "ROLL_ID_CONFLICT",
              });
              break;
            }
            this.rollCorrelationTotals.duplicateCompleted += 1;
            this.sendRollAccepted(client, requestId, recoveryToken, "completed", true);
            this.sendCachedRollResult(client, requestId, cached, { replayed: true });
            break;
          }

          const existingPending = this.findPendingRollResult(recoveryOwner, recoveryToken);
          if (existingPending) {
            if (!this.rollExpressionMatches(msg.expression, existingPending.expression)) {
              this.sendJson(client.ws, {
                type: "ROLL_RESULT",
                requestId,
                rollId: recoveryToken,
                recoveryToken,
                error: "ROLL_ID_CONFLICT",
              });
              break;
            }
            this.rollCorrelationTotals.duplicatePending += 1;
            this.addPendingRollWaiter(existingPending, client, requestId);
            this.sendRollAccepted(client, requestId, recoveryToken, "pending", true);
            break;
          }
        }

        const pendingRoll = requestId === undefined
          ? null
          : this.registerPendingRollResult(client, requestId, msg.expression, resolvedNavn, recoveryToken);
        if (pendingRoll) {
          this.sendRollAccepted(client, requestId!, recoveryToken, "pending", false);
          this.markRealtimeRollPressure(this.getResourceScope(client, msg.system || "dice"));
        }
        const respondToRollRequest = (response: Record<string, unknown>) => {
          if (!pendingRoll) return;
          this.finishPendingRollResult(pendingRoll, response);
        };
        if (WS_VERBOSE_TRANSPORT_LOGS) {
          console.log("[websocket] Roll requested");
        }
        const params: Record<string, string> = {
          kom: "RND",
          terning: msg.expression,
          system: msg.system || "",
          navn: resolvedNavn,
          browsertag: msg.browsertag || client.browsertag,
          target: String(msg.targetdefault ?? 6),
        };
        if (msg.pid != null) params.pid = String(msg.pid);
        if (msg.statestik) params.statestik = msg.statestik;
        if (msg.passord) params.passord = msg.passord;
        let generalShake: ReturnType<typeof openGeneralShake> | undefined;
        if (this.shakeEntropyService?.isEnabled(client.username)) {
          const syntaxError = getGeneralRollSyntaxError(params.system, params.terning);
          if (syntaxError) {
            respondToRollRequest({ error: syntaxError, status: 400 });
            if (!pendingRoll) {
              this.sendJson(client.ws, { type: "ERROR", code: "ROLL_SYNTAX_ERROR", message: syntaxError });
            }
            break;
          }
          try {
            if (usesGeneralArithmetic(params.system)) {
              generalShake = openGeneralShake(client.username, params.navn, params.terning);
              params.generalShakeId = generalShake.id;
              const preflight = await this.internalHttp(client, "GET", "/", params);
              if (preflight.status !== 200 || !generalShake.slot.prepared) {
                generalShake.close();
                if (preflight.status === 200 && preflight.body === "OK") {
                  respondToRollRequest({ status: 200, noRoll: true });
                } else {
                  const error = preflight.body.slice(0, 200) || "ROLL_FAILED";
                  respondToRollRequest({ status: preflight.status, error });
                  if (!pendingRoll) this.sendJson(client.ws, { type: "ERROR", code: preflight.status === 400 ? "ROLL_SYNTAX_ERROR" : "ROLL_FAILED", message: error });
                }
                break;
              }
            }
            const preparedShakeEntropy = await this.shakeEntropyService.requestRoll({
              username: client.username,
              requesterConnectionId: client.connectionId,
              rollId: recoveryToken || `ws-${client.connectionId}-${requestId ?? randomUUID()}`,
              expression: msg.expression,
              system: msg.system || "",
              player: resolvedNavn,
              notify: (message) => this.safeSendJson(client.ws, message, "shake:roll-status"),
            });
            params.shakeEntropyTicket = preparedShakeEntropy.ticket;
            if (generalShake) generalShake.slot.ticket = preparedShakeEntropy.ticket;
          } catch (error) {
            generalShake?.close();
            const code = error instanceof ShakeEntropyError ? error.code : "SHAKE_ENTROPY_FAILED";
            respondToRollRequest({ error: code });
            if (!pendingRoll) {
              this.sendJson(client.ws, {
                type: "ERROR",
                code,
                message: code,
              });
            }
            break;
          }
        }
        this.internalHttp(client, "GET", "/", params).then(resp => {
          if (resp.status >= 400) {
            const error = String(resp.body || "ROLL_FAILED").trim().substring(0, 200) || "ROLL_FAILED";
            console.error(`[websocket] ROLL HTTP ${resp.status}`);
            respondToRollRequest({ error, status: resp.status });
            if (!pendingRoll && resp.status === 400 && /^Syntax error\b/i.test(error)) {
              this.sendJson(client.ws, { type: "ERROR", code: "ROLL_SYNTAX_ERROR", message: error });
            }
            return;
          }
          const inlinePayload = this.extractRollQueuePayload(resp.body);
          if (inlinePayload && this.rollPayloadMatchesExpression(inlinePayload, msg.expression)) {
            respondToRollRequest({ payload: inlinePayload, userId: resolvedNavn, source: "http-response" });
          }
        }).catch(err => {
          const error = err && err.message ? String(err.message) : "ROLL_FAILED";
          console.error("[websocket] ROLL error:", error);
          respondToRollRequest({ error });
        }).finally(() => generalShake?.close());
        break;
      }

      case "CHAT_RECEIPT": {
        this.chatReceipts.get(msg.chatId)?.(client, msg.status === "rendered");
        break;
      }
      case "CHAT_DIRECT": {
        this.sendPrivateChat(client, msg);
        break;
      }
      case "CHAT_DEVICE_KEYS": {
        // Scope by authenticated connection, never the aliases in a key announcement.
        const requested = new Set(Array.isArray(msg.logins)
          ? msg.logins.filter(value => typeof value === "string").map(value => value.toUpperCase()) : []);
        const devices = [];
        const pending = new Set<string>();
        let bytes = 0;
        for (const peer of this.chatPeers(client)) {
          if (!requested.has(peer.username.toUpperCase())) continue;
          if (!peer.chatPublicBundle) {
            pending.add(peer.username);
            continue;
          }
          bytes += peer.chatPublicBundle.length;
          if (bytes > 512 * 1024) {
            this.sendJson(client.ws, {type:"CHAT_DEVICE_KEYS_RESULT",requestId:msg.requestId,error:"CHAT_DEVICE_LIMIT"});
            return;
          }
          devices.push({login:peer.username,bundle:peer.chatPublicBundle});
        }
        this.sendJson(client.ws, {type:"CHAT_DEVICE_KEYS_RESULT",requestId:msg.requestId,devices,pending:[...pending]});
        break;
      }
      case "CHAT": {
        const chatSender = msg.navn || client.userId;
        const chatTo = msg.to || "";
        const chatMsg = msg.msg || "";
        if (typeof chatMsg === "string" && chatMsg.startsWith("E2EE_KEYV1:") && chatMsg.length <= 32768) {
          const encoded = chatMsg.slice("E2EE_KEYV1:".length);
          if (/^[A-Za-z0-9_-]+$/.test(encoded)) client.chatPublicBundle = encoded;
        }
        const chatSystem = msg.system || "";
        const skipChatPersistence = this.shouldSkipChatPersistence(msg, chatMsg);

        if (!skipChatPersistence) {
          // HTTP proxy for persistence/history
          this.internalHttp(client, "GET", "/", {
            kom: "W",
            TO: chatTo,
            msg: chatMsg,
            system: chatSystem,
            navn: chatSender,
            browsertag: msg.browsertag || client.browsertag,
          }).catch(err =>
            console.error("[websocket] CHAT error:", err.message)
          );
        }

        // Direct WS broadcast for reliable real-time delivery.
        // The HTTP proxy path is unreliable for non-SL senders because
        // resolveRecipients() depends on sessionStore (may miss WS-only
        // clients) and getActiveGmGame() scoping may exclude players.
        if (chatMsg) {
          const now = new Date();
          const pad = (v: number, s = 2) => v.toString().padStart(s, "0");
          const ts = `${pad(now.getDate())}/${pad(now.getMonth()+1)}/${now.getFullYear()} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())},${pad(now.getMilliseconds(), 3)}`;
          const esc = (v: string) => v.replace(/,/g, "\\c");
          const escMsg = chatMsg
            .replace(/,/g, "\\c")
            .replace(/#/g, "\\h")
            .replace(/\+/g, "\\p")
            .replace(/&/g, "\\o")
            .replace(/</g, "\\l");
          let directCount = 0;
            const isAll = chatTo.toUpperCase() === "ALL";
            const wantsSl = chatTo.toUpperCase() === "SL";
            const playerPortSlTarget = wantsSl && client.port === "player";
            for (const [ws, otherClient] of this.clients) {
              if (otherClient.userId === client.userId) continue;
              if (ws.readyState !== WebSocket.OPEN) continue;
              // For ALL: send to everyone.
              // For directed: match recipient by userId (case-insensitive).
              // For player-port apps, "SL" means the GM player session only.
              if (!isAll) {
                const directMatch = !playerPortSlTarget && otherClient.userId.toUpperCase() === chatTo.toUpperCase();
                const gmPlayerPortMatch = wantsSl && otherClient.isGM && otherClient.port === "player";
                if (!directMatch && !gmPlayerPortMatch) continue;
              }
            const toField = isAll ? "all" : esc(chatTo);
            const payload = `#,${esc(otherClient.userId)},${chatSystem},${ts},WRITE,${toField},${esc(chatSender)},${escMsg}`;
            if (this.safeSendRaw(ws, JSON.stringify({ type: "QUEUE_MESSAGE", payload, userId: otherClient.userId, sourceLogin: client.username }), "chat:direct")) {
              directCount++;
            }
          }
          console.log(`[websocket] Chat delivered to ${directCount} clients`);
        }
        break;
      }

      case "BROADCAST": {
        const broadcastNavn = client.port === "gm" ? "SL" : client.userId;
        this.internalHttp(client, "GET", "/", {
          kom: "B",
          FROM: msg.from,
          TO: msg.to,
          browsertag: msg.browsertag || client.browsertag,
          navn: broadcastNavn,
        }).then(resp => {
          if (resp.status >= 400) {
            console.error(`[websocket] BROADCAST HTTP ${resp.status}`);
          }
        }).catch(err =>
          console.error("[websocket] BROADCAST error:", err.message)
        );
        break;
      }

      case "GAME_BROADCAST": {
        this.internalHttp(client, "GET", "/", {
          kom: "GAMEBROADCAST",
          FROM: msg.from,
          TO: msg.to,
          ON: msg.on === false ? "FALSE" : "TRUE",
          name: msg.name || msg.gameName || "",
          navn: client.userId,
        }).then(resp => {
          if (resp.status >= 400) {
            console.error(`[websocket] GAME_BROADCAST HTTP ${resp.status}`);
          }
        }).catch(err =>
          console.error("[websocket] GAME_BROADCAST error:", err.message)
        );
        break;
      }

      case "GAME_ENTER": {
        // Declare which game the client is currently playing in.
        // Updates activeGames on the server so GAMEBROADCAST targets the right game.
        const requestId = (msg as any).requestId;
        try {
          const resp = await this.internalHttp(client, "GET", "/", {
            kom: "GAMEENTER",
            name: msg.name || "",
            // Game membership and activeGames are keyed by login username.
            // userId may be a character/display name after SUBSCRIBE.
            navn: client.username || client.userId,
          });
          if (resp.status >= 400) {
            console.error(`[websocket] GAME_ENTER HTTP ${resp.status}`);
            if (requestId) {
              this.sendJson(client.ws, {
                type: "GAME_ENTER_RESULT",
                requestId,
                ok: false,
                status: resp.status,
                gameName: msg.name || "",
                error: resp.body.trim() || "GAME_ENTER_FAILED",
              });
            }
          } else {
            const body = String(resp.body || "");
            const enteredAsGM = /as\s+GM\b/i.test(body);
            if (enteredAsGM) {
              client.isGM = true;
            }
            this.setActiveGameForUser(client, msg.name, enteredAsGM);
            console.log("[websocket] Entered game");
            if (requestId) {
              this.sendJson(client.ws, {
                type: "GAME_ENTER_RESULT",
                requestId,
                ok: true,
                status: resp.status,
                gameName: msg.name || "",
                text: body,
              });
            }
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error("[websocket] GAME_ENTER error:", message);
          if (requestId) {
            this.sendJson(client.ws, {
              type: "GAME_ENTER_RESULT",
              requestId,
              ok: false,
              gameName: msg.name || "",
              error: message || "INTERNAL_ERROR",
            });
          }
        }
        break;
      }

      case "RESET": {
        this.internalHttp(client, "GET", "/", {
          kom: "R",
          system: msg.system || "",
          navn: msg.navn || client.userId,
          browsertag: msg.browsertag || client.browsertag,
          target: String(msg.targetdefault ?? 6),
        }).catch(err =>
          console.error("[websocket] RESET error:", err.message)
        );
        break;
      }

      case "LOG_CLEAR": {
        // "log clear" is the special RND expression that clears the dice log
        this.internalHttp(client, "GET", "/", {
          kom: "RND",
          terning: "log clear",
          system: msg.system || "",
          navn: msg.navn || client.userId,
          browsertag: msg.browsertag || client.browsertag,
          target: "6",
        }).catch(err =>
          console.error("[websocket] LOG_CLEAR error:", err.message)
        );
        break;
      }

      case "LOGOUT": {
        this.internalHttp(client, "GET", "/", {
          kom: "LOGOUT",
          navn: client.userId,
        }).catch(err =>
          console.error("[websocket] LOGOUT error:", err.message)
        );
        break;
      }

      // =============================================
      // Request-response commands (echo requestId)
      // =============================================

      case "USER_LIST": {
        try {
          const params: Record<string, string> = {
            kom: "U",
            system: msg.system || "",
            navn: msg.navn || client.userId,
            browsertag: msg.browsertag || client.browsertag,
          };
          if (msg.detailed != null) params.detailed = String(msg.detailed);
          const resp = await this.getInternalUserList(client, params);
          if (resp.status >= 400) {
            this.sendJson(client.ws, { requestId: msg.requestId, error: resp.body.trim() || "INTERNAL_ERROR" });
          } else {
            const chatAccounts = msg.detailed && client.port === "player" && getActiveGameContext(client.username)
              ? [...new Set(this.chatPeers(client).map(peer => peer.username))] : undefined;
            this.sendJson(client.ws, { type: "USER_LIST_RESULT", requestId: msg.requestId, data: resp.body, chatAccounts });
          }
        } catch {
          this.sendJson(client.ws, { requestId: msg.requestId, error: "INTERNAL_ERROR" });
        }
        break;
      }

      case "VERIFY": {
        try {
          const resp = await this.internalHttp(client, "GET", "/", {
            kom: "V",
            navn: msg.navn || client.userId,
          });
          // computeAjaxStatus returns "pending#metric" — pending>0 means active poll = online
          const raw = resp.body.trim().replace(/^OK<BR>/i, "");
          const parts = raw.split("#");
          const pending = parseInt(parts[0], 10) || 0;
          const metric = parseInt(parts[1], 10) || 0;
          this.sendJson(client.ws, {
            type: "VERIFY_RESULT",
            requestId: msg.requestId,
            status: pending > 0 ? 1 : 0,
            lastSeenSeconds: metric,
          });
        } catch {
          this.sendJson(client.ws, { requestId: msg.requestId, error: "INTERNAL_ERROR" });
        }
        break;
      }

      case "HISTORY": {
        try {
          const params: Record<string, string> = {
            kom: "T",
            system: msg.system || "",
            navn: msg.navn || client.userId,
            browsertag: msg.browsertag || client.browsertag,
            target: String(msg.targetdefault ?? 6),
          };
          if (msg.pid != null) params.pid = String(msg.pid);
          // Short timeout — we want immediate queue drain, not long-polling wait
          const resp = await this.internalHttp(client, "GET", "/", params, undefined, undefined, 5000);
          this.sendJson(client.ws, {
            type: "HISTORY_RESULT",
            requestId: msg.requestId,
            text: resp.body,
          });
        } catch {
          // Timeout is acceptable — return empty history
          this.sendJson(client.ws, {
            type: "HISTORY_RESULT",
            requestId: msg.requestId,
            text: "",
          });
        }
        break;
      }

      case "CHECK_SESSION": {
        this.recordDebug("checkSession:start", {
          userId: client.userId,
          username: client.username,
          port: client.port,
        });
        try {
          const directState = await this.getDirectSessionState(client);
          if (directState) {
            this.recordDebug("checkSession:done", {
              userId: client.userId,
              username: client.username,
              status: directState.valid ? 200 : 401,
              valid: directState.valid,
              role: directState.role,
              displayName: directState.displayName,
              loginUsername: directState.loginUsername,
              source: "session-store",
            });
            this.sendJson(client.ws, {
              type: "SESSION_STATE",
              requestId: msg.requestId,
              valid: directState.valid,
              isGM: directState.isGM,
              username: directState.valid
                ? directState.loginUsername || directState.displayName || null
                : null,
              displayName: directState.displayName,
              loginUsername: directState.loginUsername,
              role: directState.role,
              accountGM: directState.accountGM,
            });
          } else {
            const resp = await this.internalHttp(client, "GET", "/", {
              kom: "CHECKSESSION",
            });
            if (resp.status === 401 || !resp.body.startsWith("OK")) {
              this.recordDebug("checkSession:done", {
                userId: client.userId,
                username: client.username,
                status: resp.status,
                valid: false,
                source: "internal-http-fallback",
              });
              this.sendJson(client.ws, {
                type: "SESSION_STATE",
                requestId: msg.requestId,
                valid: false,
                isGM: false,
                username: null,
                role: "",
                accountGM: "",
              });
            } else {
              // Response: "OK|displayName|role|accountGM|loginUsername"
              const parts = resp.body.trim().split("|");
              const displayName = parts[1] || "";
              const role = parts[2] || "PLAYER";
              const accountGM = parts[3] || "";
              const loginUsername = parts[4] || "";
              this.recordDebug("checkSession:done", {
                userId: client.userId,
                username: client.username,
                status: resp.status,
                valid: true,
                role,
                displayName,
                loginUsername,
                source: "internal-http-fallback",
              });
              this.sendJson(client.ws, {
                type: "SESSION_STATE",
                requestId: msg.requestId,
                valid: true,
                isGM: role === "GM" || role === "SL",
                username: loginUsername || displayName || null,
                displayName,
                loginUsername,
                role,
                accountGM,
              });
            }
          }
        } catch (error) {
          this.recordDebug("checkSession:error", {
            userId: client.userId,
            username: client.username,
            error: error instanceof Error ? error.message : String(error),
          });
          this.sendJson(client.ws, { requestId: msg.requestId, error: "INTERNAL_ERROR" });
        }
        break;
      }

      case "TRANSFER_LIMITS_GET": {
        this.sendJson(client.ws, this.getTransferLimitStatus(client, msg.requestId));
        break;
      }

      case "TRANSFER_LIMITS_SET": {
        if (!this.canSetServerTransferLimit(client)) {
          this.sendJson(client.ws, {
            requestId: msg.requestId,
            error: "TRANSFER_LIMIT_PERMISSION_DENIED",
          });
          break;
        }
        const serverBytesPerSecond = normalizeTransferBytesPerSecond(msg.serverBytesPerSecond);
        const snapshot = this.transferLimitStore
          ? this.transferLimitStore.setServerBytesPerSecond(serverBytesPerSecond)
          : {
              scope: "file+mirror" as const,
              serverBytesPerSecond,
              updatedAt: Date.now(),
            };
        this.transferThrottle.setRate(snapshot.serverBytesPerSecond);
        this.recordDebug("transfer-limits:set", {
          username: client.username,
          userId: client.userId,
          serverBytesPerSecond: snapshot.serverBytesPerSecond,
        });
        this.sendJson(client.ws, this.getTransferLimitStatus(client, msg.requestId));
        this.notifyTransferLimitsChanged();
        break;
      }

      case "FILE_LIST": {
        await this.handleFileListRequest(client, msg);
        break;
      }

      case "FILE_MKDIR": {
        await this.handleDirectFileMkdir(client, msg);
        break;
      }

      case "FILE_DELETE": {
        try {
          const resp = await this.internalFileHttp(client, {
            kom: "FRM",
            path: msg.path,
            navn: msg.navn || client.userId,
          }, msg);
          if (resp.status >= 400) {
            const errorCode = resp.status === 401 ? "NOT_LOGGED_IN" : resp.body.trim();
            this.sendJson(client.ws, { requestId: msg.requestId, error: errorCode });
          } else {
            this.invalidateInternalFileReadCaches(client.username);
            this.sendJson(client.ws, { type: "FILE_RESULT", requestId: msg.requestId, text: "OK" });
          }
        } catch (error) {
          this.sendFileRequestError(client, msg.requestId, error);
        }
        break;
      }

      case "FILE_DOWNLOAD": {
        try {
          const params: Record<string, string> = {
            kom: "FDOWNLOAD",
            path: msg.path,
            navn: msg.navn || client.userId,
          };
          if (msg.decompress) params.decompress = "1";
          const resp = await this.internalFileHttp(client, params, msg);
          if (resp.status >= 400) {
            const errorCode = resp.status === 401 ? "NOT_LOGGED_IN" : resp.status === 404 ? "FILE_NOT_FOUND" : resp.body.trim();
            this.sendJson(client.ws, { requestId: msg.requestId, error: errorCode });
          } else {
            try {
              const fileData = JSON.parse(resp.body);
              this.sendJson(client.ws, {
                type: "FILE_DOWNLOAD_RESULT",
                requestId: msg.requestId,
                filename: fileData.filename,
                content: fileData.content,
                size: fileData.size,
              });
            } catch {
              this.sendJson(client.ws, { requestId: msg.requestId, error: "INTERNAL_ERROR" });
            }
          }
        } catch (error) {
          this.sendFileRequestError(client, msg.requestId, error);
        }
        break;
      }

      case "FILE_DOWNLOAD_START": {
        await this.handleChunkedDownloadStart(client, msg);
        break;
      }

      case "FILE_DOWNLOAD_CHUNK": {
        await this.handleChunkedDownloadChunk(client, msg);
        break;
      }

      case "FILE_MOVE": {
        try {
          const resp = await this.internalFileHttp(client, {
            kom: "FMV",
            src: msg.src,
            dst: msg.dst,
            navn: msg.navn || client.userId,
          }, msg);
          if (resp.status >= 400) {
            const errorCode = resp.status === 401 ? "NOT_LOGGED_IN"
              : resp.status === 404 ? "FILE_NOT_FOUND"
              : resp.status === 409 ? "ALREADY_EXISTS"
              : resp.body.trim();
            this.sendJson(client.ws, { requestId: msg.requestId, error: errorCode });
          } else {
            this.invalidateInternalFileReadCaches(client.username);
            this.sendJson(client.ws, { type: "FILE_RESULT", requestId: msg.requestId, text: "OK" });
          }
        } catch (error) {
          this.sendFileRequestError(client, msg.requestId, error);
        }
        break;
      }

      case "FILE_RMDIR": {
        try {
          const resp = await this.internalFileHttp(client, {
            kom: "FRMDIR",
            path: msg.path,
            navn: msg.navn || client.userId,
          }, msg);
          if (resp.status >= 400) {
            const errorCode = resp.status === 401 ? "NOT_LOGGED_IN"
              : resp.status === 404 ? "DIR_NOT_FOUND"
              : resp.status === 409 ? "DIR_NOT_EMPTY"
              : resp.body.trim();
            this.sendJson(client.ws, { requestId: msg.requestId, error: errorCode });
          } else {
            this.invalidateInternalFileReadCaches(client.username);
            this.sendJson(client.ws, { type: "FILE_RESULT", requestId: msg.requestId, text: "OK" });
          }
        } catch (error) {
          this.sendFileRequestError(client, msg.requestId, error);
        }
        break;
      }

      case "FILE_CHMOD": {
        try {
          const resp = await this.internalFileHttp(client, {
            kom: "FCHMOD",
            path: msg.path,
            mode: msg.mode,
            navn: msg.navn || client.userId,
          }, msg);
          if (resp.status >= 400) {
            const errorCode = resp.status === 401 ? "NOT_LOGGED_IN"
              : resp.status === 403 ? "PERMISSION_DENIED"
              : resp.status === 404 ? "FILE_NOT_FOUND"
              : resp.body.trim();
            this.sendJson(client.ws, { requestId: msg.requestId, error: errorCode });
          } else {
            this.invalidateInternalFileReadCaches(client.username);
            this.sendJson(client.ws, { type: "FILE_RESULT", requestId: msg.requestId, text: resp.body || "OK" });
          }
        } catch (error) {
          this.sendFileRequestError(client, msg.requestId, error);
        }
        break;
      }

      case "FILE_CHOWN": {
        try {
          const resp = await this.internalFileHttp(client, {
            kom: "FCHOWN",
            path: msg.path,
            owner: msg.owner,
            navn: msg.navn || client.userId,
          }, msg);
          if (resp.status >= 400) {
            const errorCode = resp.status === 401 ? "NOT_LOGGED_IN"
              : resp.status === 403 ? "PERMISSION_DENIED"
              : resp.status === 404 ? "FILE_NOT_FOUND"
              : resp.body.trim();
            this.sendJson(client.ws, { requestId: msg.requestId, error: errorCode });
          } else {
            this.invalidateInternalFileReadCaches(client.username);
            this.sendJson(client.ws, { type: "FILE_RESULT", requestId: msg.requestId, text: resp.body || "OK" });
          }
        } catch (error) {
          this.sendFileRequestError(client, msg.requestId, error);
        }
        break;
      }

      case "FILE_CHGRP": {
        try {
          const resp = await this.internalFileHttp(client, {
            kom: "FCHGRP",
            path: msg.path,
            group: msg.group,
            navn: msg.navn || client.userId,
          }, msg);
          if (resp.status >= 400) {
            const errorCode = resp.status === 401 ? "NOT_LOGGED_IN"
              : resp.status === 403 ? "PERMISSION_DENIED"
              : resp.status === 404 ? "FILE_NOT_FOUND"
              : resp.body.trim();
            this.sendJson(client.ws, { requestId: msg.requestId, error: errorCode });
          } else {
            this.invalidateInternalFileReadCaches(client.username);
            this.sendJson(client.ws, { type: "FILE_RESULT", requestId: msg.requestId, text: resp.body || "OK" });
          }
        } catch (error) {
          this.sendFileRequestError(client, msg.requestId, error);
        }
        break;
      }

      case "FILE_UPLOAD": {
        // Store metadata; the next binary frame is the file data
        client.pendingUpload = {
          requestId: msg.requestId,
          filename: msg.filename,
          path: msg.path || "",
          compressed: !!msg.compressed,
          navn: msg.navn || client.userId,
        };
        break;
      }

      case "FILE_UPLOAD_START": {
        await this.handleChunkedUploadStart(client, msg);
        break;
      }

      case "FILE_UPLOAD_CHUNK": {
        client.pendingUploadChunk = {
          requestId: msg.requestId,
          uploadId: msg.uploadId,
          offset: Number(msg.offset || 0),
          chunkSize: Number(msg.chunkSize || 0),
        };
        break;
      }

      case "FILE_UPLOAD_FINISH": {
        await this.handleChunkedUploadFinish(client, msg);
        break;
      }

      case "FILE_UPLOAD_CANCEL": {
        const uploadId = String(msg.uploadId || "").trim();
        const session = this.uploadSessions.get(uploadId);
        if (!session || session.username !== client.username) {
          this.sendJson(client.ws, { requestId: msg.requestId, error: "UPLOAD_SESSION_NOT_FOUND" });
          break;
        }
        if (session.busy) {
          this.sendJson(client.ws, { requestId: msg.requestId, error: "UPLOAD_BUSY" });
          break;
        }
        this.uploadSessions.delete(uploadId);
        await this.cleanupUploadSessionContent(session);
        this.sendJson(client.ws, { type: "FILE_RESULT", requestId: msg.requestId, text: "Cancelled" });
        break;
      }

      case "QUOTA": {
        try {
          const params: Record<string, string> = {
            kom: "QUOTA",
            QUOTAkom: "get",
            navn: msg.navn || client.userId,
          };
          if (msg.target) params.target = msg.target;
          const resp = await this.internalFileHttp(client, params, msg);
          if (resp.status >= 400) {
            const errorCode = resp.status === 401 ? "NOT_LOGGED_IN" : resp.body.trim();
            this.sendJson(client.ws, { requestId: msg.requestId, error: errorCode });
          } else {
            // Response CSV: "usage,quota,available"
            const parts = resp.body.trim().split(",");
            this.sendJson(client.ws, {
              type: "QUOTA_RESULT",
              requestId: msg.requestId,
              usage: parseInt(parts[0], 10) || 0,
              quota: parseInt(parts[1], 10) || 0,
              available: parseInt(parts[2], 10) || 0,
            });
          }
        } catch (error) {
          this.sendFileRequestError(client, msg.requestId, error);
        }
        break;
      }

      case "MIRROR_MANIFEST_GET": {
        try {
          const resolved = this.resolveMirrorRoot(client, msg.rootPath);
          if (!resolved) {
            this.sendJson(client.ws, { requestId: msg.requestId, error: "MIRROR_ROOT_INVALID" });
            break;
          }
          this.addMirrorSubscription(resolved.rootPath, client.ws);
          const entries = await this.collectMirrorManifestEntries(resolved.absoluteRoot);
          let revision = 0;
          for (const entry of entries) {
            revision = Math.max(revision, Number(entry.modified) || 0);
          }
          if (!revision) {
            try {
              const stat = await fs.promises.stat(resolved.absoluteRoot);
              revision = Math.round(stat.mtimeMs || Date.now());
            } catch {
              revision = Date.now();
            }
          }
          this.recordDebug("mirror:manifest", {
            rootPath: resolved.rootPath,
            entryCount: entries.length,
            revision,
          });
          this.sendJson(client.ws, {
            type: "MIRROR_MANIFEST_RESULT",
            requestId: msg.requestId,
            rootPath: resolved.rootPath,
            revision,
            entries,
            rootStatus: this.buildMirrorRootStatus(resolved.rootPath, entries, revision),
          });
        } catch (error) {
          this.sendJson(client.ws, { requestId: msg.requestId, error: "INTERNAL_ERROR" });
        }
        break;
      }

      case "MIRROR_FILE_GET": {
        try {
          const resolved = this.resolveMirrorEntryPath(client, msg.rootPath, msg.relPath);
          if (!resolved) {
            this.sendJson(client.ws, { requestId: msg.requestId, error: "MIRROR_ROOT_INVALID" });
            break;
          }
          const stat = await fs.promises.stat(resolved.absolutePath);
          if (stat.isDirectory()) {
            this.sendJson(client.ws, {
              type: "MIRROR_FILE_RESULT",
              requestId: msg.requestId,
              rootPath: resolved.rootPath,
              relPath: resolved.relPath,
              isDir: 1,
              mimeType: "",
              modified: Math.round(stat.mtimeMs || Date.now()),
              size: 0,
              contentBase64: "",
            });
            break;
          }
          const data = await fs.promises.readFile(resolved.absolutePath);
          this.recordDebug("mirror:file:get", {
            rootPath: resolved.rootPath,
            relPath: resolved.relPath,
            size: data.length,
          });
          this.sendJson(client.ws, {
            type: "MIRROR_FILE_RESULT",
            requestId: msg.requestId,
            rootPath: resolved.rootPath,
            relPath: resolved.relPath,
            isDir: 0,
            mimeType: this.guessMirrorMimeType(resolved.relPath),
            modified: Math.round(stat.mtimeMs || Date.now()),
            size: data.length,
            contentBase64: data.toString("base64"),
          });
        } catch (error: any) {
          const code = error && error.code === "ENOENT" ? "FILE_NOT_FOUND" : "INTERNAL_ERROR";
          this.sendJson(client.ws, { requestId: msg.requestId, error: code });
        }
        break;
      }

      case "MIRROR_FILE_GET_START": {
        await this.handleMirrorChunkedDownloadStart(client, msg);
        break;
      }

      case "MIRROR_FILE_GET_CHUNK": {
        await this.handleMirrorChunkedDownloadChunk(client, msg);
        break;
      }

      case "MIRROR_FILE_PUT": {
        try {
          const resolved = this.resolveMirrorEntryPath(client, msg.rootPath, msg.relPath);
          if (!resolved) {
            this.sendJson(client.ws, { requestId: msg.requestId, error: "MIRROR_ROOT_INVALID" });
            break;
          }
          await runWebSocketFileOperation("ws:MIRROR_FILE_PUT", async () => {
            await fs.promises.mkdir(path.dirname(resolved.absolutePath), { recursive: true });
            if (msg.isDir) {
              await fs.promises.mkdir(resolved.absolutePath, { recursive: true });
            } else {
              const buffer = Buffer.from(String(msg.contentBase64 || ""), "base64");
              await writeFileAtomically({
                targetPath: resolved.absolutePath,
                transactionRoot: String(this.usersRoot || path.dirname(resolved.absolutePath)),
                buffer,
                expectedSize: buffer.length,
                priority: "normal",
              });
            }
          }, this.getResourceScope(client, "settings-mirror"));
          const modified = Number(msg.modified || Date.now()) || Date.now();
          try {
            await fs.promises.utimes(resolved.absolutePath, new Date(modified), new Date(modified));
          } catch {
            // ignore timestamp set failures
          }
          this.recordDebug("mirror:file:put", {
            rootPath: resolved.rootPath,
            relPath: resolved.relPath,
            isDir: !!msg.isDir,
          });
          this.sendJson(client.ws, {
            type: "MIRROR_FILE_RESULT",
            requestId: msg.requestId,
            rootPath: resolved.rootPath,
            relPath: resolved.relPath,
            revision: Date.now(),
            text: "OK",
          });
          this.notifyMirrorRootChanged(resolved.rootPath, Date.now(), client.ws);
        } catch (error: any) {
          const code = error instanceof AtomicFileWriteError || error instanceof PublicFileOperationQueueError
            ? error.code
            : "INTERNAL_ERROR";
          this.sendJson(client.ws, {
            requestId: msg.requestId,
            error: code,
            retryAfterMs: Number(error?.retryAfterMs || 0) || undefined,
          });
        }
        break;
      }

      case "MIRROR_FILE_PUT_START": {
        await this.handleMirrorChunkedUploadStart(client, msg);
        break;
      }

      case "MIRROR_FILE_PUT_CHUNK": {
        client.pendingUploadChunk = {
          requestId: msg.requestId,
          uploadId: msg.uploadId,
          offset: Number(msg.offset || 0),
          chunkSize: Number(msg.chunkSize || 0),
        };
        break;
      }

      case "MIRROR_FILE_PUT_FINISH": {
        await this.handleMirrorChunkedUploadFinish(client, msg);
        break;
      }

      case "MIRROR_FILE_DELETE": {
        try {
          const resolved = this.resolveMirrorEntryPath(client, msg.rootPath, msg.relPath);
          if (!resolved) {
            this.sendJson(client.ws, { requestId: msg.requestId, error: "MIRROR_ROOT_INVALID" });
            break;
          }
          await fs.promises.rm(resolved.absolutePath, { recursive: !!msg.recursive, force: true });
          this.recordDebug("mirror:file:delete", {
            rootPath: resolved.rootPath,
            relPath: resolved.relPath,
          });
          this.sendJson(client.ws, {
            type: "MIRROR_FILE_RESULT",
            requestId: msg.requestId,
            rootPath: resolved.rootPath,
            relPath: resolved.relPath,
            revision: Date.now(),
            text: "OK",
          });
          this.notifyMirrorRootChanged(resolved.rootPath, Date.now(), client.ws);
        } catch {
          this.sendJson(client.ws, { requestId: msg.requestId, error: "INTERNAL_ERROR" });
        }
        break;
      }

      case "MIRROR_FLUSH": {
        try {
          const resolved = this.resolveMirrorRoot(client, msg.rootPath);
          if (!resolved) {
            this.sendJson(client.ws, { requestId: msg.requestId, error: "MIRROR_ROOT_INVALID" });
            break;
          }
          const entries = await this.collectMirrorManifestEntries(resolved.absoluteRoot);
          let revision = 0;
          for (const entry of entries) {
            revision = Math.max(revision, Number(entry.modified) || 0);
          }
          if (!revision) revision = Date.now();
          this.sendJson(client.ws, {
            type: "MIRROR_ROOT_STATUS_RESULT",
            requestId: msg.requestId,
            rootStatus: this.buildMirrorRootStatus(resolved.rootPath, entries, revision),
          });
        } catch {
          this.sendJson(client.ws, { requestId: msg.requestId, error: "INTERNAL_ERROR" });
        }
        break;
      }

      case "MIRROR_SUBSCRIBE": {
        const resolved = this.resolveMirrorRoot(client, msg.rootPath);
        if (!resolved) {
          this.sendJson(client.ws, { requestId: msg.requestId, error: "MIRROR_ROOT_INVALID" });
          break;
        }
        this.addMirrorSubscription(resolved.rootPath, client.ws);
        this.sendJson(client.ws, {
          type: "MIRROR_SUBSCRIBED",
          requestId: msg.requestId,
          rootPath: resolved.rootPath,
        });
        break;
      }

      case "MIRROR_EXCLUDE_SET": {
        this.sendJson(client.ws, {
          type: "MIRROR_EXCLUDE_RESULT",
          requestId: msg.requestId,
          rootPath: this.normalizeMirrorRootPath(msg.rootPath),
          excludes: Array.isArray(msg.excludes) ? msg.excludes : [],
        });
        break;
      }

      case "MIRROR_ROOT_STATUS": {
        try {
          const resolved = this.resolveMirrorRoot(client, msg.rootPath);
          if (!resolved) {
            this.sendJson(client.ws, { requestId: msg.requestId, error: "MIRROR_ROOT_INVALID" });
            break;
          }
          const entries = await this.collectMirrorManifestEntries(resolved.absoluteRoot);
          let revision = 0;
          for (const entry of entries) {
            revision = Math.max(revision, Number(entry.modified) || 0);
          }
          if (!revision) revision = Date.now();
          this.sendJson(client.ws, {
            type: "MIRROR_ROOT_STATUS_RESULT",
            requestId: msg.requestId,
            rootStatus: this.buildMirrorRootStatus(resolved.rootPath, entries, revision),
          });
        } catch {
          this.sendJson(client.ws, { requestId: msg.requestId, error: "INTERNAL_ERROR" });
        }
        break;
      }

      default: {
        this.sendJson(client.ws, {
          type: "ERROR",
          code: "UNKNOWN_TYPE",
          message: `Unknown message type: ${(msg as any).type}`,
        });
      }
    }
  }

  private cleanupExpiredUploadSessions() {
    const now = Date.now();
    for (const [uploadId, session] of this.uploadSessions) {
      if (session.busy || now - session.lastTouched <= WebSocketService.CHUNK_UPLOAD_SESSION_TTL_MS) continue;
      this.uploadSessions.delete(uploadId);
      void this.cleanupUploadSessionContent(session);
    }
  }

  private async handleChunkedUploadStart(client: WsClient, msg: Extract<ClientMessage, { type: "FILE_UPLOAD_START" }>) {
    this.cleanupExpiredUploadSessions();
    if (!this.usersRoot) {
      this.sendJson(client.ws, { requestId: msg.requestId, error: "STORAGE_NOT_CONFIGURED" });
      return;
    }

    const uploadId = String(msg.uploadId || "").trim();
    const filename = String(msg.filename || "").trim();
    const totalSize = Number(msg.totalSize || 0);
    if (!uploadId || !filename || !Number.isSafeInteger(totalSize) || totalSize < 0) {
      this.sendJson(client.ws, { requestId: msg.requestId, error: "INVALID_UPLOAD_START" });
      return;
    }

    let session = this.uploadSessions.get(uploadId);
    if (!session) {
      const memoryUploadMaxBytes = getWsMemoryUploadMaxBytes();
      const useMemoryUpload = totalSize <= memoryUploadMaxBytes;
      let tempPath = "";
      let space: UploadSpace | undefined;
      try {
        space = await openUploadSpace(this.usersRoot, client.username, useMemoryUpload ? undefined : os.tmpdir());
        await space.ensure(0);
        if (!useMemoryUpload) tempPath = await this.createUploadTempFile("wsup");
      } catch (error) {
        space?.release();
        this.sendJson(client.ws, { requestId: msg.requestId, error: this.uploadStorageCode(error, "UPLOAD_TEMP_CREATE_FAILED") });
        return;
      }
      if (this.uploadSessions.has(uploadId)) {
        await this.cleanupUploadSessionContent({ space, tempPath });
        return this.handleChunkedUploadStart(client, msg);
      }
      session = {
        uploadId,
        username: client.username,
        kind: "file",
        filename,
        path: String(msg.path || ""),
        compressed: !!msg.compressed,
        totalSize,
        receivedBytes: 0,
        tempPath,
        space,
        memoryChunks: useMemoryUpload ? [] : undefined,
        memoryBytes: 0,
        createdAt: Date.now(),
        lastTouched: Date.now(),
      };
      this.uploadSessions.set(uploadId, session);
      this.recordDebug("file:upload:start", {
        uploadId,
        path: session.path,
        size: totalSize,
        memoryUpload: useMemoryUpload ? 1 : 0,
        memoryUploadMaxBytes,
      });
    } else if (
      session.username !== client.username ||
      session.filename !== filename ||
      session.path !== String(msg.path || "") ||
      session.compressed !== !!msg.compressed ||
      session.totalSize !== totalSize
    ) {
      this.sendJson(client.ws, {
        requestId: msg.requestId,
        error: "UPLOAD_SESSION_MISMATCH",
        uploadId,
        nextOffset: session.receivedBytes,
      });
      return;
    } else {
      session.lastTouched = Date.now();
    }

    this.sendJson(client.ws, {
      type: "FILE_UPLOAD_STATUS",
      requestId: msg.requestId,
      uploadId,
      nextOffset: session.receivedBytes,
      receivedBytes: session.receivedBytes,
      totalSize: session.totalSize,
      recommendedChunkSize: this.getRecommendedTransferChunkSize(msg.chunkSize),
    });
  }

  private async handleChunkedUploadFinish(client: WsClient, msg: Extract<ClientMessage, { type: "FILE_UPLOAD_FINISH" }>) {
    const uploadId = String(msg.uploadId || "").trim();
    const session = this.uploadSessions.get(uploadId);
    if (!uploadId || !session || session.username !== client.username) {
      this.sendJson(client.ws, { requestId: msg.requestId, error: "UPLOAD_SESSION_NOT_FOUND" });
      return;
    }
    if (session.kind !== "file") {
      this.sendJson(client.ws, { requestId: msg.requestId, error: "UPLOAD_SESSION_TYPE_MISMATCH" });
      return;
    }
    if (session.receivedBytes !== session.totalSize) {
      this.sendJson(client.ws, {
        requestId: msg.requestId,
        error: "UPLOAD_INCOMPLETE",
        uploadId,
        nextOffset: session.receivedBytes,
        receivedBytes: session.receivedBytes,
        totalSize: session.totalSize,
      });
      return;
    }

    if (session.busy) return this.sendJson(client.ws, { requestId: msg.requestId, error: "UPLOAD_BUSY" });
    session.busy = true;
    try {
      const targetKey = this.uploadTargetKey(client.username, session.path, session.filename, session.compressed);
      this.latestChunkedUploadFinishByTarget.set(targetKey, uploadId);
      const memoryChunks = Array.isArray(session.memoryChunks) ? session.memoryChunks : null;
      const saveInput: any = {
        usersRoot: this.usersRoot,
        username: client.username,
        originalFilename: session.filename,
        relDir: session.path,
        compressed: session.compressed,
        fileSize: session.receivedBytes,
      };
      if (memoryChunks) {
        saveInput.buffer = Buffer.concat(memoryChunks, session.receivedBytes);
      } else {
        saveInput.tempFilePath = session.tempPath;
      }
      let superseded = false;
      const result = await runWebSocketFileOperation("ws:FILE_UPLOAD_FINISH", async () => {
        if (this.latestChunkedUploadFinishByTarget.get(targetKey) !== uploadId) {
          superseded = true;
          await this.cleanupUploadSessionContent(session);
          return null;
        }
        return saveUploadedFile(saveInput, session.space);
      }, this.getResourceScope(client, "file-upload"));
      this.uploadSessions.delete(uploadId);
      await this.cleanupUploadSessionContent(session);
      if (this.latestChunkedUploadFinishByTarget.get(targetKey) === uploadId) {
        this.latestChunkedUploadFinishByTarget.delete(targetKey);
      }
      if (superseded || !result) {
        this.recordDebug("file:upload:superseded", {
          uploadId,
          path: session.path,
          filename: session.filename,
          size: session.receivedBytes,
        });
        this.sendJson(client.ws, {
          type: "FILE_RESULT",
          requestId: msg.requestId,
          text: `OK: superseded by newer upload (${session.filename})`,
        });
        return;
      }
      this.recordDebug("file:upload:finish", {
        uploadId,
        path: result.displayPath,
        size: result.fileSize,
        totalMs: result.totalMs,
        strategy: result.writeStrategy,
        memoryUpload: memoryChunks ? 1 : 0,
        timings: result.timings,
      });
      this.sendJson(client.ws, {
        type: "FILE_RESULT",
        requestId: msg.requestId,
        text: `OK: ${result.displayPath} (${result.fileSize} bytes)`,
      });
    } catch (err: any) {
      if (err instanceof PublicFileOperationQueueError) {
        this.sendJson(client.ws, {
          requestId: msg.requestId,
          error: err.code || "FILE_OPERATION_ERROR",
          uploadId,
          nextOffset: session.receivedBytes,
        });
        return;
      }
      if (err instanceof UploadSaveError) {
        this.sendJson(client.ws, {
          requestId: msg.requestId,
          error: err.code || "UPLOAD_ERROR",
          message: err.message || err.code || "UPLOAD_ERROR",
          retryAfterMs: Number(err.retryAfterMs || 0) || undefined,
          uploadId,
          nextOffset: session.receivedBytes,
        });
        return;
      }
      this.sendJson(client.ws, {
        requestId: msg.requestId,
        error: "UPLOAD_ERROR",
        uploadId,
        nextOffset: session.receivedBytes,
      });
    } finally {
      session.busy = false;
      session.lastTouched = Date.now();
    }
  }

  private async handleUploadChunkBinary(client: WsClient, data: Buffer) {
    const pending = client.pendingUploadChunk!;
    client.pendingUploadChunk = undefined;

    const session = this.uploadSessions.get(pending.uploadId);
    if (!session || session.username !== client.username) {
      this.sendJson(client.ws, {
        requestId: pending.requestId,
        error: "UPLOAD_SESSION_NOT_FOUND",
        uploadId: pending.uploadId,
        nextOffset: 0,
      });
      return;
    }

    if (pending.offset !== session.receivedBytes) {
      this.sendJson(client.ws, {
        requestId: pending.requestId,
        error: "UPLOAD_OFFSET_MISMATCH",
        uploadId: session.uploadId,
        nextOffset: session.receivedBytes,
        receivedBytes: session.receivedBytes,
        totalSize: session.totalSize,
      });
      return;
    }

    if (pending.chunkSize > 0 && pending.chunkSize !== data.length) {
      this.sendJson(client.ws, {
        requestId: pending.requestId,
        error: "UPLOAD_CHUNK_SIZE_MISMATCH",
        uploadId: session.uploadId,
        nextOffset: session.receivedBytes,
      });
      return;
    }

    if (session.receivedBytes + data.length > session.totalSize) {
      this.sendJson(client.ws, {
        requestId: pending.requestId,
        error: "UPLOAD_TOO_LARGE",
        uploadId: session.uploadId,
        nextOffset: session.receivedBytes,
      });
      return;
    }

    if (session.busy) return this.sendJson(client.ws, { requestId: pending.requestId, error: "UPLOAD_BUSY" });
    session.busy = true;
    try {
      await this.transferThrottle.consume(data.length);
      await session.space?.ensure(session.receivedBytes + data.length, true);
      if (Array.isArray(session.memoryChunks)) {
        session.memoryChunks.push(Buffer.from(data));
        session.memoryBytes = Number(session.memoryBytes || 0) + data.length;
      } else {
        try {
          await fs.promises.appendFile(session.tempPath, data);
        } catch (error) {
          try {
            await fs.promises.truncate(session.tempPath!, session.receivedBytes);
          } catch {
            this.uploadSessions.delete(session.uploadId);
            await this.cleanupUploadSessionContent(session);
          }
          throw error;
        }
        session.space?.noteStaged(data.length);
      }
      session.receivedBytes += data.length;
      session.lastTouched = Date.now();
      this.sendJson(client.ws, {
        type: session.kind === "mirror" ? "MIRROR_FILE_PUT_CHUNK_ACK" : "FILE_UPLOAD_CHUNK_ACK",
        requestId: pending.requestId,
        uploadId: session.uploadId,
        nextOffset: session.receivedBytes,
        receivedBytes: session.receivedBytes,
        totalSize: session.totalSize,
        done: session.receivedBytes === session.totalSize ? 1 : 0,
      });
    } catch (error) {
      const code = this.uploadStorageCode(error, "UPLOAD_WRITE_FAILED");
      const failedStorage = ["STORAGE_LOW_SPACE", "QUOTA_EXCEEDED", "UPLOAD_STORAGE_UNAVAILABLE"].includes(code);
      if (failedStorage) {
        this.uploadSessions.delete(session.uploadId);
        await this.cleanupUploadSessionContent(session);
      }
      this.sendJson(client.ws, {
        requestId: pending.requestId,
        error: code,
        uploadId: session.uploadId,
        nextOffset: failedStorage ? undefined : session.receivedBytes,
      });
    } finally {
      session.busy = false;
    }
  }

  private async handleMirrorChunkedUploadStart(client: WsClient, msg: Extract<ClientMessage, { type: "MIRROR_FILE_PUT_START" }>) {
    this.cleanupExpiredUploadSessions();

    const uploadId = String(msg.uploadId || "").trim();
    const totalSize = Number(msg.totalSize || 0);
    const resolved = this.resolveMirrorEntryPath(client, msg.rootPath, msg.relPath);
    if (!uploadId || !resolved || !Number.isSafeInteger(totalSize) || totalSize < 0) {
      this.sendJson(client.ws, { requestId: msg.requestId, error: "INVALID_MIRROR_UPLOAD_START" });
      return;
    }

    let session = this.uploadSessions.get(uploadId);
    if (!session) {
      let tempPath: string;
      let space: UploadSpace | undefined;
      try {
        space = await UploadSpace.open(this.usersRoot!, os.tmpdir());
        await space.ensure(0);
        tempPath = await this.createUploadTempFile("wsmirror");
      } catch (error) {
        space?.release();
        this.sendJson(client.ws, { requestId: msg.requestId, error: this.uploadStorageCode(error, "UPLOAD_TEMP_CREATE_FAILED") });
        return;
      }
      if (this.uploadSessions.has(uploadId)) {
        await this.cleanupUploadSessionContent({ space, tempPath });
        return this.handleMirrorChunkedUploadStart(client, msg);
      }
      session = {
        uploadId,
        username: client.username,
        kind: "mirror",
        filename: path.basename(resolved.relPath || "file"),
        path: "",
        compressed: false,
        rootPath: resolved.rootPath,
        relPath: resolved.relPath,
        mimeType: String(msg.mimeType || "").trim() || this.guessMirrorMimeType(resolved.relPath),
        modified: Number(msg.modified || Date.now()) || Date.now(),
        totalSize,
        receivedBytes: 0,
        tempPath,
        space,
        createdAt: Date.now(),
        lastTouched: Date.now(),
      };
      this.uploadSessions.set(uploadId, session);
    } else if (
      session.username !== client.username ||
      session.kind !== "mirror" ||
      session.rootPath !== resolved.rootPath ||
      session.relPath !== resolved.relPath ||
      session.totalSize !== totalSize
    ) {
      this.sendJson(client.ws, {
        requestId: msg.requestId,
        error: "UPLOAD_SESSION_MISMATCH",
        uploadId,
        nextOffset: session.receivedBytes,
      });
      return;
    } else {
      session.mimeType = String(msg.mimeType || session.mimeType || "").trim() || this.guessMirrorMimeType(resolved.relPath);
      session.modified = Number(msg.modified || session.modified || Date.now()) || Date.now();
      session.lastTouched = Date.now();
    }

    this.sendJson(client.ws, {
      type: "MIRROR_FILE_PUT_STATUS",
      requestId: msg.requestId,
      uploadId,
      rootPath: resolved.rootPath,
      relPath: resolved.relPath,
      nextOffset: session.receivedBytes,
      receivedBytes: session.receivedBytes,
      totalSize: session.totalSize,
      recommendedChunkSize: this.getRecommendedTransferChunkSize(msg.chunkSize),
    });
  }

  private async handleMirrorChunkedUploadFinish(client: WsClient, msg: Extract<ClientMessage, { type: "MIRROR_FILE_PUT_FINISH" }>) {
    const uploadId = String(msg.uploadId || "").trim();
    const session = this.uploadSessions.get(uploadId);
    if (!uploadId || !session || session.username !== client.username || session.kind !== "mirror") {
      this.sendJson(client.ws, { requestId: msg.requestId, error: "UPLOAD_SESSION_NOT_FOUND" });
      return;
    }
    if (session.receivedBytes !== session.totalSize) {
      this.sendJson(client.ws, {
        requestId: msg.requestId,
        error: "UPLOAD_INCOMPLETE",
        uploadId,
        nextOffset: session.receivedBytes,
        receivedBytes: session.receivedBytes,
        totalSize: session.totalSize,
      });
      return;
    }

    const resolved = this.resolveMirrorEntryPath(client, session.rootPath || "", session.relPath || "");
    if (!resolved) {
      this.sendJson(client.ws, { requestId: msg.requestId, error: "MIRROR_ROOT_INVALID" });
      return;
    }

    if (session.busy) return this.sendJson(client.ws, { requestId: msg.requestId, error: "UPLOAD_BUSY" });
    session.busy = true;
    try {
      const targetKey = this.mirrorUploadTargetKey(client.username, resolved.rootPath, resolved.relPath);
      this.latestMirrorUploadFinishByTarget.set(targetKey, uploadId);
      let superseded = false;
      await runWebSocketFileOperation("ws:MIRROR_FILE_PUT_FINISH", async () => {
        if (this.latestMirrorUploadFinishByTarget.get(targetKey) !== uploadId) {
          superseded = true;
          await this.cleanupUploadSessionContent(session);
          return;
        }
        await fs.promises.mkdir(path.dirname(resolved.absolutePath), { recursive: true });
        await writeFileAtomically({
          targetPath: resolved.absolutePath,
          transactionRoot: String(this.usersRoot || path.dirname(resolved.absolutePath)),
          sourcePath: session.tempPath,
          expectedSize: session.receivedBytes,
          consumeSource: true,
          priority: "normal",
        });
        try {
          await fs.promises.utimes(
            resolved.absolutePath,
            new Date(Number(session.modified || Date.now()) || Date.now()),
            new Date(Number(session.modified || Date.now()) || Date.now())
          );
        } catch {
          // Ignore timestamp set failures.
        }
      }, this.getResourceScope(client, "settings-mirror"));
      this.uploadSessions.delete(uploadId);
      await this.cleanupUploadSessionContent(session);
      if (this.latestMirrorUploadFinishByTarget.get(targetKey) === uploadId) {
        this.latestMirrorUploadFinishByTarget.delete(targetKey);
      }
      if (superseded) {
        this.recordDebug("mirror:file:put-superseded", {
          uploadId,
          rootPath: resolved.rootPath,
          relPath: resolved.relPath,
          size: session.receivedBytes,
        });
        this.sendJson(client.ws, {
          type: "MIRROR_FILE_RESULT",
          requestId: msg.requestId,
          rootPath: resolved.rootPath,
          relPath: resolved.relPath,
          revision: Date.now(),
          text: "OK: superseded by newer upload",
        });
        return;
      }
      const revision = Date.now();
      this.recordDebug("mirror:file:put-chunked", {
        rootPath: resolved.rootPath,
        relPath: resolved.relPath,
        size: session.receivedBytes,
        absolutePath: resolved.absolutePath,
      });
      this.sendJson(client.ws, {
        type: "MIRROR_FILE_RESULT",
        requestId: msg.requestId,
        rootPath: resolved.rootPath,
        relPath: resolved.relPath,
        absolutePath: resolved.absolutePath,
        revision,
        text: "OK",
      });
      this.notifyMirrorRootChanged(resolved.rootPath, revision, client.ws);
    } catch (err: any) {
      if (err instanceof PublicFileOperationQueueError || err instanceof AtomicFileWriteError) {
        this.sendJson(client.ws, {
          requestId: msg.requestId,
          error: err.code || "FILE_OPERATION_ERROR",
          retryAfterMs: Number(err.retryAfterMs || 0) || undefined,
          uploadId,
          nextOffset: session.receivedBytes,
        });
        return;
      }
      this.sendJson(client.ws, {
        requestId: msg.requestId,
        error: "UPLOAD_ERROR",
        uploadId,
        nextOffset: session.receivedBytes,
      });
    } finally {
      session.busy = false;
      session.lastTouched = Date.now();
    }
  }

  private async handleChunkedDownloadStart(client: WsClient, msg: Extract<ClientMessage, { type: "FILE_DOWNLOAD_START" }>) {
    const downloadId = String(msg.downloadId || "").trim();
    const filePath = String(msg.path || "").trim();
    if (!downloadId || !filePath) {
      this.sendJson(client.ws, { requestId: msg.requestId, error: "INVALID_DOWNLOAD_START" });
      return;
    }
    if (msg.decompress) {
      this.sendJson(client.ws, { requestId: msg.requestId, error: "DOWNLOAD_DECOMPRESS_UNSUPPORTED" });
      return;
    }

    try {
      const file = await this.runDirectFileTask(
        client,
        msg,
        "FDOWNLOAD",
        filePath,
        "meta",
        () => this.resolveDirectReadableFile(client, filePath)
      );
      const totalSize = Math.max(0, Number(file.stat?.size || 0));
      const filename = String(file.filename || path.basename(filePath));
      this.sendJson(client.ws, {
        type: "FILE_DOWNLOAD_STATUS",
        requestId: msg.requestId,
        downloadId,
        filename,
        totalSize,
        nextOffset: 0,
        recommendedChunkSize: this.getRecommendedTransferChunkSize(msg.chunkSize),
      });
    } catch (error) {
      this.sendFileRequestError(client, msg.requestId, this.mapDirectFileError(error, "FILE_DOWNLOAD_ERROR"));
    }
  }

  private async handleChunkedDownloadChunk(client: WsClient, msg: Extract<ClientMessage, { type: "FILE_DOWNLOAD_CHUNK" }>) {
    const downloadId = String(msg.downloadId || "").trim();
    const filePath = String(msg.path || "").trim();
    const offset = Math.max(0, Number(msg.offset || 0));
    const chunkSize = Math.max(1, Math.min(Number(msg.chunkSize || 0), 4 * 1024 * 1024));
    if (!downloadId || !filePath || !Number.isFinite(offset) || !Number.isFinite(chunkSize) || chunkSize <= 0) {
      this.sendJson(client.ws, { requestId: msg.requestId, error: "INVALID_DOWNLOAD_CHUNK" });
      return;
    }
    if (msg.decompress) {
      this.sendJson(client.ws, { requestId: msg.requestId, error: "DOWNLOAD_DECOMPRESS_UNSUPPORTED" });
      return;
    }

    try {
      const chunk = await this.runDirectFileTask(
        client,
        msg,
        "FDOWNLOAD",
        filePath,
        `range:${offset}:${chunkSize}`,
        async () => {
          const file = await this.resolveDirectReadableFile(client, filePath);
          const totalSize = Math.max(0, Number(file.stat?.size || 0));
          if (offset >= totalSize) throw this.createDirectFileError("DOWNLOAD_RANGE_INVALID");
          const readLength = Math.max(0, Math.min(chunkSize, totalSize - offset));
          const buffer = Buffer.allocUnsafe(readLength);
          let handle: fs.promises.FileHandle | null = null;
          try {
            handle = await withFsTimeout(
              fs.promises.open(file.absolutePath, "r"),
              10000,
              "file-download-open",
              "FILE_DOWNLOAD_TIMEOUT"
            );
            const readResult = await withFsTimeout(
              handle.read(buffer, 0, readLength, offset),
              30000,
              "file-download-read",
              "FILE_DOWNLOAD_TIMEOUT"
            );
            const bytesRead = Math.max(0, Number(readResult?.bytesRead || 0));
            if (!bytesRead && readLength > 0) throw this.createDirectFileError("DOWNLOAD_STALLED");
            return {
              body: buffer.subarray(0, bytesRead),
              totalSize,
              filename: file.filename || path.basename(filePath),
            };
          } finally {
            if (handle) {
              try { await handle.close(); } catch {}
            }
          }
        }
      );

      const nextOffset = offset + chunk.body.length;
      await this.transferThrottle.consume(chunk.body.length);

      this.sendJson(client.ws, {
        type: "FILE_DOWNLOAD_CHUNK_RESULT",
        requestId: msg.requestId,
        downloadId,
        filename: chunk.filename,
        offset,
        chunkSize: chunk.body.length,
        nextOffset,
        totalSize: chunk.totalSize,
        done: nextOffset >= chunk.totalSize ? 1 : 0,
        binaryFollows: 1,
      });
      if (!this.safeSendRaw(client.ws, this.encodeBinaryEnvelope(msg.requestId, chunk.body), "file:download-chunk")) {
        this.safeSendJson(client.ws, {
          type: "ERROR",
          requestId: msg.requestId,
          code: "SERVER_BUSY_FILES_OUTBOUND",
          error: "SERVER_BUSY_FILES_OUTBOUND",
          retryAfterMs: 500,
        }, "json");
      }
    } catch (error) {
      this.sendFileRequestError(client, msg.requestId, this.mapDirectFileError(error, "FILE_DOWNLOAD_ERROR"));
    }
  }

  private async handleMirrorChunkedDownloadStart(client: WsClient, msg: Extract<ClientMessage, { type: "MIRROR_FILE_GET_START" }>) {
    const downloadId = String(msg.downloadId || "").trim();
    const resolved = this.resolveMirrorEntryPath(client, msg.rootPath, msg.relPath);
    if (!downloadId || !resolved) {
      this.sendJson(client.ws, { requestId: msg.requestId, error: "INVALID_DOWNLOAD_START" });
      return;
    }

    try {
      const stat = await fs.promises.stat(resolved.absolutePath);
      if (stat.isDirectory()) {
        this.sendJson(client.ws, {
          type: "MIRROR_FILE_GET_STATUS",
          requestId: msg.requestId,
          downloadId,
          rootPath: resolved.rootPath,
          relPath: resolved.relPath,
          isDir: 1,
          mimeType: "",
          modified: Math.round(stat.mtimeMs || Date.now()),
          totalSize: 0,
          nextOffset: 0,
          recommendedChunkSize: this.getRecommendedTransferChunkSize(msg.chunkSize),
        });
        return;
      }
      this.sendJson(client.ws, {
        type: "MIRROR_FILE_GET_STATUS",
        requestId: msg.requestId,
        downloadId,
        rootPath: resolved.rootPath,
        relPath: resolved.relPath,
        isDir: 0,
        mimeType: this.guessMirrorMimeType(resolved.relPath),
        modified: Math.round(stat.mtimeMs || Date.now()),
        totalSize: Math.max(0, Number(stat.size || 0)),
        nextOffset: 0,
        recommendedChunkSize: this.getRecommendedTransferChunkSize(msg.chunkSize),
      });
    } catch (error: any) {
      const code = error && error.code === "ENOENT" ? "FILE_NOT_FOUND" : "INTERNAL_ERROR";
      this.sendJson(client.ws, { requestId: msg.requestId, error: code });
    }
  }

  private async handleMirrorChunkedDownloadChunk(client: WsClient, msg: Extract<ClientMessage, { type: "MIRROR_FILE_GET_CHUNK" }>) {
    const downloadId = String(msg.downloadId || "").trim();
    const resolved = this.resolveMirrorEntryPath(client, msg.rootPath, msg.relPath);
    const offset = Math.max(0, Number(msg.offset || 0));
    const chunkSize = Math.max(1, Math.min(Number(msg.chunkSize || 0), 4 * 1024 * 1024));
    if (!downloadId || !resolved || !Number.isFinite(offset) || !Number.isFinite(chunkSize) || chunkSize <= 0) {
      this.sendJson(client.ws, { requestId: msg.requestId, error: "INVALID_DOWNLOAD_CHUNK" });
      return;
    }

    let handle: fs.promises.FileHandle | null = null;
    try {
      const stat = await fs.promises.stat(resolved.absolutePath);
      if (stat.isDirectory()) {
        this.sendJson(client.ws, { requestId: msg.requestId, error: "FILE_IS_DIRECTORY" });
        return;
      }
      const totalSize = Math.max(0, Number(stat.size || 0));
      handle = await fs.promises.open(resolved.absolutePath, "r");
      const buffer = Buffer.alloc(Math.min(chunkSize, Math.max(0, totalSize - offset)));
      const readResult = await handle.read(buffer, 0, buffer.length, offset);
      const payload = buffer.subarray(0, readResult.bytesRead);
      const nextOffset = offset + payload.length;
      await this.transferThrottle.consume(payload.length);
      this.sendJson(client.ws, {
        type: "MIRROR_FILE_GET_CHUNK_RESULT",
        requestId: msg.requestId,
        downloadId,
        rootPath: resolved.rootPath,
        relPath: resolved.relPath,
        offset,
        chunkSize: payload.length,
        nextOffset,
        totalSize,
        done: nextOffset >= totalSize ? 1 : 0,
        binaryFollows: 1,
      });
      if (!this.safeSendRaw(client.ws, this.encodeBinaryEnvelope(msg.requestId, payload), "mirror:download-chunk")) {
        this.safeSendJson(client.ws, {
          type: "ERROR",
          requestId: msg.requestId,
          code: "SERVER_BUSY_FILES_OUTBOUND",
          error: "SERVER_BUSY_FILES_OUTBOUND",
          retryAfterMs: 500,
        }, "json");
      }
      this.recordDebug("mirror:file:get:chunk", {
        rootPath: resolved.rootPath,
        relPath: resolved.relPath,
        offset,
        chunkSize: payload.length,
        totalSize,
      });
    } catch (error: any) {
      const code = error && error.code === "ENOENT" ? "FILE_NOT_FOUND" : "INTERNAL_ERROR";
      this.sendJson(client.ws, { requestId: msg.requestId, error: code });
    } finally {
      if (handle) {
        try {
          await handle.close();
        } catch {
          // Ignore close failures.
        }
      }
    }
  }

  private getFileListUserGroups(username: string): string[] {
    try {
      const groups = typeof getUserGroups === "function" ? getUserGroups(username) : null;
      if (Array.isArray(groups) && groups.length > 0) {
        return groups;
      }
    } catch {
      // Fall through to default group.
    }
    return ["users"];
  }

  private resolveFileListPath(client: WsClient, relPath: string) {
    if (!this.usersRoot) return null;

    const rawPath = String(relPath || "").trim();
    let sanitized = "";
    try {
      sanitized = rawPath ? requirePortableRelativePath(rawPath) : "";
    } catch {
      return null;
    }

    if (sanitized.startsWith("~")) {
      const slashIdx = sanitized.indexOf("/");
      const targetUser = slashIdx > 0 ? sanitized.substring(1, slashIdx) : sanitized.substring(1);
      const subPath = slashIdx > 0 ? sanitized.substring(slashIdx + 1) : "";
      const safeName = String(targetUser || "").replace(/[^a-zA-Z0-9._-]/g, "_");
      if (!safeName || safeName === "." || safeName === "..") return null;
      const userHome = path.resolve(this.usersRoot, safeName);
      const absolutePath = path.resolve(userHome, subPath);
      if (!isPathInside(userHome, absolutePath)) return null;
      return { absolutePath, homeOwner: safeName, userHome };
    }

    const safeName = String(client.username || "").replace(/[^a-zA-Z0-9._-]/g, "_");
    if (!safeName || safeName === "." || safeName === "..") return null;
    const userHome = path.resolve(this.usersRoot, safeName);
    const absolutePath = path.resolve(userHome, sanitized);
    if (!isPathInside(userHome, absolutePath)) return null;
    return { absolutePath, homeOwner: safeName, userHome };
  }

  private createDirectFileError(code: string): Error {
    const error: any = new Error(code);
    error.code = code;
    return error;
  }

  private mapDirectFileError(error: unknown, fallback = "FILE_OPERATION_ERROR"): Error {
    const existing = String((error as any)?.code || (error as any)?.message || "").trim();
    if (/^[A-Z][A-Z0-9_]{2,79}$/.test(existing) && !["ENOENT", "EACCES", "EPERM", "ENOTDIR", "EISDIR"].includes(existing)) {
      return error as Error;
    }
    const fsCode = getFsErrorCode(error);
    if (fsCode === "ENOENT") return this.createDirectFileError("FILE_NOT_FOUND");
    if (fsCode === "EACCES" || fsCode === "EPERM") return this.createDirectFileError("PERMISSION_DENIED");
    if (fsCode === "EISDIR") return this.createDirectFileError("IS_A_DIRECTORY");
    if (fsCode === "ENOTDIR") return this.createDirectFileError("NOT_A_DIRECTORY");
    return this.createDirectFileError(fallback);
  }

  private runDirectFileTask<T>(
    client: WsClient,
    msg: FileRequestHints,
    command: string,
    requestedPath: string,
    dedupeSuffix: string,
    task: () => Promise<T>
  ): Promise<T> {
    const params = { kom: command, path: requestedPath, navn: client.username || client.userId };
    const context = this.createInternalFileTaskContext(client, params, msg);
    const meta = {
      method: "FS",
      port: client.port === "gm" ? this.gmPort : this.playerPort,
      kom: command,
      path: requestedPath,
      priority: context.priority,
      clientKey: context.clientKey,
      username: context.username,
      origin: context.origin,
      roomId: context.roomId,
      appId: context.appId,
      deadlineMs: context.deadlineMs,
      timeoutMs: context.deadlineMs,
    };
    const dedupeKey = [
      context.username.toLowerCase(),
      client.port,
      "direct",
      command,
      String(requestedPath || "").replace(/\\/g, "/"),
      dedupeSuffix,
    ].join("|");
    return this.runInternalFileHttpTask(task, meta, dedupeKey);
  }

  private async resolveDirectReadableFile(client: WsClient, requestedPath: string) {
    if (!client.username) throw this.createDirectFileError("NOT_LOGGED_IN");
    if (!this.usersRoot) throw this.createDirectFileError("STORAGE_NOT_CONFIGURED");
    if (!String(requestedPath || "").trim()) throw this.createDirectFileError("INVALID_PATH");
    const resolved = this.resolveFileListPath(client, requestedPath);
    if (!resolved) throw this.createDirectFileError("INVALID_PATH");
    const groups = this.getFileListUserGroups(client.username);
    if (!await permSvc.checkPermissionAsync(client.username, groups, !!client.isGM, resolved.absolutePath, "read", this.usersRoot)) {
      throw this.createDirectFileError("PERMISSION_DENIED");
    }
    const missingCacheKey = `${String(client.username || "").toLowerCase()}|${resolved.absolutePath}`;
    const missingUntil = this.directFileMissingCache.get(missingCacheKey) || 0;
    if (missingUntil > Date.now()) {
      this.directFileMissingCacheHits += 1;
      throw this.createDirectFileError("FILE_NOT_FOUND");
    }
    if (missingUntil) this.directFileMissingCache.delete(missingCacheKey);
    try {
      const stat = await withFsTimeout(
        fs.promises.stat(resolved.absolutePath),
        10000,
        "file-download-stat",
        "FILE_DOWNLOAD_TIMEOUT"
      );
      if (stat.isDirectory()) throw this.createDirectFileError("IS_A_DIRECTORY");
      return { ...resolved, stat, filename: path.basename(String(requestedPath || "")) };
    } catch (error) {
      if (getFsErrorCode(error) === "ENOENT") {
        if (this.directFileMissingCache.size >= 240) {
          const firstKey = this.directFileMissingCache.keys().next().value;
          if (firstKey) this.directFileMissingCache.delete(firstKey);
        }
        this.directFileMissingCache.set(missingCacheKey, Date.now() + DIRECT_FILE_MISSING_CACHE_TTL_MS);
      }
      throw this.mapDirectFileError(error, "FILE_DOWNLOAD_ERROR");
    }
  }

  private async handleDirectFileMkdir(client: WsClient, msg: Extract<ClientMessage, { type: "FILE_MKDIR" }>) {
    const requestedPath = String(msg.path || "").trim();
    try {
      const outcome = await this.runDirectFileTask(client, msg, "FMKDIR", requestedPath, "mkdir", async () => {
        if (!client.username) throw this.createDirectFileError("NOT_LOGGED_IN");
        if (!this.usersRoot) throw this.createDirectFileError("STORAGE_NOT_CONFIGURED");
        if (!requestedPath) throw this.createDirectFileError("INVALID_PATH");
        const resolved = this.resolveFileListPath(client, requestedPath);
        if (!resolved) throw this.createDirectFileError("INVALID_PATH");
        const parent = path.dirname(resolved.absolutePath);
        const groups = this.getFileListUserGroups(client.username);
        const [canWrite, canExecute] = await Promise.all([
          permSvc.checkDirPermissionAsync(client.username, groups, !!client.isGM, parent, "write", this.usersRoot),
          permSvc.checkDirPermissionAsync(client.username, groups, !!client.isGM, parent, "execute", this.usersRoot),
        ]);
        if (!canWrite || !canExecute) {
          throw this.createDirectFileError("PERMISSION_DENIED");
        }
        try {
          const existing = await fs.promises.lstat(resolved.absolutePath);
          if (!existing.isDirectory()) throw this.createDirectFileError("ALREADY_EXISTS");
          return { created: false };
        } catch (error) {
          if (String((error as any)?.code || "") !== "ENOENT") throw error;
        }
        await withFsTimeout(
          fs.promises.mkdir(resolved.absolutePath, { recursive: true }),
          15000,
          "file-mkdir",
          "FILE_MKDIR_TIMEOUT"
        );
        const primaryGroup = typeof getPrimaryGroup === "function" ? getPrimaryGroup(client.username) : "users";
        await permSvc.initPermissionsForNewEntryAsync(parent, path.basename(resolved.absolutePath), true, client.username, primaryGroup, this.usersRoot);
        await permSvc.initDirectoryPermissionsFileAsync(resolved.absolutePath, client.username, primaryGroup);
        return { created: true };
      });
      if (outcome.created) {
        this.internalFileMkdirOutcomes.created += 1;
        this.invalidateInternalFileReadCaches(client.username);
      } else {
        this.internalFileMkdirOutcomes.alreadyExists += 1;
      }
      this.sendJson(client.ws, {
        type: "FILE_RESULT",
        requestId: msg.requestId,
        text: "OK",
        alreadyExists: !outcome.created,
      });
    } catch (error) {
      this.internalFileMkdirOutcomes.failed += 1;
      this.sendFileRequestError(client, msg.requestId, this.mapDirectFileError(error, "FILE_MKDIR_ERROR"));
    }
  }

  private async handleFileListRequest(client: WsClient, msg: Extract<ClientMessage, { type: "FILE_LIST" }>) {
    const startedAt = Date.now();
    const requestedPath = String(msg.path || "");
    const showAll = String(msg.showall || "") === "1";

    if (!client.username) {
      this.sendJson(client.ws, { requestId: msg.requestId, error: "NOT_LOGGED_IN" });
      return;
    }
    if (!this.usersRoot) {
      this.sendJson(client.ws, { requestId: msg.requestId, error: "STORAGE_NOT_CONFIGURED" });
      return;
    }

    const resolved = this.resolveFileListPath(client, requestedPath);
    if (!resolved) {
      this.sendJson(client.ws, { requestId: msg.requestId, error: "INVALID_PATH" });
      return;
    }

    const username = String(client.username || "");
    const cacheKey = `${username.toLowerCase()}|${resolved.absolutePath}|${showAll ? 1 : 0}`;
    const cacheNegative = (code: string) => {
      if (code !== "DIR_NOT_FOUND" && code !== "NOT_A_DIRECTORY") return;
      if (this.fileListNegativeCache.size >= FILE_LIST_NEGATIVE_CACHE_MAX) {
        const firstKey = this.fileListNegativeCache.keys().next().value;
        if (firstKey) this.fileListNegativeCache.delete(firstKey);
      }
      this.fileListNegativeCache.set(cacheKey, {
        expiresAt: Date.now() + FILE_LIST_NEGATIVE_CACHE_TTL_MS,
        error: code,
      });
    };

    const cachedNegative = this.fileListNegativeCache.get(cacheKey);
    if (cachedNegative && cachedNegative.expiresAt > Date.now()) {
      this.fileListNegativeCacheHits += 1;
      this.recordDebug("fileList:negativeCache", {
        username,
        path: requestedPath,
        absolutePath: resolved.absolutePath,
        code: cachedNegative.error,
        durationMs: Date.now() - startedAt,
      });
      this.sendJson(client.ws, { requestId: msg.requestId, error: cachedNegative.error });
      return;
    }
    if (cachedNegative) {
      this.fileListNegativeCache.delete(cacheKey);
    }

    try {
      let listPromise = this.fileListInFlight.get(cacheKey);
      if (listPromise) {
        this.fileListDedupeHits += 1;
        this.recordDebug("fileList:dedupe", {
          username,
          path: requestedPath,
          absolutePath: resolved.absolutePath,
          durationMs: Date.now() - startedAt,
        });
      } else {
        listPromise = runDirectoryListOperation(`ws:FILE_LIST:${username}`, async () => {
          const targetStat = await withFsTimeout(
            fs.promises.lstat(resolved.absolutePath),
            5000,
            "preflight-lstat",
            "FILE_LIST_TIMEOUT"
          );
          if (!targetStat.isDirectory()) {
            throw makeFsCodeError("ENOTDIR", "Not a directory", resolved.absolutePath);
          }

          const groups = this.getFileListUserGroups(username);
          const isGM = !!client.isGM;
          const [canRead, canExecute] = await Promise.all([
            permSvc.checkDirPermissionAsync(username, groups, isGM, resolved.absolutePath, "read", this.usersRoot),
            permSvc.checkDirPermissionAsync(username, groups, isGM, resolved.absolutePath, "execute", this.usersRoot),
          ]);
          if (!canRead || !canExecute) {
            throw makeFsCodeError("EACCES", "Permission denied", resolved.absolutePath);
          }

          return listDirectoryForClient({
            dirPath: resolved.absolutePath,
            showAll,
            usersRoot: this.usersRoot,
            permSvc,
            statConcurrency: FILE_LIST_STAT_CONCURRENCY,
            timeoutPrefix: "FILE_LIST_TIMEOUT",
            skipRootLstat: true,
          });
        });
        this.fileListInFlight.set(cacheKey, listPromise);
        listPromise.then(
          () => this.fileListInFlight.delete(cacheKey),
          () => this.fileListInFlight.delete(cacheKey)
        );
      }
      const result = await listPromise;

      this.recordDebug("fileList:done", {
        username,
        path: requestedPath,
        absolutePath: resolved.absolutePath,
        count: result.length,
        durationMs: Date.now() - startedAt,
      });
      this.sendJson(client.ws, { type: "FILE_LIST_RESULT", requestId: msg.requestId, entries: result });
    } catch (error: any) {
      const code = getDirectoryListErrorCode(error);
      cacheNegative(code);
      this.recordDebug("fileList:error", {
        code,
        durationMs: Date.now() - startedAt,
      });
      if (isExpectedDirectoryListError(error)) {
        console.warn(`[ws:fileList] ${code}`);
      } else {
        console.error(`[ws:fileList] Listing failed: ${code}`);
      }
      this.sendJson(client.ws, { requestId: msg.requestId, error: code });
    }
  }

  // --- Internal HTTP routing ---

  private normalizeRollIdentity(value: unknown): string {
    return String(value || "").trim().toUpperCase();
  }

  private normalizeRollMatchText(value: unknown): string {
    return String(value || "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/\s+/g, "")
      .toUpperCase()
      .replace(/T(?=\d)/g, "D");
  }

  private rollPayloadMatchesExpression(payload: string, expression: string): boolean {
    const normalizedPayload = this.normalizeRollMatchText(payload);
    const normalizedExpression = this.normalizeRollMatchText(expression);
    if (!normalizedPayload || !normalizedExpression) return false;
    if (normalizedPayload.includes(normalizedExpression)) return true;
    const requestedLabel = normalizedExpression.match(/^"([^"]+)"/)?.[1] || "";
    if (requestedLabel) {
      const payloadLabel = normalizedPayload.match(/"([^"]+)"/)?.[1] || "";
      if (payloadLabel !== requestedLabel) return false;
    }
    const plainPayload = normalizedPayload.replace(/"[^"]*"/g, "");
    const plainExpression = normalizedExpression.replace(/"[^"]*"/g, "");
    return plainExpression.length >= 3 && plainPayload.includes(plainExpression);
  }

  private normalizeRollRecoveryToken(value: unknown): string {
    const token = String(value || "").trim();
    if (!token || token.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(token)) return "";
    return token;
  }

  private getRollRecoveryOwner(client: WsClient): string {
    return this.aliasKey(client.username || client.userId);
  }

  private getRollRecoveryKey(owner: string, recoveryToken: string): string {
    return owner && recoveryToken ? `${owner}|${recoveryToken}` : "";
  }

  private findPendingRollResult(owner: string, recoveryToken: string): PendingRollResult | undefined {
    if (!owner || !recoveryToken) return undefined;
    return Array.from(this.pendingRollResults).find((pending) => (
      !pending.settled
      && pending.recoveryOwner === owner
      && pending.recoveryToken === recoveryToken
    ));
  }

  private rollExpressionMatches(requested: unknown, stored: unknown): boolean {
    const requestedExpression = this.normalizeRollMatchText(requested || "");
    const storedExpression = this.normalizeRollMatchText(stored || "");
    return !requestedExpression || requestedExpression === storedExpression;
  }

  private addPendingRollWaiter(pending: PendingRollResult, client: WsClient, requestId: number): void {
    if (pending.waiters.some((waiter) => waiter.client === client && waiter.requestId === requestId)) return;
    pending.waiters.push({ client, requestId });
  }

  private sendRollAccepted(
    client: WsClient,
    requestId: number,
    recoveryToken: string,
    status: "pending" | "completed",
    duplicate = false,
  ): boolean {
    this.rollCorrelationTotals.accepted += 1;
    return this.safeSendJson(client.ws, {
      type: "ROLL_ACCEPTED",
      requestId,
      rollId: recoveryToken || undefined,
      recoveryToken: recoveryToken || undefined,
      status,
      duplicate,
      acceptedAt: Date.now(),
    }, "roll:accepted");
  }

  private sendCachedRollResult(
    client: WsClient,
    requestId: number,
    cached: CachedRollResult,
    details?: Record<string, unknown>,
  ): boolean {
    const sent = this.safeSendJson(client.ws, {
      ...cached.response,
      type: "ROLL_RESULT",
      requestId,
      originalRequestId: cached.originalRequestId,
      rollId: cached.recoveryToken,
      recoveryToken: cached.recoveryToken,
      ...(details || {}),
    }, "roll:cached-result");
    cached.lastSentAt = Date.now();
    cached.lastSendSucceeded = sent;
    return sent;
  }

  private restoreRecentRollResults(entries: unknown): number {
    if (!Array.isArray(entries)) return 0;
    const now = Date.now();
    let restored = 0;
    for (const source of entries.slice(-WebSocketService.ROLL_RESULT_RECOVERY_MAX)) {
      if (!source || typeof source !== "object") continue;
      const value = source as Record<string, any>;
      const recoveryToken = this.normalizeRollRecoveryToken(value.recoveryToken);
      const recoveryOwner = String(value.recoveryOwner || "").trim().toLowerCase();
      const expiresAt = Math.max(0, Math.floor(Number(value.expiresAt) || 0));
      const response = value.response && typeof value.response === "object" ? { ...value.response } : null;
      const payload = String(response?.payload || "");
      if (
        !recoveryToken
        || !recoveryOwner
        || expiresAt <= now
        || !response
        || !payload
        || Buffer.byteLength(payload, "utf8") > WebSocketService.ROLL_RESULT_RECOVERY_MAX_PAYLOAD_BYTES
      ) continue;
      const recoveryKey = this.getRollRecoveryKey(recoveryOwner, recoveryToken);
      if (!recoveryKey) continue;
      this.recentRollResults.set(recoveryKey, {
        recoveryToken,
        recoveryOwner,
        originalRequestId: Math.max(0, Math.floor(Number(value.originalRequestId) || 0)),
        expression: String(value.expression || "").slice(0, 500),
        response,
        createdAt: Math.max(0, Math.floor(Number(value.createdAt) || now)),
        expiresAt,
        acknowledgedAt: Math.max(0, Math.floor(Number(value.acknowledgedAt) || 0)),
        lastSentAt: 0,
        lastSendSucceeded: false,
        unacknowledgedReportedAt: 0,
        username: String(value.username || "").slice(0, 160),
        roomId: this.normalizeResourcePart(value.roomId, "__lobby__"),
        browsertag: String(value.browsertag || "").slice(0, 200),
        connectionId: String(value.connectionId || "").slice(0, 160),
      });
      restored += 1;
    }
    this.pruneRecentRollResults(now);
    return restored;
  }

  private snapshotRecentRollResults(): Array<Record<string, unknown>> {
    this.pruneRecentRollResults();
    return Array.from(this.recentRollResults.values()).map((cached) => ({
      recoveryToken: cached.recoveryToken,
      recoveryOwner: cached.recoveryOwner,
      originalRequestId: cached.originalRequestId,
      expression: cached.expression,
      response: cached.response,
      createdAt: cached.createdAt,
      expiresAt: cached.expiresAt,
      acknowledgedAt: cached.acknowledgedAt,
      username: cached.username,
      roomId: cached.roomId,
      browsertag: cached.browsertag,
      connectionId: cached.connectionId,
    }));
  }

  private pruneRecentRollResults(now = Date.now()): void {
    for (const [key, cached] of this.recentRollResults) {
      if (cached.expiresAt <= now) this.recentRollResults.delete(key);
    }
    while (this.recentRollResults.size > WebSocketService.ROLL_RESULT_RECOVERY_MAX) {
      const oldestKey = this.recentRollResults.keys().next().value;
      if (!oldestKey) break;
      this.recentRollResults.delete(oldestKey);
    }
  }

  private cacheRollResult(pending: PendingRollResult, response: Record<string, unknown>): void {
    const payload = String(response.payload || "");
    if (
      !pending.recoveryToken ||
      !pending.recoveryOwner ||
      response.error ||
      !payload ||
      Buffer.byteLength(payload, "utf8") > WebSocketService.ROLL_RESULT_RECOVERY_MAX_PAYLOAD_BYTES
    ) return;
    const recoveryKey = this.getRollRecoveryKey(pending.recoveryOwner, pending.recoveryToken);
    if (!recoveryKey) return;
    const now = Date.now();
    this.pruneRecentRollResults(now);
    this.recentRollResults.delete(recoveryKey);
    this.recentRollResults.set(recoveryKey, {
      recoveryToken: pending.recoveryToken,
      recoveryOwner: pending.recoveryOwner,
      originalRequestId: pending.requestId,
      expression: pending.expression,
      response: { ...response },
      createdAt: now,
      expiresAt: now + WebSocketService.ROLL_RESULT_RECOVERY_TTL_MS,
      acknowledgedAt: 0,
      lastSentAt: 0,
      lastSendSucceeded: false,
      unacknowledgedReportedAt: 0,
      username: pending.client.username,
      roomId: this.getClientResourceRoom(pending.client),
      browsertag: pending.client.browsertag,
      connectionId: pending.client.connectionId,
    });
    this.pruneRecentRollResults(now);
  }

  private auditUnacknowledgedRollResults(now = Date.now()): void {
    for (const cached of this.recentRollResults.values()) {
      if (
        cached.acknowledgedAt || cached.unacknowledgedReportedAt || !cached.lastSentAt ||
        now - cached.lastSentAt < WS_ROLL_UNACKNOWLEDGED_MS
      ) continue;
      cached.unacknowledgedReportedAt = now;
      this.rollCorrelationTotals.unacknowledgedSuspected += 1;
      this.clientMatrixMetrics.recordLoss({
        connectionId: cached.connectionId,
        userId: cached.username,
        username: cached.username,
        roomId: cached.roomId,
        isGM: false,
        browsertag: cached.browsertag,
      }, "roll-result-unacknowledged", 1, 0, now);
      this.recordDebug("roll:result-unacknowledged", {
        username: cached.username,
        browsertag: cached.browsertag,
        connectionId: cached.connectionId,
        requestId: cached.originalRequestId,
        recoveryToken: cached.recoveryToken.substring(0, 48),
        ageMs: Math.max(0, now - cached.lastSentAt),
        sendSucceeded: cached.lastSendSucceeded,
      });
    }
  }

  private registerPendingRollResult(
    client: WsClient,
    requestId: number,
    expression: string,
    resolvedNavn: string,
    recoveryTokenValue?: string,
  ): PendingRollResult {
    const identities = new Set<string>();
    [client.userId, client.username, resolvedNavn, ...Array.from(client.aliases || [])].forEach((value) => {
      const normalized = this.normalizeRollIdentity(value);
      if (normalized) identities.add(normalized);
    });
    const pending = {
      client,
      requestId,
      expression: String(expression || ""),
      recoveryToken: this.normalizeRollRecoveryToken(recoveryTokenValue),
      recoveryOwner: this.getRollRecoveryOwner(client),
      identities,
      createdAt: Date.now(),
      timer: null as any,
      settled: false,
      waiters: [{ client, requestId }],
    } as PendingRollResult;
    pending.timer = setTimeout(() => {
      this.finishPendingRollResult(pending, { error: "ROLL_RESULT_TIMEOUT" });
    }, WebSocketService.ROLL_RESULT_TIMEOUT_MS);
    try { (pending.timer as any).unref?.(); } catch {}
    this.pendingRollResults.add(pending);
    this.rollCorrelationTotals.registered += 1;
    this.recordDebug("roll:correlation-wait", {
      requestId,
      username: client.username,
      browsertag: client.browsertag,
      connectionId: client.connectionId,
      expression: pending.expression.substring(0, 160),
      recoveryToken: pending.recoveryToken.substring(0, 32),
      identities: Array.from(identities),
    });
    return pending;
  }

  private finishPendingRollResult(pending: PendingRollResult, response: Record<string, unknown>): boolean {
    if (!pending || pending.settled) return false;
    pending.settled = true;
    clearTimeout(pending.timer);
    this.pendingRollResults.delete(pending);
    const isError = Boolean(response && response.error);
    if (isError) {
      this.rollCorrelationTotals.errors += 1;
      if (String(response && response.error || "").toUpperCase() === "ROLL_RESULT_TIMEOUT") {
        this.rollCorrelationTotals.timeouts += 1;
      }
    } else {
      this.rollCorrelationTotals.resolved += 1;
      this.cacheRollResult(pending, response);
    }
    this.recordDebug(isError ? "roll:correlation-error" : "roll:correlation-resolved", {
      requestId: pending.requestId,
      username: pending.client.username,
      durationMs: Math.max(0, Date.now() - pending.createdAt),
      error: response && response.error || "",
      recoveryToken: pending.recoveryToken.substring(0, 32),
      payloadPrefix: String(response && response.payload || "").substring(0, 120),
    });
    let sentAny = false;
    for (const waiter of pending.waiters) {
      if (waiter.client.ws.readyState !== WebSocket.OPEN || waiter.client.disconnected) {
        this.rollCorrelationTotals.responseSendFailed += 1;
        if (!waiter.client.diagnosticSynthetic) {
          this.clientMatrixMetrics.recordLoss(
            this.getClientMatrixIdentity(waiter.client),
            "roll-result-socket-unavailable",
          );
        }
        this.recordDebug("roll:result-send-failed", {
          username: waiter.client.username,
          browsertag: waiter.client.browsertag,
          connectionId: waiter.client.connectionId,
          requestId: waiter.requestId,
          recoveryToken: pending.recoveryToken.substring(0, 48),
          reason: waiter.client.disconnected ? "disconnected" : "socket-not-open",
        });
        continue;
      }
      const sent = this.safeSendJson(waiter.client.ws, {
        type: "ROLL_RESULT",
        requestId: waiter.requestId,
        rollId: pending.recoveryToken || undefined,
        recoveryToken: pending.recoveryToken || undefined,
        ...response,
      }, "roll:result");
      if (!sent) {
        this.rollCorrelationTotals.responseSendFailed += 1;
        this.recordDebug("roll:result-send-failed", {
          username: waiter.client.username,
          browsertag: waiter.client.browsertag,
          connectionId: waiter.client.connectionId,
          requestId: waiter.requestId,
          recoveryToken: pending.recoveryToken.substring(0, 48),
          reason: "send-returned-false",
        });
      } else sentAny = true;
    }
    const recoveryKey = this.getRollRecoveryKey(pending.recoveryOwner, pending.recoveryToken);
    const cached = recoveryKey ? this.recentRollResults.get(recoveryKey) : undefined;
    if (cached) {
      cached.lastSentAt = Date.now();
      cached.lastSendSucceeded = sentAny;
    }
    this.recordDiagnosticScenarioRollResult(pending, response, sentAny);
    return sentAny;
  }

  private cancelPendingRollResultsForClient(client: WsClient): void {
    for (const pending of Array.from(this.pendingRollResults)) {
      if (pending.client !== client) continue;
      if (pending.recoveryToken) continue;
      pending.settled = true;
      clearTimeout(pending.timer);
      this.pendingRollResults.delete(pending);
      this.rollCorrelationTotals.cancelled += 1;
    }
  }

  private resolvePendingRollResultFromQueue(
    aliases: string[],
    payload: string,
    userId: string,
    sourceLogin?: string,
  ): void {
    const sourceKey = this.aliasKey(sourceLogin);
    if (!sourceKey) return;
    const targetIdentities = new Set(aliases.map((value) => this.normalizeRollIdentity(value)).filter(Boolean));
    const candidates = Array.from(this.pendingRollResults)
      .filter((pending) => {
        if (pending.settled || (pending.client.disconnected && !pending.recoveryToken)) return false;
        const pendingLogin = this.aliasKey(pending.client.username || pending.client.userId);
        if (!pendingLogin || pendingLogin !== sourceKey) return false;
        const identityMatches = Array.from(pending.identities).some((identity) => targetIdentities.has(identity));
        return identityMatches && this.rollPayloadMatchesExpression(payload, pending.expression);
      })
      .sort((left, right) => left.createdAt - right.createdAt);
    const pending = candidates[0];
    if (!pending) return;
    this.finishPendingRollResult(pending, {
      payload,
      userId,
      source: "session-queue",
    });
  }

  private extractRollQueuePayload(body: string): string | null {
    const raw = String(body || "");
    if (!raw.trim()) return null;

    const normalized = raw
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<hr\s*\/?>/gi, "\n")
      .replace(/\r\n?/g, "\n")
      .trim();
    const stripped = normalized.replace(/^\s*OK\s*\n+/i, "").trim();
    if (!stripped || /^OK$/i.test(stripped) || /^0#999\s*$/i.test(stripped)) return null;

    const rollLines = stripped
      .split("\n")
      .map(line => line.trim())
      .filter(line => line && line.includes("#"));
    const payload = rollLines.length ? rollLines.join("\n") : stripped;
    return payload.includes("#") ? payload : null;
  }

  private getInternalUserList(
    client: WsClient,
    params: Record<string, string>
  ): Promise<{ status: number; body: string }> {
    const key = JSON.stringify([
      client.port,
      client.sessionId || client.username,
      params.system || "",
      params.navn || "",
      params.browsertag || "",
      params.detailed || "",
    ]);
    const existing = this.internalUserListInFlight.get(key);
    if (existing) {
      this.internalUserListCoalesced += 1;
      return existing;
    }
    const request = this.internalHttp(client, "GET", "/", params, undefined, undefined, 5000).finally(() => {
      if (this.internalUserListInFlight.get(key) === request) {
        this.internalUserListInFlight.delete(key);
      }
    });
    this.internalUserListInFlight.set(key, request);
    return request;
  }

  private getDirectSessionState(client: WsClient): Promise<{
    valid: boolean;
    isGM: boolean;
    displayName: string;
    loginUsername: string;
    role: string;
    accountGM: string;
  } | null> {
    const sessionId = String(client.sessionId || "").trim();
    if (!sessionId || !this.httpSessionStore || typeof this.httpSessionStore.get !== "function") {
      this.directSessionStateMetrics.fallbacks += 1;
      return Promise.resolve(null);
    }

    const now = Date.now();
    const cached = this.directSessionStateCache.get(sessionId);
    if (cached && cached.expiresAt > now) {
      this.directSessionStateMetrics.cacheHits += 1;
      return Promise.resolve(cached.value);
    }
    if (cached) this.directSessionStateCache.delete(sessionId);

    const inFlight = this.directSessionStateInFlight.get(sessionId);
    if (inFlight) {
      this.directSessionStateMetrics.coalesced += 1;
      return inFlight;
    }

    this.directSessionStateMetrics.lookups += 1;
    const lookup = new Promise<any>((resolve, reject) => {
      this.httpSessionStore.get(sessionId, (error: Error | null, session: any) => {
        if (error) reject(error);
        else resolve(session || null);
      });
    }).then((session) => {
      const valid = !!(session && (session.isGM || session.isPlayer));
      const loginUsername = valid ? String(session.username || client.username || "") : "";
      const displayName = valid ? String(session.displayName || loginUsername || "unknown") : "";
      const accountGM = valid && session.isGM ? "1" : "0";
      const role = valid && (session.isGM || isKeeperUsername(loginUsername)) ? "GM" : (valid ? "PLAYER" : "");
      const value = {
        valid,
        isGM: role === "GM" || role === "SL",
        displayName,
        loginUsername,
        role,
        accountGM,
      };
      this.directSessionStateCache.set(sessionId, {
        expiresAt: Date.now() + INTERNAL_SESSION_STATE_CACHE_MS,
        value,
      });
      return value;
    }).catch((error) => {
      this.directSessionStateMetrics.errors += 1;
      this.directSessionStateMetrics.fallbacks += 1;
      this.recordDebug("checkSession:store-error", {
        username: client.username,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }).finally(() => {
      this.directSessionStateInFlight.delete(sessionId);
    });

    this.directSessionStateInFlight.set(sessionId, lookup);
    return lookup;
  }

  private internalHttp(
    client: WsClient,
    method: "GET" | "POST",
    urlPath: string,
    params: Record<string, string>,
    body?: Buffer,
    contentType?: string,
    timeout?: number,
    fileHints?: FileRequestHints
  ): Promise<{ status: number; body: string }> {
    const port = client.port === "gm" ? this.gmPort : this.playerPort;
    const fileContext = this.isInternalFileHttpRequest(params)
      ? this.createInternalFileTaskContext(client, params, fileHints)
      : undefined;
    return this.internalHttpToPort(port, client.sessionCookie, method, urlPath, params, body, contentType, timeout, "text", fileContext, client) as Promise<{ status: number; body: string }>;
  }

  private internalHttpBuffer(
    client: WsClient,
    method: "GET" | "POST",
    urlPath: string,
    params: Record<string, string>,
    body?: Buffer,
    contentType?: string,
    timeout?: number,
    fileHints?: FileRequestHints
  ): Promise<{ status: number; body: Buffer; headers: http.IncomingHttpHeaders }> {
    const port = client.port === "gm" ? this.gmPort : this.playerPort;
    const fileContext = this.isInternalFileHttpRequest(params)
      ? this.createInternalFileTaskContext(client, params, fileHints)
      : undefined;
    return this.internalHttpToPort(port, client.sessionCookie, method, urlPath, params, body, contentType, timeout, "buffer", fileContext, client) as Promise<{ status: number; body: Buffer; headers: http.IncomingHttpHeaders }>;
  }

  private internalFileHttp(
    client: WsClient,
    params: Record<string, string>,
    hints?: FileRequestHints,
    timeout?: number
  ): Promise<{ status: number; body: string }> {
    return this.internalHttp(client, "GET", "/", params, undefined, undefined, timeout, hints);
  }

  private internalFileHttpBuffer(
    client: WsClient,
    params: Record<string, string>,
    hints?: FileRequestHints,
    timeout?: number
  ): Promise<{ status: number; body: Buffer; headers: http.IncomingHttpHeaders }> {
    return this.internalHttpBuffer(client, "GET", "/", params, undefined, undefined, timeout, hints);
  }

  private getInternalHttpAgent(port: number, command: string, isFileRequest: boolean): http.Agent {
    const normalizedCommand = String(command || "").trim().toUpperCase();
    const group = isFileRequest
      ? "file"
      : normalizedCommand === "RND"
        ? "roll"
        : normalizedCommand === "W"
          ? "chat"
          : normalizedCommand === "T"
            ? "history"
            : normalizedCommand === "U" || normalizedCommand === "V" || normalizedCommand === "CHECKSESSION"
              ? "status"
              : "default";
    const key = `${port}:${group}`;
    const existing = this.internalHttpAgents.get(key);
    if (existing) return existing;

    const maxSockets = group === "roll"
      ? WebSocketService.INTERNAL_ROLL_HTTP_CONCURRENCY
      : (group === "file" ? WebSocketService.INTERNAL_FILE_HTTP_CONCURRENCY : 4);
    const keepAlive = group !== "roll" && group !== "chat";
    const agent = new http.Agent({
      // Fresh sockets avoid the stale keep-alive race for non-idempotent rolls
      // and chat writes. Retrying these blindly could duplicate a saved result.
      keepAlive,
      keepAliveMsecs: 1000,
      maxSockets,
      maxFreeSockets: keepAlive ? Math.min(2, maxSockets) : 0,
      scheduling: "lifo",
    });
    this.internalHttpAgents.set(key, agent);
    return agent;
  }

  private internalHttpToPort(
    port: number,
    sessionCookie: string,
    method: "GET" | "POST",
    urlPath: string,
    params: Record<string, string>,
    body?: Buffer,
    contentType?: string,
    timeout?: number,
    responseType: "text" | "buffer" = "text",
    fileContext?: InternalFileTaskContext,
    resourceClient?: WsClient,
  ): Promise<{ status: number; body: string | Buffer; headers: http.IncomingHttpHeaders }> {
    const effectiveTimeoutMs = timeout || INTERNAL_HTTP_TIMEOUT_MS;
    const command = String(params?.kom || "").trim().toUpperCase();
    const debugMeta = {
      method,
      port,
      kom: command,
      path: String(params?.path || params?.src || params?.target || ""),
      priority: fileContext?.priority || (command === "QUOTA" ? "critical" : "normal"),
      clientKey: fileContext?.clientKey || `loopback:${port}`,
      username: fileContext?.username || String(params?.navn || "unknown"),
      origin: fileContext?.origin || `legacy:${command.toLowerCase() || "unknown"}`,
      roomId: fileContext?.roomId || "__unscoped__",
      appId: fileContext?.appId || "legacy",
      deadlineMs: fileContext?.deadlineMs || effectiveTimeoutMs,
      timeoutMs: effectiveTimeoutMs,
    };
    const requestFactory = () => new Promise<{ status: number; body: string | Buffer; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      const startedAt = Date.now();
      const finishServerOperation = this.startServerOperation(`internal-http:${debugMeta.kom || "unknown"}`);
      const rollHttpId = debugMeta.kom === "RND"
        ? this.beginRollHttp(String(params?.navn || ""), String(port))
        : 0;
      let rollHttpFinished = false;
      const finishRollHttp = (error?: unknown) => {
        if (!rollHttpId || rollHttpFinished) return;
        rollHttpFinished = true;
        this.finishRollHttp(rollHttpId, error);
      };
      this.recordDebug("internalHttp:start", {
        ...debugMeta,
      });
      const url = new URL(`http://localhost:${port}${urlPath}`);
      for (const [k, v] of Object.entries(params)) {
        url.searchParams.set(k, v);
      }

      const reqOpts: http.RequestOptions = {
        hostname: this.network ? ((port === this.gmPort ? this.network.adminHost : this.network.playerHost)
          .replace(/^0\.0\.0\.0$/, "127.0.0.1")) : "localhost",
        port,
        path: url.pathname + url.search,
        method: method === "GET" && classifyLegacyCommand(params).writes ? "POST" : method,
        // Keep short history requests separate from roll, chat and file traffic.
        agent: this.getInternalHttpAgent(port, debugMeta.kom, !!fileContext),
        headers: {
          Cookie: `${this.network && port === this.gmPort ? "tsim.admin.sid" : "tsim.sid"}=${sessionCookie}`,
          ...getInternalHttpHeaders(),
          ...(contentType ? { "Content-Type": contentType } : {}),
          ...(body ? { "Content-Length": String(body.length) } : {}),
        },
      };

      let settled = false;
      const failRequest = (error: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimeout);
        req.destroy();
        finishServerOperation();
        finishRollHttp(error);
        this.recordDebug("internalHttp:error", {
          ...debugMeta,
          durationMs: Date.now() - startedAt,
          error: error.message,
        });
        reject(error);
      };
      const req = http.request(reqOpts, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("aborted", () => failRequest(new Error("Internal HTTP response aborted")));
        res.on("error", failRequest);
        res.on("end", () => {
          if (settled) return;
          settled = true;
          clearTimeout(hardTimeout);
          const combined = Buffer.concat(chunks);
          finishServerOperation();
          finishRollHttp(res.statusCode && res.statusCode >= 400 ? new Error(`HTTP ${res.statusCode}`) : undefined);
          this.recordDebug("internalHttp:done", {
            ...debugMeta,
            status: res.statusCode || 500,
            durationMs: Date.now() - startedAt,
          });
          resolve({
            status: res.statusCode || 500,
            body: responseType === "buffer" ? combined : combined.toString("utf-8"),
            headers: res.headers,
          });
        });
      });

      req.on("error", failRequest);
      req.setTimeout(effectiveTimeoutMs, () => {
        failRequest(new Error("Internal HTTP timeout"));
      });
      // ClientRequest.setTimeout starts after a socket is assigned. This
      // deadline also bounds time spent waiting in an Agent socket queue.
      const hardTimeout = setTimeout(() => {
        failRequest(new Error("Internal HTTP deadline exceeded"));
      }, effectiveTimeoutMs);
      try { (hardTimeout as any).unref?.(); } catch {}

      if (body) req.write(body);
      req.end();
    });

    if (command === "RND") {
      return this.runInternalRollHttpTask(
        requestFactory,
        `${port}|${this.aliasKey(String(params?.navn || "unknown"))}`,
        this.getResourceScope(resourceClient, params?.system || "dice"),
      );
    }
    if (this.isInternalFileHttpRequest(params)) {
      return this.runInternalFileHttpTask(
        requestFactory,
        debugMeta,
        this.getInternalFileHttpDedupeKey(port, params, responseType, debugMeta)
      );
    }
    return requestFactory();
  }

  private createRollQueueError(code: string): Error {
    return Object.assign(new Error(code), { code, retryAfterMs: 2000 });
  }

  private runInternalRollHttpTask<T>(
    task: () => Promise<T>,
    clientKey: string,
    resourceScope: ResourceScope = { roomId: "__unscoped__", appId: "dice" },
  ): Promise<T> {
    const normalizedClientKey = String(clientKey || "unknown").slice(0, 180);
    const normalizedScope = this.resourceIsolation.normalizeScope(resourceScope);
    const queuedForClient = this.internalRollHttpQueue.filter((item) => item.clientKey === normalizedClientKey).length;
    if (
      this.shuttingDown
      || this.internalRollHttpQueue.length >= WebSocketService.INTERNAL_ROLL_HTTP_MAX_QUEUE
      || queuedForClient >= WebSocketService.INTERNAL_ROLL_HTTP_MAX_QUEUE_PER_CLIENT
    ) {
      this.internalRollHttpRejected += 1;
      const code = this.shuttingDown ? "SERVER_SHUTDOWN" : "SERVER_BUSY_ROLL_QUEUE";
      this.recordDebug("rollQueue:rejected", {
        clientKey: normalizedClientKey,
        code,
        active: this.internalRollHttpActive,
        queued: this.internalRollHttpQueue.length,
        queuedForClient,
      });
      return Promise.reject(this.createRollQueueError(code));
    }

    const scopeAdmission = this.resourceIsolation.tryEnqueue("dice", normalizedScope);
    if (!scopeAdmission.allowed) {
      this.internalRollHttpRejected += 1;
      this.recordDebug("rollQueue:scope-rejected", {
        clientKey: normalizedClientKey,
        roomId: scopeAdmission.roomId,
        appId: scopeAdmission.appId,
        code: scopeAdmission.code,
        reason: scopeAdmission.reason,
      });
      return Promise.reject(Object.assign(
        this.createRollQueueError(scopeAdmission.code || "SERVER_BUSY_DICE_ROOM_QUEUE"),
        { retryAfterMs: scopeAdmission.retryAfterMs || 2000 },
      ));
    }

    return new Promise<T>((resolve, reject) => {
      const item: InternalRollHttpQueueItem<T> = {
        id: ++this.internalRollHttpSequence,
        task,
        resolve,
        reject,
        clientKey: normalizedClientKey,
        enqueuedAt: Date.now(),
        timer: null,
        resourceScope: normalizedScope,
      };
      item.timer = setTimeout(() => this.expireInternalRollHttpQueueItem(item.id), WebSocketService.INTERNAL_ROLL_HTTP_QUEUE_TIMEOUT_MS);
      try { (item.timer as any).unref?.(); } catch {}
      this.internalRollHttpQueue.push(item);
      this.internalRollHttpMaxQueued = Math.max(this.internalRollHttpMaxQueued, this.internalRollHttpQueue.length);
      this.recordDebug("rollQueue:queued", {
        id: item.id,
        clientKey: item.clientKey,
        active: this.internalRollHttpActive,
        queued: this.internalRollHttpQueue.length,
      });
      this.scheduleInternalRollHttpDrain();
    });
  }

  private expireInternalRollHttpQueueItem(id: number): void {
    const index = this.internalRollHttpQueue.findIndex((item) => item.id === id);
    if (index < 0) return;
      const [item] = this.internalRollHttpQueue.splice(index, 1);
    item.timer = null;
    this.internalRollHttpExpired += 1;
    this.resourceIsolation.cancelQueued("dice", item.resourceScope);
    this.recordDebug("rollQueue:expired", {
      id: item.id,
      clientKey: item.clientKey,
      waitMs: Math.max(0, Date.now() - item.enqueuedAt),
      active: this.internalRollHttpActive,
      queued: this.internalRollHttpQueue.length,
    });
    item.reject(this.createRollQueueError("SERVER_ROLL_QUEUE_EXPIRED"));
    this.scheduleInternalRollHttpDrain();
  }

  private scheduleInternalRollHttpDrain(): void {
    if (this.internalRollHttpDrainScheduled || this.shuttingDown) return;
    this.internalRollHttpDrainScheduled = true;
    setImmediate(() => {
      this.internalRollHttpDrainScheduled = false;
      this.drainInternalRollHttpQueue();
    });
  }

  private drainInternalRollHttpQueue(): void {
    if (this.shuttingDown) return;
    while (
      this.internalRollHttpActive < WebSocketService.INTERNAL_ROLL_HTTP_CONCURRENCY
      && this.internalRollHttpQueue.length > 0
    ) {
      const item = this.takeNextInternalRollHttpQueueItem();
      if (!item) return;
      if (item.timer) clearTimeout(item.timer);
      item.timer = null;
      const waitMs = Math.max(0, Date.now() - item.enqueuedAt);
      this.resourceIsolation.startQueued("dice", item.resourceScope);
      this.internalRollHttpTotalWaitMs += waitMs;
      this.internalRollHttpMaxWaitMs = Math.max(this.internalRollHttpMaxWaitMs, waitMs);
      this.internalRollHttpActive += 1;
      this.internalRollHttpStarted += 1;
      this.internalRollHttpLastClient = item.clientKey;
      const activeRollScope = this.resourceIsolation.normalizeScope(item.resourceScope);
      this.internalRollHttpLastScope = activeRollScope.scopeKey;
      this.internalRollHttpLastRoom = activeRollScope.roomId;
      this.internalRollHttpActiveByClient.set(
        item.clientKey,
        (this.internalRollHttpActiveByClient.get(item.clientKey) || 0) + 1
      );
      const startedAt = Date.now();
      let outcome = "complete";
      let failureCode = "";
      this.recordDebug("rollQueue:start", {
        id: item.id,
        clientKey: item.clientKey,
        waitMs,
        active: this.internalRollHttpActive,
        queued: this.internalRollHttpQueue.length,
      });
      this.markRealtimeRollPressure(item.resourceScope);
      Promise.resolve()
        .then(item.task)
        .then((result) => item.resolve(result), (error) => {
          outcome = "error";
          failureCode = String((error as any)?.code || (error as any)?.message || "UNKNOWN").slice(0, 100);
          item.reject(error);
        })
        .finally(() => {
          this.resourceIsolation.finishActive("dice", item.resourceScope);
          this.internalRollHttpActive = Math.max(0, this.internalRollHttpActive - 1);
          const clientActive = Math.max(0, (this.internalRollHttpActiveByClient.get(item.clientKey) || 0) - 1);
          if (clientActive > 0) {
            this.internalRollHttpActiveByClient.set(item.clientKey, clientActive);
          } else {
            this.internalRollHttpActiveByClient.delete(item.clientKey);
          }
          this.recordDebug(outcome === "complete" ? "rollQueue:done" : "rollQueue:failed", {
            id: item.id,
            clientKey: item.clientKey,
            outcome,
            code: failureCode,
            waitMs,
            durationMs: Math.max(0, Date.now() - startedAt),
            active: this.internalRollHttpActive,
            queued: this.internalRollHttpQueue.length,
          });
          this.scheduleInternalRollHttpDrain();
        });
    }
  }

  private takeNextInternalRollHttpQueueItem(): InternalRollHttpQueueItem<any> | null {
    if (!this.internalRollHttpQueue.length) return null;
    let selectedIndex = 0;
    for (let index = 1; index < this.internalRollHttpQueue.length; index += 1) {
      const candidate = this.internalRollHttpQueue[index];
      const selected = this.internalRollHttpQueue[selectedIndex];
      const candidateScope = this.resourceIsolation.normalizeScope(candidate.resourceScope).scopeKey;
      const selectedScope = this.resourceIsolation.normalizeScope(selected.resourceScope).scopeKey;
      const candidateRoom = this.resourceIsolation.normalizeScope(candidate.resourceScope).roomId;
      const selectedRoom = this.resourceIsolation.normalizeScope(selected.resourceScope).roomId;
      const candidateRoomActive = this.resourceIsolation.getUsageForRoom("dice", candidate.resourceScope).active;
      const selectedRoomActive = this.resourceIsolation.getUsageForRoom("dice", selected.resourceScope).active;
      if (candidateRoomActive < selectedRoomActive) {
        selectedIndex = index;
        continue;
      }
      if (candidateRoomActive > selectedRoomActive) continue;
      const candidateRoomRepeated = candidateRoom === this.internalRollHttpLastRoom;
      const selectedRoomRepeated = selectedRoom === this.internalRollHttpLastRoom;
      if (selectedRoomRepeated && !candidateRoomRepeated) {
        selectedIndex = index;
        continue;
      }
      if (candidateRoomRepeated && !selectedRoomRepeated) continue;
      const candidateScopeActive = this.resourceIsolation.getUsageForScope("dice", candidate.resourceScope).active;
      const selectedScopeActive = this.resourceIsolation.getUsageForScope("dice", selected.resourceScope).active;
      if (candidateScopeActive < selectedScopeActive) {
        selectedIndex = index;
        continue;
      }
      if (candidateScopeActive > selectedScopeActive) continue;
      const candidateScopeRepeated = candidateScope === this.internalRollHttpLastScope;
      const selectedScopeRepeated = selectedScope === this.internalRollHttpLastScope;
      if (selectedScopeRepeated && !candidateScopeRepeated) {
        selectedIndex = index;
        continue;
      }
      if (candidateScopeRepeated && !selectedScopeRepeated) continue;
      const candidateActive = this.internalRollHttpActiveByClient.get(candidate.clientKey) || 0;
      const selectedActive = this.internalRollHttpActiveByClient.get(selected.clientKey) || 0;
      if (candidateActive < selectedActive) {
        selectedIndex = index;
        continue;
      }
      if (candidateActive > selectedActive) continue;
      const candidateRepeated = candidate.clientKey === this.internalRollHttpLastClient;
      const selectedRepeated = selected.clientKey === this.internalRollHttpLastClient;
      if (selectedRepeated && !candidateRepeated) {
        selectedIndex = index;
      }
    }
    const [item] = this.internalRollHttpQueue.splice(selectedIndex, 1);
    return item || null;
  }

  private beginRollHttp(username: string, port: string): number {
    const id = ++this.rollHttpSequence;
    this.rollHttpInFlight.set(id, { startedAt: Date.now(), username, port });
    this.rollHttpMaxActive = Math.max(this.rollHttpMaxActive, this.rollHttpInFlight.size);
    return id;
  }

  private finishRollHttp(id: number, error?: unknown): void {
    const active = this.rollHttpInFlight.get(id);
    if (!active) return;
    this.rollHttpInFlight.delete(id);
    const durationMs = Math.max(0, Date.now() - active.startedAt);
    this.rollHttpDurations.push(durationMs);
    if (this.rollHttpDurations.length > 120) {
      this.rollHttpDurations.splice(0, this.rollHttpDurations.length - 120);
    }
    if (error) {
      this.rollHttpErrors += 1;
      if (String((error as any)?.message || error || "").toLowerCase().includes("timeout")) {
        this.rollHttpTimeouts += 1;
      }
    } else {
      this.rollHttpCompleted += 1;
    }
  }

  private getRollHttpDebugState() {
    const now = Date.now();
    const durations = this.rollHttpDurations.slice().sort((a, b) => a - b);
    const averageDurationMs = durations.length
      ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length)
      : 0;
    const p95Index = durations.length ? Math.min(durations.length - 1, Math.ceil(durations.length * 0.95) - 1) : -1;
    const oldestActiveMs = this.rollHttpInFlight.size
      ? Math.max(...Array.from(this.rollHttpInFlight.values()).map((item) => now - item.startedAt))
      : 0;
    return {
      active: this.rollHttpInFlight.size,
      completed: this.rollHttpCompleted,
      errors: this.rollHttpErrors,
      timeouts: this.rollHttpTimeouts,
      maxActive: this.rollHttpMaxActive,
      samples: durations.length,
      averageDurationMs,
      p95DurationMs: p95Index >= 0 ? durations[p95Index] : 0,
      lastDurationMs: this.rollHttpDurations.length ? this.rollHttpDurations[this.rollHttpDurations.length - 1] : 0,
      oldestActiveMs,
      queue: {
        active: this.internalRollHttpActive,
        queued: this.internalRollHttpQueue.length,
        concurrency: WebSocketService.INTERNAL_ROLL_HTTP_CONCURRENCY,
        maxQueue: WebSocketService.INTERNAL_ROLL_HTTP_MAX_QUEUE,
        maxQueued: this.internalRollHttpMaxQueued,
        rejected: this.internalRollHttpRejected,
        expired: this.internalRollHttpExpired,
        oldestQueuedMs: this.internalRollHttpQueue.length
          ? Math.max(...this.internalRollHttpQueue.map((item) => now - item.enqueuedAt))
          : 0,
        averageWaitMs: this.internalRollHttpStarted
          ? Math.round(this.internalRollHttpTotalWaitMs / this.internalRollHttpStarted)
          : 0,
        maxWaitMs: this.internalRollHttpMaxWaitMs,
        activeByClient: Object.fromEntries(this.internalRollHttpActiveByClient.entries()),
        queuedByClient: this.internalRollHttpQueue.reduce((counts, item) => {
          counts[item.clientKey] = (counts[item.clientKey] || 0) + 1;
          return counts;
        }, {} as Record<string, number>),
        queuedByScope: this.internalRollHttpQueue.reduce((counts, item) => {
          const scopeKey = this.resourceIsolation.normalizeScope(item.resourceScope).scopeKey;
          counts[scopeKey] = (counts[scopeKey] || 0) + 1;
          return counts;
        }, {} as Record<string, number>),
      },
    };
  }

  private diagnosticReportFilePath(reportId: string): string {
    const normalized = String(reportId || "").trim();
    if (!this.diagnosticReportStorePath || !/^[A-Za-z0-9_-]{1,128}$/.test(normalized)) {
      throw new Error("Invalid diagnostic report ID");
    }
    return path.join(this.diagnosticReportStorePath, `${normalized}.json`);
  }

  private normalizeStoredConnectionDiagnosticReport(value: unknown, filename: string): Record<string, any> | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const stored = value as Record<string, any>;
    const id = String(stored.id || "").trim();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || filename !== `${id}.json`) return null;
    if (!Number.isFinite(Number(stored.receivedAt)) || Number(stored.receivedAt) <= 0) return null;
    if (!stored.report || typeof stored.report !== "object" || Array.isArray(stored.report)) return null;
    return {
      ...stored,
      id,
      receivedAt: Number(stored.receivedAt),
      username: String(stored.username || ""),
      userId: String(stored.userId || ""),
      browsertag: String(stored.browsertag || ""),
      port: stored.port === "gm" ? "gm" : "player",
      remoteIp: String(stored.remoteIp || ""),
    };
  }

  private recordDiagnosticReportPersistenceError(error: unknown, startedAt = Date.now()): void {
    const message = error instanceof Error ? error.message : String(error);
    const durationMs = Math.max(0, Date.now() - startedAt);
    this.diagnosticReportPersistenceMetrics.errors += 1;
    this.diagnosticReportPersistenceMetrics.lastErrorAt = Date.now();
    this.diagnosticReportPersistenceMetrics.lastError = message.slice(0, 500);
    this.diagnosticReportPersistenceMetrics.lastWriteDurationMs = durationMs;
    this.diagnosticReportPersistenceMetrics.maxWriteDurationMs = Math.max(
      this.diagnosticReportPersistenceMetrics.maxWriteDurationMs,
      durationMs
    );
  }

  private async initializeConnectionDiagnosticReportStore(): Promise<void> {
    if (!this.diagnosticReportStorePath) {
      this.diagnosticReportStorageReady = true;
      return;
    }

    try {
      await fs.promises.mkdir(this.diagnosticReportStorePath, { recursive: true });
      const entries = await fs.promises.readdir(this.diagnosticReportStorePath, { withFileTypes: true });
      const loaded: Array<{ report: Record<string, any>; filename: string }> = [];

      for (const entry of entries) {
        if (!entry.isFile()) continue;
        if (entry.name.endsWith(".tmp")) {
          try { await fs.promises.unlink(path.join(this.diagnosticReportStorePath, entry.name)); }
          catch { /* stale temporary files are harmless */ }
          continue;
        }
        if (!entry.name.endsWith(".json")) continue;
        try {
          const filename = path.join(this.diagnosticReportStorePath, entry.name);
          const stats = await fs.promises.stat(filename);
          if (stats.size <= 0 || stats.size > WebSocketService.DIAGNOSTIC_REPORT_MAX_STORED_BYTES) {
            this.diagnosticReportPersistenceMetrics.invalidFiles += 1;
            continue;
          }
          const serialized = await fs.promises.readFile(filename, "utf8");
          const report = this.normalizeStoredConnectionDiagnosticReport(JSON.parse(serialized), entry.name);
          if (!report) {
            this.diagnosticReportPersistenceMetrics.invalidFiles += 1;
            continue;
          }
          loaded.push({ report, filename });
        } catch {
          this.diagnosticReportPersistenceMetrics.invalidFiles += 1;
        }
      }

      loaded.sort((left, right) => {
        const byTime = Number(left.report.receivedAt) - Number(right.report.receivedAt);
        return byTime || String(left.report.id).localeCompare(String(right.report.id));
      });
      const evicted = loaded.slice(0, Math.max(0, loaded.length - WebSocketService.DIAGNOSTIC_REPORT_LIMIT));
      const retained = loaded.slice(-WebSocketService.DIAGNOSTIC_REPORT_LIMIT).map((item) => item.report);
      this.connectionDiagnosticReports.splice(0, this.connectionDiagnosticReports.length, ...retained);
      this.diagnosticReportPersistenceMetrics.loaded = retained.length;
      this.diagnosticReportPersistenceMetrics.evicted += evicted.length;

      for (const item of evicted) {
        try { await fs.promises.unlink(item.filename); }
        catch (error: any) {
          if (error?.code !== "ENOENT") this.diagnosticReportPersistenceMetrics.deleteErrors += 1;
        }
      }
      this.diagnosticReportStorageReady = true;
      console.log(`[websocket] Loaded ${retained.length} persisted connection diagnostic report(s)`);
    } catch (error) {
      this.diagnosticReportStorageLoadError = error instanceof Error ? error.message : String(error);
      this.recordDiagnosticReportPersistenceError(error);
      console.error("[websocket] Diagnostic report storage is unavailable:", this.diagnosticReportStorageLoadError);
    }
  }

  private async waitForConnectionDiagnosticReportStore(): Promise<void> {
    await this.diagnosticReportLoadPromise;
    if (this.diagnosticReportStorageLoadError) {
      throw new Error(`Diagnostic report storage unavailable: ${this.diagnosticReportStorageLoadError}`);
    }
  }

  private findDuplicateConnectionDiagnosticReport(storedReport: Record<string, any>): Record<string, any> | null {
    const runId = String(storedReport.report?.runId || "").trim().slice(0, 256);
    if (!runId) return null;
    const username = this.aliasKey(storedReport.username);
    return this.connectionDiagnosticReports.find((existing) => (
      this.aliasKey(existing.username) === username &&
      String(existing.report?.runId || "").trim().slice(0, 256) === runId
    )) || null;
  }

  private async writeConnectionDiagnosticReport(storedReport: Record<string, any>): Promise<void> {
    if (!this.diagnosticReportStorePath) return;
    const startedAt = Date.now();
    this.diagnosticReportPersistenceMetrics.writeAttempts += 1;
    this.diagnosticReportPersistenceMetrics.writeInFlight += 1;
    let temporaryPath = "";
    let handle: fs.promises.FileHandle | null = null;

    try {
      const serialized = JSON.stringify(storedReport);
      const bytes = Buffer.byteLength(serialized, "utf8");
      if (bytes <= 0 || bytes > WebSocketService.DIAGNOSTIC_REPORT_MAX_STORED_BYTES) {
        throw new Error("Persisted diagnostic report exceeds the storage limit");
      }
      await fs.promises.mkdir(this.diagnosticReportStorePath, { recursive: true });
      const destination = this.diagnosticReportFilePath(storedReport.id);
      temporaryPath = `${destination}.${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.tmp`;
      handle = await fs.promises.open(temporaryPath, "wx", 0o600);
      await handle.writeFile(serialized, "utf8");
      await handle.sync();
      await handle.close();
      handle = null;
      await fs.promises.rename(temporaryPath, destination);
      temporaryPath = "";

      const durationMs = Date.now() - startedAt;
      this.diagnosticReportPersistenceMetrics.writes += 1;
      this.diagnosticReportPersistenceMetrics.lastSuccessAt = Date.now();
      this.diagnosticReportPersistenceMetrics.lastWriteDurationMs = durationMs;
      this.diagnosticReportPersistenceMetrics.maxWriteDurationMs = Math.max(
        this.diagnosticReportPersistenceMetrics.maxWriteDurationMs,
        durationMs
      );
      this.diagnosticReportPersistenceMetrics.lastError = "";
    } catch (error) {
      if (handle) {
        try { await handle.close(); } catch { /* best effort */ }
      }
      if (temporaryPath) {
        try { await fs.promises.unlink(temporaryPath); } catch { /* best effort */ }
      }
      this.recordDiagnosticReportPersistenceError(error, startedAt);
      throw error;
    } finally {
      this.diagnosticReportPersistenceMetrics.writeInFlight = Math.max(
        0,
        this.diagnosticReportPersistenceMetrics.writeInFlight - 1
      );
    }
  }

  private enqueueConnectionDiagnosticReport(storedReport: Record<string, any>): Promise<{ report: Record<string, any>; duplicate: boolean }> {
    const operation = this.diagnosticReportWriteQueue.then(async () => {
      await this.waitForConnectionDiagnosticReportStore();
      const duplicate = this.findDuplicateConnectionDiagnosticReport(storedReport);
      if (duplicate) {
        this.diagnosticReportPersistenceMetrics.duplicateSubmissions += 1;
        return { report: duplicate, duplicate: true };
      }

      await this.writeConnectionDiagnosticReport(storedReport);
      this.connectionDiagnosticReports.push(storedReport);
      const overflow = Math.max(0, this.connectionDiagnosticReports.length - WebSocketService.DIAGNOSTIC_REPORT_LIMIT);
      const evicted = overflow > 0 ? this.connectionDiagnosticReports.splice(0, overflow) : [];
      this.diagnosticReportPersistenceMetrics.evicted += evicted.length;

      if (this.diagnosticReportStorePath) {
        for (const report of evicted) {
          try { await fs.promises.unlink(this.diagnosticReportFilePath(report.id)); }
          catch (error: any) {
            if (error?.code !== "ENOENT") this.diagnosticReportPersistenceMetrics.deleteErrors += 1;
          }
        }
      }
      return { report: storedReport, duplicate: false };
    });
    this.diagnosticReportWriteQueue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  getConnectionDiagnosticReport(id: string) {
    const normalized = String(id || "").trim();
    if (!normalized) return null;
    return this.connectionDiagnosticReports.find((report) => report.id === normalized) || null;
  }

  async getConnectionDiagnosticReportAsync(id: string) {
    await this.waitForConnectionDiagnosticReportStore();
    return this.getConnectionDiagnosticReport(id);
  }

  private isInternalFileHttpRequest(params: Record<string, string>) {
    const kom = String(params?.kom || "").trim().toUpperCase();
    return kom === "QUOTA" || kom.startsWith("F");
  }

  private getInternalFileClientKey(client: WsClient): string {
    return [
      String(client.port || "player"),
      String(client.username || client.userId || "unknown").toLowerCase(),
      String(client.browsertag || client.connectedAt || "socket"),
    ].join(":");
  }

  private createInternalFileTaskContext(
    client: WsClient,
    params: Record<string, string>,
    hints?: FileRequestHints
  ): InternalFileTaskContext {
    const command = String(params?.kom || "").trim().toUpperCase();
    const requested = String(hints?.filePriority || "").trim().toLowerCase();
    const criticalAllowed = command === "QUOTA" || [
      "FMKDIR",
      "FRM",
      "FMV",
      "FRMDIR",
      "FCHMOD",
      "FCHOWN",
      "FCHGRP",
    ].includes(command);
    let priority: FileTaskPriority = requested === "background" ? "background" : "normal";
    if (command === "QUOTA" || (requested === "critical" && criticalAllowed)) {
      priority = "critical";
    }
    const requestedDeadline = Number(hints?.fileDeadlineMs || 0);
    const deadlineMs = Number.isFinite(requestedDeadline) && requestedDeadline > 0
      ? Math.max(5000, Math.min(120000, Math.round(requestedDeadline)))
      : (priority === "background" ? 45000 : 60000);
    const rawOrigin = String(hints?.fileOrigin || `legacy:${command.toLowerCase() || "file"}`)
      .replace(/[^a-zA-Z0-9:._/-]/g, "-")
      .slice(0, 80);
    const resourceScope = this.getResourceScope(client, (rawOrigin || "legacy:file").split(":", 1)[0] || "files");
    return {
      clientKey: this.getInternalFileClientKey(client),
      username: String(client.username || client.userId || "unknown"),
      priority,
      origin: rawOrigin || "legacy:file",
      deadlineMs,
      roomId: String(resourceScope.roomId || "__lobby__"),
      appId: String(resourceScope.appId || "files"),
    };
  }

  private getInternalFileHttpDedupeKey(
    port: number,
    params: Record<string, string>,
    responseType: "text" | "buffer",
    meta: Record<string, unknown>
  ): string {
    const command = String(params?.kom || "").trim().toUpperCase();
    if (!["FDOWNLOAD", "FMKDIR", "QUOTA"].includes(command)) return "";
    return [
      String(meta.username || params?.navn || "unknown").toLowerCase(),
      String(port),
      command,
      responseType,
      String(params?.path || "").replace(/\\/g, "/"),
      String(params?.target || ""),
      String(params?.raw || ""),
      String(params?.meta || ""),
      String(params?.rangeStart || ""),
      String(params?.rangeEnd || ""),
      String(params?.decompress || ""),
    ].join("|");
  }

  // Resource room names are normalized for metrics. Authorization needs the exact game.
  private chatPeers(client: WsClient): WsClient[] {
    if (!client.subscribed) return [];
    const game = getActiveGameContext(client.username)?.name;
    return [...this.clients.values()].filter(peer =>
      peer.subscribed && peer.port === client.port && peer.ws.readyState === WebSocket.OPEN &&
      getActiveGameContext(peer.username)?.name === game &&
      (game || peer.activeGameName === client.activeGameName));
  }

  private sendPrivateChat(client: WsClient, msg: Extract<ClientMessage, { type: "CHAT_DIRECT" }>): void {
    const { chatId, requestId } = msg;
    const result = (data: Record<string, unknown>) =>
      this.sendJson(client.ws, { type: "CHAT_DIRECT_RESULT", requestId, chatId, ...data });
    const game = getActiveGameContext(client.username)?.name;
    if (!client.subscribed || client.port !== "player" || !game || game !== msg.game ||
        typeof chatId !== "string" || !/^[a-f0-9-]{36}$/i.test(chatId) ||
        typeof msg.to !== "string" || /^(all|sl|keeper)$/i.test(msg.to) ||
        typeof msg.msg !== "string" || !/^E2EE(?:[23]:[A-Za-z0-9_-]+|1:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.test(msg.msg)) {
      result({ error: "CHAT_INVALID_TARGET" });
      return;
    }
    if (this.chatReceipts.size >= 1024 || this.chatReceipts.has(chatId)) {
      result({ error: "CHAT_BUSY" });
      return;
    }
    const targets = this.chatPeers(client).filter(peer =>
      peer.username !== client.username && peer.username.toUpperCase() === msg.to.toUpperCase());
    if (!targets.length || (!msg.msg.startsWith("E2EE1:") && targets.some(peer => !peer.chatPublicBundle))) {
      result({ error: "CHAT_RECIPIENT_NOT_READY" });
      return;
    }
    const pending = new Set(targets.map(peer => peer.connectionId));
    let delivered = 0;
    const finish = () => {
      clearTimeout(timer);
      this.chatReceipts.delete(chatId);
      if (client.ws.readyState === WebSocket.OPEN) result({ delivered, total: targets.length });
    };
    const timer = setTimeout(finish, 8000);
    timer.unref();
    const receipt = (peer: WsClient, rendered: boolean) => {
      if (!pending.delete(peer.connectionId)) return;
      if (rendered) delivered++;
      if (!pending.size) finish();
    };
    this.chatReceipts.set(chatId, receipt);
    // A single WS path: kom=W would enqueue another copy and echo it to the sender.
    const now = new Date();
    const pad = (n: number, width = 2) => String(n).padStart(width, "0");
    const timestamp = `${pad(now.getDate())}/${pad(now.getMonth()+1)}/${now.getFullYear()} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())},${pad(now.getMilliseconds(), 3)}`;
    for (const peer of targets) {
      const payload = `#,${peer.username},0,${timestamp},WRITE,${peer.username},${client.username},${msg.msg}`;
      const frame = { type: "QUEUE_MESSAGE", payload, chatId, sourceLogin: client.username, userId: peer.username };
      if (!this.safeSendRaw(peer.ws, JSON.stringify(frame), "chat:private")) receipt(peer, false);
    }
  }

  private shouldSkipChatPersistence(msg: Record<string, any>, chatMsg: string): boolean {
    if (msg?.skipPersist === true || String(msg?.skipPersist || "").toLowerCase() === "true") {
      return true;
    }
    const text = String(chatMsg || "");
    if (!text) return false;
    return text.startsWith("SHEET_SYNC_SIGNAL:")
      || text.startsWith("SHEET_SYNC_COMPRESSED:")
      || text.startsWith("SHEET_SYNC_CHUNK:")
      || text.startsWith("D6_SHEET_PUSH:")
      || text.startsWith("M0_MUTATION_PUSH:");
  }

  private createFileQueueError(code: string, retryAfterMs = 1000): Error {
    const error: any = new Error(code);
    error.code = code;
    error.retryAfterMs = Math.max(0, Math.round(Number(retryAfterMs) || 0));
    return error;
  }

  private createFileQueueMetricBucket(): FileQueueMetricBucket {
    return {
      submitted: 0,
      started: 0,
      completed: 0,
      failed: 0,
      rejected: 0,
      cancelled: 0,
      expired: 0,
      coalesced: 0,
    };
  }

  private getFileQueueMetricBucket(map: Map<string, FileQueueMetricBucket>, rawKey: string): FileQueueMetricBucket {
    let key = String(rawKey || "unknown").slice(0, 100) || "unknown";
    if (!map.has(key) && map.size >= 100) key = "__other__";
    let bucket = map.get(key);
    if (!bucket) {
      bucket = this.createFileQueueMetricBucket();
      map.set(key, bucket);
    }
    return bucket;
  }

  private bumpInternalFileHttpMetric(meta: Record<string, unknown>, field: keyof FileQueueMetricBucket): void {
    this.internalFileHttpMetrics[field] += 1;
    const command = String(meta?.kom || "UNKNOWN").toUpperCase();
    const username = String(meta?.username || "unknown").toLowerCase();
    const origin = String(meta?.origin || "unknown");
    const priority = String(meta?.priority || "normal");
    this.getFileQueueMetricBucket(this.internalFileHttpMetricsByCommand, command)[field] += 1;
    this.getFileQueueMetricBucket(this.internalFileHttpMetricsByUser, username)[field] += 1;
    this.getFileQueueMetricBucket(this.internalFileHttpMetricsByOrigin, origin)[field] += 1;
    this.getFileQueueMetricBucket(this.internalFileHttpMetricsByPriority, priority)[field] += 1;
  }

  private normalizeInternalFileHttpErrorCode(error: unknown, fallback = "UNKNOWN"): string {
    const explicitCode = (error as any)?.code || (error as any)?.error;
    const message = String((error as any)?.message || "").trim().toUpperCase();
    if (!explicitCode) {
      if (message.includes("INTERNAL HTTP TIMEOUT")) return "INTERNAL_HTTP_TIMEOUT";
      if (message.includes("TIMEOUT")) return "TIMEOUT";
      return fallback;
    }
    const raw = String(explicitCode).trim().toUpperCase();
    if (!raw) return fallback;
    const normalized = raw.replace(/[^A-Z0-9_:-]+/g, "_").replace(/^_+|_+$/g, "");
    return (normalized || fallback).slice(0, 100);
  }

  private bumpInternalFileHttpCounter(map: Map<string, number>, rawKey: string): void {
    let key = String(rawKey || "UNKNOWN").slice(0, 100) || "UNKNOWN";
    if (!map.has(key) && map.size >= 100) key = "__OTHER__";
    map.set(key, Number(map.get(key) || 0) + 1);
  }

  private recordInternalFileHttpError(
    meta: Record<string, unknown>,
    error: unknown,
    kind: "failed" | "rejected" | "expired" | "cancelled",
    fallbackCode = "UNKNOWN"
  ): void {
    const code = this.normalizeInternalFileHttpErrorCode(error, fallbackCode);
    const command = String(meta?.kom || "UNKNOWN").trim().toUpperCase().slice(0, 40) || "UNKNOWN";
    const origin = String(meta?.origin || "unknown").slice(0, 80);
    const priority = String(meta?.priority || "normal").slice(0, 20);
    const requestedPath = String(meta?.path || "").replace(/\\/g, "/");
    const commandBucket = this.internalFileHttpErrorsByCommand.get(command) || {};
    commandBucket[code] = Number(commandBucket[code] || 0) + 1;
    if (!this.internalFileHttpErrorsByCommand.has(command) && this.internalFileHttpErrorsByCommand.size >= 100) {
      const otherBucket = this.internalFileHttpErrorsByCommand.get("__OTHER__") || {};
      otherBucket[code] = Number(otherBucket[code] || 0) + 1;
      this.internalFileHttpErrorsByCommand.set("__OTHER__", otherBucket);
    } else {
      this.internalFileHttpErrorsByCommand.set(command, commandBucket);
    }
    this.bumpInternalFileHttpCounter(this.internalFileHttpErrorsByCode, code);
    this.bumpInternalFileHttpCounter(this.internalFileHttpErrorsByKind, kind);
    this.internalFileHttpErrorSamples.push({
      at: Date.now(),
      kind,
      code,
      command,
      username: String(meta?.username || "unknown").toLowerCase().slice(0, 80),
      origin,
      priority,
      pathHash: requestedPath
        ? createHash("sha256").update(requestedPath, "utf8").digest("hex").slice(0, 16)
        : "",
      pathDepth: requestedPath ? requestedPath.split("/").filter(Boolean).length : 0,
    });
    if (this.internalFileHttpErrorSamples.length > 60) {
      this.internalFileHttpErrorSamples.splice(0, this.internalFileHttpErrorSamples.length - 60);
    }
  }

  private appendInternalFileHttpSample(samples: number[], durationMs: number): void {
    samples.push(Math.max(0, Math.round(durationMs)));
    if (samples.length > 240) samples.splice(0, samples.length - 240);
  }

  private getCachedInternalFileHttpResult<T>(dedupeKey: string): T | undefined {
    if (!dedupeKey) return undefined;
    const cached = this.internalFileHttpResultCache.get(dedupeKey);
    if (!cached) return undefined;
    if (cached.expiresAt <= Date.now()) {
      this.internalFileHttpResultCache.delete(dedupeKey);
      return undefined;
    }
    return cached.result as T;
  }

  private cacheInternalFileHttpResult(dedupeKey: string, meta: Record<string, unknown>, result: any): void {
    if (!dedupeKey || !result || typeof result.status !== "number") return;
    const command = String(meta?.kom || "").toUpperCase();
    let ttlMs = 0;
    if (command === "FDOWNLOAD" && result.status === 404) ttlMs = 30000;
    if (command === "FMKDIR" && (result.status < 400 || result.status === 409)) ttlMs = 60000;
    if (command === "QUOTA" && result.status < 400) ttlMs = 2000;
    if (!ttlMs) return;
    for (const [key, cached] of this.internalFileHttpResultCache) {
      if (cached.expiresAt <= Date.now()) this.internalFileHttpResultCache.delete(key);
    }
    if (this.internalFileHttpResultCache.size >= WebSocketService.INTERNAL_FILE_HTTP_RESULT_CACHE_MAX) {
      const firstKey = this.internalFileHttpResultCache.keys().next().value;
      if (firstKey) this.internalFileHttpResultCache.delete(firstKey);
    }
    this.internalFileHttpResultCache.set(dedupeKey, { expiresAt: Date.now() + ttlMs, result });
  }

  private runInternalFileHttpTask<T>(
    task: () => Promise<T>,
    meta: Record<string, unknown> = {},
    dedupeKey = ""
  ): Promise<T> {
    this.bumpInternalFileHttpMetric(meta, "submitted");
    const cached = this.getCachedInternalFileHttpResult<T>(dedupeKey);
    if (cached !== undefined) {
      this.bumpInternalFileHttpMetric(meta, "coalesced");
      this.recordDebug("fileQueue:cache", { ...meta });
      return Promise.resolve(cached);
    }
    const existing = dedupeKey ? this.internalFileHttpInFlightDedupe.get(dedupeKey) : null;
    if (existing) {
      const queuedItem = this.internalFileHttpQueue.find((item) => item.dedupeKey === dedupeKey);
      if (queuedItem) queuedItem.clientKeys.add(String(meta?.clientKey || "unknown"));
      this.bumpInternalFileHttpMetric(meta, "coalesced");
      this.recordDebug("fileQueue:dedupe", { ...meta });
      return existing as Promise<T>;
    }

    const queued = this.enqueueInternalFileHttpTask(task, meta, dedupeKey);
    const tracked = queued.then((result) => {
      this.cacheInternalFileHttpResult(dedupeKey, meta, result);
      return result;
    }).finally(() => {
      if (dedupeKey && this.internalFileHttpInFlightDedupe.get(dedupeKey) === tracked) {
        this.internalFileHttpInFlightDedupe.delete(dedupeKey);
      }
    });
    if (dedupeKey) this.internalFileHttpInFlightDedupe.set(dedupeKey, tracked);
    return tracked;
  }

  private enqueueInternalFileHttpTask<T>(task: () => Promise<T>, meta: Record<string, unknown>, dedupeKey = ""): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const priority = (["critical", "normal", "background"].includes(String(meta?.priority))
        ? String(meta.priority)
        : "normal") as FileTaskPriority;
      const clientKey = String(meta?.clientKey || "unknown");
      const resourceScope = this.resourceIsolation.normalizeScope({
        roomId: String(meta?.roomId || "__unscoped__"),
        appId: String(meta?.appId || String(meta?.origin || "files").split(":", 1)[0] || "files"),
      });
      const clientQueued = this.internalFileHttpQueue.filter((item) => item.clientKey === clientKey).length;
      const clientBackgroundQueued = this.internalFileHttpQueue.filter(
        (item) => item.clientKey === clientKey && item.priority === "background"
      ).length;
      let rejectCode = "";
      let retryAfterMs = 1000;
      if (priority === "background" && this.internalFileHttpPressure) {
        rejectCode = "SERVER_FILE_PRESSURE";
        retryAfterMs = 5000;
        this.internalFileHttpPressureRejected += 1;
      } else if (clientQueued >= WebSocketService.INTERNAL_FILE_HTTP_MAX_QUEUE_PER_CLIENT) {
        rejectCode = "SERVER_BUSY_FILE_CLIENT_QUEUE";
        retryAfterMs = 2000;
      } else if (priority === "background" && clientBackgroundQueued >= WebSocketService.INTERNAL_FILE_HTTP_MAX_BACKGROUND_PER_CLIENT) {
        rejectCode = "SERVER_BUSY_FILE_BACKGROUND_QUEUE";
        retryAfterMs = 5000;
      } else if (this.internalFileHttpQueue.length >= WebSocketService.INTERNAL_FILE_HTTP_MAX_QUEUE) {
        rejectCode = "SERVER_BUSY_FILE_QUEUE";
        retryAfterMs = 3000;
      }

      if (rejectCode) {
        const rejection = this.createFileQueueError(rejectCode, retryAfterMs);
        this.internalFileHttpRejected += 1;
        this.bumpInternalFileHttpMetric(meta, "rejected");
        this.recordInternalFileHttpError(meta, rejection, "rejected", rejectCode);
        this.recordDebug("fileQueue:reject", {
          ...meta,
          code: rejectCode,
          active: this.internalFileHttpActive,
          queued: this.internalFileHttpQueue.length,
          clientQueued,
          retryAfterMs,
        });
        reject(rejection);
        return;
      }

      const scopeAdmission = this.resourceIsolation.tryEnqueue("files", resourceScope);
      if (!scopeAdmission.allowed) {
        const rejection = this.createFileQueueError(
          scopeAdmission.code || "SERVER_BUSY_FILES_ROOM_QUEUE",
          scopeAdmission.retryAfterMs || 2000,
        );
        this.internalFileHttpRejected += 1;
        this.bumpInternalFileHttpMetric(meta, "rejected");
        this.recordInternalFileHttpError(meta, rejection, "rejected", String(rejection.code || "SERVER_BUSY_FILES_ROOM_QUEUE"));
        this.recordDebug("fileQueue:scope-reject", {
          ...meta,
          roomId: scopeAdmission.roomId,
          appId: scopeAdmission.appId,
          code: scopeAdmission.code,
          reason: scopeAdmission.reason,
          queued: this.internalFileHttpQueue.length,
        });
        reject(rejection);
        return;
      }

      const now = Date.now();
      const deadlineMs = Math.max(5000, Math.min(120000, Number(meta?.deadlineMs) || 60000));
      const item: InternalFileHttpQueueItem<T> = {
        id: ++this.internalFileHttpSequence,
        task,
        resolve,
        reject,
        priority,
        clientKey,
        clientKeys: new Set([clientKey]),
        dedupeKey,
        username: String(meta?.username || "unknown"),
        origin: String(meta?.origin || "unknown"),
        command: String(meta?.kom || "UNKNOWN").toUpperCase(),
        path: String(meta?.path || ""),
        enqueuedAt: now,
        deadlineAt: now + deadlineMs,
        timer: null,
        meta,
        resourceScope,
      };
      item.timer = setTimeout(() => this.expireInternalFileHttpQueueItem(item.id), deadlineMs);
      try { (item.timer as any).unref?.(); } catch {}
      this.internalFileHttpQueue.push(item);
      this.internalFileHttpMaxQueued = Math.max(this.internalFileHttpMaxQueued, this.internalFileHttpQueue.length);
      if (!this.internalFileHttpMaxQueuedByClient.has(clientKey) && this.internalFileHttpMaxQueuedByClient.size >= 240) {
        const firstKey = this.internalFileHttpMaxQueuedByClient.keys().next().value;
        if (firstKey) this.internalFileHttpMaxQueuedByClient.delete(firstKey);
      }
      this.internalFileHttpMaxQueuedByClient.set(
        clientKey,
        Math.max(this.internalFileHttpMaxQueuedByClient.get(clientKey) || 0, clientQueued + 1)
      );
      this.recordDebug("fileQueue:queued", {
        ...meta,
        id: item.id,
        active: this.internalFileHttpActive,
        queued: this.internalFileHttpQueue.length,
        clientQueued: clientQueued + 1,
        maxQueued: WebSocketService.INTERNAL_FILE_HTTP_MAX_QUEUE,
      });
      this.updateInternalFileHttpPressure();
      this.drainInternalFileHttpQueue();
    });
  }

  private hasInternalFileHttpCapacity(priority: FileTaskPriority, item?: InternalFileHttpQueueItem<any>): boolean {
    if (this.internalFileHttpActive >= WebSocketService.INTERNAL_FILE_HTTP_CONCURRENCY) return false;
    if (priority === "critical") return true;
    const realtimePressure = this.isRealtimePressureActive(
      Date.now(),
      item ? this.resourceIsolation.normalizeScope(item.resourceScope).roomId : undefined,
    );
    if (priority === "normal") {
      if (realtimePressure) {
        return this.internalFileHttpActive === 0 && this.internalFileHttpActiveByPriority.normal < 1;
      }
      return this.internalFileHttpActiveByPriority.normal < Math.max(1, WebSocketService.INTERNAL_FILE_HTTP_CONCURRENCY - 1);
    }
    // Admission pressure rejects new background work; admitted work must drain to clear queue-age pressure.
    return !realtimePressure && this.internalFileHttpActiveByPriority.background < 1;
  }

  private takeNextInternalFileHttpQueueItem(): InternalFileHttpQueueItem<any> | null {
    if (!this.internalFileHttpQueue.length || this.internalFileHttpActive >= WebSocketService.INTERNAL_FILE_HTTP_CONCURRENCY) return null;
    const weighted: FileTaskPriority[] = ["critical", "normal", "critical", "background", "critical", "normal"];
    let selectedPriority: FileTaskPriority | null = null;
    for (let offset = 0; offset < weighted.length; offset += 1) {
      const priority = weighted[(this.internalFileHttpPriorityCursor + offset) % weighted.length];
      if (this.internalFileHttpQueue.some((item) => item.priority === priority && this.hasInternalFileHttpCapacity(priority, item))) {
        selectedPriority = priority;
        this.internalFileHttpPriorityCursor = (this.internalFileHttpPriorityCursor + offset + 1) % weighted.length;
        break;
      }
    }
    if (!selectedPriority) return null;

    const candidates = this.internalFileHttpQueue
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => item.priority === selectedPriority && this.hasInternalFileHttpCapacity(selectedPriority!, item));
    const lastClient = this.internalFileHttpLastClientByPriority[selectedPriority];
    const lastScope = this.internalFileHttpLastScopeByPriority[selectedPriority];
    const lastRoom = this.internalFileHttpLastRoomByPriority[selectedPriority];
    candidates.sort((a, b) => {
      const aNormalizedScope = this.resourceIsolation.normalizeScope(a.item.resourceScope);
      const bNormalizedScope = this.resourceIsolation.normalizeScope(b.item.resourceScope);
      const aScope = aNormalizedScope.scopeKey;
      const bScope = bNormalizedScope.scopeKey;
      const roomActiveDiff = this.resourceIsolation.getUsageForRoom("files", a.item.resourceScope).active
        - this.resourceIsolation.getUsageForRoom("files", b.item.resourceScope).active;
      if (roomActiveDiff) return roomActiveDiff;
      const aRoomRepeat = aNormalizedScope.roomId === lastRoom ? 1 : 0;
      const bRoomRepeat = bNormalizedScope.roomId === lastRoom ? 1 : 0;
      if (aRoomRepeat !== bRoomRepeat) return aRoomRepeat - bRoomRepeat;
      const scopeActiveDiff = this.resourceIsolation.getUsageForScope("files", a.item.resourceScope).active
        - this.resourceIsolation.getUsageForScope("files", b.item.resourceScope).active;
      if (scopeActiveDiff) return scopeActiveDiff;
      const aScopeRepeat = aScope === lastScope ? 1 : 0;
      const bScopeRepeat = bScope === lastScope ? 1 : 0;
      if (aScopeRepeat !== bScopeRepeat) return aScopeRepeat - bScopeRepeat;
      const activeDiff = (this.internalFileHttpActiveByClient.get(a.item.clientKey) || 0)
        - (this.internalFileHttpActiveByClient.get(b.item.clientKey) || 0);
      if (activeDiff) return activeDiff;
      const aRepeat = a.item.clientKey === lastClient ? 1 : 0;
      const bRepeat = b.item.clientKey === lastClient ? 1 : 0;
      if (aRepeat !== bRepeat) return aRepeat - bRepeat;
      return a.item.enqueuedAt - b.item.enqueuedAt;
    });
    const selected = candidates[0];
    if (!selected) return null;
    const [item] = this.internalFileHttpQueue.splice(selected.index, 1);
    this.internalFileHttpLastClientByPriority[selectedPriority] = item.clientKey;
    const selectedScope = this.resourceIsolation.normalizeScope(item.resourceScope);
    this.internalFileHttpLastScopeByPriority[selectedPriority] = selectedScope.scopeKey;
    this.internalFileHttpLastRoomByPriority[selectedPriority] = selectedScope.roomId;
    return item;
  }

  private startInternalFileHttpQueueItem(item: InternalFileHttpQueueItem<any>): void {
    if (item.timer) clearTimeout(item.timer);
    item.timer = null;
    const startedAt = Date.now();
    const finishServerOperation = this.startServerOperation(`file-task:${item.command || "unknown"}:${item.priority}`);
    const waitMs = Math.max(0, startedAt - item.enqueuedAt);
    this.resourceIsolation.startQueued("files", item.resourceScope);
    this.internalFileHttpActive += 1;
    this.internalFileHttpActiveByPriority[item.priority] += 1;
    this.internalFileHttpActiveByClient.set(
      item.clientKey,
      (this.internalFileHttpActiveByClient.get(item.clientKey) || 0) + 1
    );
    this.bumpInternalFileHttpMetric(item.meta || {}, "started");
    this.appendInternalFileHttpSample(this.internalFileHttpWaitDurations, waitMs);
    this.recordDebug("fileQueue:start", {
      ...(item.meta || {}),
      id: item.id,
      active: this.internalFileHttpActive,
      queued: this.internalFileHttpQueue.length,
      waitMs,
    });

    Promise.resolve()
      .then(() => FILE_OPERATION_TEST_DELAY_MS > 0
        ? new Promise<void>((resolve) => setTimeout(resolve, FILE_OPERATION_TEST_DELAY_MS))
        : undefined)
      .then(item.task)
      .then((result) => {
        this.bumpInternalFileHttpMetric(item.meta || {}, "completed");
        item.resolve(result);
      }, (error) => {
        this.bumpInternalFileHttpMetric(item.meta || {}, "failed");
        this.recordInternalFileHttpError(item.meta || {}, error, "failed");
        item.reject(error);
      })
      .finally(() => {
        this.resourceIsolation.finishActive("files", item.resourceScope);
        finishServerOperation();
        const durationMs = Date.now() - startedAt;
        this.appendInternalFileHttpSample(this.internalFileHttpExecutionDurations, durationMs);
        this.internalFileHttpActive = Math.max(0, this.internalFileHttpActive - 1);
        this.internalFileHttpActiveByPriority[item.priority] = Math.max(
          0,
          this.internalFileHttpActiveByPriority[item.priority] - 1
        );
        const clientActive = Math.max(0, (this.internalFileHttpActiveByClient.get(item.clientKey) || 0) - 1);
        if (clientActive) this.internalFileHttpActiveByClient.set(item.clientKey, clientActive);
        else this.internalFileHttpActiveByClient.delete(item.clientKey);
        this.recordDebug("fileQueue:done", {
          ...(item.meta || {}),
          id: item.id,
          active: this.internalFileHttpActive,
          queued: this.internalFileHttpQueue.length,
          durationMs,
        });
        this.updateInternalFileHttpPressure();
        this.drainInternalFileHttpQueue();
      });
  }

  private expireInternalFileHttpQueueItem(id: number): void {
    const index = this.internalFileHttpQueue.findIndex((item) => item.id === id);
    if (index < 0) return;
    const [item] = this.internalFileHttpQueue.splice(index, 1);
    if (item.timer) clearTimeout(item.timer);
    item.timer = null;
    this.internalFileHttpRejected += 1;
    this.resourceIsolation.cancelQueued("files", item.resourceScope);
    this.bumpInternalFileHttpMetric(item.meta || {}, "expired");
    const expiry = this.createFileQueueError("SERVER_FILE_QUEUE_EXPIRED", 1000);
    this.recordInternalFileHttpError(item.meta || {}, expiry, "expired", "SERVER_FILE_QUEUE_EXPIRED");
    this.recordDebug("fileQueue:expired", {
      ...(item.meta || {}),
      id,
      queued: this.internalFileHttpQueue.length,
      waitMs: Date.now() - item.enqueuedAt,
    });
    item.reject(expiry);
    this.updateInternalFileHttpPressure();
    this.drainInternalFileHttpQueue();
  }

  private cancelQueuedInternalFileHttpForClient(clientKey: string, code: string): void {
    if (!clientKey) return;
    const cancelled: InternalFileHttpQueueItem<any>[] = [];
    for (const item of this.internalFileHttpQueue) {
      if (!item.clientKeys.has(clientKey)) continue;
      item.clientKeys.delete(clientKey);
      if (!item.clientKeys.size) {
        cancelled.push(item);
      } else if (item.clientKey === clientKey) {
        item.clientKey = item.clientKeys.values().next().value || item.clientKey;
      }
    }
    if (!cancelled.length) return;
    const cancelledIds = new Set(cancelled.map((item) => item.id));
    this.internalFileHttpQueue.splice(
      0,
      this.internalFileHttpQueue.length,
      ...this.internalFileHttpQueue.filter((item) => !cancelledIds.has(item.id))
    );
    for (const item of cancelled) {
      if (item.timer) clearTimeout(item.timer);
      item.timer = null;
      this.resourceIsolation.cancelQueued("files", item.resourceScope);
      this.bumpInternalFileHttpMetric(item.meta || {}, "cancelled");
      item.reject(this.createFileQueueError(code, 0));
    }
    this.recordDebug("fileQueue:cancel-client", {
      clientKey,
      cancelled: cancelled.length,
      queued: this.internalFileHttpQueue.length,
    });
    this.updateInternalFileHttpPressure();
    this.drainInternalFileHttpQueue();
  }

  private setInternalFileHttpPressure(active: boolean, reason: string): void {
    if (this.internalFileHttpPressure === active && (!active || this.internalFileHttpPressureReason === reason)) return;
    this.internalFileHttpPressure = active;
    this.internalFileHttpPressureSince = active ? Date.now() : 0;
    this.internalFileHttpPressureReason = active ? reason : "";
    this.recordDebug(active ? "fileQueue:pressure-on" : "fileQueue:pressure-off", {
      reason,
      queued: this.internalFileHttpQueue.length,
      active: this.internalFileHttpActive,
    });
    for (const client of this.clients.values()) {
      this.sendJson(client.ws, {
        type: "FILE_PRESSURE",
        active: active ? 1 : 0,
        reason,
        queued: this.internalFileHttpQueue.length,
        retryAfterMs: active ? 5000 : 0,
      });
    }
  }

  private updateInternalFileHttpPressure(): void {
    if (this.internalFileHttpPressureCheckTimer) {
      clearTimeout(this.internalFileHttpPressureCheckTimer);
      this.internalFileHttpPressureCheckTimer = null;
    }
    const now = Date.now();
    const realtimePressure = this.isRealtimePressureActive(now);
    const oldestQueuedMs = this.internalFileHttpQueue.length
      ? Math.max(...this.internalFileHttpQueue.map((item) => now - item.enqueuedAt))
      : 0;
    const shouldActivate = realtimePressure
      || this.internalFileHttpQueue.length >= WebSocketService.INTERNAL_FILE_HTTP_PRESSURE_HIGH_WATERMARK
      || oldestQueuedMs >= WebSocketService.INTERNAL_FILE_HTTP_PRESSURE_OLDEST_MS;
    if (!this.internalFileHttpPressure && shouldActivate) {
      this.setInternalFileHttpPressure(true, realtimePressure
        ? "realtime-protection"
        : this.internalFileHttpQueue.length >= WebSocketService.INTERNAL_FILE_HTTP_PRESSURE_HIGH_WATERMARK
          ? "high-watermark"
          : "oldest-wait");
    }

    if (this.internalFileHttpPressure) {
      if (shouldActivate) {
        if (this.internalFileHttpPressureClearTimer) {
          clearTimeout(this.internalFileHttpPressureClearTimer);
          this.internalFileHttpPressureClearTimer = null;
        }
        if (realtimePressure) {
          const delayMs = Math.max(1, this.realtimePressureUntil - now);
          this.internalFileHttpPressureCheckTimer = setTimeout(() => {
            this.internalFileHttpPressureCheckTimer = null;
            this.updateInternalFileHttpPressure();
            this.drainInternalFileHttpQueue();
          }, delayMs);
          try { (this.internalFileHttpPressureCheckTimer as any).unref?.(); } catch {}
        }
        return;
      }
      if (this.internalFileHttpQueue.length <= WebSocketService.INTERNAL_FILE_HTTP_PRESSURE_LOW_WATERMARK) {
        if (!this.internalFileHttpPressureClearTimer) {
          this.internalFileHttpPressureClearTimer = setTimeout(() => {
            this.internalFileHttpPressureClearTimer = null;
            if (!this.isRealtimePressureActive() && this.internalFileHttpQueue.length <= WebSocketService.INTERNAL_FILE_HTTP_PRESSURE_LOW_WATERMARK) {
              this.setInternalFileHttpPressure(false, "low-watermark-stable");
              this.drainInternalFileHttpQueue();
            } else {
              this.updateInternalFileHttpPressure();
            }
          }, WebSocketService.INTERNAL_FILE_HTTP_PRESSURE_CLEAR_MS);
          try { (this.internalFileHttpPressureClearTimer as any).unref?.(); } catch {}
        }
      } else if (this.internalFileHttpPressureClearTimer) {
        clearTimeout(this.internalFileHttpPressureClearTimer);
        this.internalFileHttpPressureClearTimer = null;
      }
      return;
    }

    if (this.internalFileHttpQueue.length && oldestQueuedMs < WebSocketService.INTERNAL_FILE_HTTP_PRESSURE_OLDEST_MS) {
      const delayMs = Math.max(1, WebSocketService.INTERNAL_FILE_HTTP_PRESSURE_OLDEST_MS - oldestQueuedMs);
      this.internalFileHttpPressureCheckTimer = setTimeout(() => {
        this.internalFileHttpPressureCheckTimer = null;
        this.updateInternalFileHttpPressure();
      }, delayMs);
      try { (this.internalFileHttpPressureCheckTimer as any).unref?.(); } catch {}
    }
  }

  private drainInternalFileHttpQueue(): void {
    while (this.internalFileHttpQueue.length > 0 && this.internalFileHttpActive < WebSocketService.INTERNAL_FILE_HTTP_CONCURRENCY) {
      const next = this.takeNextInternalFileHttpQueueItem();
      if (!next) return;
      this.startInternalFileHttpQueueItem(next);
    }
  }

  private sendFileRequestError(client: WsClient, requestId: number, error: unknown, fallback = "INTERNAL_ERROR"): void {
    const rawCode = String((error as any)?.code || (error as any)?.message || "").trim();
    const publicFileCodes = new Set([
      "CLIENT_DISCONNECTED",
      "NOT_LOGGED_IN",
      "STORAGE_NOT_CONFIGURED",
      "INVALID_PATH",
      "PERMISSION_DENIED",
      "ALREADY_EXISTS",
      "FILE_NOT_FOUND",
      "DIR_NOT_FOUND",
      "NOT_A_DIRECTORY",
      "IS_A_DIRECTORY",
      "DOWNLOAD_RANGE_INVALID",
      "DOWNLOAD_STALLED",
      "FILE_DOWNLOAD_TIMEOUT",
      "FILE_DOWNLOAD_ERROR",
      "FILE_MKDIR_TIMEOUT",
      "FILE_MKDIR_ERROR",
    ]);
    const code = rawCode.startsWith("SERVER_") || publicFileCodes.has(rawCode)
      ? rawCode
      : fallback;
    const retryAfterMs = Math.max(0, Number((error as any)?.retryAfterMs || 0));
    this.sendJson(client.ws, {
      requestId,
      error: code,
      ...(retryAfterMs ? { retryAfterMs } : {}),
    });
  }

  private invalidateInternalFileReadCaches(username: string): void {
    const prefix = `${String(username || "").toLowerCase()}|`;
    if (!prefix || prefix === "|") return;
    for (const key of this.internalFileHttpResultCache.keys()) {
      if (key.startsWith(prefix)) this.internalFileHttpResultCache.delete(key);
    }
    for (const key of this.fileListNegativeCache.keys()) {
      if (key.startsWith(prefix)) this.fileListNegativeCache.delete(key);
    }
    for (const key of this.directFileMissingCache.keys()) {
      if (key.startsWith(prefix)) this.directFileMissingCache.delete(key);
    }
  }

  private summarizeInternalFileHttpDurations(samples: number[]) {
    const sorted = samples.slice().sort((a, b) => a - b);
    const percentile = (ratio: number) => {
      if (!sorted.length) return 0;
      const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1));
      return sorted[index];
    };
    return {
      samples: sorted.length,
      averageMs: sorted.length ? Math.round(sorted.reduce((sum, value) => sum + value, 0) / sorted.length) : 0,
      p50Ms: percentile(0.5),
      p95Ms: percentile(0.95),
      maxMs: sorted.length ? sorted[sorted.length - 1] : 0,
    };
  }

  private serializeInternalFileHttpMetricMap(map: Map<string, FileQueueMetricBucket>) {
    return Object.fromEntries(Array.from(map.entries()).map(([key, bucket]) => [key, { ...bucket }]));
  }

  private getInternalFileHttpDebugState() {
    const now = Date.now();
    const queuedByPriority = { critical: 0, normal: 0, background: 0 };
    const queuedByClient: Record<string, number> = {};
    const queuedByScope: Record<string, number> = {};
    for (const item of this.internalFileHttpQueue) {
      queuedByPriority[item.priority] += 1;
      queuedByClient[item.clientKey] = (queuedByClient[item.clientKey] || 0) + 1;
      const scopeKey = this.resourceIsolation.normalizeScope(item.resourceScope).scopeKey;
      queuedByScope[scopeKey] = (queuedByScope[scopeKey] || 0) + 1;
    }
    const realtimePressureByRoom = Object.fromEntries(
      Array.from(this.realtimePressureByRoom.entries())
        .filter(([, until]) => until > now)
        .map(([roomId, until]) => [roomId, Math.max(0, until - now)]),
    );
    return {
      active: this.internalFileHttpActive,
      queued: this.internalFileHttpQueue.length,
      concurrency: WebSocketService.INTERNAL_FILE_HTTP_CONCURRENCY,
      maxQueued: WebSocketService.INTERNAL_FILE_HTTP_MAX_QUEUE,
      maxQueuedObserved: this.internalFileHttpMaxQueued,
      maxQueuedPerClient: WebSocketService.INTERNAL_FILE_HTTP_MAX_QUEUE_PER_CLIENT,
      maxBackgroundQueuedPerClient: WebSocketService.INTERNAL_FILE_HTTP_MAX_BACKGROUND_PER_CLIENT,
      rejected: this.internalFileHttpRejected,
      pressure: this.internalFileHttpPressure,
      pressureSince: this.internalFileHttpPressureSince,
      pressureReason: this.internalFileHttpPressureReason,
      pressureRejected: this.internalFileHttpPressureRejected,
      realtimePressure: this.isRealtimePressureActive(now),
      realtimePressureRemainingMs: Math.max(0, this.realtimePressureUntil - now),
      realtimePressureByRoom,
      realtimePressureActivations: this.realtimePressureActivations,
      lastEventLoopLagMs: this.lastEventLoopLagMs,
      oldestQueuedMs: this.internalFileHttpQueue.length
        ? Math.max(...this.internalFileHttpQueue.map((item) => now - item.enqueuedAt))
        : 0,
      queuedByPriority,
      activeByPriority: { ...this.internalFileHttpActiveByPriority },
      queuedByClient,
      queuedByScope,
      maxQueuedByClient: Object.fromEntries(this.internalFileHttpMaxQueuedByClient.entries()),
      activeByClient: Object.fromEntries(this.internalFileHttpActiveByClient.entries()),
      inFlightDedupe: this.internalFileHttpInFlightDedupe.size,
      resultCacheEntries: this.internalFileHttpResultCache.size,
      metrics: { ...this.internalFileHttpMetrics },
      wait: this.summarizeInternalFileHttpDurations(this.internalFileHttpWaitDurations),
      execution: this.summarizeInternalFileHttpDurations(this.internalFileHttpExecutionDurations),
      byCommand: this.serializeInternalFileHttpMetricMap(this.internalFileHttpMetricsByCommand),
      byUser: this.serializeInternalFileHttpMetricMap(this.internalFileHttpMetricsByUser),
      byOrigin: this.serializeInternalFileHttpMetricMap(this.internalFileHttpMetricsByOrigin),
      byPriority: this.serializeInternalFileHttpMetricMap(this.internalFileHttpMetricsByPriority),
      errors: {
        byCode: Object.fromEntries(this.internalFileHttpErrorsByCode.entries()),
        byKind: Object.fromEntries(this.internalFileHttpErrorsByKind.entries()),
        byCommand: Object.fromEntries(
          Array.from(this.internalFileHttpErrorsByCommand.entries()).map(([key, bucket]) => [key, { ...bucket }])
        ),
        recent: this.internalFileHttpErrorSamples.slice(-40),
      },
      mkdir: { ...this.internalFileMkdirOutcomes },
    };
  }

  private mapDownloadHttpError(status: number, body: string) {
    if (status === 401) return "NOT_LOGGED_IN";
    if (status === 404) return "FILE_NOT_FOUND";
    if (status === 416) return "DOWNLOAD_RANGE_INVALID";
    const text = String(body || "").trim();
    return text || "DOWNLOAD_ERROR";
  }

  private parseDownloadTotalSize(headers: http.IncomingHttpHeaders) {
    const contentRange = String(headers["content-range"] || "");
    const match = contentRange.match(/\/(\d+)\s*$/);
    if (match && match[1]) {
      return parseInt(match[1], 10) || 0;
    }
    const contentLength = headers["content-length"];
    if (typeof contentLength === "string") {
      return parseInt(contentLength, 10) || 0;
    }
    return 0;
  }

  private extractDownloadFilename(headers: http.IncomingHttpHeaders, fallbackPath: string) {
    const encoded = headers["x-download-filename"];
    if (typeof encoded === "string" && encoded.trim()) {
      try {
        return decodeURIComponent(encoded.trim());
      } catch {
        return encoded.trim();
      }
    }
    const disposition = String(headers["content-disposition"] || "");
    const utf8Match = disposition.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
    if (utf8Match && utf8Match[1]) {
      try {
        return decodeURIComponent(utf8Match[1]);
      } catch {
        return utf8Match[1];
      }
    }
    const plainMatch = disposition.match(/filename\s*=\s*"([^"]+)"/i) || disposition.match(/filename\s*=\s*([^;]+)/i);
    if (plainMatch && plainMatch[1]) {
      return plainMatch[1].trim();
    }
    return path.basename(fallbackPath || "");
  }

  private encodeBinaryEnvelope(requestId: number, payload: Buffer) {
    const header = Buffer.alloc(12);
    header.write("TSWSFILE", 0, "ascii");
    header.writeUInt32BE((requestId >>> 0), 8);
    return Buffer.concat([header, payload]);
  }

  // --- FILE_UPLOAD binary handler ---

  private async handleUploadBinary(client: WsClient, data: Buffer) {
    const upload = client.pendingUpload!;
    client.pendingUpload = undefined;

    try {
      const result = await runWebSocketFileOperation("ws:FILE_UPLOAD", () => saveUploadedFile({
        usersRoot: this.usersRoot,
        username: client.username,
        originalFilename: upload.filename,
        relDir: upload.path,
        compressed: upload.compressed,
        buffer: data,
        fileSize: data.length,
      }), this.getResourceScope(client, "file-upload"));
      this.recordDebug("file:upload:binary", {
        path: result.displayPath,
        size: result.fileSize,
        totalMs: result.totalMs,
        strategy: result.writeStrategy,
        timings: result.timings,
      });
      this.sendJson(client.ws, { type: "FILE_RESULT", requestId: upload.requestId, text: "OK" });
    } catch (err: any) {
      if (err instanceof PublicFileOperationQueueError) {
        this.sendJson(client.ws, { requestId: upload.requestId, error: err.code || "FILE_OPERATION_ERROR" });
        return;
      }
      if (err instanceof UploadSaveError) {
        this.sendJson(client.ws, {
          requestId: upload.requestId,
          error: err.code || "UPLOAD_ERROR",
          message: err.message || err.code || "UPLOAD_ERROR",
          retryAfterMs: Number(err.retryAfterMs || 0) || undefined,
        });
        return;
      }
      this.sendJson(client.ws, { requestId: upload.requestId, error: "INTERNAL_ERROR" });
    }
  }

  // --- Queue message push (from SessionStore events) ---

  private getQueueDeliveryAttempts(client: WsClient) {
    if (!(client.queueDeliveryAttempts instanceof Map)) {
      client.queueDeliveryAttempts = new Map();
    }
    return client.queueDeliveryAttempts;
  }

  private getQueueRetryDelayMs(attempts: number): number {
    const exponent = Math.max(0, Math.min(6, attempts - 1));
    return Math.min(WS_QUEUE_RETRY_MAX_MS, WS_QUEUE_RETRY_BASE_MS * (2 ** exponent));
  }

  private sendQueueMessage(
    client: WsClient,
    message: QueueMessage,
    targetId: string,
    context: string,
  ): boolean {
    const messageId = String(message.messageId || "").trim();
    const attempts = this.getQueueDeliveryAttempts(client);
    const previous = messageId ? attempts.get(messageId) : undefined;
    const sent = this.safeSendJson(client.ws, message, context);
    if (!sent || !messageId) return sent;
    attempts.set(messageId, {
      targetId: String(targetId || client.username || client.userId),
      lastSentAt: Date.now(),
      attempts: (previous?.attempts || 0) + 1,
    });
    this.queueDeliveryTotals.reliableSent += 1;
    if (previous) {
      this.queueDeliveryTotals.reliableRetries += 1;
      if (!client.diagnosticSynthetic) {
        this.clientMatrixMetrics.recordRetry(
          this.getClientMatrixIdentity(client),
          "queue-ack-timeout",
        );
      }
    }
    return true;
  }

  private retryUnacknowledgedQueueMessages(): void {
    if (this.shuttingDown) return;
    for (const client of this.clients.values()) {
      if (!client.subscribed || client.disconnected || client.disconnecting) continue;
      this.replayQueuedMessages(client, false);
    }
  }

  private getReliableRelayRetryDelayMs(attempts: number): number {
    const exponent = Math.max(0, Math.min(6, attempts - 1));
    return Math.min(WS_RELIABLE_RELAY_RETRY_MAX_MS, WS_RELIABLE_RELAY_RETRY_BASE_MS * (2 ** exponent));
  }

  private getReliableRelayDeliveryAttemptKey(entry: ReliableRelayEntry, identityKey: string): string {
    return `${entry.sequence}\u0000${entry.messageId}\u0000${this.aliasKey(identityKey)}`;
  }

  private recordReliableRelayDelivery(
    entry: ReliableRelayEntry,
    identityKey: string,
    retry: boolean,
  ): void {
    const normalizedIdentity = this.aliasKey(identityKey);
    if (!normalizedIdentity) return;
    const key = this.getReliableRelayDeliveryAttemptKey(entry, normalizedIdentity);
    const previous = this.reliableRelayDeliveryAttempts.get(key);
    this.reliableRelayJournal.markDelivered(entry.sequence, entry.messageId, normalizedIdentity);
    this.reliableRelayDeliveryAttempts.set(key, {
      sequence: entry.sequence,
      messageId: entry.messageId,
      identityKey: normalizedIdentity,
      lastSentAt: Date.now(),
      attempts: (previous?.attempts || 0) + 1,
    });
    if (!previous) this.reliableRelayDeliveryTotals.tracked += 1;
    this.reliableRelayDeliveryTotals.sent += 1;
    if (retry) this.reliableRelayDeliveryTotals.retries += 1;
  }

  private retryUnacknowledgedReliableRelays(): void {
    if (this.shuttingDown || this.reliableRelayDeliveryAttempts.size === 0) return;
    const pending = Array.from(this.reliableRelayDeliveryAttempts.entries());
    const scanLimit = Math.min(pending.length, Math.max(100, WS_RELIABLE_RELAY_RETRY_BATCH * 4));
    const start = this.reliableRelayRetryScanCursor % pending.length;
    const now = Date.now();
    let sent = 0;
    for (let offset = 0; offset < scanLimit && sent < WS_RELIABLE_RELAY_RETRY_BATCH; offset += 1) {
      const [key, attempt] = pending[(start + offset) % pending.length];
      const entry = this.reliableRelayJournal.getEntry(attempt.sequence, attempt.messageId);
      if (!entry || entry.acknowledgedBy.has(attempt.identityKey)) {
        this.reliableRelayDeliveryAttempts.delete(key);
        this.reliableRelayDeliveryTotals.stale += 1;
        continue;
      }
      if (
        attempt.lastSentAt > 0
        && now - attempt.lastSentAt < this.getReliableRelayRetryDelayMs(attempt.attempts)
      ) continue;

      const message = this.createReliableRelayMessage(entry, true);
      let delivered = false;
      for (const client of this.clients.values()) {
        if (
          !client.subscribed
          || client.disconnected
          || client.disconnecting
          || client.ws.readyState !== WebSocket.OPEN
          || this.aliasKey(client.username) !== attempt.identityKey
          || !this.clientCanReceiveReliableRelayEntry(client, entry)
        ) continue;
        if (this.safeSendJson(client.ws, message, "reliable-relay:retry")) delivered = true;
      }
      if (!delivered) {
        this.reliableRelayDeliveryTotals.noConnectedRecipient += 1;
        continue;
      }
      this.recordReliableRelayDelivery(entry, attempt.identityKey, true);
      sent += 1;
    }
    this.reliableRelayRetryScanCursor = (start + scanLimit) % Math.max(1, pending.length);
    if (sent > 0) {
      this.recordDebug("relay:reliable-retry", {
        sent,
        pending: this.reliableRelayDeliveryAttempts.size,
      });
    }
  }

  private replayNewlyEligibleReliableRelays(client: WsClient, reason: string): number {
    if (
      this.shuttingDown
      || !client.subscribed
      || client.disconnected
      || client.disconnecting
      || client.ws.readyState !== WebSocket.OPEN
      || !clientSupportsCapability(client.protocolCompatibility, "reliable-relay-v1")
    ) return 0;

    const identityKey = this.aliasKey(client.username || client.userId);
    if (!identityKey) return 0;
    const replay = this.reliableRelayJournal.replayAfter(
      0,
      (entry) => (
        !entry.deliveredTo.has(identityKey)
        && !entry.acknowledgedBy.has(identityKey)
        && this.clientCanReceiveReliableRelayEntry(client, entry)
      ),
      WS_RELIABLE_RELAY_REPLAY_BATCH,
    );
    let sent = 0;
    let backpressured = false;
    for (const entry of replay.entries) {
      if (!this.sendReliableRelayEntry(client, entry, true)) {
        backpressured = true;
        break;
      }
      sent += 1;
    }
    if (sent > 0 || backpressured) {
      this.recordDebug("relay:reliable-eligibility-catchup", {
        username: client.username,
        connectionId: client.connectionId,
        reason,
        roomId: this.getClientResourceRoom(client),
        activeGameIsGM: client.activeGameIsGM === true,
        candidates: replay.entries.length,
        sent,
        hasMore: replay.hasMore,
        backpressured,
      });
    }
    if (replay.hasMore || backpressured) {
      const delayMs = backpressured ? WS_RELIABLE_RELAY_RETRY_BASE_MS : 0;
      const timer = setTimeout(() => {
        this.replayNewlyEligibleReliableRelays(client, reason);
      }, delayMs);
      try { (timer as any).unref?.(); } catch {}
    }
    return sent;
  }

  private replayQueuedMessages(client: WsClient, force = true): void {
    const browsertag = String(client.browsertag || "").trim();
    if (!browsertag || client.ws.readyState !== WebSocket.OPEN) return;
    const targetId = client.username || client.userId;
    const messages = this.sessionStore.getUndeliveredMessagesForLogin(targetId, browsertag);
    const attempts = this.getQueueDeliveryAttempts(client);
    const pendingIds = new Set(messages.map((message) => message.messageId));
    for (const messageId of attempts.keys()) {
      if (!pendingIds.has(messageId)) attempts.delete(messageId);
    }
    const now = Date.now();
    let sent = 0;
    for (const message of messages) {
      const previous = attempts.get(message.messageId);
      if (!force && previous && now - previous.lastSentAt < this.getQueueRetryDelayMs(previous.attempts)) {
        continue;
      }
      const delivered = this.sendQueueMessage(client, {
        type: "QUEUE_MESSAGE",
        messageId: message.messageId,
        payload: message.payload,
        userId: targetId,
        sourceLogin: String(message.sourceLogin || "").trim() || undefined,
        serverClock: serverMonotonicTime.stamp(),
      }, targetId, previous ? "queue:retry" : "queue:replay");
      if (!delivered) break;
      sent += 1;
      if (sent >= WS_QUEUE_RETRY_BATCH) break;
    }
    if (sent > 0) {
      this.recordDebug(force ? "queue:replay" : "queue:retry", {
        username: client.username,
        browsertag,
        sent,
      });
    }
  }

  private pushToUser(userId: string, payload: string, meta?: QueueDeliveryMeta) {
    const aliases = Array.from(new Set((
      meta?.strictLoginTarget
        ? [meta.requestedTarget || userId]
        : [
            userId,
            meta?.requestedTarget,
            meta?.resolvedTarget,
            ...(Array.isArray(meta?.aliases) ? meta!.aliases : []),
            ...(String(userId || "").trim().toUpperCase() === "SL" ? ["SL"] : []),
          ]
    ).map((alias) => String(alias || "").trim()).filter(Boolean)));
    this.resolvePendingRollResultFromQueue(aliases, payload, userId, meta?.sourceLogin);
    const directClients = this.collectUserClientSocketsForAliases(aliases);
    const candidateClients = new Set<WebSocket>(directClients);
    const msg: QueueMessage = {
      type: "QUEUE_MESSAGE",
      messageId: String(meta?.messageId || "").trim() || undefined,
      payload,
      userId,
      sourceLogin: String(meta?.sourceLogin || "").trim() || undefined,
      serverClock: serverMonotonicTime.stamp(),
    };
    const sent = new Set<WebSocket>();
    const deliveryTarget = meta?.resolvedTarget || meta?.requestedTarget || userId;

    for (const ws of directClients) {
      if (ws.readyState === WebSocket.OPEN) {
        const targetClient = this.clients.get(ws);
        if (targetClient && this.sendQueueMessage(targetClient, msg, deliveryTarget, "queue:direct")) {
          sent.add(ws);
        }
      }
    }

    // When message targets "SL", also push to GM-privileged clients on the player port.
    // A GM connects on port xxx81 with their own player name (never "SL"), but should
    // receive all roll broadcasts — same routing that SL gets on port xxx82.
    if (aliases.some((alias) => alias.toUpperCase() === "SL")) {
      let gmSendCount = 0;
      for (const [ws, client] of this.clients) {
        if (client.isGM && client.port === "player") {
          candidateClients.add(ws);
          if (!sent.has(ws) && ws.readyState === WebSocket.OPEN && this.sendQueueMessage(client, msg, deliveryTarget, "queue:sl-gm")) {
            sent.add(ws);
            gmSendCount++;
            if (WS_VERBOSE_TRANSPORT_LOGS) {
              console.log("[websocket] Forwarded to GM client");
            }
          }
        }
      }
      if (gmSendCount === 0) {
        if (WS_VERBOSE_TRANSPORT_LOGS) {
          console.log("[websocket] No GM client connected on player port");
        }
      }
    }

    const candidateSize = candidateClients.size;
    const openCount = Array.from(candidateClients).filter(ws => ws.readyState === WebSocket.OPEN).length;
    if (WS_VERBOSE_TRANSPORT_LOGS) {
      console.log(`[websocket] Delivery candidates=${candidateSize}, open=${openCount}, sent=${sent.size}`);
    }
    this.recordQueueDelivery(aliases, {
      pushes: 1,
      candidateSockets: candidateSize,
      openSockets: openCount,
      sentSockets: sent.size,
      noMatch: sent.size === 0 ? 1 : 0,
      sendShortfall: sent.size < openCount ? 1 : 0,
    }, payload);

    this.recordDebug("queue:push", {
      requestedTarget: meta?.requestedTarget ?? userId,
      resolvedTarget: meta?.resolvedTarget ?? userId,
      aliases,
      queued: meta?.queued ?? false,
      candidateSockets: candidateSize,
      openSockets: openCount,
      sentSockets: sent.size,
      noMatch: sent.size === 0,
      payloadPrefix: payload.substring(0, 80),
    });
  }

  // --- Stream routing ---

  private async routeBinaryFrame(sender: WsClient, data: Buffer) {
    if (sender.pendingUploadChunk) {
      const uploadAdmission = this.resourceIsolation.admitRealtime(
        "files",
        this.getResourceScope(sender, "file-upload"),
        { messages: 1, bytes: getRawDataByteLength(data) },
      );
      if (!uploadAdmission.allowed) {
        const requestId = sender.pendingUploadChunk.requestId;
        sender.pendingUploadChunk = undefined;
        this.safeSendJson(sender.ws, {
          type: "ERROR",
          requestId,
          code: uploadAdmission.code,
          error: uploadAdmission.code,
          retryAfterMs: uploadAdmission.retryAfterMs,
        }, "files:upload-budget-rejected");
        return;
      }
      await this.handleUploadChunkBinary(sender, data);
      return;
    }

    // Check for pending file upload first
    if (sender.pendingUpload) {
      const uploadAdmission = this.resourceIsolation.admitRealtime(
        "files",
        this.getResourceScope(sender, "file-upload"),
        { messages: 1, bytes: getRawDataByteLength(data) },
      );
      if (!uploadAdmission.allowed) {
        const requestId = sender.pendingUpload.requestId;
        sender.pendingUpload = undefined;
        this.safeSendJson(sender.ws, {
          type: "ERROR",
          requestId,
          code: uploadAdmission.code,
          error: uploadAdmission.code,
          retryAfterMs: uploadAdmission.retryAfterMs,
        }, "files:upload-budget-rejected");
        return;
      }
      this.handleUploadBinary(sender, data);
      return;
    }

    // Find active stream for this sender (most recent)
    let activeStream: StreamMetadata | undefined;
    for (const stream of this.streams.values()) {
      if (stream.ownerConnectionId === sender.connectionId) {
        activeStream = stream;
      }
    }
    if (!activeStream) return;

    const frameBytes = getRawDataByteLength(data);
    const frameAdmission = this.resourceIsolation.admitRealtime("video", activeStream, {
      messages: 1,
      bytes: frameBytes,
    });
    if (!frameAdmission.allowed) {
      this.recordDebug("resourceIsolation:video-frame-dropped", {
        roomId: frameAdmission.roomId,
        appId: frameAdmission.appId,
        code: frameAdmission.code,
        bytes: frameBytes,
        streamId: activeStream.streamId,
      });
      return;
    }

    const recipients = this.resolveStreamRecipients(activeStream, sender);
    for (const ws of recipients) {
      if (ws.readyState === WebSocket.OPEN) {
        this.safeSendRaw(ws, data, "stream:binary");
      }
    }
  }

  private resolveStreamRecipients(
    stream: StreamMetadata,
    sender: WsClient
  ): WebSocket[] {
    const result: WebSocket[] = [];

    if (stream.recipients === "SERVER") {
      return result; // Server-only, no forwarding
    }

    if (stream.recipients === "ALL") {
      for (const [ws, client] of this.clients) {
        if (
          client.userId !== sender.userId &&
          ws.readyState === WebSocket.OPEN &&
          this.clientSharesStreamRoom(stream, client)
        ) {
          result.push(ws);
        }
      }
      return result;
    }

    // Specific recipients
    for (const recipientId of stream.recipients) {
      const clientSet = this.userClients.get(recipientId);
      if (!clientSet) continue;
      for (const ws of clientSet) {
        if (ws.readyState === WebSocket.OPEN) {
          result.push(ws);
        }
      }
    }
    return result;
  }

  private clientSharesStreamRoom(stream: StreamMetadata, client: WsClient): boolean {
    const streamRoom = this.normalizeResourcePart(stream.roomId, "__lobby__");
    return streamRoom === "__lobby__" || this.getClientResourceRoom(client) === streamRoom;
  }

  private broadcastToStreamRecipients(
    streamId: string,
    msg: ServerMessage
  ) {
    const stream = this.streams.get(streamId);
    if (!stream) return;

    const json = JSON.stringify(msg);
    const sender = this.findClientByUserId(stream.senderId);

    if (stream.recipients === "SERVER") return;

    if (stream.recipients === "ALL") {
      for (const [ws, client] of this.clients) {
        if (
          client.userId !== stream.senderId &&
          ws.readyState === WebSocket.OPEN &&
          this.clientSharesStreamRoom(stream, client)
        ) {
          this.safeSendRaw(ws, json, "stream:broadcast");
        }
      }
      return;
    }

    for (const recipientId of stream.recipients) {
      const clientSet = this.userClients.get(recipientId);
      if (!clientSet) continue;
      for (const ws of clientSet) {
        if (ws.readyState === WebSocket.OPEN) {
          this.safeSendRaw(ws, json, "stream:recipient");
        }
      }
    }
  }

  // --- Heartbeat ---

  private sendClientHeartbeatPing(client: WsClient): boolean {
    try {
      client.heartbeatSentAt = Date.now();
      client.ws.ping();
      return true;
    } catch {
      client.heartbeatSentAt = 0;
      return false;
    }
  }

  private heartbeat() {
    this.cleanupExpiredUploadSessions();
    this.cleanupUpgradeBuckets();
    const now = Date.now();
    for (const [ws, client] of this.clients) {
      if (client.disconnected || client.disconnecting) {
        continue;
      }
      if (now - client.lastPing > STALE_CONNECTION_TIMEOUT_MS) {
        this.wsCounters.droppedStale += 1;
        console.log("[websocket] Terminating stale connection");
        this.dropClient(client, "stale", 1001);
        continue;
      }
      if (ws.readyState !== WebSocket.OPEN) {
        this.wsCounters.droppedClosed += 1;
        this.dropClient(client, "closed", 1001);
        continue;
      }
      if (
        !client.diagnosticSynthetic &&
        client.heartbeatSentAt &&
        now - client.heartbeatSentAt >= 25000
      ) {
        this.clientMatrixMetrics.recordLoss(
          this.getClientMatrixIdentity(client),
          "heartbeat-timeout",
        );
      }
      if (!this.sendClientHeartbeatPing(client)) {
        this.wsCounters.droppedStale += 1;
        if (!client.diagnosticSynthetic) {
          this.clientMatrixMetrics.recordLoss(
            this.getClientMatrixIdentity(client),
            "heartbeat-send-failed",
          );
        }
        console.error("[websocket] Ping failed");
        this.dropClient(client, "ping-failed", 1011);
      }
    }
  }

  // --- Helpers ---

  private getOrCreateIpHealth(remoteIp: string, now = Date.now(), touch = true): IpHealthState {
    const normalizedIp = normalizeWsIp(remoteIp);
    let health = this.ipHealth.get(normalizedIp);
    if (!health) {
      health = {
        remoteIp: normalizedIp,
        openAttempts: 0,
        accepted: 0,
        refused: 0,
        closedQuickly: 0,
        dropped: 0,
        rateLimited: 0,
        sendFailures: 0,
        activeConnections: 0,
        penaltyScore: 0,
        lastPenaltyUpdate: now,
        lastSeen: now,
      };
      this.ipHealth.set(normalizedIp, health);
    }
    this.decayIpPenalty(health, now);
    if (touch) {
      health.lastSeen = now;
    }
    return health;
  }

  private decayIpPenalty(health: IpHealthState, now = Date.now()): void {
    const elapsedMs = Math.max(0, now - Number(health.lastPenaltyUpdate || now));
    if (elapsedMs <= 0) return;
    if (health.penaltyScore > 0 && WS_IP_PENALTY_DECAY_PER_MINUTE > 0) {
      const decay = (elapsedMs / 60000) * WS_IP_PENALTY_DECAY_PER_MINUTE;
      health.penaltyScore = Math.max(0, health.penaltyScore - decay);
    }
    health.lastPenaltyUpdate = now;
  }

  private addIpPenalty(health: IpHealthState, amount: number, now = Date.now()): void {
    this.decayIpPenalty(health, now);
    if (amount <= 0) return;
    health.penaltyScore = Math.min(1000, Number(health.penaltyScore || 0) + amount);
    health.lastPenaltyUpdate = now;
    health.lastSeen = now;
  }

  private recordIpHealthEvent(
    remoteIp: string,
    event: "openAttempt" | "accepted" | "refused" | "rateLimited" | "sendFailure"
  ): void {
    const now = Date.now();
    const health = this.getOrCreateIpHealth(remoteIp, now, true);
    switch (event) {
      case "openAttempt":
        health.openAttempts += 1;
        break;
      case "accepted":
        health.accepted += 1;
        health.activeConnections += 1;
        break;
      case "refused":
        health.refused += 1;
        // A refused upgrade can be caused by this throttle itself. Counting it is
        // useful for diagnostics, but adding more penalty here makes fair-share
        // self-reinforcing for legitimate users behind one NAT.
        break;
      case "rateLimited":
        health.rateLimited += 1;
        // Rate-limit hits are counted, but dead/unstable sockets are what should
        // drive IP fair-share down. Otherwise a throttled IP never recovers while
        // clients are retrying normally.
        break;
      case "sendFailure":
        health.sendFailures += 1;
        this.addIpPenalty(health, 10, now);
        break;
    }
  }

  private recordIpDrop(client: WsClient, reason: string): void {
    const now = Date.now();
    const health = this.getOrCreateIpHealth(client.remoteIp, now, true);
    health.activeConnections = Math.max(0, Number(health.activeConnections || 0) - 1);
    const ageMs = Math.max(0, now - Number(client.connectedAt || now));
    const normalizedReason = String(reason || "").toLowerCase();

    if (ageMs <= WS_IP_QUICK_CLOSE_WINDOW_MS && normalizedReason === "close") {
      health.closedQuickly += 1;
      this.addIpPenalty(health, 6, now);
      return;
    }

    if (
      normalizedReason === "close" ||
      normalizedReason === "duplicate-tab" ||
      normalizedReason === "duplicate-empty-browsertag" ||
      normalizedReason === "subscribe-timeout"
    ) {
      return;
    }

    health.dropped += 1;

    if (normalizedReason.includes("backpressure")) {
      this.addIpPenalty(health, 25, now);
    } else if (normalizedReason.includes("send")) {
      health.sendFailures += 1;
      this.addIpPenalty(health, 12, now);
    } else if (normalizedReason.includes("stale") || normalizedReason.includes("ping-failed")) {
      this.addIpPenalty(health, 12, now);
    } else if (normalizedReason.includes("rate-limit")) {
      // Already counted by recordIpHealthEvent("rateLimited"). Do not add
      // fair-share penalty unless the socket is actually dying/failing.
    } else if (normalizedReason.includes("too-large")) {
      this.addIpPenalty(health, 8, now);
    } else if (normalizedReason.includes("closed")) {
      this.addIpPenalty(health, 6, now);
    } else {
      this.addIpPenalty(health, 8, now);
    }
  }

  private getIpThrottle(remoteIp: string): { tier: IpThrottleTier; multiplier: number; score: number } {
    const health = this.getOrCreateIpHealth(remoteIp, Date.now(), false);
    const score = Math.max(0, Number(health.penaltyScore || 0));
    if (!WS_IP_FAIR_SHARE_ENABLED) {
      return { tier: "normal", multiplier: 1, score };
    }
    if (score >= 150) {
      return { tier: "limited-5", multiplier: 0.05, score };
    }
    if (score >= 50) {
      return { tier: "limited-20", multiplier: 0.2, score };
    }
    if (score >= 10) {
      return { tier: "limited-50", multiplier: 0.5, score };
    }
    return { tier: "normal", multiplier: 1, score };
  }

  private getEffectiveIpLimits(remoteIp: string) {
    const throttle = this.getIpThrottle(remoteIp);
    const multiplier = throttle.multiplier;
    const penalized = WS_IP_FAIR_SHARE_ENABLED && multiplier < 1;
    return {
      ...throttle,
      // A penalized NAT/IP still needs enough room for several legitimate
      // VellumOS tabs/apps/users. Keep the hard caps intact, but do not let
      // fair-share reduce the IP below practical reconnect capacity.
      maxConnectionsPerIp: Math.min(
        WS_MAX_CONNECTIONS_PER_IP,
        Math.max(penalized ? WS_IP_MIN_CONNECTIONS_PER_IP : 1, Math.floor(WS_MAX_CONNECTIONS_PER_IP * multiplier))
      ),
      upgradeBurst: Math.min(
        WS_UPGRADE_BURST,
        Math.max(penalized ? WS_IP_MIN_UPGRADE_BURST : 1, Math.floor(WS_UPGRADE_BURST * multiplier))
      ),
      upgradePerSecond: Math.min(
        WS_UPGRADE_PER_SECOND,
        Math.max(penalized ? WS_IP_MIN_UPGRADE_PER_SECOND : 0.05, WS_UPGRADE_PER_SECOND * multiplier)
      ),
      messageBurst: Math.min(
        WS_MESSAGE_BURST,
        Math.max(penalized ? WS_IP_MIN_MESSAGE_BURST : 1, Math.floor(WS_MESSAGE_BURST * multiplier))
      ),
      messagePerSecond: Math.min(
        WS_MESSAGE_PER_SECOND,
        Math.max(penalized ? WS_IP_MIN_MESSAGE_PER_SECOND : 0.05, WS_MESSAGE_PER_SECOND * multiplier)
      ),
      relayBurst: Math.min(
        WS_RELAY_BURST,
        Math.max(penalized ? WS_IP_MIN_RELAY_BURST : 1, Math.floor(WS_RELAY_BURST * multiplier))
      ),
      relayPerSecond: Math.min(
        WS_RELAY_PER_SECOND,
        Math.max(penalized ? WS_IP_MIN_RELAY_PER_SECOND : 0.05, WS_RELAY_PER_SECOND * multiplier)
      ),
    };
  }

  private countActiveConnectionsForIp(remoteIp: string): number {
    let count = 0;
    for (const client of this.clients.values()) {
      if (client.disconnected) continue;
      if (client.remoteIp === remoteIp) count += 1;
    }
    return count;
  }

  private consumeUpgradeToken(remoteIp: string): boolean {
    const now = Date.now();
    const limits = this.getEffectiveIpLimits(remoteIp);
    let bucket = this.upgradeBuckets.get(remoteIp);
    if (!bucket) {
      bucket = { tokens: limits.upgradeBurst, lastRefill: now, lastSeen: now };
      this.upgradeBuckets.set(remoteIp, bucket);
    }
    const elapsedMs = Math.max(0, now - bucket.lastRefill);
    if (elapsedMs > 0) {
      bucket.tokens = Math.min(limits.upgradeBurst, bucket.tokens + ((elapsedMs / 1000) * limits.upgradePerSecond));
      bucket.lastRefill = now;
    }
    bucket.tokens = Math.min(bucket.tokens, limits.upgradeBurst);
    bucket.lastSeen = now;
    if (bucket.tokens < 1) {
      this.recordIpHealthEvent(remoteIp, "rateLimited");
      return false;
    }
    bucket.tokens -= 1;
    return true;
  }

  private cleanupUpgradeBuckets(): void {
    const now = Date.now();
    for (const [remoteIp, bucket] of this.upgradeBuckets) {
      if (now - bucket.lastSeen > 5 * 60 * 1000) {
        this.upgradeBuckets.delete(remoteIp);
      }
    }
    this.cleanupIpHealth(now);
  }

  private cleanupIpHealth(now = Date.now()): void {
    for (const [remoteIp, health] of this.ipHealth) {
      this.decayIpPenalty(health, now);
      if (
        Number(health.activeConnections || 0) <= 0 &&
        health.penaltyScore <= 0 &&
        now - Number(health.lastSeen || 0) > WS_IP_HEALTH_TTL_MS
      ) {
        this.ipHealth.delete(remoteIp);
      }
    }
  }

  private refuseUpgrade(socket: any, status: number, statusText: string, body: string): void {
    try {
      socket.write(`HTTP/1.1 ${status} ${statusText}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    } catch {
      // Ignore write failures while refusing an upgrade.
    }
    try { socket.destroy(); } catch {}
  }

  private checkConnectionCaps(remoteIp: string, username: string): { allowed: boolean; reason?: string; count?: number; max?: number } {
    let ipCount = 0;
    let userCount = 0;
    const usernameKey = this.aliasKey(username);
    for (const client of this.clients.values()) {
      if (client.disconnected) continue;
      if (client.remoteIp === remoteIp) ipCount += 1;
      if (this.aliasKey(client.username) === usernameKey) userCount += 1;
    }
    if (ipCount >= WS_MAX_CONNECTIONS_PER_IP) {
      return { allowed: false, reason: "ip-hard", count: ipCount, max: WS_MAX_CONNECTIONS_PER_IP };
    }
    const effective = this.getEffectiveIpLimits(remoteIp);
    if (ipCount >= effective.maxConnectionsPerIp) {
      const canPreserveOneSocketForUser =
        userCount === 0 &&
        this.clients.size < WS_MAX_CONNECTIONS_TOTAL &&
        ipCount < WS_MAX_CONNECTIONS_PER_IP;
      if (!canPreserveOneSocketForUser) {
        return { allowed: false, reason: "ip-fair-share", count: ipCount, max: effective.maxConnectionsPerIp };
      }
    }
    if (userCount >= WS_MAX_CONNECTIONS_PER_USER) {
      return { allowed: false, reason: "user", count: userCount, max: WS_MAX_CONNECTIONS_PER_USER };
    }
    return { allowed: true };
  }

  private consumeClientTokens(
    client: WsClient,
    kind: "relay" | "message",
    cost: number,
    ratePerSecond: number,
    burst: number
  ): boolean {
    const now = Date.now();
    const limits = this.getEffectiveIpLimits(client.remoteIp);
    const effectiveRatePerSecond = kind === "relay"
      ? Math.min(ratePerSecond, limits.relayPerSecond)
      : Math.min(ratePerSecond, limits.messagePerSecond);
    const effectiveBurst = kind === "relay"
      ? Math.min(burst, limits.relayBurst)
      : Math.min(burst, limits.messageBurst);
    const tokenKey = kind === "relay" ? "relayTokens" : "messageTokens";
    const refillKey = kind === "relay" ? "relayLastRefill" : "messageLastRefill";
    const elapsedMs = Math.max(0, now - Number(client[refillKey] || now));
    if (elapsedMs > 0) {
      client[tokenKey] = Math.min(effectiveBurst, Number(client[tokenKey] || 0) + ((elapsedMs / 1000) * effectiveRatePerSecond));
      client[refillKey] = now;
    }
    client[tokenKey] = Math.min(effectiveBurst, Number(client[tokenKey] || 0));
    if (Number(client[tokenKey] || 0) < cost) {
      this.recordIpHealthEvent(client.remoteIp, "rateLimited");
      return false;
    }
    client[tokenKey] = Number(client[tokenKey] || 0) - cost;
    return true;
  }

  private isLargeJsonCommandAllowed(msg: any): boolean {
    const type = String(msg?.type || "").toUpperCase();
    return type === "MIRROR_FILE_PUT";
  }

  private dropDuplicateTabConnections(client: WsClient): void {
    const browserTag = String(client.browsertag || client.provisionalBrowserTag || "").trim();
    if (!browserTag) {
      const emptyTagClients = Array.from(this.clients.values())
        .filter((other) =>
          other !== client &&
          !other.disconnected &&
          other.port === client.port &&
          !String(other.browsertag || other.provisionalBrowserTag || "").trim() &&
          this.aliasKey(other.username) === this.aliasKey(client.username)
        )
        .sort((a, b) => Number(b.connectedAt || 0) - Number(a.connectedAt || 0));
      const stale = emptyTagClients.slice(Math.max(0, WS_MAX_EMPTY_BROWSERTAG_CONNECTIONS_PER_USER - 1));
      for (const other of stale) {
        this.wsCounters.droppedDuplicateTab += 1;
        this.dropClient(other, "duplicate-empty-browsertag", 1001);
      }
      return;
    }
    for (const other of Array.from(this.clients.values())) {
      if (other === client || other.disconnected) continue;
      if (other.port !== client.port) continue;
      if (String(other.browsertag || other.provisionalBrowserTag || "").trim() !== browserTag) continue;
      if (this.aliasKey(other.username) !== this.aliasKey(client.username)) continue;
      this.wsCounters.droppedDuplicateTab += 1;
      this.dropClient(other, "duplicate-tab", 1001);
    }
  }

  private aliasKey(value: string | undefined | null): string {
    return String(value || "").trim().toLowerCase();
  }

  private uploadTargetKey(username: string, relDir: string, filename: string, compressed: boolean): string {
    return [
      this.aliasKey(username),
      String(relDir || "").replace(/\\/g, "/").replace(/\/+/g, "/").toLowerCase(),
      String(filename || "").trim().toLowerCase(),
      compressed ? "br" : "raw",
    ].join("|");
  }

  private mirrorUploadTargetKey(username: string, rootPath: string, relPath: string): string {
    return [
      this.aliasKey(username),
      String(rootPath || "").replace(/\\/g, "/").replace(/\/+/g, "/").toLowerCase(),
      String(relPath || "").replace(/\\/g, "/").replace(/\/+/g, "/").toLowerCase(),
    ].join("|");
  }

  private async createUploadTempFile(prefix: string): Promise<string> {
    const tempPath = path.resolve(os.tmpdir(), `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`);
    await fs.promises.writeFile(tempPath, Buffer.alloc(0), { flag: "wx" });
    activeUploadTempFiles.add(tempPath);
    return tempPath;
  }

  private uploadStorageCode(error: unknown, fallback: string): string {
    if (error instanceof UploadSpaceError || error instanceof UploadSaveError) return error.code;
    const code = (error as NodeJS.ErrnoException)?.code;
    return code === "ENOSPC" || code === "EDQUOT" ? "STORAGE_LOW_SPACE" : fallback;
  }

  private async cleanupUploadSessionContent(session: Partial<ChunkedUploadSession>): Promise<void> {
    if (session.tempPath) {
      try { await fs.promises.unlink(session.tempPath); } catch {}
      activeUploadTempFiles.delete(session.tempPath);
    }
    session.memoryChunks = undefined;
    session.memoryBytes = 0;
    session.space?.release();
  }

  private registerClientAlias(client: WsClient, userId: string | undefined | null) {
    const alias = String(userId || "").trim();
    if (!alias) return;
    const key = this.aliasKey(alias);
    for (const existing of client.aliases) {
      if (this.aliasKey(existing) === key) {
        return;
      }
    }
    client.aliases.add(alias);
    this.addToUserClients(alias, client.ws);
  }

  private unregisterClientAlias(client: WsClient, userId: string | undefined | null) {
    const key = this.aliasKey(userId);
    if (!key) return;
    for (const existing of Array.from(client.aliases)) {
      if (this.aliasKey(existing) !== key) continue;
      this.removeFromUserClients(existing, client.ws);
      client.aliases.delete(existing);
    }
  }

  private unregisterAllClientAliases(client: WsClient) {
    for (const alias of Array.from(client.aliases)) {
      this.removeFromUserClients(alias, client.ws);
    }
    client.aliases.clear();
  }

  private addToUserClients(userId: string, ws: WebSocket) {
    let set = this.userClients.get(userId);
    if (!set) {
      set = new Set();
      this.userClients.set(userId, set);
    }
    set.add(ws);
  }

  private removeFromUserClients(userId: string, ws: WebSocket) {
    const set = this.userClients.get(userId);
    if (set) {
      set.delete(ws);
      if (set.size === 0) {
        this.userClients.delete(userId);
      }
    }
  }

  private collectUserClientSockets(userId: string): Set<WebSocket> {
    const result = new Set<WebSocket>();
    const aliases = [String(userId || "").trim()].filter(Boolean);
    const foldedAliases = new Set(aliases.map((alias) => this.aliasKey(alias)).filter(Boolean));

    for (const alias of aliases) {
      const direct = this.userClients.get(alias);
      if (!direct) continue;
      for (const ws of direct) {
        result.add(ws);
      }
    }

    for (const [key, sockets] of this.userClients) {
      if (!foldedAliases.has(this.aliasKey(key))) continue;
      for (const ws of sockets) {
        result.add(ws);
      }
    }

    return result;
  }

  private collectUserClientSocketsForAliases(aliases: string[]): Set<WebSocket> {
    const result = new Set<WebSocket>();
    for (const alias of aliases) {
      for (const ws of this.collectUserClientSockets(alias)) {
        result.add(ws);
      }
    }
    return result;
  }

  private isBroadcastRelayRecipient(recipient: unknown): boolean {
    const normalized = String(recipient || "").trim().toUpperCase();
    return normalized === "*" || normalized === "ALL" || normalized === "__ALL__";
  }

  private deliverRelayMessage(
    sender: WsClient,
    recipientValue: unknown,
    relayMessage: Record<string, unknown>,
    contextPrefix: string,
  ) {
    const recipient = String(recipientValue || "").trim();
    const broadcast = this.isBroadcastRelayRecipient(recipient);
    const sent = new Set<WebSocket>();
    const reliableSent = new Set<WebSocket>();
    const targets = new Set<WebSocket>();
    if (broadcast) {
      for (const [targetWs] of this.clients) {
        if (targetWs === sender.ws || targetWs.readyState !== WebSocket.OPEN) continue;
        targets.add(targetWs);
      }
    } else {
      for (const targetWs of this.collectUserClientSockets(recipient)) {
        if (targetWs.readyState !== WebSocket.OPEN) continue;
        targets.add(targetWs);
      }
    }

    if (!broadcast && recipient.toUpperCase() === "SL") {
      const senderRoom = this.getClientResourceRoom(sender);
      for (const [targetWs, targetClient] of this.clients) {
        const globalGm = targetClient.isGM && targetClient.port === "player";
        const activeGameGm = senderRoom !== "__lobby__"
          && targetClient.activeGameIsGM === true
          && this.getClientResourceRoom(targetClient) === senderRoom;
        if (!globalGm && !activeGameGm) continue;
        if (targetWs.readyState !== WebSocket.OPEN) continue;
        targets.add(targetWs);
      }
    }

    let parsedRelay: ReturnType<typeof parseCocAppRelay> = null;
    try {
      parsedRelay = parseCocAppRelay(relayMessage.payload);
    } catch {
      parsedRelay = null;
    }
    let wireBytes = 0;
    let downgraded = 0;
    let compatibilitySkipped = 0;
    let reliableDeferred = 0;
    const serialized = new Map<string, string>();
    const mode = broadcast ? "broadcast" : "direct";

    for (const targetWs of targets) {
      const targetClient = this.clients.get(targetWs);
      if (!targetClient) continue;
      if (relayMessage.type === "RELIABLE_RELAY" && !targetClient.subscribed) {
        reliableDeferred += 1;
        this.wsCounters.reliableDeferredUntilSubscribed += 1;
        this.recordDebug("relay:reliable-deferred", {
          connectionId: targetClient.connectionId,
          username: targetClient.username,
          reason: "subscription-pending",
        });
        continue;
      }
      if (
        parsedRelay
        && !clientSupportsAppMessage(
          targetClient.protocolCompatibility,
          parsedRelay.appId,
          parsedRelay.messageVersion,
        )
      ) {
        compatibilitySkipped += 1;
        this.wsCounters.compatibilitySkippedAppMessage += 1;
        this.recordDebug("relay:compatibility-skipped", {
          connectionId: targetClient.connectionId,
          username: targetClient.username,
          appId: parsedRelay.appId,
          messageVersion: Number(parsedRelay.messageVersion) || 1,
          mode: targetClient.protocolCompatibility?.mode || "internal",
        });
        continue;
      }

      let outboundMessage = relayMessage;
      let serializationKey = "standard";
      if (
        relayMessage.type === "RELIABLE_RELAY"
        && !clientSupportsCapability(targetClient.protocolCompatibility, "reliable-relay-v1")
      ) {
        downgraded += 1;
        this.wsCounters.compatibilityDowngradedRelay += 1;
        serializationKey = "reliable-to-transient";
        outboundMessage = {
          type: "RELAY",
          from: relayMessage.from,
          fromLogin: relayMessage.fromLogin,
          payload: relayMessage.payload,
          compatibility: {
            degradedFrom: "RELIABLE_RELAY",
            reason: "reliable-relay-v1-unavailable",
            messageId: relayMessage.messageId,
            sequence: relayMessage.sequence,
            epoch: relayMessage.epoch,
            reloadRequired: false,
          },
          serverClock: relayMessage.serverClock,
        };
      }

      let json = serialized.get(serializationKey);
      if (!json) {
        json = JSON.stringify(outboundMessage);
        serialized.set(serializationKey, json);
      }
      if (this.safeSendRaw(targetWs, json, `${contextPrefix}:${mode}`)) {
        sent.add(targetWs);
        if (outboundMessage.type === "RELIABLE_RELAY") reliableSent.add(targetWs);
        wireBytes += Buffer.byteLength(json, "utf8");
      }
    }

    const standardJson = serialized.get("standard") || JSON.stringify(relayMessage);
    return {
      broadcast,
      sent,
      reliableSent,
      jsonBytes: Buffer.byteLength(standardJson, "utf8"),
      wireBytes,
      downgraded,
      compatibilitySkipped,
      reliableDeferred,
    };
  }

  private clientCanReceiveReliableRelayEntry(client: WsClient, entry: ReliableRelayEntry): boolean {
    if (!clientSupportsCapability(client.protocolCompatibility, "reliable-relay-v1")) return false;
    try {
      const parsedRelay = parseCocAppRelay(entry.payload);
      if (
        parsedRelay
        && !clientSupportsAppMessage(
          client.protocolCompatibility,
          parsedRelay.appId,
          parsedRelay.messageVersion,
        )
      ) {
        return false;
      }
    } catch {
      return false;
    }
    if (this.isBroadcastRelayRecipient(entry.recipient)) {
      return this.aliasKey(client.username) !== this.aliasKey(entry.senderLogin);
    }
    const recipientKey = this.aliasKey(entry.recipient);
    if (recipientKey === "sl") {
      if (client.isGM && client.port === "player") return true;
      const entryRoom = this.normalizeResourcePart(entry.roomId, "__lobby__");
      if (
        entryRoom !== "__lobby__"
        && client.activeGameIsGM === true
        && this.getClientResourceRoom(client) === entryRoom
      ) return true;
    }
    for (const alias of client.aliases) {
      if (this.aliasKey(alias) === recipientKey) return true;
    }
    return false;
  }

  private sendReliableRelayEntry(client: WsClient, entry: ReliableRelayEntry, replayed: boolean): boolean {
    const sent = this.safeSendJson(
      client.ws,
      this.createReliableRelayMessage(entry, replayed),
      replayed ? "reliable-relay:resume" : "reliable-relay:delivery",
    );
    if (sent) this.recordReliableRelayDelivery(entry, this.aliasKey(client.username), false);
    return sent;
  }

  private createReliableRelayMessage(entry: ReliableRelayEntry, replayed: boolean): Record<string, unknown> {
    return {
      type: "RELIABLE_RELAY",
      from: entry.senderUserId,
      fromLogin: entry.senderLogin,
      payload: entry.payload,
      messageId: entry.messageId,
      sequence: entry.sequence,
      epoch: this.reliableRelayJournal.epoch,
      replayed,
      serverClock: entry.serverClock,
    };
  }

  private getStateConsistencyGroupKey(scopeId: string, appId: string, channel: string): string {
    return `${scopeId}\u0000${appId}\u0000${channel}`;
  }

  private reliableRelayEntryMatchesStateScope(
    entry: ReliableRelayEntry,
    scopeId: string,
    appId: string,
    channel: string,
  ): boolean {
    try {
      const parsed = parseCocAppRelay(entry.payload);
      if (!parsed || !parsed.payload) return false;
      if (this.normalizeResourcePart(parsed.appId, "unknown") !== appId) return false;
      if (this.normalizeResourcePart(parsed.channel, "default") !== channel) return false;
      const payload = parsed.payload;
      const payloadScope = payload.gameId || payload.gameName || payload.roomId || payload.room || payload.campaignId;
      if (!payloadScope) return false;
      return this.normalizeResourcePart(payloadScope, "__invalid__") === scopeId;
    } catch {
      return false;
    }
  }

  private createStateConsistencyRepairEvent(entry: ReliableRelayEntry): Record<string, unknown> | null {
    try {
      const parsed = parseCocAppRelay(entry.payload);
      if (!parsed || !parsed.payload) return null;
      return {
        appId: parsed.appId,
        channel: parsed.channel,
        from: entry.senderUserId,
        fromLogin: entry.senderLogin,
        payload: parsed.payload,
        reliability: {
          reliable: true,
          messageId: entry.messageId,
          sequence: entry.sequence,
          epoch: this.reliableRelayJournal.epoch,
          replayed: true,
          repair: true,
        },
      };
    } catch {
      return null;
    }
  }

  private removeSocketFromMirrorSubscriptions(ws: WebSocket) {
    for (const [rootPath, subscribers] of this.mirrorSubscriptions.entries()) {
      subscribers.delete(ws);
      if (subscribers.size === 0) {
        this.mirrorSubscriptions.delete(rootPath);
      }
    }
  }

  private normalizeMirrorRootPath(rootPath: string) {
    return String(rootPath || "")
      .replace(/\\/g, "/")
      .replace(/\/+/g, "/")
      .replace(/^\/+/, "")
      .replace(/\/+$/, "");
  }

  private sanitizeRelativeMirrorPath(relPath: string) {
    const raw = String(relPath || "").trim();
    if (!raw) return "";
    try {
      return requirePortableRelativePath(raw);
    } catch {
      return null;
    }
  }

  private guessMirrorMimeType(targetPath: string) {
    const name = path.basename(String(targetPath || "")).toLowerCase();
    const ext = path.extname(name);
    switch (ext) {
      case ".txt": return "text/plain";
      case ".json": return "application/json";
      case ".js":
      case ".mjs":
      case ".cjs": return "application/javascript";
      case ".css": return "text/css";
      case ".html":
      case ".htm": return "text/html";
      case ".svg": return "image/svg+xml";
      case ".png": return "image/png";
      case ".jpg":
      case ".jpeg": return "image/jpeg";
      case ".gif": return "image/gif";
      case ".webp": return "image/webp";
      case ".md": return "text/markdown";
      case ".xml": return "application/xml";
      case ".csv": return "text/csv";
      default: return "application/octet-stream";
    }
  }

  private getSharedAppStoreRoot() {
    if (!this.usersRoot) return null;
    return path.join(this.usersRoot, "_shared", "appdata", "coc", "app-store");
  }

  private getSharedSystemEtcRoot() {
    if (!this.usersRoot) return null;
    return path.join(this.usersRoot, "_shared", "appdata", "coc", "etc");
  }

  private resolveMirrorRoot(client: WsClient, rootPath: string) {
    const normalizedRoot = this.normalizeMirrorRootPath(rootPath);
    if (!normalizedRoot) return null;
    const safeLoginUser = String(client.username || "").replace(/[^a-zA-Z0-9._-]/g, "_");
    if (!safeLoginUser || safeLoginUser === "." || safeLoginUser === "..") return null;

    if (normalizedRoot === "system/etc") {
      const sharedRoot = this.getSharedSystemEtcRoot();
      if (!sharedRoot) return null;
      return {
        rootPath: normalizedRoot,
        absoluteRoot: sharedRoot,
      };
    }

    if (normalizedRoot === "system/app-store") {
      const sharedRoot = this.getSharedAppStoreRoot();
      if (!sharedRoot) return null;
      return {
        rootPath: normalizedRoot,
        absoluteRoot: sharedRoot,
      };
    }

    if (normalizedRoot === "system/settings") {
      if (!this.usersRoot) return null;
      return {
        rootPath: normalizedRoot,
        absoluteRoot: path.join(this.usersRoot, safeLoginUser, "appdata", "coc", "settings"),
      };
    }

    if (normalizedRoot === "system/rooms") {
      if (!this.usersRoot) return null;
      return {
        rootPath: normalizedRoot,
        absoluteRoot: path.join(this.usersRoot, safeLoginUser, "appdata", "coc", "rooms"),
      };
    }

    const publicHtmlMatch = normalizedRoot.match(/^home\/([^/]+)\/public_html$/i);
    if (publicHtmlMatch) {
      if (!this.usersRoot) return null;
      const requestedOwner = String(publicHtmlMatch[1] || "").replace(/[^a-zA-Z0-9._-]/g, "_");
      if (!requestedOwner || requestedOwner === "." || requestedOwner === "..") return null;
      const effectiveOwner = client.isGM ? requestedOwner : safeLoginUser;
      if (requestedOwner !== effectiveOwner) return null;
      return {
        rootPath: normalizedRoot,
        absoluteRoot: path.join(this.usersRoot, effectiveOwner, "public_html"),
      };
    }

    const homeRootMatch = normalizedRoot.match(/^home\/([^/]+)\/(\.config|Desktop|Documents|Downloads|Music|Pictures|Videos)$/i);
    if (homeRootMatch) {
      if (!this.usersRoot) return null;
      const requestedOwner = String(homeRootMatch[1] || "").replace(/[^a-zA-Z0-9._-]/g, "_");
      const requestedSubdir = String(homeRootMatch[2] || "");
      if (!requestedOwner || requestedOwner === "." || requestedOwner === ".." || !requestedSubdir) return null;
      const effectiveOwner = client.isGM ? requestedOwner : safeLoginUser;
      if (requestedOwner !== effectiveOwner) return null;
      return {
        rootPath: normalizedRoot,
        absoluteRoot: path.join(this.usersRoot, effectiveOwner, requestedSubdir),
      };
    }

    return null;
  }

  private resolveMirrorEntryPath(client: WsClient, rootPath: string, relPath: string) {
    const root = this.resolveMirrorRoot(client, rootPath);
    if (!root) return null;
    const relative = this.sanitizeRelativeMirrorPath(relPath);
    if (relative === null) return null;
    const absolutePath = path.resolve(root.absoluteRoot, relative || ".");
    const rootResolved = path.resolve(root.absoluteRoot);
    if (!isPathInside(rootResolved, absolutePath)) {
      return null;
    }
    return {
      rootPath: root.rootPath,
      absoluteRoot: rootResolved,
      relPath: relative,
      absolutePath,
    };
  }

  private async collectMirrorManifestEntries(absoluteRoot: string, prefix = "", out: Array<Record<string, unknown>> = []) {
    let dirents: fs.Dirent[];
    try {
      dirents = await withFsTimeout(fs.promises.readdir(absoluteRoot, { withFileTypes: true }), 5000, "mirror-readdir", "MIRROR_MANIFEST_TIMEOUT");
    } catch (error) {
      const fsCode = getFsErrorCode(error);
      if (fsCode === "ENOENT" || fsCode === "ENOTDIR") {
        this.recordDebug("mirrorManifest:skipVanishedDir", {
          absoluteRoot,
          prefix,
          error: String(error?.message || error || ""),
        });
        return out;
      }
      throw error;
    }

    for (const dirent of dirents) {
      const relPath = prefix ? (prefix + "/" + dirent.name) : dirent.name;
      const entryPath = path.join(absoluteRoot, dirent.name);
      let stat: fs.Stats;
      try {
        stat = await withFsTimeout(fs.promises.stat(entryPath), dirent.isDirectory() ? 1000 : 2000, "mirror-entry-stat", "MIRROR_MANIFEST_TIMEOUT");
      } catch (error) {
        const fsCode = getFsErrorCode(error);
        if (fsCode === "ENOENT" || fsCode === "ENOTDIR") {
          this.recordDebug("mirrorManifest:skipVanishedEntry", {
            relPath,
            entryPath,
            error: String(error?.message || error || ""),
          });
          continue;
        }
        throw error;
      }
      out.push({
        relPath,
        name: dirent.name,
        isDir: dirent.isDirectory(),
        size: dirent.isDirectory() ? 0 : Number(stat.size || 0),
        modified: Math.round(stat.mtimeMs || Date.now()),
        mimeType: dirent.isDirectory() ? "" : this.guessMirrorMimeType(dirent.name),
      });
      if (dirent.isDirectory()) {
        await this.collectMirrorManifestEntries(entryPath, relPath, out);
      }
    }
    return out;
  }

  private buildMirrorRootStatus(rootPath: string, entries: Array<Record<string, unknown>>, revision: number) {
    const fileCount = (entries || []).filter((entry) => !entry?.isDir).length;
    return {
      rootPath,
      revision,
      fileCount,
      entryCount: (entries || []).length,
      changedAt: revision,
    };
  }

  private addMirrorSubscription(rootPath: string, ws: WebSocket) {
    const normalizedRoot = this.normalizeMirrorRootPath(rootPath);
    if (!normalizedRoot) return;
    let set = this.mirrorSubscriptions.get(normalizedRoot);
    if (!set) {
      set = new Set();
      this.mirrorSubscriptions.set(normalizedRoot, set);
    }
    set.add(ws);
  }

  private notifyMirrorRootChanged(rootPath: string, revision: number, exceptWs?: WebSocket) {
    const normalizedRoot = this.normalizeMirrorRootPath(rootPath);
    const subscribers = this.mirrorSubscriptions.get(normalizedRoot);
    if (!subscribers || subscribers.size === 0) return;
    for (const ws of subscribers) {
      if (exceptWs && ws === exceptWs) continue;
      this.sendJson(ws, {
        type: "MIRROR_ROOT_CHANGED",
        rootPath: normalizedRoot,
        revision,
        changedAt: revision,
      });
    }
  }

  private findClientByUserId(userId: string): WsClient | undefined {
    for (const client of this.clients.values()) {
      if (client.userId === userId) return client;
    }
    return undefined;
  }

  private sendJson(ws: WebSocket, msg: any) {
    return this.safeSendJson(ws, msg, "json");
  }

  private safeSendJson(ws: WebSocket, msg: any, context: string): boolean {
    let json: string;
    try {
      json = JSON.stringify(msg);
    } catch {
      return false;
    }
    return this.safeSendRaw(ws, json, context);
  }

  private safeSendRaw(ws: WebSocket, data: string | Buffer | ArrayBuffer | ArrayBufferView, context: string): boolean {
    const client = this.clients.get(ws);
    if (this.deterministicNetworkLab && client && !client.disconnected && !client.disconnecting) {
      const handledByLab = this.deterministicNetworkLab.dispatch({
        direction: "outbound",
        messageType: this.getNetworkLabMessageType(data, typeof data !== "string"),
        connectionKey: `${client.port}:${client.username}`,
        context,
        bytes: getRawDataByteLength(data as any),
      }, () => this.safeSendRawImmediate(ws, data, context));
      if (handledByLab) return true;
    }
    return this.safeSendRawImmediate(ws, data, context);
  }

  private classifyOutboundResource(
    client: WsClient,
    data: string | Buffer | ArrayBuffer | ArrayBufferView,
    context: string,
  ): { resource: ResourceClass; scope: ResourceScope } | null {
    const normalizedContext = String(context || "").toLowerCase();
    if (normalizedContext.startsWith("stream:") || normalizedContext.startsWith("video:")) {
      return { resource: "video", scope: this.getResourceScope(client, "video-stream") };
    }
    if (normalizedContext.startsWith("file:") || normalizedContext.startsWith("mirror:") || normalizedContext.startsWith("files:")) {
      return { resource: "files", scope: this.getResourceScope(client, "file-transfer") };
    }
    if (normalizedContext.startsWith("diagnostic:") || normalizedContext.startsWith("resource:")) {
      return { resource: "diagnostics", scope: this.getResourceScope(client, "connection-diagnostics") };
    }
    if (normalizedContext.startsWith("roll:")) {
      return { resource: "dice", scope: this.getResourceScope(client, "dice") };
    }
    if (normalizedContext.includes("relay")) {
      let payload: unknown = "";
      try {
        const parsed = typeof data === "string" ? JSON.parse(data) : null;
        payload = parsed?.payload || "";
      } catch {
        // Use the target room and a generic relay app when inspection fails.
      }
      return { resource: "maps", scope: this.getRelayResourceScope(client, payload) };
    }
    if (typeof data !== "string" || !data.startsWith("{")) return null;
    try {
      const parsed = JSON.parse(data);
      const type = String(parsed?.type || "").toUpperCase();
      if (type.startsWith("DIAGNOSTIC_")) {
        return { resource: "diagnostics", scope: this.getResourceScope(client, "connection-diagnostics") };
      }
      if (type.startsWith("FILE_") || type.startsWith("MIRROR_") || type.startsWith("TRANSFER_LIMITS_")) {
        return { resource: "files", scope: this.getResourceScope(client, "file-transfer") };
      }
      if (type.startsWith("ROLL_") || type === "QUEUE_MESSAGE") {
        return { resource: "dice", scope: this.getResourceScope(client, "dice") };
      }
      if (type === "RELAY" || type === "RELIABLE_RELAY" || type === "STATE_HASH_RESULT") {
        return { resource: "maps", scope: this.getRelayResourceScope(client, parsed.payload) };
      }
      if (type === "STREAM_START" || type === "STREAM_END") {
        return { resource: "video", scope: this.getResourceScope(client, parsed.streamType || "video-stream") };
      }
    } catch {
      return null;
    }
    return null;
  }

  private observeClientBackpressure(client: WsClient, bufferedBytes: number): ClientBackpressureState {
    const normalizedBufferedBytes = Math.max(0, Number(bufferedBytes) || 0);
    if (!client.outboundBackpressure) {
      client.outboundBackpressure = {
        softDrops: 0,
        hardDisconnects: 0,
        droppedBytes: 0,
        maxBufferedBytes: 0,
        lastBufferedBytes: 0,
        firstPressureAt: 0,
        lastPressureAt: 0,
        lastContext: "",
        lastResource: "",
        lastLimitBytes: 0,
        lastEventAt: 0,
      };
    }
    const state = client.outboundBackpressure;
    state.lastBufferedBytes = normalizedBufferedBytes;
    state.maxBufferedBytes = Math.max(state.maxBufferedBytes, normalizedBufferedBytes);
    this.backpressureTotals.maxBufferedBytes = Math.max(
      this.backpressureTotals.maxBufferedBytes,
      normalizedBufferedBytes,
    );
    return state;
  }

  private recordClientBackpressure(
    client: WsClient,
    mode: "soft-drop" | "hard-disconnect",
    context: string,
    bufferedBytes: number,
    dataBytes: number,
    limitBytes: number,
    resource = "",
  ): void {
    const now = Date.now();
    const state = this.observeClientBackpressure(client, bufferedBytes);
    const droppedBytes = Math.max(0, Number(dataBytes) || 0);
    if (!state.firstPressureAt) state.firstPressureAt = now;
    state.lastPressureAt = now;
    state.lastContext = String(context || "");
    state.lastResource = String(resource || "");
    state.lastLimitBytes = Math.max(0, Number(limitBytes) || 0);
    state.droppedBytes += droppedBytes;
    this.backpressureTotals.droppedBytes += droppedBytes;

    if (mode === "soft-drop") {
      state.softDrops += 1;
      this.backpressureTotals.softDrops += 1;
    } else {
      state.hardDisconnects += 1;
      this.backpressureTotals.hardDisconnects += 1;
    }

    const count = mode === "soft-drop" ? state.softDrops : state.hardDisconnects;
    const isPowerOfTwo = count > 0 && (count & (count - 1)) === 0;
    if (
      mode !== "hard-disconnect" &&
      count !== 1 &&
      !isPowerOfTwo &&
      now - state.lastEventAt < WS_BACKPRESSURE_EVENT_SAMPLE_MS
    ) {
      return;
    }
    state.lastEventAt = now;

    const entry = {
      ts: now,
      mode,
      connectionId: client.connectionId,
      userId: client.userId,
      username: client.username,
      browsertag: client.browsertag,
      port: client.port,
      remoteIp: client.remoteIp,
      context: state.lastContext,
      resource: state.lastResource,
      bufferedBytes: state.lastBufferedBytes,
      dataBytes: droppedBytes,
      limitBytes: state.lastLimitBytes,
      softDrops: state.softDrops,
      hardDisconnects: state.hardDisconnects,
      droppedBytes: state.droppedBytes,
      maxBufferedBytes: state.maxBufferedBytes,
    };
    this.backpressureRecent.push(entry);
    if (this.backpressureRecent.length > WS_BACKPRESSURE_RECENT_LIMIT) {
      this.backpressureRecent.splice(0, this.backpressureRecent.length - WS_BACKPRESSURE_RECENT_LIMIT);
    }
    this.recordDebug(`connection:backpressure:${mode}`, entry);
  }

  private getBackpressureDebugState() {
    const clients = Array.from(this.clients.values())
      .map((client) => {
        const state = this.observeClientBackpressure(
          client,
          Number((client.ws as any).bufferedAmount || 0),
        );
        return {
          connectionId: client.connectionId,
          userId: client.userId,
          username: client.username,
          browsertag: client.browsertag,
          port: client.port,
          remoteIp: client.remoteIp,
          currentBufferedBytes: state.lastBufferedBytes,
          maxBufferedBytes: state.maxBufferedBytes,
          softDrops: state.softDrops,
          hardDisconnects: state.hardDisconnects,
          droppedBytes: state.droppedBytes,
          firstPressureAt: state.firstPressureAt,
          lastPressureAt: state.lastPressureAt,
          lastContext: state.lastContext,
          lastResource: state.lastResource,
          lastLimitBytes: state.lastLimitBytes,
        };
      })
      .filter((client) => (
        client.softDrops > 0 ||
        client.hardDisconnects > 0 ||
        client.currentBufferedBytes > 0
      ))
      .sort((left, right) => (
        right.currentBufferedBytes - left.currentBufferedBytes ||
        right.lastPressureAt - left.lastPressureAt
      ))
      .slice(0, 100);
    return {
      hardBufferedBytes: WS_MAX_BUFFERED_BYTES,
      softBufferedBytes: {
        maps: this.resourceIsolation.getOutboundBufferedLimit("maps"),
        video: this.resourceIsolation.getOutboundBufferedLimit("video"),
        files: this.resourceIsolation.getOutboundBufferedLimit("files"),
        diagnostics: this.resourceIsolation.getOutboundBufferedLimit("diagnostics"),
      },
      criticalResources: ["dice"],
      totals: { ...this.backpressureTotals },
      pressuredClients: clients,
      recent: this.backpressureRecent.slice(-WS_BACKPRESSURE_RECENT_LIMIT),
    };
  }

  private safeSendRawImmediate(ws: WebSocket, data: string | Buffer | ArrayBuffer | ArrayBufferView, context: string): boolean {
    const client = this.clients.get(ws);
    if (!client || client.disconnected || client.disconnecting) {
      return false;
    }
    if (ws.readyState !== WebSocket.OPEN) {
      this.wsCounters.droppedClosed += 1;
      if (!client.diagnosticSynthetic) {
        this.clientMatrixMetrics.recordLoss(
          this.getClientMatrixIdentity(client),
          "socket-closed",
          1,
          getRawDataByteLength(data as any),
        );
      }
      this.dropClient(client, `closed:${context}`, 1001);
      return false;
    }
    const bufferedAmount = Math.max(0, Number((ws as any).bufferedAmount || 0));
    this.observeClientBackpressure(client, bufferedAmount);
    const dataBytes = getRawDataByteLength(data as any);
    const outboundResource = this.classifyOutboundResource(client, data, context);
    if (outboundResource && outboundResource.resource !== "dice") {
      const resourceBufferedLimit = this.resourceIsolation.getOutboundBufferedLimit(outboundResource.resource);
      if (resourceBufferedLimit > 0 && bufferedAmount + dataBytes > resourceBufferedLimit) {
        this.wsCounters.droppedResourceBackpressure += 1;
        this.resourceIsolation.recordOutboundDrop(outboundResource.resource, outboundResource.scope, dataBytes);
        this.recordClientBackpressure(
          client,
          "soft-drop",
          context,
          bufferedAmount,
          dataBytes,
          resourceBufferedLimit,
          outboundResource.resource,
        );
        if (!client.diagnosticSynthetic) {
          this.clientMatrixMetrics.recordLoss(
            this.getClientMatrixIdentity(client),
            `backpressure-${outboundResource.resource}`,
            1,
            dataBytes,
          );
        }
        return false;
      }
    }
    if (bufferedAmount > WS_MAX_BUFFERED_BYTES || bufferedAmount + dataBytes > WS_MAX_BUFFERED_BYTES) {
      this.wsCounters.droppedBackpressure += 1;
      this.recordClientBackpressure(
        client,
        "hard-disconnect",
        context,
        bufferedAmount,
        dataBytes,
        WS_MAX_BUFFERED_BYTES,
        outboundResource?.resource || "",
      );
      if (!client.diagnosticSynthetic) {
        this.clientMatrixMetrics.recordLoss(
          this.getClientMatrixIdentity(client),
          "backpressure-disconnect",
          1,
          dataBytes,
        );
      }
      this.dropClient(client, "backpressure", 1013);
      return false;
    }
    try {
      ws.send(data as any, (err?: Error) => {
        if (!err) return;
        this.wsCounters.droppedSendError += 1;
        this.recordDebug("connection:dropped:send-error", {
          userId: client.userId,
          username: client.username,
          remoteIp: client.remoteIp,
          context,
          error: err.message,
        });
        if (!client.diagnosticSynthetic) {
          this.clientMatrixMetrics.recordLoss(
            this.getClientMatrixIdentity(client),
            "send-callback-error",
            1,
            dataBytes,
          );
        }
        this.dropClient(client, "send-error", 1011);
      });
      if (!client.diagnosticSynthetic) {
        this.clientMatrixMetrics.recordTraffic(
          this.getClientMatrixIdentity(client),
          "to-client",
          dataBytes,
        );
      }
      this.recordReproducibleOutbound(client, data, context, dataBytes);
      return true;
    } catch (error: any) {
      this.wsCounters.droppedSendError += 1;
      this.recordDebug("connection:dropped:send-throw", {
        userId: client.userId,
        username: client.username,
        remoteIp: client.remoteIp,
        context,
        error: error?.message || String(error),
      });
      if (!client.diagnosticSynthetic) {
        this.clientMatrixMetrics.recordLoss(
          this.getClientMatrixIdentity(client),
          "send-throw",
          1,
          dataBytes,
        );
      }
      this.dropClient(client, "send-throw", 1011);
      return false;
    }
  }

  private recordReproducibleOutbound(
    client: WsClient,
    data: string | Buffer | ArrayBuffer | ArrayBufferView,
    context: string,
    bytes: number,
  ): void {
    if (typeof data !== "string") {
      this.reproducibleEventLog.recordTraffic(
        "outbound",
        this.reproducibleIdentity(client),
        context || "binary-frame",
        bytes,
      );
      return;
    }
    let message: Record<string, unknown>;
    try {
      const parsed = JSON.parse(data);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not-an-object");
      message = parsed;
    } catch {
      this.reproducibleEventLog.recordTraffic(
        "outbound",
        this.reproducibleIdentity(client),
        context || "text-frame",
        bytes,
      );
      return;
    }
    const messageType = String(message.type || "UNKNOWN").trim().toUpperCase();
    if (
      WS_REPRODUCIBLE_HIGH_VOLUME_JSON.test(messageType) ||
      WS_REPRODUCIBLE_AGGREGATED_TRANSPORT_JSON.test(messageType) ||
      /(?:stream|video|file:chunk|mirror:chunk|diagnostic:(?:echo|asymmetric|directional))/i.test(context)
    ) {
      this.reproducibleEventLog.recordTraffic(
        "outbound",
        this.reproducibleIdentity(client),
        messageType || context || "high-volume-json",
        bytes,
      );
      return;
    }
    this.reproducibleEventLog.recordMessage(
      "outbound",
      this.reproducibleIdentity(client),
      message,
      {
        event: `message:outbound:${String(context || "json").slice(0, 80)}`,
        recipient: client.username || client.userId,
        outcome: "queued",
        bytes,
      },
    );
  }

  private recordReproducibleInbound(client: WsClient, msg: ClientMessage, bytes: number): void {
    const messageType = String(msg.type || "UNKNOWN").trim().toUpperCase();
    if (
      WS_REPRODUCIBLE_HIGH_VOLUME_JSON.test(messageType) ||
      WS_REPRODUCIBLE_AGGREGATED_TRANSPORT_JSON.test(messageType)
    ) {
      this.reproducibleEventLog.recordTraffic(
        "inbound",
        this.reproducibleIdentity(client),
        messageType,
        bytes,
      );
      return;
    }
    if (messageType === "DIAGNOSTIC_TIMELINE_EVENTS") {
      return;
    }
    this.reproducibleEventLog.recordMessage(
      "inbound",
      this.reproducibleIdentity(client),
      msg as unknown as Record<string, unknown>,
      { bytes },
    );
  }

  private getNetworkLabMessageType(data: RawData | string | Buffer | ArrayBuffer | ArrayBufferView, isBinary: boolean): string {
    if (isBinary) return "BINARY";
    try {
      const text = typeof data === "string" ? data : Buffer.from(data as any).toString("utf8");
      const parsed = JSON.parse(text);
      return String(parsed?.type || "UNKNOWN").trim().toUpperCase().slice(0, 100) || "UNKNOWN";
    } catch {
      return "UNKNOWN";
    }
  }

  configureDeterministicNetworkLab(profile: DeterministicNetworkFaultProfile | null) {
    if (!this.deterministicNetworkLab) throw new Error("DETERMINISTIC_NETWORK_LAB_NOT_ENABLED");
    return this.deterministicNetworkLab.configure(profile);
  }

  startDeterministicServerLoad(profile: DeterministicServerLoadProfile = {}) {
    if (!this.deterministicNetworkLab) throw new Error("DETERMINISTIC_NETWORK_LAB_NOT_ENABLED");
    return this.deterministicNetworkLab.startServerLoad(profile);
  }

  stopDeterministicServerLoad() {
    if (!this.deterministicNetworkLab) throw new Error("DETERMINISTIC_NETWORK_LAB_NOT_ENABLED");
    return this.deterministicNetworkLab.stopServerLoad();
  }

  drainDeterministicNetworkLab(timeoutMs = 10_000) {
    if (!this.deterministicNetworkLab) return Promise.resolve(true);
    return this.deterministicNetworkLab.drain(timeoutMs);
  }

  private getConnectionCountsBy(field: "remoteIp" | "username") {
    const counts = new Map<string, { total: number; open: number }>();
    for (const client of this.clients.values()) {
      const key = String(client[field] || "-");
      const entry = counts.get(key) || { total: 0, open: 0 };
      entry.total += 1;
      if (client.ws.readyState === WebSocket.OPEN) entry.open += 1;
      counts.set(key, entry);
    }
    return Array.from(counts.entries()).map(([key, value]) => ({
      [field]: key,
      total: value.total,
      open: value.open,
    }));
  }

  private getIpHealthDebugState() {
    const now = Date.now();
    return Array.from(this.ipHealth.values()).map((health) => {
      this.decayIpPenalty(health, now);
      const effective = this.getEffectiveIpLimits(health.remoteIp);
      return {
        remoteIp: health.remoteIp,
        tier: effective.tier,
        multiplier: effective.multiplier,
        penaltyScore: Math.round(effective.score * 10) / 10,
        openAttempts: health.openAttempts,
        accepted: health.accepted,
        refused: health.refused,
        closedQuickly: health.closedQuickly,
        dropped: health.dropped,
        rateLimited: health.rateLimited,
        sendFailures: health.sendFailures,
        activeConnections: this.countActiveConnectionsForIp(health.remoteIp),
        trackedActiveConnections: health.activeConnections,
        lastSeen: health.lastSeen,
        effective: {
          maxConnectionsPerIp: effective.maxConnectionsPerIp,
          upgradeBurst: effective.upgradeBurst,
          upgradePerSecond: Math.round(effective.upgradePerSecond * 100) / 100,
          messageBurst: effective.messageBurst,
          messagePerSecond: Math.round(effective.messagePerSecond * 100) / 100,
          relayBurst: effective.relayBurst,
          relayPerSecond: Math.round(effective.relayPerSecond * 100) / 100,
        },
      };
    }).sort((a, b) => {
      if (b.penaltyScore !== a.penaltyScore) return b.penaltyScore - a.penaltyScore;
      return Number(b.lastSeen || 0) - Number(a.lastSeen || 0);
    });
  }

  /** Get connection stats */
  getStats(): { connections: number; users: number; streams: number } {
    return {
      connections: this.clients.size,
      users: this.userClients.size,
      streams: this.streams.size,
    };
  }

  getReproducibleEventLog(minutes = 10) {
    return this.reproducibleEventLog.export(minutes);
  }

  getReproducibleEventLogState() {
    return this.reproducibleEventLog.getState();
  }

  runVfsIntegrityCheck(reason = "gm-manual") {
    return this.vfsIntegrity.runNow(reason);
  }

  getDebugState(options: { timelineLimit?: number; recentEventLimit?: number } = {}) {
    const timelineLimit = Math.max(1, Math.min(1200, Math.floor(Number(options.timelineLimit) || 1200)));
    const recentEventLimit = Math.max(1, Math.min(120, Math.floor(Number(options.recentEventLimit) || 120)));
    return {
      diagnosticSchemaVersion: WS_DIAGNOSTIC_SCHEMA_VERSION,
      capabilities: WS_SERVER_CAPABILITIES,
      protocolCompatibility: {
        minimumVersion: WS_PROTOCOL_MINIMUM_VERSION,
        maximumVersion: WS_PROTOCOL_MAXIMUM_VERSION,
        currentVersion: WS_PROTOCOL_CURRENT_VERSION,
        serverAppProtocols: WS_SERVER_APP_PROTOCOLS,
        modes: Array.from(this.clients.values()).reduce((modes, client) => {
          const mode = client.protocolCompatibility?.mode || "internal";
          modes[mode] = (modes[mode] || 0) + 1;
          return modes;
        }, {} as Record<string, number>),
      },
      runtime: this.getRuntimeDiagnosticState(),
      connections: this.clients.size,
      users: this.userClients.size,
      streams: this.streams.size,
      shakeEntropy: this.shakeEntropyService?.getDebugState() || {
        available: false,
      },
      connectionState: this.getConnectionDiagnosticState(),
      legacyRoot: this.legacyRoot || "",
      dataRoot: this.dataRoot || "",
      usersRoot: this.usersRoot || "",
      debugStateFilePath: this.debugStateFilePath || "",
      userClients: Array.from(this.userClients.entries()).map(([userId, sockets]) => ({
        userId,
        sockets: sockets.size,
        open: Array.from(sockets).filter((ws) => ws.readyState === WebSocket.OPEN).length,
      })),
      byRemoteIp: this.getConnectionCountsBy("remoteIp"),
      byUsername: this.getConnectionCountsBy("username"),
      clientAliases: Array.from(this.clients.values()).map((client) => ({
        connectionId: client.connectionId,
        userId: client.userId,
        username: client.username,
        aliases: Array.from(client.aliases),
        port: client.port,
        isGM: client.isGM,
        remoteIp: client.remoteIp,
        browsertag: client.browsertag,
        activeGameName: this.getClientResourceRoom(client),
        connectedAt: client.connectedAt,
        readyState: client.ws.readyState,
        bufferedAmount: Number((client.ws as any).bufferedAmount || 0),
        protocolCompatibility: client.protocolCompatibility ? {
          mode: client.protocolCompatibility.mode,
          compatible: client.protocolCompatibility.compatible,
          selectedVersion: client.protocolCompatibility.protocol.selectedVersion,
          vellumVersion: client.protocolCompatibility.vellumVersion,
          buildId: client.protocolCompatibility.buildId,
          capabilities: client.protocolCompatibility.capabilities,
          appProtocolsDeclared: client.protocolCompatibility.appProtocolsDeclared,
          incompatibleApps: Object.values(client.protocolCompatibility.appProtocols)
            .filter((app) => !app.compatible)
            .map((app) => app.appId),
          reloadRequired: false,
        } : null,
        backpressure: client.outboundBackpressure ? {
          softDrops: client.outboundBackpressure.softDrops,
          hardDisconnects: client.outboundBackpressure.hardDisconnects,
          droppedBytes: client.outboundBackpressure.droppedBytes,
          maxBufferedBytes: client.outboundBackpressure.maxBufferedBytes,
          lastPressureAt: client.outboundBackpressure.lastPressureAt,
        } : null,
      })),
      limits: {
        maxPayloadBytes: WS_MAX_PAYLOAD_BYTES,
        maxControlJsonBytes: WS_MAX_CONTROL_JSON_BYTES,
        maxRelayPayloadBytes: WS_MAX_RELAY_PAYLOAD_BYTES,
        reliableRelayTtlMs: WS_RELIABLE_RELAY_TTL_MS,
        reliableRelayMaxEntries: WS_RELIABLE_RELAY_MAX_ENTRIES,
        reliableRelayMaxBytes: WS_RELIABLE_RELAY_MAX_BYTES,
        reliableRelayReplayBatch: WS_RELIABLE_RELAY_REPLAY_BATCH,
        reliableRelayRetryBaseMs: WS_RELIABLE_RELAY_RETRY_BASE_MS,
        reliableRelayRetryMaxMs: WS_RELIABLE_RELAY_RETRY_MAX_MS,
        reliableRelayRetryBatch: WS_RELIABLE_RELAY_RETRY_BATCH,
        reliableRelayResumeEnvelopeBytes: WS_RELIABLE_RELAY_RESUME_ENVELOPE_BYTES,
        stateRepairBatch: WS_STATE_REPAIR_BATCH,
        stateRepairEnvelopeBytes: WS_STATE_REPAIR_ENVELOPE_BYTES,
        maxBufferedBytes: WS_MAX_BUFFERED_BYTES,
        maxConnectionsTotal: WS_MAX_CONNECTIONS_TOTAL,
        maxConnectionsPerIp: WS_MAX_CONNECTIONS_PER_IP,
        maxConnectionsPerUser: WS_MAX_CONNECTIONS_PER_USER,
        upgradeBurst: WS_UPGRADE_BURST,
        upgradePerSecond: WS_UPGRADE_PER_SECOND,
        relayBurst: WS_RELAY_BURST,
        relayPerSecond: WS_RELAY_PER_SECOND,
        messageBurst: WS_MESSAGE_BURST,
        messagePerSecond: WS_MESSAGE_PER_SECOND,
        ipFairShareEnabled: WS_IP_FAIR_SHARE_ENABLED,
        ipPenaltyDecayPerMinute: WS_IP_PENALTY_DECAY_PER_MINUTE,
        ipQuickCloseWindowMs: WS_IP_QUICK_CLOSE_WINDOW_MS,
        ipHealthTtlMs: WS_IP_HEALTH_TTL_MS,
        ipMinConnectionsPerIp: WS_IP_MIN_CONNECTIONS_PER_IP,
        ipMinUpgradeBurst: WS_IP_MIN_UPGRADE_BURST,
        ipMinUpgradePerSecond: WS_IP_MIN_UPGRADE_PER_SECOND,
        ipMinMessageBurst: WS_IP_MIN_MESSAGE_BURST,
        ipMinMessagePerSecond: WS_IP_MIN_MESSAGE_PER_SECOND,
        ipMinRelayBurst: WS_IP_MIN_RELAY_BURST,
        ipMinRelayPerSecond: WS_IP_MIN_RELAY_PER_SECOND,
      },
      counters: { ...this.wsCounters },
      backpressure: this.getBackpressureDebugState(),
      relayFanout: this.getRelayFanoutDebugState(),
      reliableRelayDelivery: {
        ...this.reliableRelayDeliveryTotals,
        pending: this.reliableRelayDeliveryAttempts.size,
      },
      appMessageRegistry: this.getAppMessageRegistryDebugState(),
      ipHealth: this.getIpHealthDebugState(),
      uploadSessions: this.uploadSessions.size,
      uploadMemoryBytes: Array.from(this.uploadSessions.values()).reduce((sum, session) => sum + Number(session.memoryBytes || 0), 0),
      mirrorSubscriptions: Array.from(this.mirrorSubscriptions.entries()).map(([rootPath, subscribers]) => ({
        rootPath,
        subscribers: subscribers.size,
      })),
      internalFileHttp: this.getInternalFileHttpDebugState(),
      rollHttp: this.getRollHttpDebugState(),
      resourceIsolation: this.resourceIsolation.getState(),
      rollCorrelation: this.getRollCorrelationDiagnosticState(),
      queueDelivery: this.getQueueDeliveryDiagnosticState(),
      diagnosticScenario: this.getDiagnosticScenarioPublicState(),
      persistence: this.getPersistenceDiagnosticState(),
      controlledShutdown: {
        draining: this.draining,
        shuttingDown: this.shuttingDown,
        restored: this.restoredShutdownState,
        current: this.controlledShutdownState,
        remaining: this.getShutdownDrainState(),
      },
      storage: getAtomicFileStorageState(),
      connectionDiagnosticReports: this.connectionDiagnosticReports.map((report) => ({
        id: report.id,
        receivedAt: report.receivedAt,
        username: report.username,
        userId: report.userId,
        browsertag: report.browsertag,
        port: report.port,
        remoteIp: report.remoteIp,
      })),
      fileList: {
        inFlight: this.fileListInFlight.size,
        negativeCached: this.fileListNegativeCache.size,
        dedupeHits: this.fileListDedupeHits,
        negativeCacheHits: this.fileListNegativeCacheHits,
        directFileMissingCached: this.directFileMissingCache.size,
        directFileMissingCacheHits: this.directFileMissingCacheHits,
      },
      transferLimits: {
        scope: "file+mirror",
        serverBytesPerSecond: this.getServerTransferBytesPerSecond(),
        bucket: this.transferThrottle.getDebugState(),
      },
      deterministicNetworkLab: this.deterministicNetworkLab
        ? this.deterministicNetworkLab.getState()
        : { available: false, active: false },
      reproducibleEventLog: this.reproducibleEventLog.getState(),
      journalCompaction: this.journalCompaction.getState(),
      assetCleanup: this.assetCleanup.getState(),
      vfsIntegrity: this.vfsIntegrity.getState(),
      productionTimeline: getProductionDiagnosticTimeline({ limit: timelineLimit }),
      recentEvents: this.debugTrace.slice(-recentEventLimit),
    };
  }

  private getShutdownDrainState(): Record<string, number> {
    const publicFiles = getPublicFileOperationQueueState();
    const webSocketFiles = getWebSocketFileOperationQueueState();
    return {
      pendingRollResults: this.pendingRollResults.size,
      internalRollQueued: this.internalRollHttpQueue.length,
      internalRollActive: this.internalRollHttpActive,
      rollHttpInFlight: this.rollHttpInFlight.size,
      internalFileQueued: this.internalFileHttpQueue.length,
      internalFileActive: this.internalFileHttpActive,
      publicFileQueued: Math.max(0, Number(publicFiles.queued) || 0),
      publicFileActive: Math.max(0, Number(publicFiles.active) || 0),
      webSocketFileQueued: Math.max(0, Number(webSocketFiles.queued) || 0),
      webSocketFileActive: Math.max(0, Number(webSocketFiles.active) || 0),
      activeServerOperations: this.activeServerOperations.size,
    };
  }

  private shutdownDrainIsIdle(state: Record<string, number>): boolean {
    return Object.values(state).every((value) => Math.max(0, Number(value) || 0) === 0);
  }

  private async waitForShutdownDrain(deadline: number): Promise<{ drained: boolean; remaining: Record<string, number> }> {
    this.scheduleInternalRollHttpDrain();
    this.drainInternalFileHttpQueue();
    let idleObservations = 0;
    while (Date.now() < deadline) {
      const remaining = this.getShutdownDrainState();
      if (this.shutdownDrainIsIdle(remaining)) {
        idleObservations += 1;
        if (idleObservations >= 2) return { drained: true, remaining };
      } else {
        idleObservations = 0;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
    const remaining = this.getShutdownDrainState();
    return { drained: this.shutdownDrainIsIdle(remaining), remaining };
  }

  private persistControlledShutdownState(
    shutdownId: string,
    reason: string,
    reconnectUntil: number,
    drain: Record<string, unknown>,
  ): Promise<{ bytes: number; compressedBytes: number }> {
    if (!this.shutdownStateFilePath) {
      return Promise.resolve({ bytes: 0, compressedBytes: 0 });
    }
    if (this.shutdownCheckpointPromise) return this.shutdownCheckpointPromise;
    const checkpoint: ControlledShutdownCheckpoint = {
      schema: "tsim-controlled-shutdown-v1",
      version: 1,
      shutdownId,
      reason,
      createdAt: Date.now(),
      reconnectUntil,
      reliableRelayJournal: this.reliableRelayJournal.snapshot(),
      recentRollResults: this.snapshotRecentRollResults(),
      drain,
    };
    this.shutdownCheckpointPromise = saveControlledShutdownCheckpoint(
      this.shutdownStateFilePath,
      checkpoint,
    ).finally(() => {
      this.shutdownCheckpointPromise = null;
    });
    return this.shutdownCheckpointPromise;
  }

  prepareControlledShutdown(options: ControlledShutdownOptions = {}): Promise<ControlledShutdownResult> {
    if (this.controlledShutdownPromise) return this.controlledShutdownPromise;
    const startedAt = Date.now();
    const reason = String(options.reason || "server-restart").trim().slice(0, 240) || "server-restart";
    const shutdownId = randomUUID();
    const drainTimeoutMs = Math.max(1000, Math.floor(Number(options.drainTimeoutMs) || WS_SHUTDOWN_DRAIN_TIMEOUT_MS));
    const reconnectAfterMs = Math.max(250, Math.floor(Number(options.reconnectAfterMs) || WS_SHUTDOWN_RECONNECT_AFTER_MS));
    const reconnectTokenTtlMs = Math.max(
      60000,
      Math.floor(Number(options.reconnectTokenTtlMs) || WS_SHUTDOWN_RECONNECT_TOKEN_TTL_MS),
    );
    const noticeGraceMs = Math.max(0, Math.floor(Number(options.noticeGraceMs) || WS_SHUTDOWN_NOTICE_GRACE_MS));
    const deadline = startedAt + drainTimeoutMs;
    const reconnectUntil = startedAt + reconnectTokenTtlMs;
    const initialRemaining = this.getShutdownDrainState();
    const result: ControlledShutdownResult = {
      shutdownId,
      reason,
      startedAt,
      completedAt: 0,
      deadline,
      drained: false,
      clientsNotified: 0,
      clientsAcknowledged: 0,
      checkpointSaved: false,
      checkpointBytes: 0,
      checkpointCompressedBytes: 0,
      remaining: initialRemaining,
    };
    this.controlledShutdownState = result;
    this.draining = true;
    this.recordDebug("runtime:controlled-shutdown-start", {
      shutdownId,
      reason,
      deadline,
      reconnectAfterMs,
      clients: this.clients.size,
      ...initialRemaining,
    });

    for (const client of this.clients.values()) {
      if (client.disconnected || client.ws.readyState !== WebSocket.OPEN) continue;
      const reconnectToken = createShutdownReconnectToken(this.sessionSecret, {
        shutdownId,
        username: client.username,
        sessionId: client.sessionId,
        issuedAt: startedAt,
        expiresAt: reconnectUntil,
      });
      client.shutdownReconnectToken = reconnectToken;
      client.shutdownAckAt = 0;
      const sent = this.sendJson(client.ws, {
        type: "SERVER_SHUTDOWN",
        phase: "prepare",
        shutdownId,
        reason,
        startedAt,
        deadline,
        reconnectAfterMs,
        reconnectNotBefore: startedAt + reconnectAfterMs,
        reconnectToken,
        reconnectTokenExpiresAt: reconnectUntil,
        reliableRelayEpoch: this.reliableRelayJournal.epoch,
        reliableRelayLatestSequence: this.reliableRelayJournal.getState().latestSequence,
      });
      if (sent) result.clientsNotified += 1;
    }

    this.controlledShutdownPromise = (async () => {
      const [drainResult] = await Promise.all([
        this.waitForShutdownDrain(deadline),
        noticeGraceMs > 0
          ? new Promise<void>((resolve) => setTimeout(resolve, noticeGraceMs))
          : Promise.resolve(),
      ]);
      result.drained = drainResult.drained;
      result.remaining = drainResult.remaining;
      result.clientsAcknowledged = Array.from(this.clients.values())
        .filter((client) => Number(client.shutdownAckAt || 0) >= startedAt)
        .length;
      const checkpoint = await this.persistControlledShutdownState(
        shutdownId,
        reason,
        reconnectUntil,
        {
          drained: drainResult.drained,
          remaining: drainResult.remaining,
          clientsNotified: result.clientsNotified,
          clientsAcknowledged: result.clientsAcknowledged,
        },
      );
      result.checkpointSaved = !this.shutdownStateFilePath || checkpoint.compressedBytes > 0;
      result.checkpointBytes = checkpoint.bytes;
      result.checkpointCompressedBytes = checkpoint.compressedBytes;
      result.completedAt = Date.now();
      this.controlledShutdownState = { ...result, remaining: { ...result.remaining } };
      this.recordDebug("runtime:controlled-shutdown-ready", {
        shutdownId,
        durationMs: result.completedAt - startedAt,
        drained: result.drained,
        checkpointSaved: result.checkpointSaved,
        checkpointBytes: result.checkpointBytes,
        checkpointCompressedBytes: result.checkpointCompressedBytes,
        clientsNotified: result.clientsNotified,
        clientsAcknowledged: result.clientsAcknowledged,
        ...result.remaining,
      });
      for (const client of this.clients.values()) {
        if (client.disconnected || client.ws.readyState !== WebSocket.OPEN) continue;
        this.sendJson(client.ws, {
          type: "SERVER_SHUTDOWN",
          phase: "ready",
          shutdownId,
          reason,
          drained: result.drained,
          checkpointSaved: result.checkpointSaved,
          reconnectAfterMs,
          reconnectNotBefore: startedAt + reconnectAfterMs,
        });
      }
      return result;
    })().catch((error) => {
      this.draining = false;
      this.controlledShutdownPromise = null;
      this.recordDebug("runtime:controlled-shutdown-failed", {
        shutdownId,
        reason,
        error: error instanceof Error ? error.message : String(error),
      });
      for (const client of this.clients.values()) {
        if (client.disconnected || client.ws.readyState !== WebSocket.OPEN) continue;
        this.sendJson(client.ws, {
          type: "SERVER_SHUTDOWN",
          phase: "aborted",
          shutdownId,
          reason,
          error: "CHECKPOINT_FAILED",
        });
      }
      throw error;
    });
    return this.controlledShutdownPromise;
  }

  /** Shutdown cleanly */
  private readonly onHandoutNamesChanged = (game: string, logins: Set<string>) => {
    for (const client of this.clients.values()) {
      if (client.username && logins.has(client.username) && getActiveGameContext(client.username)?.name === game) {
        this.safeSendJson(client.ws, { type: "HANDOUT_NAMES_CHANGED", game }, "handout:names");
      }
    }
  };

  async shutdown(): Promise<boolean> {
    this.sessionStore.off?.("handoutNamesChanged", this.onHandoutNamesChanged);
    this.recordDebug("runtime:server-stop", {
      uptimeMs: Math.max(0, Date.now() - this.serviceStartedAt),
      connections: this.clients.size,
      pendingRollResults: this.pendingRollResults.size,
      queuedFileOperations: this.internalFileHttpQueue.length,
      queuedRollOperations: this.internalRollHttpQueue.length,
    });
    if (this.shutdownStateFilePath && !this.controlledShutdownState) {
      const shutdownId = randomUUID();
      await this.persistControlledShutdownState(
        shutdownId,
        "service-shutdown",
        Date.now() + WS_SHUTDOWN_RECONNECT_TOKEN_TTL_MS,
        { drained: false, remaining: this.getShutdownDrainState() },
      );
    }
    this.shuttingDown = true;
    this.deterministicNetworkLab?.shutdown();
    if (this.productionDiagnosticUnsubscribe) {
      this.productionDiagnosticUnsubscribe();
      this.productionDiagnosticUnsubscribe = null;
    }
    clearInterval(this.pingInterval);
    clearInterval(this.queueRetryInterval);
    clearInterval(this.diagnosticsProbeInterval);
    this.stopDiagnosticScenario("server-shutdown");
    for (const pending of this.pendingRollResults) {
      pending.settled = true;
      clearTimeout(pending.timer);
    }
    this.pendingRollResults.clear();
    for (const item of this.internalRollHttpQueue.splice(0)) {
      if (item.timer) clearTimeout(item.timer);
      item.timer = null;
      this.resourceIsolation.cancelQueued("dice", item.resourceScope);
      item.reject(this.createRollQueueError("SERVER_SHUTDOWN"));
    }
    if (this.internalFileHttpPressureCheckTimer) clearTimeout(this.internalFileHttpPressureCheckTimer);
    if (this.internalFileHttpPressureClearTimer) clearTimeout(this.internalFileHttpPressureClearTimer);
    this.internalFileHttpPressureCheckTimer = null;
    this.internalFileHttpPressureClearTimer = null;
    for (const item of this.internalFileHttpQueue.splice(0)) {
      if (item.timer) clearTimeout(item.timer);
      item.timer = null;
      this.resourceIsolation.cancelQueued("files", item.resourceScope);
      this.bumpInternalFileHttpMetric(item.meta || {}, "cancelled");
      item.reject(this.createFileQueueError("SERVER_SHUTDOWN", 0));
    }
    if (this.debugFlushTimer) {
      clearTimeout(this.debugFlushTimer);
      this.debugFlushTimer = null;
    }
    const finalUploadCleanup = Promise.all(
      Array.from(this.uploadSessions.values()).map((session) => this.cleanupUploadSessionContent(session)),
    );
    this.uploadSessions.clear();
    this.debugStateDirty = true;
    const finalDebugFlush = (async () => {
      await this.flushDebugStateNow();
      // If shutdown joined an in-flight write, persist the state dirtied while
      // that write was running before the caller removes the data directory.
      if (this.debugStateDirty) await this.flushDebugStateNow();
    })();
    for (const [ws] of this.clients) {
      ws.close(1001, "Server shutting down");
    }
    try { this.wss.close(); } catch {}
    this.clients.clear();
    this.userClients.clear();
    this.mirrorSubscriptions.clear();
    this.streams.clear();
    this.directSessionStateCache.clear();
    this.directSessionStateInFlight.clear();
    this.internalUserListInFlight.clear();
    for (const agent of this.internalHttpAgents.values()) {
      try { agent.destroy(); } catch {}
    }
    this.internalHttpAgents.clear();
    const finalJournalCheckpoint = this.journalCompaction.shutdown();
    const finalAssetCleanup = this.assetCleanup.shutdown();
    const finalVfsIntegrity = this.vfsIntegrity.shutdown();
    const finalReproducibleLogFlush = this.reproducibleEventLog.shutdown();
    const finalizers = [
      ["debug-state", finalDebugFlush],
      ["journal-checkpoint", finalJournalCheckpoint],
      ["asset-cleanup", finalAssetCleanup],
      ["vfs-integrity", finalVfsIntegrity],
      ["reproducible-log", finalReproducibleLogFlush],
      ["upload-cleanup", finalUploadCleanup],
    ] as const;
    const finalizerResults = await Promise.all(finalizers.map(async ([name, operation]) => {
      let timeout: NodeJS.Timeout | null = null;
      try {
        return await Promise.race([
          Promise.resolve(operation).then(() => ({ name, status: "completed" as const })),
          new Promise<{ name: string; status: "timeout" }>((resolve) => {
            timeout = setTimeout(() => resolve({ name, status: "timeout" }), WS_SHUTDOWN_FINALIZER_TIMEOUT_MS);
            timeout.unref?.();
          }),
        ]);
      } catch (error) {
        return { name, status: "failed" as const, error };
      } finally {
        if (timeout) clearTimeout(timeout);
      }
    }));
    const incompleteFinalizers = finalizerResults.filter((result) => result.status !== "completed");
    for (const result of incompleteFinalizers) {
      const error = result.status === "failed"
        ? String(result.error instanceof Error ? result.error.message : result.error || "UNKNOWN")
        : "";
      this.recordDebug("runtime:shutdown-finalizer-incomplete", {
        finalizer: result.name,
        status: result.status,
        timeoutMs: WS_SHUTDOWN_FINALIZER_TIMEOUT_MS,
        error,
      });
      console.warn(`[websocket] Shutdown finalizer ${result.name} ${result.status}${error ? `: ${error}` : ""}`);
    }
    this.recentRollResults.clear();
    return incompleteFinalizers.length === 0;
  }
}
