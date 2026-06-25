import { fetchJsonWithLimits, firstNonEmpty, isLoopbackHttp, isRecord, validateTimeoutMs } from "../client/httpShared.js";
import { PACKAGE_VERSION } from "../version.js";

const DEFAULT_SULVO_API_URL = "https://surge.sulvo.com/api";
const DEFAULT_SULVO_TIMEOUT_MS = 30_000;
const DEFAULT_SULVO_MAX_RESPONSE_BYTES = 2_000_000;

// Authenticated session cookies set by POST /api/sessions (the password-login path,
// used for write operations the read-only API key cannot perform).
const SESSION_COOKIE_NAMES = new Set(["ac_tk", "rf_tk"]);

export interface SulvoCredentials {
  email: string;
  password: string;
}

export interface SulvoSession {
  cookies: string;
  user: Record<string, unknown>;
}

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

/** Read password-login credentials from the environment (used by MCP tools, which never take a password argument). */
export function resolveSulvoCredentialsFromEnv(): SulvoCredentials {
  const email = (process.env.SULVO_EMAIL ?? "").trim();
  const password = process.env.SULVO_PASSWORD ?? "";
  if (!email || !password) {
    throw new SulvoApiError(
      "This action requires SULVO_EMAIL and SULVO_PASSWORD to be set in the server environment.",
    );
  }
  return { email, password };
}

/**
 * Resolve the read-only programmatic API key (Authorization: Bearer) for the /api/v1/* report reads.
 * Self-service: publishers generate it in the Sulvo dashboard (Account Settings -> API key).
 */
export function resolveSulvoApiKey(value?: string): string {
  return firstNonEmpty(value, process.env.SULVO_API_KEY);
}

export function resolveSulvoApiKeyFromEnv(): string {
  const key = resolveSulvoApiKey();
  if (!key) {
    throw new SulvoApiError(
      "Read-only Sulvo report access requires SULVO_API_KEY (generate one in the Sulvo dashboard: Account Settings -> API key).",
    );
  }
  return key;
}

export async function loginToSulvo(input: SulvoCredentials, options: SulvoClientOptions = {}): Promise<SulvoSession> {
  const email = normalizeEmail(input.email);
  if (!input.password) throw new SulvoApiError("A Sulvo account password is required.");
  const baseUrl = resolveSulvoApiBaseUrl(options.apiUrl);

  const { response, body } = await sulvoRequest(buildEndpoint(baseUrl, "sessions"), {
    method: "POST",
    body: { email, password: input.password },
    options,
  });

  if (!response.ok) {
    throw new SulvoApiError(
      response.status === 401 ? "Sulvo login failed: invalid email or password." : formatApiError(body, response.status),
      response.status,
    );
  }

  const cookies = extractSessionCookies(response);
  if (!cookies) throw new SulvoApiError("Sulvo login did not return a session cookie.");
  const data = extractData(body);
  const user = isRecord(data.user) ? data.user : isRecord(data) ? data : {};
  return { cookies, user };
}

export async function sulvoRequest(
  url: URL,
  config: {
    method: "GET" | "POST" | "PUT" | "DELETE";
    body?: Record<string, unknown>;
    cookies?: string;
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
  if (config.cookies) headers["cookie"] = config.cookies;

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
  return new SulvoApiError(formatApiError(body, status), status);
}

export function buildEndpoint(baseUrl: URL, path: string): URL {
  const url = new URL(baseUrl.href);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
  url.search = "";
  return url;
}

function extractSessionCookies(response: Response): string {
  const getSetCookie = (response.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const setCookies = typeof getSetCookie === "function" ? getSetCookie.call(response.headers) : [];
  const pairs: string[] = [];
  for (const raw of setCookies) {
    const pair = raw.split(";", 1)[0]?.trim();
    if (!pair) continue;
    const name = pair.split("=", 1)[0];
    if (SESSION_COOKIE_NAMES.has(name)) pairs.push(pair);
  }
  return pairs.join("; ");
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

export function normalizeEmail(value: string): string {
  const email = value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new SulvoApiError("A valid email address is required.");
  }
  return email;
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
