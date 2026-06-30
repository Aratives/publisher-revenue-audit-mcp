import {
  SulvoApiError,
  buildEndpoint,
  extractData,
  resolveSulvoApiBaseUrl,
  sulvoRequest,
  sulvoResponseError,
  type SulvoClientOptions,
} from "./sulvoSession.js";

// Resolved account approval state (mirrors the backend's get-user-account-status).
export type SulvoAccountStatus = "approved" | "limited" | "denied" | "suspended" | "unknown";

export interface SulvoAccountStatusResult {
  status: SulvoAccountStatus;
  approved: boolean;
}

/** Fetch the account's approval status for an API key (GET /api/v2/account/status). */
export async function getSulvoAccountStatus(apiKey: string, options: SulvoClientOptions = {}): Promise<SulvoAccountStatusResult> {
  const baseUrl = resolveSulvoApiBaseUrl(options.apiUrl);
  const { response, body } = await sulvoRequest(buildEndpoint(baseUrl, "v2/account/status"), { method: "GET", apiKey, options });
  if (!response.ok) throw sulvoResponseError(body, response.status);
  const data = extractData(body);
  const status = isAccountStatus(data.status) ? data.status : "unknown";
  return { status, approved: status === "approved" };
}

function isAccountStatus(value: unknown): value is SulvoAccountStatus {
  return value === "approved" || value === "limited" || value === "denied" || value === "suspended" || value === "unknown";
}

/**
 * Enforce that the account behind `apiKey` is fully approved, throwing a SulvoApiError
 * (code "approval") otherwise. Fail-closed: any failure to CONFIRM approval (auth error,
 * timeout, 5xx, network, unknown status) denies access rather than allowing it. The thrown
 * message always contains "approv" so isAccountNotApprovedError and the CLI exit mapping
 * recognize it.
 */
export async function assertSulvoAccountApproved(apiKey: string, options: SulvoClientOptions = {}): Promise<void> {
  let result: SulvoAccountStatusResult;
  try {
    result = await getSulvoAccountStatus(apiKey, options);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new SulvoApiError(
      `Could not verify Sulvo account approval, so access is denied (fail-closed): ${detail}`,
      error instanceof SulvoApiError ? error.status : undefined,
      "approval",
    );
  }
  if (!result.approved) {
    throw new SulvoApiError(
      `This Sulvo account is not approved (status: ${result.status}). ` +
        "Reports and inventory tools are available only to approved accounts; complete account approval in the Sulvo dashboard.",
      403,
      "approval",
    );
  }
}
