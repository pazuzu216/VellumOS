import dns from "dns";
import http from "http";
import https from "https";
import net from "net";

const XC_API_ACTIONS = new Set([
  "",
  "get_live_categories",
  "get_live_streams",
  "get_short_epg",
]);
const XC_JSON_MAX_BYTES = 32 * 1024 * 1024;
const XC_XMLTV_MAX_BYTES = 64 * 1024 * 1024;
const XC_TIMEOUT_MS = 45_000;
const XC_MAX_REDIRECTS = 3;
const XC_MAX_ADDRESSES = 4;

export type XcResource = "api" | "xmltv";

export interface XcApiRequest {
  serverUrl: string;
  username: string;
  password: string;
  resource?: XcResource;
  action?: string;
  categoryId?: string;
  streamId?: string;
  limit?: number;
}

export class XcApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status = 502, code = "XC_UPSTREAM_FAILED") {
    super(message);
    this.name = "XcApiError";
    this.status = status;
    this.code = code;
  }
}

function normalizedCredential(value: unknown, label: string): string {
  const credential = String(value ?? "").trim();
  if (!credential || credential.length > 256 || /[\u0000-\u001f\u007f]/.test(credential)) {
    throw new XcApiError(`Invalid ${label}`, 400, "XC_INVALID_INPUT");
  }
  return credential;
}

export function normalizeXcServerUrl(value: unknown): string {
  let raw = String(value ?? "").trim();
  if (!raw) throw new XcApiError("Missing XC server URL", 400, "XC_INVALID_INPUT");
  if (raw.length > 2048) throw new XcApiError("XC server URL is too long", 400, "XC_INVALID_INPUT");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `http://${raw}`;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new XcApiError("Invalid XC server URL", 400, "XC_INVALID_INPUT");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new XcApiError("XC server must use HTTP or HTTPS", 400, "XC_INVALID_INPUT");
  }
  if (!parsed.hostname || parsed.username || parsed.password) {
    throw new XcApiError("Invalid XC server URL", 400, "XC_INVALID_INPUT");
  }
  parsed.search = "";
  parsed.hash = "";
  parsed.pathname = parsed.pathname
    .replace(/\/(?:player_api|get|xmltv)\.php\/?$/i, "")
    .replace(/\/+$/, "");
  return parsed.origin + (parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "");
}

function normalizeOptionalId(value: unknown): string {
  const id = String(value ?? "").trim();
  if (!id) return "";
  if (id.length > 80 || !/^[a-z0-9_.:-]+$/i.test(id)) {
    throw new XcApiError("Invalid XC identifier", 400, "XC_INVALID_INPUT");
  }
  return id;
}

export function normalizeXcApiRequest(input: XcApiRequest): Required<XcApiRequest> {
  const raw = input && typeof input === "object" ? input : ({} as XcApiRequest);
  const resource: XcResource = raw.resource === "xmltv" ? "xmltv" : "api";
  const action = String(raw.action ?? "").trim().toLowerCase();
  if (resource === "api" && !XC_API_ACTIONS.has(action)) {
    throw new XcApiError("Unsupported XC API action", 400, "XC_INVALID_ACTION");
  }
  const limit = Math.max(1, Math.min(50, Math.round(Number(raw.limit) || 4)));
  return {
    serverUrl: normalizeXcServerUrl(raw.serverUrl),
    username: normalizedCredential(raw.username, "XC username"),
    password: normalizedCredential(raw.password, "XC password"),
    resource,
    action,
    categoryId: normalizeOptionalId(raw.categoryId),
    streamId: normalizeOptionalId(raw.streamId),
    limit,
  };
}

