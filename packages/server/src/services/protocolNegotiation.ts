export const WS_PROTOCOL_MINIMUM_VERSION = 1;
export const WS_PROTOCOL_MAXIMUM_VERSION = 2;
export const WS_PROTOCOL_CURRENT_VERSION = 2;

const MAX_CAPABILITIES = 128;
const MAX_APP_PROTOCOLS = 96;
const MAX_TEXT_LENGTH = 120;

export interface AppProtocolRange {
  appId: string;
  minimumMessageVersion: number;
  maximumMessageVersion: number;
}

export interface ClientAppProtocolRange extends AppProtocolRange {
  appVersion: string;
}

export interface NegotiatedAppProtocol extends ClientAppProtocolRange {
  serverMinimumMessageVersion: number | null;
  serverMaximumMessageVersion: number | null;
  selectedMessageVersion: number | null;
  compatible: boolean;
  reason: "compatible" | "server-unsupported" | "version-mismatch";
}

export interface ClientProtocolHello {
  protocol?: unknown;
  capabilities?: unknown;
  vellumVersion?: unknown;
  buildId?: unknown;
  appProtocols?: unknown;
}

export interface ClientProtocolCompatibility {
  declared: boolean;
  mode: "current" | "compatible" | "legacy" | "degraded";
  compatible: boolean;
  reason: "current" | "older-compatible" | "legacy-client" | "protocol-version-mismatch";
  reloadRequired: false;
  protocol: {
    serverMinimumVersion: number;
    serverMaximumVersion: number;
    clientMinimumVersion: number;
    clientMaximumVersion: number;
    selectedVersion: number | null;
  };
  capabilities: string[];
  disabledCapabilities: string[];
  vellumVersion: string;
  buildId: string;
  appProtocolsDeclared: boolean;
  appProtocols: Record<string, NegotiatedAppProtocol>;
}

function cleanText(value: unknown, maximumLength = MAX_TEXT_LENGTH): string {
  return String(value == null ? "" : value).trim().slice(0, maximumLength);
}

function cleanVersion(value: unknown, fallback: number): number {
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number) || number < 1 || number > 1000) return fallback;
  return number;
}

function readProtocolRange(value: unknown): { minimumVersion: number; maximumVersion: number } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { minimumVersion: 1, maximumVersion: 1 };
  }
  const source = value as Record<string, unknown>;
  const minimumVersion = cleanVersion(
    source.minimumVersion ?? source.minVersion ?? source.min,
    1,
  );
  const maximumVersion = cleanVersion(
    source.maximumVersion ?? source.maxVersion ?? source.max,
    minimumVersion,
  );
  return maximumVersion >= minimumVersion
    ? { minimumVersion, maximumVersion }
    : { minimumVersion: maximumVersion, maximumVersion: minimumVersion };
}

export function sanitizeCapabilities(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const candidate of value.slice(0, MAX_CAPABILITIES)) {
    const capability = cleanText(candidate).toLowerCase();
    if (!/^[a-z0-9][a-z0-9._:-]*$/.test(capability) || seen.has(capability)) continue;
    seen.add(capability);
    result.push(capability);
  }
  return result;
}

export function sanitizeClientAppProtocols(value: unknown): ClientAppProtocolRange[] {
  if (!Array.isArray(value)) return [];
  const result = new Map<string, ClientAppProtocolRange>();
  for (const candidate of value.slice(0, MAX_APP_PROTOCOLS)) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    const source = candidate as Record<string, unknown>;
    const appId = cleanText(source.appId).toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(appId)) continue;
    const minimumMessageVersion = cleanVersion(
      source.minimumMessageVersion ?? source.minMessageVersion ?? source.min,
      1,
    );
    const maximumCandidate = cleanVersion(
      source.maximumMessageVersion ?? source.maxMessageVersion ?? source.max,
      minimumMessageVersion,
    );
    const minimum = Math.min(minimumMessageVersion, maximumCandidate);
    const maximum = Math.max(minimumMessageVersion, maximumCandidate);
    result.set(appId, {
      appId,
      appVersion: cleanText(source.appVersion ?? source.version, 64),
      minimumMessageVersion: minimum,
      maximumMessageVersion: maximum,
    });
  }
  return Array.from(result.values());
}

export function aggregateServerAppProtocolRanges(
  definitions: Array<{
    appId?: unknown;
    minimumVersion?: unknown;
    maximumVersion?: unknown;
  }>,
): AppProtocolRange[] {
  const result = new Map<string, AppProtocolRange>();
  for (const definition of Array.isArray(definitions) ? definitions : []) {
    const appId = cleanText(definition && definition.appId).toLowerCase();
    if (!appId) continue;
    const minimumMessageVersion = cleanVersion(definition.minimumVersion, 1);
    const maximumMessageVersion = cleanVersion(definition.maximumVersion, minimumMessageVersion);
    const existing = result.get(appId);
    result.set(appId, {
      appId,
      minimumMessageVersion: existing
        ? Math.min(existing.minimumMessageVersion, minimumMessageVersion)
        : minimumMessageVersion,
      maximumMessageVersion: existing
        ? Math.max(existing.maximumMessageVersion, maximumMessageVersion)
        : maximumMessageVersion,
    });
  }
  return Array.from(result.values()).sort((left, right) => left.appId.localeCompare(right.appId));
}

