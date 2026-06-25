import { isRecord } from "../client/httpShared.js";
import {
  SulvoApiError,
  buildEndpoint,
  extractData,
  extractDataArray,
  formatApiError,
  normalizeDomain,
  removeUndefined,
  resolveSulvoApiBaseUrl,
  sulvoRequest,
  type SulvoClientOptions,
} from "./sulvoSession.js";

// Re-export the shared primitives that CLI/MCP consumers import from here.
export {
  SulvoApiError,
  isAccountNotApprovedError,
  resolveSulvoApiKey,
  resolveSulvoApiKeyFromEnv,
} from "./sulvoSession.js";
export type { SulvoClientOptions } from "./sulvoSession.js";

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

export async function createSulvoAdUnit(
  input: CreateSulvoAdUnitInput,
  apiKey: string,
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

  const { response, body } = await sulvoRequest(buildEndpoint(baseUrl, "v2/inventory/unit"), {
    method: "PUT",
    body: requestBody,
    apiKey,
    options,
  });

  if (!response.ok) throw adUnitError(body, response.status);
  return toAdUnitResult(extractData(body));
}

export async function createSulvoInterstitialUnits(
  input: CreateSulvoBatchUnitsInput,
  apiKey: string,
  options: SulvoClientOptions = {},
): Promise<SulvoAdUnitResult[]> {
  return createBatchUnits("v2/inventory/interstitial-units", input, apiKey, options);
}

export async function createSulvoAutoStickyUnits(
  input: CreateSulvoBatchUnitsInput,
  apiKey: string,
  options: SulvoClientOptions = {},
): Promise<SulvoAdUnitResult[]> {
  return createBatchUnits("v2/inventory/auto-sticky-units", input, apiKey, options);
}

/** Delete a Sulvo ad unit by id (DELETE /api/v2/inventory/unit/:adId, requires inventory:write). */
export async function deleteSulvoAdUnit(
  adId: string,
  apiKey: string,
  options: SulvoClientOptions = {},
): Promise<void> {
  const id = (adId ?? "").trim();
  if (!id) throw new SulvoApiError("An ad unit id is required to delete an ad unit.");
  const baseUrl = resolveSulvoApiBaseUrl(options.apiUrl);
  const { response, body } = await sulvoRequest(
    buildEndpoint(baseUrl, `v2/inventory/unit/${encodeURIComponent(id)}`),
    { method: "DELETE", apiKey, options },
  );
  if (!response.ok) throw adUnitError(body, response.status);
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
  apiKey: string,
  options: SulvoClientOptions,
): Promise<SulvoAdUnitResult[]> {
  if (!Array.isArray(input.adTypes) || input.adTypes.length === 0) {
    throw new SulvoApiError("At least one ad type is required.");
  }
  const baseUrl = resolveSulvoApiBaseUrl(options.apiUrl);
  const { response, body } = await sulvoRequest(buildEndpoint(baseUrl, path), {
    method: "PUT",
    body: { domain: normalizeDomain(input.domain), adTypes: input.adTypes.map(normalizeType) },
    apiKey,
    options,
  });
  if (!response.ok) throw adUnitError(body, response.status);
  return extractDataArray(body).filter(isRecord).map(toAdUnitResult);
}

function adUnitError(body: unknown, status: number): SulvoApiError {
  if (status === 401 || status === 403) {
    return new SulvoApiError(
      "Sulvo API key is invalid, expired, or missing the inventory:write scope. Generate a write-scoped key in the Sulvo dashboard (Account Settings -> API key; owners only).",
      status,
    );
  }
  return new SulvoApiError(formatApiError(body, status), status);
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

function normalizeType(value: string): SulvoAdUnitType {
  if (!SULVO_AD_UNIT_TYPES.includes(value as SulvoAdUnitType)) {
    throw new SulvoApiError(`Invalid ad unit type: ${value}. Expected one of: ${SULVO_AD_UNIT_TYPES.join(", ")}.`);
  }
  return value as SulvoAdUnitType;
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