export function buildXcUpstreamUrl(input: XcApiRequest): URL {
  const request = normalizeXcApiRequest(input);
  const endpoint = request.resource === "xmltv" ? "xmltv.php" : "player_api.php";
  const url = new URL(`${request.serverUrl}/${endpoint}`);
  url.searchParams.set("username", request.username);
  url.searchParams.set("password", request.password);
  if (request.resource === "api" && request.action) {
    url.searchParams.set("action", request.action);
  }
  if (request.action === "get_live_streams" && request.categoryId) {
    url.searchParams.set("category_id", request.categoryId);
  }
  if (request.action === "get_short_epg" && request.streamId) {
    url.searchParams.set("stream_id", request.streamId);
    url.searchParams.set("limit", String(request.limit));
  }
  return url;
}

function isBlockedIpv4(address: string): boolean {
  const parts = address.split(".").map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part) || part < 0 || part > 255)) return true;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && (b === 0 || b === 168)) return true;
  if (a === 192 && b === 0 && c === 2) return true;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return false;
}

export function isBlockedXcAddress(address: string): boolean {
  const normalized = String(address || "").trim().toLowerCase();
  const family = net.isIP(normalized);
  if (family === 4) return isBlockedIpv4(normalized);
  if (family !== 6) return true;
  if (normalized === "::" || normalized === "::1") return true;
  if (normalized.startsWith("::ffff:")) return true;
  const firstGroup = Number.parseInt(normalized.split(":")[0], 16);
  if (!Number.isFinite(firstGroup) || firstGroup < 0x2000 || firstGroup > 0x3fff) return true;
  return normalized.startsWith("2001:db8:")
    || normalized.startsWith("2001:0:")
    || normalized.startsWith("2001:2:")
    || normalized.startsWith("2001:10:")
    || normalized.startsWith("2001:20:")
    || normalized.startsWith("2002:")
    || normalized.startsWith("64:ff9b:");
}

async function resolvePublicAddresses(hostname: string): Promise<dns.LookupAddress[]> {
  const normalizedHostname = hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(normalizedHostname)) {
    if (isBlockedXcAddress(normalizedHostname)) {
      throw new XcApiError("XC server address is not allowed", 400, "XC_BLOCKED_TARGET");
    }
    return [{ address: normalizedHostname, family: net.isIP(normalizedHostname) as 4 | 6 }];
  }
  const host = normalizedHostname.trim().toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".local")) {
    throw new XcApiError("XC server address is not allowed", 400, "XC_BLOCKED_TARGET");
  }
  let addresses: dns.LookupAddress[];
  try {
    addresses = await dns.promises.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new XcApiError("XC server could not be resolved", 502, "XC_DNS_FAILED");
  }
  if (!addresses.length || addresses.some((entry) => isBlockedXcAddress(entry.address))) {
    throw new XcApiError("XC server address is not allowed", 400, "XC_BLOCKED_TARGET");
  }
  return orderXcAddresses(addresses).slice(0, XC_MAX_ADDRESSES);
}

