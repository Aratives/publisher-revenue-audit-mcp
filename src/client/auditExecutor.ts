import {
  runRemotePublisherRevenueAudit,
  RemoteAuditConfigurationError,
  RemoteAuditRequestError,
  hasConfiguredAuditApiUrl,
  hasExplicitAuditApiUrl,
} from "./remote.js";
import type { CheckRun, RevenueAuditFinding, RevenueAuditInput, RevenueAuditReport } from "../publicTypes.js";

export type AuditExecutionMode = "auto" | "remote" | "local";

export interface AuditExecutionOptions {
  mode?: AuditExecutionMode;
  apiUrl?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface LocalAuditEngine {
  runPublisherRevenueAudit: (
    input: RevenueAuditInput,
    options?: { signal?: AbortSignal },
  ) => Promise<RevenueAuditReport>;
}

/** Injection seam for tests; production uses the real remote client and a dynamic import of the private engine. */
export interface AuditExecutionDeps {
  runRemote?: typeof runRemotePublisherRevenueAudit;
  loadLocalEngine?: () => Promise<LocalAuditEngine>;
}

const REDACTED_EVIDENCE = "Evidence omitted because includeEvidence=false.";

export async function executePublisherRevenueAudit(
  input: RevenueAuditInput,
  options: AuditExecutionOptions = {},
  deps: AuditExecutionDeps = {},
): Promise<RevenueAuditReport> {
  const mode = resolveAuditExecutionMode(options.mode);
  const runRemote = deps.runRemote ?? runRemotePublisherRevenueAudit;
  const loadLocalEngine = deps.loadLocalEngine ?? defaultLoadLocalEngine;

  // Forced remote, or auto with an EXPLICITLY configured URL (option/env), goes
  // straight to the hosted backend. The baked-in default URL deliberately does not
  // count here: a private build with the local engine should still run locally and
  // only fall back to the hosted default when the engine is absent.
  if (mode === "remote" || (mode === "auto" && hasExplicitAuditApiUrl(options.apiUrl))) {
    return runRemoteWithDefaultRouteFallback(input, options, runRemote);
  }

  // mode === "local", or auto with no explicit URL: prefer the local engine.
  let engine: LocalAuditEngine;
  try {
    engine = await loadLocalEngine();
  } catch (error) {
    if (!isLocalEngineMissing(error)) throw error;

    // Explicit --local / SULVO_AUDIT_MODE=local asked for the private engine, so
    // fail loudly when this build does not ship it.
    if (mode === "local") {
      throw new RemoteAuditConfigurationError(
        "The local audit engine is not available in this build. Use a private build that includes the local engine, or set SULVO_AUDIT_API_URL for the hosted Sulvo backend.",
      );
    }

    // Auto mode, engine absent (a public install): use the baked-in default hosted
    // backend when one is configured, otherwise return public manual-review
    // guidance instead of failing — so installing the package never requires
    // obtaining a Sulvo backend URL or key first.
    if (hasConfiguredAuditApiUrl(options.apiUrl)) {
      return runRemoteWithDefaultRouteFallback(input, options, runRemote);
    }
    return buildNoBackendGuidanceReport(input);
  }
  return engine.runPublisherRevenueAudit(input, { signal: options.signal });
}

async function runRemoteWithDefaultRouteFallback(
  input: RevenueAuditInput,
  options: AuditExecutionOptions,
  runRemote: typeof runRemotePublisherRevenueAudit,
): Promise<RevenueAuditReport> {
  try {
    return await runRemote(input, { apiUrl: options.apiUrl, timeoutMs: options.timeoutMs });
  } catch (remoteError) {
    if (!hasExplicitAuditApiUrl(options.apiUrl) && isMissingDefaultHostedRoute(remoteError)) {
      return buildNoBackendGuidanceReport(input);
    }
    throw remoteError;
  }
}

export function resolveAuditExecutionMode(value?: string): AuditExecutionMode {
  const configured = (value ?? process.env.SULVO_AUDIT_MODE ?? "").trim();
  if (configured === "") return "auto";
  if (configured === "auto" || configured === "remote" || configured === "local") return configured;
  throw new RemoteAuditConfigurationError("SULVO_AUDIT_MODE must be one of: auto, remote, local.");
}

function defaultLoadLocalEngine(): Promise<LocalAuditEngine> {
  return import("../audit/runAudit.js");
}

function isLocalEngineMissing(error: unknown): boolean {
  // Prefer the structured code: stable across Node versions, loaders, and OS path separators.
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") return true;
  // Fallback for loaders/bundlers that surface a missing module without a stable code.
  if (!(error instanceof Error)) return false;
  return error.message.includes("audit/runAudit") || error.message.includes("runAudit.js");
}

function isMissingDefaultHostedRoute(error: unknown): boolean {
  return error instanceof RemoteAuditRequestError && error.status === 404;
}

/**
 * Build a directional, manual-review report for the case where no audit backend
 * is configured and the private local engine is not part of this build. The
 * package's signup/registration tools still work with zero configuration, so
 * this keeps the audit tool useful (and honest about its limits) instead of
 * erroring with "set SULVO_AUDIT_API_URL".
 */
export function buildNoBackendGuidanceReport(input: RevenueAuditInput): RevenueAuditReport {
  const domain = input.domain;
  const includeEvidence = input.options?.includeEvidence !== false;
  const generatedAt = new Date().toISOString();

  const enableStep =
    "Configure a hosted audit endpoint to enable the automated screen, or use a private build with the local engine.";

  const summary = `No automated audit backend is configured, so ${domain} was not crawled. Returning setup guidance only.`;

  const findings: RevenueAuditFinding[] = [
    {
      status: "manual_review",
      title: "Automated audit backend is not configured",
      evidence: "No automated backend audit ran for this domain.",
      impact: "Automated public-screen signals were not collected.",
      recommendation: enableStep,
      confidence: "low",
    },
  ];

  const checksRun: CheckRun[] = [
    {
      name: "automated_backend_audit",
      status: "info",
      evidence: "Skipped: no audit backend URL and no local audit engine in this build.",
    },
  ];

  const markdown = [
    `# Publisher Public Revenue Screen: ${domain}`,
    "",
    "Status: Partial - automated audit backend not configured.",
    "",
    summary,
    "",
    "## Next Steps",
    `- ${enableStep}`,
    "- Account application and signup commands are available without an audit backend.",
  ].join("\n");

  return {
    domain,
    generatedAt,
    status: "partial",
    summary,
    findings: includeEvidence ? findings : findings.map((finding) => ({ ...finding, evidence: REDACTED_EVIDENCE })),
    revenueImpactMatrix: [],
    checksRun: includeEvidence ? checksRun : checksRun.map((check) => ({ ...check, evidence: REDACTED_EVIDENCE })),
    artifacts: [],
    limitations: [
      "No automated audit backend is configured, so no public crawling ran.",
      "This output is manual-review guidance only and does not prove revenue loss, lift, fill, CPM/RPM, IAB viewability, Better Ads status, or policy/consent compliance.",
      "Configure a hosted audit endpoint or a private local build to run the automated screen.",
    ],
    markdown,
    includeEvidence,
  };
}
