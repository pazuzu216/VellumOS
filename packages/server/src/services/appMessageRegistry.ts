export const APP_MESSAGE_REGISTRY_VERSION = 1;

export type AppMessageSenderPolicy = "authenticated" | "gm";
export type AppMessageRecipientPolicy = "any" | "broadcast" | "direct" | "gm";
export type AppMessageTransportPolicy = "transient" | "reliable" | "either" | "local-only";
export type AppMessageValueType = "string" | "number" | "integer" | "boolean" | "object" | "array";

export interface AppMessageFieldSchema {
  type: AppMessageValueType | AppMessageValueType[];
  enum?: unknown[];
  minLength?: number;
  maxLength?: number;
  maxItems?: number;
  maxProperties?: number;
}

export interface AppMessagePayloadSchema {
  type: "object";
  required: string[];
  properties: Record<string, AppMessageFieldSchema>;
  additionalProperties: boolean;
  maxProperties: number;
}

export interface AppMessageChannelRule {
  kind: "exact" | "prefix";
  value: string;
  excluded?: string[];
}

export interface AppMessageRegistration {
  id: string;
  appId: string;
  manifestPath: string;
  channel: AppMessageChannelRule;
  type: string;
  schemaVersion: number;
  minimumVersion: number;
  maximumVersion: number;
  sender: AppMessageSenderPolicy;
  recipient: AppMessageRecipientPolicy;
  transport: AppMessageTransportPolicy;
  maxBytes: number;
  schema: AppMessagePayloadSchema;
  legacyTypeInference?: string;
  legacyPayloadMatcher?: (payload: Record<string, unknown>) => boolean;
}

export interface AppMessageEnvelopeInput {
  appId: string;
  manifestUrl: string;
  channel: string;
  payloadType: string;
  payload: Record<string, unknown> | null;
  messageVersion: unknown;
  messageVersionExplicit: boolean;
}

export interface AppMessageValidationContext {
  recipient: unknown;
  isGM: boolean;
  reliable: boolean;
  payloadBytes: number;
}

export type AppMessageRegistryErrorCode =
  | "APP_MESSAGE_UNKNOWN"
  | "APP_MESSAGE_ROUTE_INVALID"
  | "APP_MESSAGE_VERSION_UNSUPPORTED"
  | "APP_MESSAGE_SCHEMA_INVALID"
  | "APP_MESSAGE_TOO_LARGE"
  | "APP_MESSAGE_RECIPIENT_INVALID"
  | "APP_MESSAGE_TRANSPORT_INVALID"
  | "RELAY_FORBIDDEN"
  | "RELAY_LOCAL_ONLY";

export interface ResolvedAppMessageRegistration {
  registration: AppMessageRegistration;
  resolvedType: string;
  legacyTypeInferred: boolean;
}

export interface AppMessageRegistryValidation {
  allowed: boolean;
  code?: AppMessageRegistryErrorCode;
  reason?: string;
  registration?: AppMessageRegistration;
  resolvedType: string;
  messageVersion?: number;
  legacyVersionDefaulted?: boolean;
  legacyTypeInferred?: boolean;
  schemaError?: string;
}

const KB = 1024;
const TEXT_64 = Object.freeze({ type: "string", maxLength: 64 } as AppMessageFieldSchema);
const TEXT_96 = Object.freeze({ type: "string", maxLength: 96 } as AppMessageFieldSchema);
const TEXT_160 = Object.freeze({ type: "string", maxLength: 160 } as AppMessageFieldSchema);
const TEXT_512 = Object.freeze({ type: "string", maxLength: 512 } as AppMessageFieldSchema);
const TEXT_4096 = Object.freeze({ type: "string", maxLength: 4096 } as AppMessageFieldSchema);
const NUMBER = Object.freeze({ type: "number" } as AppMessageFieldSchema);
const INTEGER = Object.freeze({ type: "integer" } as AppMessageFieldSchema);
const BOOLEAN = Object.freeze({ type: "boolean" } as AppMessageFieldSchema);
const OBJECT = Object.freeze({ type: "object", maxProperties: 512 } as AppMessageFieldSchema);
const ARRAY_512 = Object.freeze({ type: "array", maxItems: 512 } as AppMessageFieldSchema);

interface RegistrationOptions {
  sender?: AppMessageSenderPolicy;
  recipient?: AppMessageRecipientPolicy;
  transport?: AppMessageTransportPolicy;
  maxBytes?: number;
  required?: string[];
  properties?: Record<string, AppMessageFieldSchema>;
  allowMissingType?: boolean;
  legacyTypeInference?: string;
  legacyPayloadMatcher?: (payload: Record<string, unknown>) => boolean;
}

function exact(value: string): AppMessageChannelRule {
  return { kind: "exact", value };
}

function prefix(value: string, excluded?: string[]): AppMessageChannelRule {
  return { kind: "prefix", value, excluded };
}

