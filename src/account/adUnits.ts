import { fetchJsonWithLimits, firstNonEmpty, isLoopbackHttp, isRecord, validateTimeoutMs } from "../client/httpShared.js";
import { PACKAGE_VERSION } from "../version.js";

const DEFAULT_SULVO_API_URL = "https://surge.sulvo.com/api";
const DEFAULT_SULVO_TIMEOUT_MS = 30_000;
const DEFAULT_SULVO_MAX_RESPONSE_BYTES = 2_000_000;

// Authenticated session cookies set by POST /api/sessions.
const SESSION_COOKIE_NAMES = new Set(["ac_tk", "rf_tk"]);

export type SulvoAdUnitType =
  | "display"
  | "native_multi"
  | "sticky_display"
  | "sticky_mobile"
  | "sticky_display_custom"
  | "sticky_mobile_custom"
  | "sticky_video"
  | "amp_display"
  | "amp_sticky"
  | "interstitial_desktop"
  | "interstitial_mobile"
  | "offerwall";

export const SULVO_AD_UNIT_TYPES: readonly SulvoAdUnitType[] = [
  "display",
  "native_multi",
  "sticky_display",
  "sticky_mobile",
  "sticky_display_custom",
  "sticky_mobile_custom",
  "sticky_video",
  "amp_display",
  "amp_sticky",
  "interstitial_desktop",
  "interstitial_mobile",
  "offerwall",
];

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

export interface SulvoAdUnitSize {
  width?: number;
  height?: number;
  responsive?: string;
}

export interface CreateSulvoAdUnitInput {
  domain: string;
  type: SulvoAdUnitType;
  size?: SulvoAdUnitSize;
  placement?: number;
  custom?: string;
  focusedAd?: boolean;
}

export interface CreateSulvoBatchUnitsInput {
  domain: string;
  adTypes: SulvoAdUnitType[];
}

