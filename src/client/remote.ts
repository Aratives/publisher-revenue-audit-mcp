import { PACKAGE_VERSION } from "../version.js";
import { ResponseBodyLimitError, isAbortError, readJsonResponseBody } from "./responseBody.js";
import type { RevenueAuditInput, RevenueAuditReport } from "../audit/types.js";

const DEFAULT_REMOTE_TIMEOUT_MS = 120_000;
const DEFAULT_REMOTE_MAX_RESPONSE_BYTES = 5_000_000;

export interface RemoteAuditClientOptions {
  apiUrl?: string;
  maxResponseBytes?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class RemoteAuditConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RemoteAuditConfigurationError";
  }
}

export class RemoteAuditRequestError extends Error {
  readonly status?: number;
  readonly code?: string;
  readonly retryAfterSeconds?: number;

  constructor(message: string, status?: number, code?: string, retryAfterSeconds?: number) {
    super(message);
    this.name = "RemoteAuditRequestError";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export async function runRemotePublisherRevenueAudit(
  input: RevenueAuditInput,
  options: RemoteAuditClientOptions = {},
): Promise<RevenueAuditReport> {
  const endpoint = resolveRemoteAuditUrl(options.apiUrl);
  const timeoutMs = resolveRemoteTimeoutMs(options.timeoutMs);
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_REMOTE_MAX_RESPONSE_BYTES;
  const fetchImpl = options.fetchImpl ?? fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  let body: unknown;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: buildHeaders(),
      body: JSON.stringify({
        tool: "run_publisher_revenue_audit",
        input,
      }),
      signal: controller.signal,
    });
    body = await readJsonResponseBody(response, {
      emptyValue: "",
      label: "Remote Sulvo audit response",
      maxBytes: maxResponseBytes,
      signal: controller.signal,
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw new RemoteAuditRequestError(`Remote Sulvo audit timed out after ${timeoutMs}ms.`);
    }
    if (error instanceof ResponseBodyLimitError) {
      throw new RemoteAuditRequestError(error.message);
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new RemoteAuditRequestError(`Remote Sulvo audit request failed: ${message}`);
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const remoteError = extractRemoteError(body);
    const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get("retry-after"));
    throw new RemoteAuditRequestError(
      `Remote Sulvo audit returned HTTP ${response.status}${remoteError.message ? `: ${remoteError.message}` : "."}`,
      response.status,
      remoteError.code,
      retryAfterSeconds,
    );
  }

  return extractRevenueAuditReport(body);
}

export function resolveRemoteAuditUrl(value?: string): URL {
  const configured = value ?? process.env.SULVO_AUDIT_API_URL ?? process.env.PUBLISHER_REVENUE_AUDIT_API_URL;
  if (!configured) {
    throw new RemoteAuditConfigurationError(
      "Remote audit mode requires SULVO_AUDIT_API_URL or --api-url. Use --local only in private builds that include the local audit engine.",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(configured);
  } catch {
    throw new RemoteAuditConfigurationError(`Invalid Sulvo audit API URL: ${configured}`);
  }

  if (parsed.protocol !== "https:" && !isLoopbackHttp(parsed)) {
    throw new RemoteAuditConfigurationError("SULVO_AUDIT_API_URL must use https:// outside localhost development.");
  }

  return parsed;
}

export function resolveRemoteTimeoutMs(value?: number): number {
  if (value !== undefined) return validateTimeoutMs(value);
  const configured = process.env.SULVO_AUDIT_TIMEOUT_MS;
  if (!configured) return DEFAULT_REMOTE_TIMEOUT_MS;
  const parsed = Number(configured);
  return validateTimeoutMs(parsed);
}

export function extractRevenueAuditReport(value: unknown): RevenueAuditReport {
  if (isRevenueAuditReport(value)) return value;
  if (isRecord(value) && isRevenueAuditReport(value.report)) return value.report;
  throw new RemoteAuditRequestError("Remote Sulvo audit response did not include a valid revenue audit report.");
}

function extractRemoteError(value: unknown): { code?: string; message: string } {
  if (isRecord(value) && isRecord(value.error)) {
    const code = typeof value.error.code === "string" ? value.error.code : undefined;
    const message = typeof value.error.message === "string" ? value.error.message : undefined;
    if (message) return { code, message };
  }
  if (typeof value === "string" && value.trim()) return { message: value };
  return { message: JSON.stringify(value) };
}

function parseRetryAfterSeconds(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);

  const retryAt = Date.parse(value);
  if (!Number.isFinite(retryAt)) return undefined;
  return Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
}

function buildHeaders(): HeadersInit {
  return {
    "accept": "application/json",
    "content-type": "application/json",
    "user-agent": `publisher-revenue-audit-mcp/${PACKAGE_VERSION}`,
    "x-sulvo-client": "publisher-revenue-audit-mcp",
    "x-sulvo-client-version": PACKAGE_VERSION,
  };
}

function validateTimeoutMs(value: number): number {
  if (!Number.isInteger(value) || value < 1_000 || value > 600_000) {
    throw new RemoteAuditConfigurationError("Remote audit timeout must be an integer from 1000 to 600000 milliseconds.");
  }
  return value;
}

function isRevenueAuditReport(value: unknown): value is RevenueAuditReport {
  return (
    isRecord(value) &&
    typeof value.domain === "string" &&
    typeof value.generatedAt === "string" &&
    (value.status === "completed" || value.status === "partial" || value.status === "failed") &&
    typeof value.summary === "string" &&
    Array.isArray(value.findings) &&
    Array.isArray(value.revenueImpactMatrix) &&
    Array.isArray(value.checksRun) &&
    Array.isArray(value.artifacts) &&
    Array.isArray(value.limitations) &&
    typeof value.markdown === "string"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isLoopbackHttp(url: URL): boolean {
  return (
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1")
  );
}
