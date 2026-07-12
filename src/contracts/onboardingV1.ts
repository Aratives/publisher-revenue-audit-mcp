import { isRecord } from "../client/httpShared.js";

/**
 * Consumer-side acknowledgement checks for the versioned onboarding API. The
 * canonical JSON schemas live with the backend; this deliberately validates only
 * the stable envelope fields this public adapter relies on.
 */
export function unwrapOnboardingEnvelope(value: unknown): unknown {
  if (!isRecord(value)) return value;
  return "data" in value ? value.data : value;
}

export function assertMutationAcknowledgement(value: unknown): void {
  if (!isRecord(value)) throw new Error("Sulvo onboarding mutation response is not an object.");
  if (typeof value.workspaceId === "string" && value.workspaceId.trim()) return;
  if (value.accepted === true && (typeof value.operationId === "string" || typeof value.idempotencyKey === "string")) return;
  throw new Error("Sulvo onboarding mutation response did not acknowledge the requested operation.");
}

export function isSupportedOnboardingContractVersion(value: unknown): boolean {
  return value === undefined || value === "1.0" || value === "activation-onboarding/v1" || value === "v1";
}
