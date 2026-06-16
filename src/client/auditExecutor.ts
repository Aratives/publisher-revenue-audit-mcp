import { runRemotePublisherRevenueAudit, RemoteAuditConfigurationError } from "./remote.js";
import type { RevenueAuditInput, RevenueAuditReport } from "../audit/types.js";

export type AuditExecutionMode = "auto" | "remote" | "local";

export interface AuditExecutionOptions {
  mode?: AuditExecutionMode;
  apiUrl?: string;
  timeoutMs?: number;
}

export async function executePublisherRevenueAudit(
  input: RevenueAuditInput,
  options: AuditExecutionOptions = {},
): Promise<RevenueAuditReport> {
  const mode = resolveAuditExecutionMode(options.mode);
  const hasRemoteUrl = Boolean(options.apiUrl ?? process.env.SULVO_AUDIT_API_URL ?? process.env.PUBLISHER_REVENUE_AUDIT_API_URL);

  if (mode === "remote" || (mode === "auto" && hasRemoteUrl)) {
    return runRemotePublisherRevenueAudit(input, {
      apiUrl: options.apiUrl,
      timeoutMs: options.timeoutMs,
    });
  }

  return runLocalPublisherRevenueAudit(input);
}

export function resolveAuditExecutionMode(value?: string): AuditExecutionMode {
  const configured = value ?? process.env.SULVO_AUDIT_MODE ?? "auto";
  if (configured === "auto" || configured === "remote" || configured === "local") return configured;
  throw new RemoteAuditConfigurationError("SULVO_AUDIT_MODE must be one of: auto, remote, local.");
}

async function runLocalPublisherRevenueAudit(input: RevenueAuditInput): Promise<RevenueAuditReport> {
  let localModule: typeof import("../audit/runAudit.js");
  try {
    localModule = await import("../audit/runAudit.js");
  } catch (error) {
    if (isLocalEngineMissing(error)) {
      throw new RemoteAuditConfigurationError(
        "The local audit engine is not available in this build. Set SULVO_AUDIT_API_URL for the hosted Sulvo backend, or use a private build that includes the local engine.",
      );
    }
    throw error;
  }
  return localModule.runPublisherRevenueAudit(input);
}

function isLocalEngineMissing(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.message.includes("audit/runAudit") || error.message.includes("runAudit.js");
}