export interface SulvoAdUnitResult {
  id: string;
  root?: string;
  description?: string;
  type?: string;
  domain?: string;
  size?: SulvoAdUnitSize;
  raw: Record<string, unknown>;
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

/** True when the error is the server-side "account not approved for ad creation" gate. */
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

/** Read dashboard credentials from the environment (used by the MCP tools, which never take a password argument). */
export function resolveSulvoCredentialsFromEnv(): SulvoCredentials {
  const email = (process.env.SULVO_EMAIL ?? "").trim();
  const password = process.env.SULVO_PASSWORD ?? "";
  if (!email || !password) {
    throw new SulvoApiError(
      "Authenticated Sulvo actions require SULVO_EMAIL and SULVO_PASSWORD to be set in the server environment.",
    );
  }
  return { email, password };
}

export async function loginToSulvo(input: SulvoCredentials, options: SulvoClientOptions = {}): Promise<SulvoSession> {
  const email = normalizeEmail(input.email);
  if (!input.password) throw new SulvoApiError("A Sulvo account password is required.");
  const baseUrl = resolveSulvoApiBaseUrl(options.apiUrl);

  const { response, body } = await request(buildEndpoint(baseUrl, "sessions"), {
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
  if (!cookies) {
    throw new SulvoApiError("Sulvo login did not return a session cookie.");
  }
  const data = extractData(body);
  const user = isRecord(data.user) ? data.user : isRecord(data) ? data : {};
  return { cookies, user };
}

export async function createSulvoAdUnit(
  input: CreateSulvoAdUnitInput,
  session: SulvoSession,
  options: SulvoClientOptions = {},
): Promise<SulvoAdUnitResult> {
  const baseUrl = resolveSulvoApiBaseUrl(options.apiUrl);
  const requestBody = removeUndefined({
    domain: normalizeDomain(input.domain),
    type: normalizeType(input.type),
    size: normalizeSize(input.size),
    placement: input.placement,
    custom: input.custom,
    focusedAd: input.focusedAd,
  });

  const { response, body } = await request(buildEndpoint(baseUrl, "inventory/unit"), {
    method: "PUT",
    body: requestBody,
    cookies: session.cookies,
    options,
  });

  if (!response.ok) throw adUnitError(body, response.status);
  return toAdUnitResult(extractData(body));
}

export async function createSulvoInterstitialUnits(
  input: CreateSulvoBatchUnitsInput,
  session: SulvoSession,
  options: SulvoClientOptions = {},
): Promise<SulvoAdUnitResult[]> {
  return createBatchUnits("inventory/interstitial-units", input, session, options);
}

export async function createSulvoAutoStickyUnits(
  input: CreateSulvoBatchUnitsInput,
  session: SulvoSession,
  options: SulvoClientOptions = {},
): Promise<SulvoAdUnitResult[]> {
  return createBatchUnits("inventory/auto-sticky-units", input, session, options);
}

/** Convenience one-shot: authenticate, then create a single ad unit. */
export async function authenticateAndCreateAdUnit(
  credentials: SulvoCredentials,
  input: CreateSulvoAdUnitInput,
  options: SulvoClientOptions = {},
): Promise<SulvoAdUnitResult> {
  const session = await loginToSulvo(credentials, options);
  return createSulvoAdUnit(input, session, options);
}

export async function authenticateAndCreateInterstitialUnits(
  credentials: SulvoCredentials,
  input: CreateSulvoBatchUnitsInput,
  options: SulvoClientOptions = {},
): Promise<SulvoAdUnitResult[]> {
  const session = await loginToSulvo(credentials, options);
  return createSulvoInterstitialUnits(input, session, options);
}

export async function authenticateAndCreateAutoStickyUnits(
  credentials: SulvoCredentials,
  input: CreateSulvoBatchUnitsInput,
  options: SulvoClientOptions = {},
): Promise<SulvoAdUnitResult[]> {
  const session = await loginToSulvo(credentials, options);
  return createSulvoAutoStickyUnits(input, session, options);
}

export function formatSulvoAdUnitResult(
  result: SulvoAdUnitResult | SulvoAdUnitResult[],
  format: "markdown" | "json" = "markdown",
): string {
  const units = Array.isArray(result) ? result : [result];
  if (format === "json") return JSON.stringify(Array.isArray(result) ? units : units[0], null, 2);

  const lines = [`# Sulvo Ad Unit${units.length > 1 ? "s" : ""} Created`, ""];
  for (const unit of units) {
    lines.push(`## ${unit.type ?? "ad unit"}${unit.domain ? ` — ${unit.domain}` : ""}`);
    lines.push(`- Unit ID: ${unit.id}`);
    if (unit.root) lines.push(`- Container root: ${unit.root}`);
    if (unit.description) lines.push(`- Description: ${unit.description}`);
    if (unit.size && (unit.size.width || unit.size.height || unit.size.responsive)) {
      lines.push(`- Size: ${unit.size.responsive ?? `${unit.size.width ?? "?"}x${unit.size.height ?? "?"}`}`);
    }
    lines.push("");
  }
  lines.push("## Next Steps");
  lines.push("- Place the generated unit on the domain via the Sulvo container/tag tied to the container root.");
  lines.push("- Manage the unit (size, refresh, visibility) in the Sulvo dashboard.");
  return lines.join("\n");
}

async function createBatchUnits(
  path: string,
  input: CreateSulvoBatchUnitsInput,
  session: SulvoSession,
  options: SulvoClientOptions,
): Promise<SulvoAdUnitResult[]> {
  if (!Array.isArray(input.adTypes) || input.adTypes.length === 0) {
    throw new SulvoApiError("At least one ad type is required.");
  }
  const baseUrl = resolveSulvoApiBaseUrl(options.apiUrl);
  const { response, body } = await request(buildEndpoint(baseUrl, path), {
    method: "PUT",
    body: { domain: normalizeDomain(input.domain), adTypes: input.adTypes.map(normalizeType) },
    cookies: session.cookies,
    options,
  });
  if (!response.ok) throw adUnitError(body, response.status);
  return extractDataArray(body).filter(isRecord).map(toAdUnitResult);
}

async function request(
  url: URL,
  config: {
    method: "POST" | "PUT" | "GET";
    body?: Record<string, unknown>;
    cookies?: string;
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

function adUnitError(body: unknown, status: number): SulvoApiError {
  const message = formatApiError(body, status);
  if (status === 401) return new SulvoApiError("Sulvo session is unauthenticated or expired. Log in again.", status);
  return new SulvoApiError(message, status);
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

function toAdUnitResult(data: Record<string, unknown>): SulvoAdUnitResult {
  const size = isRecord(data.size) ? (data.size as SulvoAdUnitSize) : undefined;
  return {
    id: typeof data._id === "string" ? data._id : String(data._id ?? ""),
    root: typeof data.root === "string" ? data.root : undefined,
    description: typeof data.description === "string" ? data.description : undefined,
    type: typeof data.type === "string" ? data.type : undefined,
    domain: typeof data.domain === "string" ? data.domain : undefined,
    size,
    raw: data,
  };
}

function buildEndpoint(baseUrl: URL, path: string): URL {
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

function normalizeEmail(value: string): string {
  const email = value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new SulvoApiError("A valid email address is required.");
  }
  return email;
}

function normalizeType(value: string): SulvoAdUnitType {
  if (!SULVO_AD_UNIT_TYPES.includes(value as SulvoAdUnitType)) {
    throw new SulvoApiError(`Invalid ad unit type: ${value}. Expected one of: ${SULVO_AD_UNIT_TYPES.join(", ")}.`);
  }
  return value as SulvoAdUnitType;
}

function normalizeDomain(value: string): string {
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

function normalizeSize(size: SulvoAdUnitSize | undefined): SulvoAdUnitSize | undefined {
  if (!size) return undefined;
  const out = removeUndefined({
    responsive: size.responsive,
    width: size.width,
    height: size.height,
  });
  return Object.keys(out).length > 0 ? (out as SulvoAdUnitSize) : undefined;
}

function extractData(body: unknown): Record<string, unknown> {
  if (isRecord(body) && isRecord(body.data)) return body.data;
  if (isRecord(body)) return body;
  return {};
}

function extractDataArray(body: unknown): unknown[] {
  if (isRecord(body) && Array.isArray(body.data)) return body.data;
  if (Array.isArray(body)) return body;
  if (isRecord(body) && Array.isArray((body as { units?: unknown }).units)) return (body as { units: unknown[] }).units;
  return [];
}

function formatApiError(body: unknown, status: number): string {
  if (isRecord(body) && isRecord(body.error)) {
    if (typeof body.error.message === "string") return body.error.message;
  }
  if (isRecord(body) && typeof body.message === "string") return body.message;
  if (typeof body === "string" && body.trim()) return body;
  return `Sulvo API returned HTTP ${status}.`;
}

function removeUndefined(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}
