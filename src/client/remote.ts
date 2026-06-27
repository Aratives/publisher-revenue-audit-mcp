import { PACKAGE_VERSION } from "../version.js";
import {
  extractApiErrorMessage,
  fetchJsonWithLimits,
  firstNonEmpty,
  isLoopbackHttp,
  isRecord,
  validateTimeoutMs,
} from "./httpShared.js";
import type { RevenueAuditFinding, RevenueAuditInput, RevenueAuditOptions, RevenueAuditReport } from "../publicTypes.js";

const DEFAULT_REMOTE_TIMEOUT_MS = 120_000;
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
    onTimeout: (ms) => new RemoteAuditRequestError(`Remote Sulvo audit timed out after ${ms}ms.`),
    onBodyLimit: (message) => new RemoteAuditRequestError(message),
    onRequestFailed: (message) => new RemoteAuditRequestError(`Remote Sulvo audit request failed: ${message}`),
  });

  if (!response.ok) {
    const remoteError = extractApiErrorMessage(body);
    const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get("retry-after"));
    throw new RemoteAuditRequestError(
      `Remote Sulvo audit returned HTTP ${response.status}${remoteError.message ? `: ${remoteError.message}` : "."}`,
      response.status,
      remoteError.code,
      retryAfterSeconds,
    );
  }

  const report = extractRevenueAuditReport(body);
  return publicAdapterOutput(input.options) ? sanitizePublicAdapterReport(report) : report;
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

export function resolveRemoteTimeoutMs(value?: number): number {
  if (value !== undefined) return validateRemoteTimeoutMs(value);
  const configured = process.env.SULVO_AUDIT_TIMEOUT_MS;
  if (!configured) return DEFAULT_REMOTE_TIMEOUT_MS;
  return validateRemoteTimeoutMs(Number(configured));
}

export function extractRevenueAuditReport(value: unknown): RevenueAuditReport {
  if (isRevenueAuditReport(value)) return value;
  if (isRecord(value) && isRevenueAuditReport(value.report)) return value.report;
  throw new RemoteAuditRequestError("Remote Sulvo audit response did not include a valid revenue audit report.");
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

interface InternalRevenueAuditOptions extends RevenueAuditOptions {
  publicAdapter?: boolean;
}

function publicAdapterOutput(options: RevenueAuditOptions | undefined): boolean {
  return (options as InternalRevenueAuditOptions | undefined)?.publicAdapter === true;
}

function sanitizePublicAdapterReport(report: RevenueAuditReport): RevenueAuditReport {
  const findings = report.findings.filter((finding) => !isPrivateRecommendationFinding(finding));
  const sanitized: RevenueAuditReport = {
    domain: report.domain,
    generatedAt: report.generatedAt,
    status: report.status,
    summary: summarizePublicAdapter(report.domain, findings, report.status),
    findings,
    revenueImpactMatrix: [],
    checksRun: [],
    artifacts: [],
    limitations: [
      report.limitations[0] ?? "This public screen samples a limited number of public pages.",
      "Public adapter output omits private methodology details and commercial recommendation logic.",
      "This report does not prove revenue loss, revenue lift, fill rate, CPM/RPM, IAB viewability, Better Ads status, policy compliance, or consent compliance.",
    ],
    markdown: "",
    includeEvidence: report.includeEvidence,
  };
  sanitized.markdown = buildPublicAdapterMarkdown(sanitized);
  return sanitized;
}

function isPrivateRecommendationFinding(finding: RevenueAuditFinding): boolean {
  const text = [finding.title, finding.evidence, finding.impact, finding.recommendation].join("\n");
  return /\bsulvo\b|premium\s+ad\s+unit|unblocked\s+revenue|adsense\s+conversion|wrapper\s+yield\s+leak|partner.onboard|js[.]sulvo[.]com/i.test(text);
}

function summarizePublicAdapter(
  domain: string,
  findings: RevenueAuditFinding[],
  status: RevenueAuditReport["status"],
): string {
  if (status === "failed") {
    return `The hosted public screen could not safely run for ${domain}. Review the target validation finding before retrying.`;
  }
  const failCount = findings.filter((finding) => finding.status === "fail").length;
  const warnCount = findings.filter((finding) => finding.status === "warn").length;
  const manualCount = findings.filter((finding) => finding.status === "manual_review").length;
  const passCount = findings.filter((finding) => finding.status === "pass").length;
  return [
    `Hosted public screen completed for ${domain}.`,
    `${failCount} fail, ${warnCount} warn, ${manualCount} manual-review, and ${passCount} pass finding(s) were returned.`,
    "Validate any flagged public signals against publisher-side systems before taking action.",
  ].join(" ");
}

function buildPublicAdapterMarkdown(report: RevenueAuditReport): string {
  const lines = [
    `# Publisher Public Revenue Screen: ${report.domain}`,
    "",
    `Status: ${titleCase(report.status)}`,
    "",
    report.summary,
  ];
  if (report.findings.length > 0) {
    lines.push("", "## Findings");
    for (const finding of report.findings.slice(0, 12)) {
      lines.push(
        "",
        `### [${finding.status.toUpperCase()}] ${finding.title}`,
        `- Impact: ${finding.impact}`,
        `- Recommendation: ${finding.recommendation}`,
        `- Confidence: ${finding.confidence}`,
      );
    }
  }
  if (report.limitations.length > 0) {
    lines.push("", "## Limitations");
    for (const limitation of report.limitations) lines.push(`- ${limitation}`);
  }
  return lines.join("\n");
}

function titleCase(value: string): string {
  return value.slice(0, 1).toUpperCase() + value.slice(1);
}