function payloadSchema(
  type: string,
  required: string[] = [],
  properties: Record<string, AppMessageFieldSchema> = {},
  allowMissingType = false,
): AppMessagePayloadSchema {
  return {
    type: "object",
    required: Array.from(new Set([...(allowMissingType ? [] : ["type"]), ...required])),
    properties: {
      type: { type: "string", enum: [type], minLength: 1, maxLength: 96 },
      ...properties,
    },
    additionalProperties: true,
    maxProperties: 160,
  };
}

function defineMessage(
  appId: string,
  manifestPath: string,
  channel: AppMessageChannelRule,
  type: string,
  options: RegistrationOptions = {},
): AppMessageRegistration {
  return {
    id: `${appId}/${type}@1`,
    appId,
    manifestPath,
    channel,
    type,
    schemaVersion: 1,
    minimumVersion: 1,
    maximumVersion: 1,
    sender: options.sender || "authenticated",
    recipient: options.recipient || "any",
    transport: options.transport || "transient",
    maxBytes: options.maxBytes || 32 * KB,
    schema: payloadSchema(type, options.required, options.properties, options.allowMissingType),
    legacyTypeInference: options.legacyTypeInference,
    legacyPayloadMatcher: options.legacyPayloadMatcher,
  };
}

const MAP_APP = "ttrpg-map";
const MAP_MANIFEST = "/apps/ttrpg-map/manifest.json";
const MAP_CHANNEL = exact("main");
const MAP_IDENTITY_FIELDS = {
  actorLogin: TEXT_64,
  actorSessionName: TEXT_96,
  gameId: TEXT_96,
  sceneId: TEXT_96,
  objectId: TEXT_96,
  objectType: TEXT_64,
  originClientId: TEXT_96,
  originMessageId: TEXT_160,
  sentAt: NUMBER,
};

