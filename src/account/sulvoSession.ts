import { fetchJsonWithLimits, firstNonEmpty, isLoopbackHttp, isRecord, validateTimeoutMs } from "../client/httpShared.js";
import { PACKAGE_VERSION } from "../version.js";

const DEFAULT_SULVO_API_URL = "https://surge.sulvo.com/api";
const DEFAULT_SULVO_TIMEOUT_MS = 30_000;
const DEFAULT_SULVO_MAX_RESPONSE_BYTES = 2_000_000;

export interface SulvoClientOptions {
  apiUrl?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
  fetchImpl?: typeof fetch;
}

export class SulvoApiError extends Error {
  readonly status?: number;
  readonly code?: string;

  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = "SulvoApiError";
    this.status = status;
    this.code = code;
  }
}

/** True when the error is the server-side "account not approved" gate. */
export function isAccountNotApprovedError(error: unknown): boolean {
  return error instanceof SulvoApiError && /upgrade|approv/i.test(error.message);
}

export function resolveSulvoApiBaseUrl(value?: string): URL {
  const configured = firstNonEmpty(value, process.env.SULVO_API_URL, DEFAULT_SULVO_API_URL);
  let parsed: URL;
  try {
    parsed = new URL(configured);
  } catch {
    throw new SulvoApiError(`Invalid Sulvo API URL: ${configured}`);
  }
  if (parsed.protocol !== "https:" && !isLoopbackHttp(parsed)) {
    throw new SulvoApiError("SULVO_API_URL must use https:// outside localhost development.");
  }
  parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  return parsed;
}

/**
 * Resolve the programmatic API key (Authorization: Bearer). One self-service key
 * (Sulvo dashboard -> Account Settings -> API key) now authorizes both report reads
 * (/api/v1/* and /api/v2/*) and, when minted with write scopes by an account owner,
 * publisher writes on /api/v2/* — so no password session is needed.
 */
export function resolveSulvoApiKey(value?: string): string {
  return firstNonEmpty(value, process.env.SULVO_API_KEY);
}

export function resolveSulvoApiKeyFromEnv(): string {
  const key = resolveSulvoApiKey();
  if (!key) {
    // Scope-neutral: this resolver backs both read tools and the write/inventory
    // tools, so the message must not imply only a read key is needed.
    throw new SulvoApiError(
      "Sulvo access requires SULVO_API_KEY (generate one in the Sulvo dashboard: Account Settings -> API key). " +
        "Write/inventory tools additionally need an owner-minted key with the inventory:write / reports:write scope.",
    );
  }
  return key;
}

export async function sulvoRequest(
  url: URL,
  config: {
    method: "GET" | "POST" | "PUT" | "DELETE";
    body?: Record<string, unknown>;
    apiKey?: string;
    options: SulvoClientOptions;
  },
): Promise<{ response: Response; body: unknown }> {
  const headers: Record<string, string> = {
    "accept": "application/json",
    "user-agent": `publisher-revenue-audit-mcp/${PACKAGE_VERSION}`,
    "x-sulvo-client": "publisher-revenue-audit-mcp",
    "x-sulvo-client-version": PACKAGE_VERSION,
  };
  if (config.body !== undefined) headers["content-type"] = "application/json";
  if (config.apiKey) headers["authorization"] = `Bearer ${config.apiKey}`;

  return fetchJsonWithLimits({
    url,
    method: config.method,
    headers,
    body: config.body === undefined ? undefined : JSON.stringify(config.body),
    timeoutMs: resolveTimeoutMs(config.options.timeoutMs),
    maxResponseBytes: config.options.maxResponseBytes ?? DEFAULT_SULVO_MAX_RESPONSE_BYTES,
    fetchImpl: config.options.fetchImpl ?? fetch,
    emptyValue: {},
    label: "Sulvo API response",
    onTimeout: (ms) => new SulvoApiError(`Sulvo API request timed out after ${ms}ms.`),
    onBodyLimit: (message) => new SulvoApiError(message),
    onRequestFailed: (message) => new SulvoApiError(`Sulvo API request failed: ${message}`),
  });
}

/** Map a non-2xx response to a SulvoApiError with a friendly message for auth/approval failures. */
export function sulvoResponseError(body: unknown, status: number): SulvoApiError {
  if (status === 401) return new SulvoApiError("Sulvo request is unauthenticated or the session/API key is invalid or expired.", status);
  if (status === 403) {
    // Mirror the write path's actionable 403 (see adUnitError): a 403 here means the
    // key authenticated but lacks the needed scope, or the resource isn't owned by
    // this account — not a generic failure.
    return new SulvoApiError(
      "Sulvo request was forbidden (HTTP 403): the API key authenticated but lacks the required scope " +
        "(e.g. reports:read / reports:write), or the targeted resource doesn't belong to this account. " +
        "Mint a key with the needed scope in the Sulvo dashboard (Account Settings -> API key).",
      status,
    );
  }
  return new SulvoApiError(formatApiError(body, status), status);
}

export function buildEndpoint(baseUrl: URL, path: string): URL {
  const url = new URL(baseUrl.href);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
  url.search = "";
  return url;
}

function resolveTimeoutMs(value?: number): number {
  if (value === undefined) return DEFAULT_SULVO_TIMEOUT_MS;
  return validateTimeoutMs(value, {
    min: 1_000,
    max: 120_000,
    label: "Sulvo API timeout",
    makeError: (message) => new SulvoApiError(message),
  });
}

export function normalizeDomain(value: string): string {
  const raw = value.trim();
  if (!raw) throw new SulvoApiError("A publisher domain is required.");
  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let host: string;
  try {
    host = new URL(withProtocol).hostname;
  } catch {
    throw new SulvoApiError("Publisher domain is invalid.");
  }
  host = host.replace(/\.$/, "").toLowerCase();
  if (host.startsWith("www.")) host = host.slice(4);
  if (!host.includes(".")) throw new SulvoApiError("Publisher domain must include a public domain name.");
  return host;
}

export function extractData(body: unknown): Record<string, unknown> {
  if (isRecord(body) && isRecord(body.data)) return body.data;
  if (isRecord(body)) return body;
  return {};
}

export function extractDataArray(body: unknown): unknown[] {
  if (isRecord(body) && Array.isArray(body.data)) return body.data;
  if (Array.isArray(body)) return body;
  if (isRecord(body) && Array.isArray((body as { units?: unknown }).units)) return (body as { units: unknown[] }).units;
  return [];
}

export function formatApiError(body: unknown, status: number): string {
  if (isRecord(body) && isRecord(body.error)) {
    if (typeof body.error.message === "string") return body.error.message;
  }
  if (isRecord(body) && typeof body.message === "string") return body.message;
  if (typeof body === "string" && body.trim()) return body;
  return `Sulvo API returned HTTP ${status}.`;
}

export function removeUndefined(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}
