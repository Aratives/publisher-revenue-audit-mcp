import { PACKAGE_VERSION } from "../version.js";
import {
  extractApiErrorMessage,
  fetchJsonWithLimits,
  firstNonEmpty,
  isLoopbackHttp,
  isRecord,
  parseRetryAfterSeconds,
  validateTimeoutMs,
} from "./httpShared.js";
import type { RevenueAuditInput, RevenueAuditReport } from "../publicTypes.js";

// The hosted audit server answers 504 at 120s (src/http.ts DEFAULT_AUDIT_TIMEOUT_MS).
// Stay under that so this client reports the timeout itself instead of racing the 504.
const DEFAULT_REMOTE_TIMEOUT_MS = 110_000;
const DEFAULT_REMOTE_MAX_RESPONSE_BYTES = 5_000_000;

const DEFAULT_AUDIT_API_URL = "https://publisher-revenue-audit.sulvo.com/v1/publisher-revenue-audits";

/**
 * Single source of truth for the audit backend URL precedence:
 * explicit option > SULVO_AUDIT_API_URL > PUBLISHER_REVENUE_AUDIT_API_URL > baked-in default.
 * Returns "" when nothing is configured. Uses firstNonEmpty (not `??`) so a
 * set-but-blank env var does not short-circuit the baked-in default.
 */
function resolveConfiguredAuditUrlString(explicit?: string): string {
  return firstNonEmpty(
    explicit,
    process.env.SULVO_AUDIT_API_URL,
    process.env.PUBLISHER_REVENUE_AUDIT_API_URL,
    DEFAULT_AUDIT_API_URL,
  );
}

/**
 * True when an audit backend URL is resolvable from the explicit option, the
 * environment, or the baked-in default. Non-throwing companion to
 * resolveRemoteAuditUrl so callers can branch before committing to remote mode.
 */
export function hasConfiguredAuditApiUrl(explicit?: string): boolean {
  return resolveConfiguredAuditUrlString(explicit) !== "";
}

/**
 * True only when a backend URL is explicitly configured via the option or an env
 * var — NOT the baked-in default. Auto mode uses this so a private build with the
 * local engine still runs locally; the baked-in default is only the fallback when
 * no engine is available (see auditExecutor.ts).
 */
export function hasExplicitAuditApiUrl(explicit?: string): boolean {
  return firstNonEmpty(explicit, process.env.SULVO_AUDIT_API_URL, process.env.PUBLISHER_REVENUE_AUDIT_API_URL) !== "";
}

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

  const { response, body } = await fetchJsonWithLimits({
    url: endpoint,
    method: "POST",
    headers: buildHeaders(),
    body: JSON.stringify({ tool: "run_publisher_revenue_audit", input }),
    timeoutMs,
    maxResponseBytes,
    fetchImpl,
    emptyValue: "",
    label: "Remote Sulvo audit response",
    onTimeout: (ms) =>
      new RemoteAuditRequestError(
        `Remote Sulvo audit timed out after ${ms}ms. The hosted audit did not finish inside its time budget. Retry with a smaller --max-pages, or retry later. This is a timeout, not a finding about the site.`,
      ),
    onBodyLimit: (message) => new RemoteAuditRequestError(message),
    onRequestFailed: (message) => new RemoteAuditRequestError(`Remote Sulvo audit request failed: ${message}`),
  });

  if (!response.ok) {
    const remoteError = extractApiErrorMessage(body);
    const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get("retry-after"));
    throw remoteAuditHttpError(response.status, remoteError, retryAfterSeconds);
  }

  return extractRevenueAuditReport(body);
}

/**
 * Resolve and validate the audit backend endpoint.
 *
 * Note: this only enforces https (or loopback http for local dev); it performs no
 * egress filtering, so the resolved URL must be operator-trusted. The value comes
 * from operator-controlled config (option/env/baked default), never from an
 * untrusted caller — do not wire end-user input into it without adding a
 * public-host / private-range guard.
 */
export function resolveRemoteAuditUrl(value?: string): URL {
  const configured = resolveConfiguredAuditUrlString(value);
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

function remoteAuditHttpError(
  status: number,
  remoteError: { code?: string; message?: string },
  retryAfterSeconds?: number,
): RemoteAuditRequestError {
  const timedOut = status === 504 || remoteError.code === "audit_timeout";
  if (!timedOut) {
    return new RemoteAuditRequestError(
      `Remote Sulvo audit returned HTTP ${status}${remoteError.message ? `: ${remoteError.message}` : "."}`,
      status,
      remoteError.code,
      retryAfterSeconds,
    );
  }
  const detail = remoteError.message ? ` ${remoteError.message}` : "";
  const retry = retryAfterSeconds !== undefined ? ` Retry after ${retryAfterSeconds}s.` : "";
  return new RemoteAuditRequestError(
    `Remote Sulvo audit exceeded the hosted time budget (HTTP ${status}).${detail}${retry} Retry with a smaller --max-pages, or retry later. This is a timeout, not a finding about the site.`,
    status,
    remoteError.code,
    retryAfterSeconds,
  );
}

export function resolveRemoteTimeoutMs(value?: number): number {
  if (value !== undefined) return validateRemoteTimeoutMs(value);
  const configured = process.env.SULVO_AUDIT_TIMEOUT_MS;
  if (!configured) return DEFAULT_REMOTE_TIMEOUT_MS;
  return validateRemoteTimeoutMs(Number(configured));
}

export function extractRevenueAuditReport(value: unknown): RevenueAuditReport {
  if (isRevenueAuditReport(value)) return value;
  if (isRecord(value) && isRevenueAuditReport(value.report)) {
    return typeof value.auditArtifactId === "string"
      ? { ...value.report, auditArtifactId: value.auditArtifactId }
      : value.report;
  }
  throw new RemoteAuditRequestError("Remote Sulvo audit response did not include a valid revenue audit report.");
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

function validateRemoteTimeoutMs(value: number): number {
  return validateTimeoutMs(value, {
    min: 1_000,
    max: 600_000,
    label: "Remote audit timeout",
    makeError: (message) => new RemoteAuditConfigurationError(message),
  });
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