const MAP_MESSAGES: AppMessageRegistration[] = [
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "map-token-transfer-request", {
    recipient: "gm", transport: "reliable", maxBytes: 16 * KB,
    required: ["actorLogin", "gameId", "operationId", "action"],
    properties: { ...MAP_IDENTITY_FIELDS, operationId: TEXT_160, clientId: TEXT_96, requestId: TEXT_160,
      action: { type: "string", enum: ["capabilities", "status", "cancel"], maxLength: 32 } },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "map-token-transfer-result", {
    sender: "gm", recipient: "direct", transport: "reliable", maxBytes: 16 * KB,
    required: ["gameId", "operationId", "status", "gmLogin", "targetLogin"],
    properties: { ...MAP_IDENTITY_FIELDS, operationId: TEXT_160, clientId: TEXT_96, requestId: TEXT_160, gmLogin: TEXT_64,
      targetLogin: TEXT_64, status: TEXT_64, code: TEXT_160, appVersion: TEXT_64, transferVersion: INTEGER,
      projectId: TEXT_96, confirmed: BOOLEAN, commitId: TEXT_160, committedRevision: INTEGER, confirmationVersion: INTEGER },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "map-object-result", {
    sender: "gm", recipient: "direct", transport: "reliable", maxBytes: 16 * KB,
    required: ["gameId", "projectId", "sceneId", "objectId", "gmLogin", "targetLogin", "status", "commitId", "committedRevision", "confirmed"],
    properties: { ...MAP_IDENTITY_FIELDS, projectId: TEXT_96, gmLogin: TEXT_64, targetLogin: TEXT_64,
      clientId: TEXT_96, sequence: INTEGER, objectVersion: INTEGER, fields: ARRAY_512, fieldVersions: OBJECT,
      status: { type: "string", enum: ["applied", "created", "deleted", "overridden", "conflict", "cancelled"], maxLength: 32 },
      confirmed: BOOLEAN, commitId: TEXT_160, committedRevision: INTEGER, confirmationVersion: INTEGER },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "player-object-patch", {
    transport: "either",
    maxBytes: 128 * KB,
    required: ["actorLogin", "objectType"],
    properties: { ...MAP_IDENTITY_FIELDS, patch: OBJECT, lastMovePath: ARRAY_512, projectId: TEXT_96,
      confirmationVersion: INTEGER, baseObjectVersion: INTEGER, baseFieldVersions: OBJECT, clientPatchSeq: INTEGER },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "live-object-patch", {
    sender: "gm", transport: "either", maxBytes: 128 * KB,
    properties: { ...MAP_IDENTITY_FIELDS, gmLogin: TEXT_64, patch: OBJECT, lastMovePath: ARRAY_512, revision: INTEGER,
      projectId: TEXT_96, confirmationVersion: INTEGER, confirmed: BOOLEAN, objectVersion: INTEGER },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "live-fog-patch", {
    sender: "gm", transport: "either", maxBytes: 128 * KB,
    properties: { ...MAP_IDENTITY_FIELDS, gmLogin: TEXT_64, patch: OBJECT, revision: INTEGER },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "live-scene-switch", {
    sender: "gm", transport: "either", maxBytes: 24 * KB,
    properties: { ...MAP_IDENTITY_FIELDS, gmLogin: TEXT_64, activeSceneId: TEXT_96, manifestUrl: TEXT_512, snapshotUrl: TEXT_512, revision: INTEGER },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "live-announcement", {
    sender: "gm", transport: "either", maxBytes: 24 * KB,
    properties: { ...MAP_IDENTITY_FIELDS, gmLogin: TEXT_64, activeSceneId: TEXT_96, manifestUrl: TEXT_512, snapshotUrl: TEXT_512, revision: INTEGER },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "live-updated", {
    sender: "gm", transport: "either", maxBytes: 24 * KB,
    properties: { ...MAP_IDENTITY_FIELDS, gmLogin: TEXT_64, revision: INTEGER },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "map-overlay-state-request", {
    recipient: "gm", transport: "either", maxBytes: 16 * KB,
    required: ["actorLogin"],
    properties: { ...MAP_IDENTITY_FIELDS, requesterClientId: TEXT_96, reason: TEXT_160 },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "map-object-state-request", {
    recipient: "gm", transport: "either", maxBytes: 16 * KB,
    required: ["actorLogin", "requesterClientId"],
    properties: { ...MAP_IDENTITY_FIELDS, requesterClientId: TEXT_96, gameName: TEXT_160, reason: TEXT_160,
      projectId: TEXT_96, clientId: TEXT_96, sequence: INTEGER,
      action: { type: "string", enum: ["status", "cancel"], maxLength: 32 } },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "map-overlay-state-response", {
    sender: "gm", recipient: "direct", transport: "either", maxBytes: 128 * KB,
    properties: { ...MAP_IDENTITY_FIELDS, requesterClientId: TEXT_96, requestId: TEXT_160, items: ARRAY_512 },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "map-overlay-set", {
    sender: "gm", transport: "either", maxBytes: 128 * KB,
    properties: { ...MAP_IDENTITY_FIELDS, overlays: ARRAY_512, collectionId: TEXT_96, replace: BOOLEAN, replaceCollection: BOOLEAN, broadcast: BOOLEAN },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "map-overlay-remove", {
    sender: "gm", transport: "either", maxBytes: 24 * KB,
    properties: { ...MAP_IDENTITY_FIELDS, overlayIds: ARRAY_512 },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "map-overlay-clear", {
    sender: "gm", transport: "either", maxBytes: 16 * KB,
    properties: { ...MAP_IDENTITY_FIELDS, sourceApp: TEXT_96 },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "laser-pointer", {
    maxBytes: 16 * KB,
    required: ["actorLogin"],
    properties: { ...MAP_IDENTITY_FIELDS, clientId: TEXT_96, label: TEXT_96, color: TEXT_64, x: NUMBER, y: NUMBER, seq: INTEGER, expiresAt: NUMBER },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "laser-pointer-clear", {
    maxBytes: 16 * KB,
    required: ["actorLogin"],
    properties: { ...MAP_IDENTITY_FIELDS, clientId: TEXT_96, seq: INTEGER, expiresAt: NUMBER },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "move-plan-preview", {
    maxBytes: 48 * KB,
    required: ["actorLogin"],
    properties: { ...MAP_IDENTITY_FIELDS, tokenId: TEXT_96, signature: TEXT_512, plan: OBJECT },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "move-plan-clear", {
    maxBytes: 16 * KB,
    required: ["actorLogin"],
    properties: { ...MAP_IDENTITY_FIELDS, tokenId: TEXT_96 },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "intent", {
    recipient: "gm", transport: "either", maxBytes: 128 * KB,
    required: ["actorLogin", "kind"],
    properties: { ...MAP_IDENTITY_FIELDS, kind: TEXT_96, projectId: TEXT_96, clientId: TEXT_96, baseRevision: INTEGER, payload: OBJECT,
      operationId: TEXT_160, transferRef: OBJECT },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "map-overlay-action", {
    transport: "local-only", maxBytes: 16 * KB,
    properties: { ...MAP_IDENTITY_FIELDS, sourceApp: TEXT_96, collectionId: TEXT_96, actionId: TEXT_96, overlayId: TEXT_96, context: OBJECT },
  }),
  defineMessage(MAP_APP, MAP_MANIFEST, MAP_CHANNEL, "map-overlay-local-state-request", {
    transport: "local-only", maxBytes: 16 * KB,
    properties: { ...MAP_IDENTITY_FIELDS, requesterClientId: TEXT_96 },
  }),
];

const SKOKK_APP = "hyborisk-t12-sheet";
const SKOKK_MANIFEST = "/apps/hyborisk-t12-sheet/manifest.json";
const SKOKK_MESSAGES: AppMessageRegistration[] = [
  defineMessage(SKOKK_APP, SKOKK_MANIFEST, exact("hyborisk-t12-initiative"), "hyborisk-t12-initiative-state", {
    sender: "gm", recipient: "broadcast", transport: "either", maxBytes: 96 * KB,
    properties: { reason: TEXT_160, tracker: OBJECT },
  }),
  defineMessage(SKOKK_APP, SKOKK_MANIFEST, exact("hyborisk-t12-initiative"), "hyborisk-t12-initiative-request", {
    recipient: "gm", transport: "either", maxBytes: 16 * KB,
    required: ["fromLogin"],
    properties: { fromLogin: TEXT_64, fromCharacter: TEXT_96, requestId: TEXT_160, reason: TEXT_160, timestamp: NUMBER },
  }),
  defineMessage(SKOKK_APP, SKOKK_MANIFEST, exact("hyborisk-t12-initiative"), "hyborisk-t12-initiative-roll", {
    recipient: "broadcast", transport: "either", maxBytes: 24 * KB,
    required: ["ownerLogin"],
    properties: { ownerLogin: TEXT_64, sourceId: TEXT_160, rollId: TEXT_160, characterName: TEXT_96, kind: TEXT_64, initiative: TEXT_64, timestamp: NUMBER },
  }),
  defineMessage(SKOKK_APP, SKOKK_MANIFEST, exact("hyborisk-t12-private"), "hyborisk-t12-sheet-sync", {
    recipient: "gm", transport: "either", maxBytes: 128 * KB,
    required: ["loginUsername"],
    properties: { loginUsername: TEXT_64, playerName: TEXT_96, characterName: TEXT_96, profile: OBJECT, sheetData: OBJECT, timestamp: NUMBER },
  }),
  defineMessage(SKOKK_APP, SKOKK_MANIFEST, exact("hyborisk-t12-private"), "hyborisk-t12-private", {
    sender: "gm", recipient: "direct", transport: "either", maxBytes: 128 * KB,
    properties: { to: TEXT_64, fromLogin: TEXT_64, characterName: TEXT_96, profile: OBJECT, sheetData: OBJECT, timestamp: NUMBER },
  }),
  defineMessage(SKOKK_APP, SKOKK_MANIFEST, exact("hyborisk-t12-chat"), "hyborisk-t12-chat-message", {
    maxBytes: 12 * KB,
    required: ["message"],
    properties: { from: TEXT_96, fromLogin: TEXT_64, to: TEXT_64, message: TEXT_4096, timestamp: NUMBER },
  }),
];

const M0_APP = "mutant-zero-sheet";
const M0_MANIFEST = "/apps/mutant-zero-sheet/manifest.json";
const M0_SYSTEM = { type: "string", enum: ["mutant-zero"], maxLength: 32 } as AppMessageFieldSchema;
const M0_MESSAGES: AppMessageRegistration[] = [
  defineMessage(M0_APP, M0_MANIFEST, exact("m0-initiative"), "m0-initiative-state", {
    sender: "gm", recipient: "broadcast", transport: "reliable", maxBytes: 96 * KB,
    required: ["tracker"],
    properties: { controllerLogin: TEXT_64, reason: TEXT_160, tracker: OBJECT, timestamp: NUMBER },
  }),
  defineMessage(M0_APP, M0_MANIFEST, exact("m0-initiative"), "m0-initiative-request", {
    recipient: "gm", transport: "reliable", maxBytes: 16 * KB,
    required: ["fromLogin", "requestId"],
    properties: { fromLogin: TEXT_64, fromCharacter: TEXT_96, requestId: TEXT_160, reason: TEXT_160, timestamp: NUMBER },
  }),
  defineMessage(M0_APP, M0_MANIFEST, exact("m0-initiative"), "m0-initiative-roll", {
    recipient: "gm", transport: "reliable", maxBytes: 24 * KB,
    required: ["ownerLogin", "sourceId", "rollId", "initiative"],
    properties: { ownerLogin: TEXT_64, sourceId: TEXT_160, rollId: TEXT_160, characterName: TEXT_96, kind: TEXT_64, side: TEXT_64, initiative: INTEGER, timestamp: NUMBER },
  }),
  defineMessage(M0_APP, M0_MANIFEST, exact("m0-sheet-sync"), "sheet-sync-signal", {
    recipient: "gm", transport: "either", maxBytes: 128 * KB,
    required: ["system", "app", "loginUsername"],
    properties: { system: M0_SYSTEM, app: { type: "string", enum: [M0_APP], maxLength: 64 }, loginUsername: TEXT_64, sessionName: TEXT_96, characterName: TEXT_96, hash: TEXT_160, path: TEXT_512, data: OBJECT, timestamp: NUMBER },
    allowMissingType: true,
    legacyTypeInference: "m0-sheet-sync-signal-without-type",
    legacyPayloadMatcher: (payload) => payload.system === "mutant-zero" && (payload.app == null || payload.app === M0_APP),
  }),
  defineMessage(M0_APP, M0_MANIFEST, exact("m0-sheet-sync"), "sheet-sync-ack", {
    sender: "gm", recipient: "direct", transport: "either", maxBytes: 24 * KB,
    required: ["system", "status"],
    properties: { system: M0_SYSTEM, status: TEXT_64, message: TEXT_4096, loginUsername: TEXT_64, hash: TEXT_160, path: TEXT_512, timestamp: NUMBER },
  }),
  defineMessage(M0_APP, M0_MANIFEST, exact("m0-sheet-sync"), "sheet-sync-request", {
    sender: "gm", recipient: "direct", transport: "either", maxBytes: 16 * KB,
    required: ["system"],
    properties: { system: M0_SYSTEM, requestId: TEXT_160, target: TEXT_96, loginUsername: TEXT_64, message: TEXT_4096, timestamp: NUMBER },
  }),
  defineMessage(M0_APP, M0_MANIFEST, exact("m0-sheet-sync"), "m0-sheet-player-update", {
    sender: "gm", recipient: "direct", transport: "either", maxBytes: 128 * KB,
    required: ["system", "updateId"],
    properties: { system: M0_SYSTEM, updateId: TEXT_160, fromLogin: TEXT_64, targetLogin: TEXT_64, characterName: TEXT_96, hash: TEXT_160, data: OBJECT, timestamp: NUMBER },
  }),
  defineMessage(M0_APP, M0_MANIFEST, exact("m0-sheet-sync"), "m0-sheet-player-update-ack", {
    recipient: "gm", transport: "either", maxBytes: 24 * KB,
    required: ["system", "updateId"],
    properties: { system: M0_SYSTEM, updateId: TEXT_160, status: TEXT_64, message: TEXT_4096, loginUsername: TEXT_64, timestamp: NUMBER },
  }),
  defineMessage(M0_APP, M0_MANIFEST, exact("m0-chat"), "m0-chat-message", {
    transport: "either", maxBytes: 12 * KB,
    required: ["message"],
    properties: { messageId: TEXT_160, message: TEXT_4096, from: TEXT_96, fromLogin: TEXT_64, recipient: TEXT_96, to: TEXT_96, timestamp: NUMBER },
  }),
  defineMessage(M0_APP, M0_MANIFEST, exact("m0-campaign-sync"), "m0-campaign-sync", {
    sender: "gm", transport: "either", maxBytes: 128 * KB,
    required: ["system", "campaign"],
    properties: { system: M0_SYSTEM, version: INTEGER, target: TEXT_96, source: TEXT_96, sentAt: NUMBER, campaign: OBJECT },
  }),
  defineMessage(M0_APP, M0_MANIFEST, exact("m0-campaign-sync"), "m0-campaign-request", {
    recipient: "gm", transport: "reliable", maxBytes: 16 * KB,
    required: ["system", "fromLogin", "requestId"],
    properties: { system: M0_SYSTEM, fromLogin: TEXT_64, requestId: TEXT_160, reason: TEXT_160, knownSentAt: NUMBER, timestamp: NUMBER },
  }),
  defineMessage(M0_APP, M0_MANIFEST, exact("m0-item-transfer"), "m0-item-transfer-request", {
    recipient: "direct", transport: "either", maxBytes: 96 * KB,
    required: ["system", "transferId", "item"],
    properties: { system: M0_SYSTEM, transferId: TEXT_160, mode: TEXT_64, item: OBJECT, fromLogin: TEXT_64, targetLogin: TEXT_64, timestamp: NUMBER },
  }),
  defineMessage(M0_APP, M0_MANIFEST, exact("m0-item-transfer"), "m0-item-transfer-response", {
    recipient: "direct", transport: "either", maxBytes: 24 * KB,
    required: ["system", "transferId", "status"],
    properties: { system: M0_SYSTEM, transferId: TEXT_160, status: TEXT_64, message: TEXT_4096, timestamp: NUMBER },
  }),
  defineMessage(M0_APP, M0_MANIFEST, exact("m0-mutation-private"), "m0-mutation-send", {
    sender: "gm", recipient: "direct", transport: "either", maxBytes: 64 * KB,
    required: ["system", "sendId", "mutation"],
    properties: { system: M0_SYSTEM, sendId: TEXT_160, mutation: OBJECT, fromLogin: TEXT_64, targetLogin: TEXT_64, sentAt: NUMBER },
  }),
  defineMessage(M0_APP, M0_MANIFEST, exact("m0-mutation-private"), "m0-mutation-ack", {
    recipient: "gm", transport: "either", maxBytes: 64 * KB,
    required: ["system", "sendId", "status"],
    properties: { system: M0_SYSTEM, sendId: TEXT_160, mutation: OBJECT, status: TEXT_64, message: TEXT_4096, loginUsername: TEXT_64, timestamp: NUMBER },
  }),
  defineMessage(M0_APP, M0_MANIFEST, exact("m0-mutation-private"), "m0-mutation-status", {
    sender: "gm", recipient: "direct", transport: "either", maxBytes: 24 * KB,
    required: ["system", "sendId", "status"],
    properties: { system: M0_SYSTEM, sendId: TEXT_160, status: TEXT_64, message: TEXT_4096, acknowledgedAt: NUMBER },
  }),
];

const D6_APP = "d6-starwars";
const D6_MANIFEST = "/apps/d6-starwars/manifest.json";
const D6_MESSAGES: AppMessageRegistration[] = [
  defineMessage(D6_APP, D6_MANIFEST, exact("d6sw-sheet-sync"), "sheet-sync-signal", {
    recipient: "gm", transport: "either", maxBytes: 32 * KB,
    required: ["system", "app", "loginUsername"],
    properties: {
      system: { type: "string", enum: ["sw-d6"], maxLength: 32 },
      app: { type: "string", enum: [D6_APP], maxLength: 64 },
      appVersion: TEXT_64,
      playerName: TEXT_96,
      loginUsername: TEXT_64,
      sessionName: TEXT_96,
      characterName: TEXT_96,
      campaign: TEXT_160,
      gameName: TEXT_160,
      hash: TEXT_160,
      path: TEXT_512,
      timestamp: NUMBER,
    },
    allowMissingType: true,
    legacyTypeInference: "d6-sheet-sync-signal-without-type",
    legacyPayloadMatcher: (payload) => payload.system === "sw-d6" && payload.app === D6_APP,
  }),
];

const HOUSE_RULES_APP = "house-rules";
const HOUSE_RULES_MANIFEST = "/apps/house-rules/manifest.json";
const HOUSE_RULES_CHANNEL = exact("house-rules-state");
const HOUSE_RULES_MESSAGES: AppMessageRegistration[] = [
  defineMessage(HOUSE_RULES_APP, HOUSE_RULES_MANIFEST, HOUSE_RULES_CHANNEL, "house-rules-state", {
    sender: "gm", transport: "reliable", maxBytes: 64 * KB,
    required: ["revision", "settings"],
    properties: { revision: INTEGER, sentAt: NUMBER, peerOnly: BOOLEAN, settings: OBJECT },
  }),
  defineMessage(HOUSE_RULES_APP, HOUSE_RULES_MANIFEST, HOUSE_RULES_CHANNEL, "house-rules-state-request", {
    recipient: "gm", transport: "reliable", maxBytes: 16 * KB,
    required: ["requestId", "sentAt"],
    properties: { requestId: TEXT_160, reason: TEXT_160, sentAt: NUMBER, gameName: TEXT_160, knownRevision: INTEGER },
  }),
];

const VIDEO_APP = "vellum-video-sync";
const VIDEO_MANIFEST = "/apps/vellum-video-sync/manifest.json";
const VIDEO_SESSION_CHANNEL = prefix("vellum-video-sync:", ["vellum-video-sync:lobby"]);
const VIDEO_BASE_FIELDS: Record<string, AppMessageFieldSchema> = {
  schema: { type: "string", enum: ["vellum-video-sync-v1"], maxLength: 64 },
  sessionId: TEXT_96,
  sequence: INTEGER,
  senderId: TEXT_96,
  senderName: TEXT_96,
  senderRole: { type: "string", enum: ["gm", "player"], maxLength: 16 },
  sentAt: NUMBER,
  controllerId: TEXT_96,
  controllerName: TEXT_96,
  controllerIsGm: BOOLEAN,
  videoUrl: TEXT_4096,
  videoId: TEXT_160,
  mediaTime: NUMBER,
  paused: BOOLEAN,
  requestId: TEXT_160,
};

const VIDEO_SESSION_TYPES = [
  "controlTaken",
  "hello",
  "presence",
  "stateRequest",
  "ping",
  "pong",
  "heartbeat",
  "sessionState",
  "preparePlay",
  "playReady",
  "playNotReady",
  "loadVideo",
  "play",
  "pause",
  "stop",
  "seek",
];
const VIDEO_RELIABLE_TYPES = new Set([
  "sessionState",
  "preparePlay",
  "playReady",
  "playNotReady",
  "loadVideo",
  "play",
  "pause",
  "stop",
  "seek",
]);

const VIDEO_MESSAGES: AppMessageRegistration[] = [
  defineMessage(VIDEO_APP, VIDEO_MANIFEST, exact("vellum-video-sync:lobby"), "lobbyPresence", {
    recipient: "broadcast", maxBytes: 16 * KB,
    required: ["schema", "senderId", "senderRole"],
    properties: { ...VIDEO_BASE_FIELDS, schema: { type: "string", enum: ["vellum-video-sync-lobby-v1"], maxLength: 64 }, status: TEXT_64, title: TEXT_160, hasVideo: BOOLEAN },
  }),
  defineMessage(VIDEO_APP, VIDEO_MANIFEST, exact("vellum-video-sync:lobby"), "gmSessionAnnounce", {
    sender: "gm", recipient: "broadcast", maxBytes: 16 * KB,
    required: ["schema", "senderId", "senderRole"],
    properties: { ...VIDEO_BASE_FIELDS, schema: { type: "string", enum: ["vellum-video-sync-lobby-v1"], maxLength: 64 }, status: TEXT_64, title: TEXT_160, hasVideo: BOOLEAN, gmSessionId: TEXT_96 },
  }),
  ...VIDEO_SESSION_TYPES.map((type) => defineMessage(VIDEO_APP, VIDEO_MANIFEST, VIDEO_SESSION_CHANNEL, type, {
    transport: VIDEO_RELIABLE_TYPES.has(type) ? "either" : "transient",
    maxBytes: 32 * KB,
    required: ["schema", "sessionId", "sequence", "senderId", "senderRole"],
    properties: { ...VIDEO_BASE_FIELDS, pingId: TEXT_160, pingSentAt: NUMBER, pingSentMono: NUMBER, controllerNow: NUMBER, effectiveAtController: NUMBER, leadMs: NUMBER, status: TEXT_64, reason: TEXT_512 },
  })),
];

export const APP_MESSAGE_REGISTRY: readonly AppMessageRegistration[] = Object.freeze([
  ...MAP_MESSAGES,
  ...SKOKK_MESSAGES,
  ...M0_MESSAGES,
  ...D6_MESSAGES,
  ...HOUSE_RULES_MESSAGES,
  ...VIDEO_MESSAGES,
]);

function clean(value: unknown): string {
  return String(value == null ? "" : value).trim();
}

function normalizeManifestPath(value: unknown): string {
  const text = clean(value);
  if (!text) return "";
  try {
    return new URL(text, "http://localhost").pathname.replace(/\/+$/, "") || "/";
  } catch {
    return text.split(/[?#]/, 1)[0].replace(/\/+$/, "");
  }
}

function channelMatches(rule: AppMessageChannelRule, channel: string): boolean {
  if (rule.excluded && rule.excluded.includes(channel)) return false;
  if (rule.kind === "exact") return channel === rule.value;
  return channel.startsWith(rule.value) && channel.length > rule.value.length;
}

function routeMatches(registration: AppMessageRegistration, input: AppMessageEnvelopeInput): boolean {
  return registration.appId === clean(input.appId)
    && registration.manifestPath === normalizeManifestPath(input.manifestUrl)
    && channelMatches(registration.channel, clean(input.channel));
}

export function resolveAppMessageRegistration(input: AppMessageEnvelopeInput): ResolvedAppMessageRegistration | null {
  const payload = input.payload;
  if (!payload) return null;
  const explicitType = clean(input.payloadType);
  if (explicitType && explicitType !== "unknown") {
    const registration = APP_MESSAGE_REGISTRY.find((candidate) => candidate.type === explicitType && routeMatches(candidate, input));
    return registration ? { registration, resolvedType: explicitType, legacyTypeInferred: false } : null;
  }
  const registration = APP_MESSAGE_REGISTRY.find((candidate) => (
    !!candidate.legacyPayloadMatcher
    && routeMatches(candidate, input)
    && candidate.legacyPayloadMatcher(payload)
  ));
  return registration ? { registration, resolvedType: registration.type, legacyTypeInferred: true } : null;
}

function isBroadcastRecipient(value: unknown): boolean {
  const recipient = clean(value).toUpperCase();
  return recipient === "*" || recipient === "ALL" || recipient === "__ALL__";
}

function valueMatchesType(value: unknown, type: AppMessageValueType): boolean {
  if (type === "array") return Array.isArray(value);
  if (type === "object") return !!value && typeof value === "object" && !Array.isArray(value);
  if (type === "integer") return typeof value === "number" && Number.isSafeInteger(value);
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  return typeof value === type;
}

function validateField(value: unknown, schema: AppMessageFieldSchema, path: string): string {
  const expectedTypes = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (!expectedTypes.some((type) => valueMatchesType(value, type))) {
    return `${path}:expected-${expectedTypes.join("-or-")}`;
  }
  if (schema.enum && !schema.enum.some((candidate) => Object.is(candidate, value))) {
    return `${path}:enum`;
  }
  if (typeof value === "string") {
    if (schema.minLength != null && value.length < schema.minLength) return `${path}:min-length`;
    if (schema.maxLength != null && value.length > schema.maxLength) return `${path}:max-length`;
  }
  if (Array.isArray(value) && schema.maxItems != null && value.length > schema.maxItems) {
    return `${path}:max-items`;
  }
  if (value && typeof value === "object" && !Array.isArray(value) && schema.maxProperties != null) {
    if (Object.keys(value as Record<string, unknown>).length > schema.maxProperties) return `${path}:max-properties`;
  }
  return "";
}

function validatePayload(payload: Record<string, unknown>, schema: AppMessagePayloadSchema): string {
  if (Object.keys(payload).length > schema.maxProperties) return "payload:max-properties";
  for (const key of schema.required) {
    if (!Object.prototype.hasOwnProperty.call(payload, key) || payload[key] == null) return `payload.${key}:required`;
  }
  for (const [key, fieldSchema] of Object.entries(schema.properties)) {
    if (!Object.prototype.hasOwnProperty.call(payload, key) || payload[key] == null) continue;
    const error = validateField(payload[key], fieldSchema, `payload.${key}`);
    if (error) return error;
  }
  return "";
}

function routeFailureCode(input: AppMessageEnvelopeInput): AppMessageRegistryValidation {
  const payloadType = clean(input.payloadType) || "unknown";
  if (payloadType === "unknown") {
    return { allowed: false, code: "APP_MESSAGE_UNKNOWN", reason: "missing-or-unknown-message-type", resolvedType: payloadType };
  }
  const knownType = APP_MESSAGE_REGISTRY.some((candidate) => candidate.type === payloadType);
  return {
    allowed: false,
    code: knownType ? "APP_MESSAGE_ROUTE_INVALID" : "APP_MESSAGE_UNKNOWN",
    reason: knownType ? "message-app-manifest-or-channel-mismatch" : "unknown-message-type",
    resolvedType: payloadType,
  };
}

export function validateRegisteredAppMessage(
  input: AppMessageEnvelopeInput,
  context: AppMessageValidationContext,
): AppMessageRegistryValidation {
  const resolved = resolveAppMessageRegistration(input);
  if (!resolved) return routeFailureCode(input);

  const registration = resolved.registration;
  const version = input.messageVersionExplicit ? input.messageVersion : registration.schemaVersion;
  if (typeof version !== "number" || !Number.isSafeInteger(version)
    || version < registration.minimumVersion || version > registration.maximumVersion) {
    return {
      allowed: false,
      code: "APP_MESSAGE_VERSION_UNSUPPORTED",
      reason: typeof version === "number" && version < registration.minimumVersion
        ? "obsolete-message-version"
        : "unsupported-message-version",
      registration,
      resolvedType: resolved.resolvedType,
      legacyTypeInferred: resolved.legacyTypeInferred,
    };
  }

  if (!Number.isFinite(context.payloadBytes) || context.payloadBytes < 0 || context.payloadBytes > registration.maxBytes) {
    return {
      allowed: false,
      code: "APP_MESSAGE_TOO_LARGE",
      reason: "message-type-size-limit",
      registration,
      resolvedType: resolved.resolvedType,
      messageVersion: version,
      legacyVersionDefaulted: !input.messageVersionExplicit,
      legacyTypeInferred: resolved.legacyTypeInferred,
    };
  }

  if (registration.transport === "local-only") {
    return {
      allowed: false,
      code: "RELAY_LOCAL_ONLY",
      reason: "local-only-message",
      registration,
      resolvedType: resolved.resolvedType,
      messageVersion: version,
      legacyVersionDefaulted: !input.messageVersionExplicit,
      legacyTypeInferred: resolved.legacyTypeInferred,
    };
  }
  if ((context.reliable && registration.transport === "transient")
    || (!context.reliable && registration.transport === "reliable")) {
    return {
      allowed: false,
      code: "APP_MESSAGE_TRANSPORT_INVALID",
      reason: context.reliable ? "transient-message-on-reliable-relay" : "reliable-message-on-transient-relay",
      registration,
      resolvedType: resolved.resolvedType,
      messageVersion: version,
    };
  }

  if (registration.sender === "gm" && !context.isGM) {
    return {
      allowed: false,
      code: "RELAY_FORBIDDEN",
      reason: "gm-only-message",
      registration,
      resolvedType: resolved.resolvedType,
      messageVersion: version,
      legacyVersionDefaulted: !input.messageVersionExplicit,
      legacyTypeInferred: resolved.legacyTypeInferred,
    };
  }

  const broadcast = isBroadcastRecipient(context.recipient);
  if ((registration.recipient === "broadcast" && !broadcast)
    || ((registration.recipient === "direct" || registration.recipient === "gm") && broadcast)) {
    return {
      allowed: false,
      code: "APP_MESSAGE_RECIPIENT_INVALID",
      reason: registration.recipient === "broadcast" ? "message-requires-broadcast" : "message-requires-direct-recipient",
      registration,
      resolvedType: resolved.resolvedType,
      messageVersion: version,
      legacyVersionDefaulted: !input.messageVersionExplicit,
      legacyTypeInferred: resolved.legacyTypeInferred,
    };
  }

  const schemaError = validatePayload(input.payload!, registration.schema);
  if (schemaError) {
    return {
      allowed: false,
      code: "APP_MESSAGE_SCHEMA_INVALID",
      reason: "payload-schema-validation",
      registration,
      resolvedType: resolved.resolvedType,
      messageVersion: version,
      legacyVersionDefaulted: !input.messageVersionExplicit,
      legacyTypeInferred: resolved.legacyTypeInferred,
      schemaError,
    };
  }

  return {
    allowed: true,
    registration,
    resolvedType: resolved.resolvedType,
    messageVersion: version,
    legacyVersionDefaulted: !input.messageVersionExplicit,
    legacyTypeInferred: resolved.legacyTypeInferred,
  };
}

export function isReliableAppMessage(input: AppMessageEnvelopeInput): boolean {
  const resolved = resolveAppMessageRegistration(input);
  return !!resolved && (resolved.registration.transport === "reliable" || resolved.registration.transport === "either");
}

export function getAppMessageRegistrySnapshot() {
  return {
    registryVersion: APP_MESSAGE_REGISTRY_VERSION,
    messageCount: APP_MESSAGE_REGISTRY.length,
    definitions: APP_MESSAGE_REGISTRY.map((registration) => ({
      id: registration.id,
      appId: registration.appId,
      manifestPath: registration.manifestPath,
      channel: registration.channel,
      type: registration.type,
      schemaVersion: registration.schemaVersion,
      minimumVersion: registration.minimumVersion,
      maximumVersion: registration.maximumVersion,
      sender: registration.sender,
      recipient: registration.recipient,
      transport: registration.transport,
      maxBytes: registration.maxBytes,
      schema: registration.schema,
      legacyTypeInference: registration.legacyTypeInference || "",
    })),
  };
}