export function orderXcAddresses(addresses: dns.LookupAddress[]): dns.LookupAddress[] {
  const seen = new Set<string>();
  return (Array.isArray(addresses) ? addresses : [])
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => {
      const family = Number(entry?.family);
      const address = String(entry?.address || "").trim().toLowerCase();
      const key = `${family}:${address}`;
      if ((family !== 4 && family !== 6) || !address || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((left, right) => {
      const familyOrder = Number(left.entry.family === 4 ? 0 : 1)
        - Number(right.entry.family === 4 ? 0 : 1);
      return familyOrder || left.index - right.index;
    })
    .map(({ entry }) => entry);
}

export function mapXcTransportError(error: unknown): XcApiError {
  if (error instanceof XcApiError) return error;
  const code = String((error as NodeJS.ErrnoException | undefined)?.code || "")
    .trim()
    .toUpperCase();
  if (code === "ECONNREFUSED") {
    return new XcApiError("XC provider refused the connection", 502, "XC_CONNECTION_REFUSED");
  }
  if (code === "ENETUNREACH" || code === "EHOSTUNREACH" || code === "ENETDOWN") {
    return new XcApiError("XC provider network is unreachable", 502, "XC_NETWORK_UNREACHABLE");
  }
  if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT" || code === "ABORT_ERR") {
    return new XcApiError("XC provider timed out", 504, "XC_TIMEOUT");
  }
  if (code === "ECONNRESET" || code === "EPIPE" || code === "ECONNABORTED") {
    return new XcApiError("XC provider reset the connection", 502, "XC_CONNECTION_RESET");
  }
  if (
    code.startsWith("ERR_TLS_")
    || code.startsWith("CERT_")
    || code === "DEPTH_ZERO_SELF_SIGNED_CERT"
    || code === "SELF_SIGNED_CERT_IN_CHAIN"
    || code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE"
    || code === "UNABLE_TO_GET_ISSUER_CERT"
    || code === "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"
    || code === "HOSTNAME_MISMATCH"
  ) {
    return new XcApiError("XC provider TLS validation failed", 502, "XC_TLS_FAILED");
  }
  return new XcApiError("XC provider request failed", 502, "XC_UPSTREAM_FAILED");
}

export function createPinnedXcLookup(selected: dns.LookupAddress): any {
  return (_hostname: string, options: unknown, callback: Function) => {
    if (options && typeof options === "object" && (options as { all?: boolean }).all === true) {
      callback(null, [{ address: selected.address, family: selected.family }]);
      return;
    }
    callback(null, selected.address, selected.family);
  };
}

function isRetryableXcAddressError(error: XcApiError): boolean {
  return error.code === "XC_CONNECTION_REFUSED"
    || error.code === "XC_NETWORK_UNREACHABLE"
    || error.code === "XC_TIMEOUT"
    || error.code === "XC_CONNECTION_RESET"
    || error.code === "XC_TLS_FAILED"
    || error.code === "XC_UPSTREAM_FAILED";
}

async function requestBufferAtAddress(
  url: URL,
  maxBytes: number,
  redirectsLeft: number,
  selected: dns.LookupAddress,
  timeoutMs: number,
): Promise<Buffer> {
  const transport = url.protocol === "https:" ? https : http;
  return new Promise<Buffer>((resolve, reject) => {
    let settled = false;
    let deadline: ReturnType<typeof setTimeout> | null = null;
    const clearDeadline = () => {
      if (deadline) clearTimeout(deadline);
      deadline = null;
    };
    const finishReject = (error: unknown) => {
      if (settled) return;
      settled = true;
      clearDeadline();
      reject(mapXcTransportError(error));
    };
    const request = transport.request(url, {
      method: "GET",
      headers: {
        accept: "application/json, application/xml, text/xml, */*",
        "accept-encoding": "identity",
        "user-agent": "VellumOS-IPTV/0.1",
      },
      lookup: createPinnedXcLookup(selected),
    }, (response) => {
      const status = Number(response.statusCode) || 0;
      const location = String(response.headers.location || "").trim();
      if (status >= 300 && status < 400 && location) {
        response.resume();
        if (redirectsLeft <= 0) {
          finishReject(new XcApiError("XC provider redirected too many times", 502, "XC_REDIRECT_LIMIT"));
          return;
        }
        let redirect: URL;
        try {
          redirect = new URL(location, url);
        } catch {
          finishReject(new XcApiError("XC provider returned an invalid redirect", 502, "XC_BAD_REDIRECT"));
          return;
        }
        if (redirect.protocol !== "http:" && redirect.protocol !== "https:") {
          finishReject(new XcApiError("XC provider redirected to an unsupported protocol", 502, "XC_BAD_REDIRECT"));
          return;
        }
        settled = true;
        clearDeadline();
        requestBuffer(redirect, maxBytes, redirectsLeft - 1).then(resolve, reject);
        return;
      }
      if (status < 200 || status >= 300) {
        response.resume();
        finishReject(new XcApiError(`XC provider returned HTTP ${status || 502}`, 502, "XC_UPSTREAM_STATUS"));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      let responseEnded = false;
      const contentLength = Number.parseInt(String(response.headers["content-length"] || ""), 10);
      response.on("data", (chunk: Buffer | string) => {
        if (settled) return;
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;
        if (size > maxBytes) {
          request.destroy();
          finishReject(new XcApiError("XC provider response was too large", 502, "XC_RESPONSE_TOO_LARGE"));
          return;
        }
        chunks.push(buffer);
      });
      response.on("end", () => {
        if (settled) return;
        responseEnded = true;
        if (Number.isFinite(contentLength) && contentLength >= 0 && size !== contentLength) {
          finishReject(new XcApiError(
            "XC provider closed the response before it was complete",
            502,
            "XC_TRUNCATED_RESPONSE",
          ));
          return;
        }
        settled = true;
        clearDeadline();
        resolve(Buffer.concat(chunks));
      });
      response.on("aborted", () => {
        finishReject(new XcApiError(
          "XC provider closed the response before it was complete",
          502,
          "XC_TRUNCATED_RESPONSE",
        ));
      });
      response.on("close", () => {
        if (!responseEnded && !settled) {
          finishReject(new XcApiError(
            "XC provider closed the response before it was complete",
            502,
            "XC_TRUNCATED_RESPONSE",
          ));
        }
      });
      response.on("error", finishReject);
    });
    deadline = setTimeout(() => {
      const timeoutError = new XcApiError("XC provider timed out", 504, "XC_TIMEOUT");
      finishReject(timeoutError);
      request.destroy(timeoutError);
    }, timeoutMs);
    request.on("error", finishReject);
    request.end();
  });
}

async function requestBuffer(url: URL, maxBytes: number, redirectsLeft = XC_MAX_REDIRECTS): Promise<Buffer> {
  const addresses = await resolvePublicAddresses(url.hostname);
  const timeoutMs = Math.max(5_000, Math.floor(XC_TIMEOUT_MS / Math.max(1, addresses.length)));
  let lastError: XcApiError | null = null;
  for (const address of addresses) {
    try {
      return await requestBufferAtAddress(url, maxBytes, redirectsLeft, address, timeoutMs);
    } catch (error) {
      const failure = mapXcTransportError(error);
      lastError = failure;
      if (!isRetryableXcAddressError(failure)) throw failure;
    }
  }
  throw lastError || new XcApiError("XC provider request failed");
}

export function parseXcJsonPayload(value: Buffer | string): unknown {
  const text = (Buffer.isBuffer(value) ? value.toString("utf8") : String(value ?? ""))
    .replace(/^\uFEFF/, "")
    .trim();
  if (!text) {
    throw new XcApiError("XC provider returned an empty response", 502, "XC_EMPTY_RESPONSE");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new XcApiError(
      "XC provider returned invalid or incomplete JSON",
      502,
      "XC_INVALID_RESPONSE",
    );
  }
}

export async function fetchXcResource(input: XcApiRequest): Promise<unknown | string> {
  const request = normalizeXcApiRequest(input);
  const url = buildXcUpstreamUrl(request);
  const maxBytes = request.resource === "xmltv" ? XC_XMLTV_MAX_BYTES : XC_JSON_MAX_BYTES;
  let lastError: unknown = null;
  const attempts = request.resource === "api" ? 2 : 1;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const body = await requestBuffer(url, maxBytes);
      if (request.resource === "xmltv") return body.toString("utf8").replace(/^\uFEFF/, "");
      return parseXcJsonPayload(body);
    } catch (error) {
      lastError = error;
      const code = error instanceof XcApiError ? error.code : "";
      const retryable = code === "XC_EMPTY_RESPONSE"
        || code === "XC_INVALID_RESPONSE"
        || code === "XC_TRUNCATED_RESPONSE";
      if (!retryable || attempt + 1 >= attempts) throw error;
    }
  }
  throw lastError;
}
