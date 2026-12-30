import {
  AppMessageRegistryErrorCode,
  isReliableAppMessage,
  validateRegisteredAppMessage,
} from "./appMessageRegistry";

const COC_APP_RELAY_PREFIX = "COC_APP_RELAY:";

const PLAYER_IDENTITY_FIELDS: Record<string, string> = {
  "intent": "actorLogin",
  "laser-pointer": "actorLogin",
  "laser-pointer-clear": "actorLogin",
  "map-object-state-request": "actorLogin",
  "map-overlay-state-request": "actorLogin",
  "map-token-transfer-request": "actorLogin",
  "move-plan-clear": "actorLogin",
  "move-plan-preview": "actorLogin",
  "player-object-patch": "actorLogin",
  "hyborisk-t12-initiative-request": "fromLogin",
  "hyborisk-t12-initiative-roll": "ownerLogin",
  "m0-campaign-request": "fromLogin",
};

const PLAYER_INTENT_KINDS = new Set([
  "add-drawing",
  "create-player-token-direct",
  "create-token",
  "create-token-upload",
  "delete-object",
  "erase-drawings",
  "token-status-variants",
  "update-object",
]);

const DIRECT_TO_GM_TYPES = new Set([
  "intent",
  "map-object-state-request",
  "map-overlay-state-request",
  "map-token-transfer-request",
  "hyborisk-t12-initiative-request",
]);

export interface RealtimeRelayClientIdentity {
  username: string;
  userId?: string;
  isGM: boolean;
}

export interface ParsedCocAppRelay {
  appId: string;
  manifestUrl: string;
  channel: string;
  payloadType: string;
  payload: Record<string, unknown> | null;
  messageVersion: unknown;
  messageVersionExplicit: boolean;
}

export interface RealtimeRelayAuthorization {
  allowed: boolean;
  inspected: boolean;
  code?: AppMessageRegistryErrorCode | "RELAY_INVALID_ENVELOPE";
  reason?: string;
  appId?: string;
  channel?: string;
  payloadType?: string;
  registryStatus?: "accepted" | "rejected";
  registryId?: string;
  messageVersion?: number;
  legacyVersionDefaulted?: boolean;
  legacyTypeInferred?: boolean;
  schemaError?: string;
  maxBytes?: number;
}