export function negotiateClientCompatibility(
  hello: ClientProtocolHello | null | undefined,
  serverCapabilities: readonly string[],
  serverAppProtocols: readonly AppProtocolRange[] = [],
): ClientProtocolCompatibility {
  const source = hello && typeof hello === "object" ? hello : {};
  const declared = !!(
    source.protocol
    || Array.isArray(source.capabilities)
    || Array.isArray(source.appProtocols)
    || cleanText(source.vellumVersion)
    || cleanText(source.buildId)
  );
  const clientProtocol = readProtocolRange(source.protocol);
  const overlapMinimum = Math.max(WS_PROTOCOL_MINIMUM_VERSION, clientProtocol.minimumVersion);
  const overlapMaximum = Math.min(WS_PROTOCOL_MAXIMUM_VERSION, clientProtocol.maximumVersion);
  const compatible = overlapMaximum >= overlapMinimum;
  const selectedVersion = compatible ? overlapMaximum : null;
  const requestedCapabilities = sanitizeCapabilities(source.capabilities);
  const requestedSet = new Set(requestedCapabilities);
  const normalizedServerCapabilities = sanitizeCapabilities(Array.from(serverCapabilities));
  const capabilities = declared && compatible
    ? normalizedServerCapabilities.filter((capability) => requestedSet.has(capability))
    : [];
  const negotiatedSet = new Set(capabilities);
  const disabledCapabilities = normalizedServerCapabilities.filter(
    (capability) => !negotiatedSet.has(capability),
  );

  let mode: ClientProtocolCompatibility["mode"];
  let reason: ClientProtocolCompatibility["reason"];
  if (!declared) {
    mode = "legacy";
    reason = "legacy-client";
  } else if (!compatible) {
    mode = "degraded";
    reason = "protocol-version-mismatch";
  } else if (selectedVersion === WS_PROTOCOL_CURRENT_VERSION) {
    mode = "current";
    reason = "current";
  } else {
    mode = "compatible";
    reason = "older-compatible";
  }

  const serverApps = new Map(serverAppProtocols.map((app) => [app.appId.toLowerCase(), app]));
  const appProtocols: Record<string, NegotiatedAppProtocol> = {};
  for (const app of sanitizeClientAppProtocols(source.appProtocols)) {
    const serverApp = serverApps.get(app.appId);
    const appOverlapMinimum = serverApp
      ? Math.max(app.minimumMessageVersion, serverApp.minimumMessageVersion)
      : 0;
    const appOverlapMaximum = serverApp
      ? Math.min(app.maximumMessageVersion, serverApp.maximumMessageVersion)
      : -1;
    const appCompatible = !!serverApp && appOverlapMaximum >= appOverlapMinimum;
    appProtocols[app.appId] = {
      ...app,
      serverMinimumMessageVersion: serverApp ? serverApp.minimumMessageVersion : null,
      serverMaximumMessageVersion: serverApp ? serverApp.maximumMessageVersion : null,
      selectedMessageVersion: appCompatible ? appOverlapMaximum : null,
      compatible: appCompatible,
      reason: !serverApp
        ? "server-unsupported"
        : (appCompatible ? "compatible" : "version-mismatch"),
    };
  }

  return {
    declared,
    mode,
    compatible,
    reason,
    reloadRequired: false,
    protocol: {
      serverMinimumVersion: WS_PROTOCOL_MINIMUM_VERSION,
      serverMaximumVersion: WS_PROTOCOL_MAXIMUM_VERSION,
      clientMinimumVersion: clientProtocol.minimumVersion,
      clientMaximumVersion: clientProtocol.maximumVersion,
      selectedVersion,
    },
    capabilities,
    disabledCapabilities,
    vellumVersion: cleanText(source.vellumVersion, 64),
    buildId: cleanText(source.buildId, 96),
    appProtocolsDeclared: Array.isArray(source.appProtocols),
    appProtocols,
  };
}

export function clientSupportsCapability(
  compatibility: ClientProtocolCompatibility | undefined,
  capability: string,
): boolean {
  if (!compatibility) return true;
  return compatibility.capabilities.includes(cleanText(capability).toLowerCase());
}

export function clientSupportsAppMessage(
  compatibility: ClientProtocolCompatibility | undefined,
  appIdValue: unknown,
  messageVersionValue: unknown,
): boolean {
  if (!compatibility) return true;
  const appId = cleanText(appIdValue).toLowerCase();
  const messageVersion = cleanVersion(messageVersionValue, 1);
  if (!appId) return true;
  if (!compatibility.compatible) return false;
  if (!compatibility.appProtocolsDeclared) {
    return messageVersion === 1;
  }
  const app = compatibility.appProtocols[appId];
  return !!(
    app
    && app.compatible
    && messageVersion >= app.minimumMessageVersion
    && messageVersion <= app.maximumMessageVersion
    && messageVersion >= Number(app.serverMinimumMessageVersion)
    && messageVersion <= Number(app.serverMaximumMessageVersion)
  );
}