export interface RealtimeRelayAuthorizationOptions {
  reliable?: boolean;
  payloadBytes?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function clean(value: unknown): string {
  return String(value == null ? "" : value).trim();
}

function sameIdentity(left: unknown, right: unknown): boolean {
  const a = clean(left).toLocaleLowerCase("en-US");
  const b = clean(right).toLocaleLowerCase("en-US");
  return !!(a && b && a === b);
}

function identitySlug(value: unknown): string {
  return clean(value)
    .toLocaleLowerCase("en-US")
    .replace(/\u00e5/g, "a")
    .replace(/\u00f8/g, "o")
    .replace(/\u00e6/g, "ae")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function isBroadcastRecipient(recipient: unknown): boolean {
  const value = clean(recipient).toUpperCase();
  return value === "*" || value === "ALL" || value === "__ALL__";
}

function denied(
  parsed: ParsedCocAppRelay,
  code: RealtimeRelayAuthorization["code"],
  reason: string,
  metadata?: Partial<RealtimeRelayAuthorization>,
): RealtimeRelayAuthorization {
  return {
    allowed: false,
    inspected: true,
    code,
    reason,
    appId: parsed.appId,
    channel: parsed.channel,
    payloadType: parsed.payloadType,
    ...metadata,
  };
}

export function parseCocAppRelay(rawPayload: unknown): ParsedCocAppRelay | null {
  if (typeof rawPayload !== "string" || !rawPayload.startsWith(COC_APP_RELAY_PREFIX)) return null;
  const envelope = JSON.parse(rawPayload.slice(COC_APP_RELAY_PREFIX.length));
  if (!isRecord(envelope)) throw new Error("Relay envelope must be an object");
  if (typeof envelope.appId !== "string" || !clean(envelope.appId)) throw new Error("Relay envelope appId is required");
  if (typeof envelope.channel !== "string" || !clean(envelope.channel)) throw new Error("Relay envelope channel is required");
  if (typeof envelope.manifestUrl !== "string" || !clean(envelope.manifestUrl)) throw new Error("Relay envelope manifestUrl is required");
  if (!isRecord(envelope.payload)) throw new Error("Relay envelope payload must be an object");
  const payload = envelope.payload;
  return {
    appId: clean(envelope.appId),
    manifestUrl: clean(envelope.manifestUrl),
    channel: clean(envelope.channel),
    payloadType: clean(payload && payload.type) || "unknown",
    payload,
    messageVersion: envelope.messageVersion,
    messageVersionExplicit: Object.prototype.hasOwnProperty.call(envelope, "messageVersion"),
  };
}

export function isReliableSharedStateRelay(rawPayload: unknown): boolean {
  try {
    const parsed = parseCocAppRelay(rawPayload);
    return !!(parsed && isReliableAppMessage(parsed));
  } catch {
    return false;
  }
}

export function authorizeRealtimeRelay(
  rawPayload: unknown,
  recipient: unknown,
  client: RealtimeRelayClientIdentity,
  options: RealtimeRelayAuthorizationOptions = {},
): RealtimeRelayAuthorization {
  if (typeof rawPayload !== "string" || !rawPayload.startsWith(COC_APP_RELAY_PREFIX)) {
    return { allowed: true, inspected: false };
  }

  let parsed: ParsedCocAppRelay;
  try {
    parsed = parseCocAppRelay(rawPayload)!;
  } catch {
    return {
      allowed: false,
      inspected: true,
      code: "RELAY_INVALID_ENVELOPE",
      reason: "invalid-coc-app-envelope",
      payloadType: "parse-error",
      registryStatus: "rejected",
    };
  }

  const payload = parsed.payload;
  const payloadBytes = Number.isFinite(options.payloadBytes)
    ? Math.max(0, Number(options.payloadBytes))
    : Buffer.byteLength(String(rawPayload || ""), "utf8");
  const registry = validateRegisteredAppMessage(parsed, {
    recipient,
    isGM: client.isGM,
    reliable: options.reliable === true,
    payloadBytes,
  });
  const registryMetadata: Partial<RealtimeRelayAuthorization> = {
    registryStatus: registry.allowed ? "accepted" : "rejected",
    registryId: registry.registration && registry.registration.id,
    messageVersion: registry.messageVersion,
    legacyVersionDefaulted: registry.legacyVersionDefaulted,
    legacyTypeInferred: registry.legacyTypeInferred,
    schemaError: registry.schemaError,
    maxBytes: registry.registration && registry.registration.maxBytes,
    payloadType: registry.resolvedType || parsed.payloadType,
  };
  parsed.payloadType = registry.resolvedType || parsed.payloadType;
  if (!registry.allowed) {
    return denied(
      parsed,
      registry.code || "APP_MESSAGE_UNKNOWN",
      registry.reason || "app-message-registry-rejected",
      registryMetadata,
    );
  }

  const payloadType = parsed.payloadType;
  const registeredPayload = payload!;
  const rejectAuthorizedMessage = (
    code: RealtimeRelayAuthorization["code"],
    reason: string,
  ) => denied(parsed, code, reason, registryMetadata);

  if (!client.isGM) {
    const claimedRole = clean(registeredPayload.actorRole || registeredPayload.senderRole).toLowerCase();
    if (claimedRole === "gm" || claimedRole === "sl" || claimedRole === "keeper") {
      return rejectAuthorizedMessage("RELAY_FORBIDDEN", "forged-gm-role");
    }

    const identityField = PLAYER_IDENTITY_FIELDS[payloadType];
    if (identityField && !sameIdentity(registeredPayload[identityField], client.username)) {
      return rejectAuthorizedMessage("RELAY_FORBIDDEN", `sender-mismatch:${identityField}`);
    }

    if (DIRECT_TO_GM_TYPES.has(payloadType) && isBroadcastRecipient(recipient)) {
      return rejectAuthorizedMessage("RELAY_FORBIDDEN", "direct-message-broadcast");
    }

    if (payloadType === "intent") {
      const kind = clean(registeredPayload.kind);
      if (!PLAYER_INTENT_KINDS.has(kind)) {
        return rejectAuthorizedMessage("RELAY_FORBIDDEN", "player-intent-kind");
      }
    }

    if (payloadType === "player-object-patch" && clean(registeredPayload.objectType) !== "token") {
      return rejectAuthorizedMessage("RELAY_FORBIDDEN", "player-object-type");
    }

    if (payloadType === "hyborisk-t12-initiative-roll") {
      const sourceId = clean(registeredPayload.sourceId);
      const expectedPrefix = `formular:${identitySlug(client.username)}:`;
      if (sourceId && !sourceId.toLowerCase().startsWith(expectedPrefix)) {
        return rejectAuthorizedMessage("RELAY_FORBIDDEN", "initiative-source-owner");
      }
      const kind = clean(registeredPayload.kind).toLowerCase();
      if (kind && kind !== "pc") {
        return rejectAuthorizedMessage("RELAY_FORBIDDEN", "player-initiative-kind");
      }
    }
  }

  return {
    allowed: true,
    inspected: true,
    appId: parsed.appId,
    channel: parsed.channel,
    payloadType,
    ...registryMetadata,
  };
}
