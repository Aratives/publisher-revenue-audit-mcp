import { isRecord } from "../client/httpShared.js";
import {
  SulvoApiError,
  buildEndpoint,
  extractData,
  extractDataArray,
  formatApiError,
  loginToSulvo,
  normalizeDomain,
  removeUndefined,
  resolveSulvoApiBaseUrl,
  sulvoRequest,
  type SulvoClientOptions,
  type SulvoCredentials,
  type SulvoSession,
} from "./sulvoSession.js";

// Re-export the shared session primitives that CLI/MCP consumers import from here.
export {
  SulvoApiError,
  isAccountNotApprovedError,
  resolveSulvoCredentialsFromEnv,
} from "./sulvoSession.js";
export type { SulvoClientOptions, SulvoCredentials, SulvoSession } from "./sulvoSession.js";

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

  const { response, body } = await sulvoRequest(buildEndpoint(baseUrl, "inventory/unit"), {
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
  const { response, body } = await sulvoRequest(buildEndpoint(baseUrl, path), {
    method: "PUT",
    body: { domain: normalizeDomain(input.domain), adTypes: input.adTypes.map(normalizeType) },
    cookies: session.cookies,
    options,
  });
  if (!response.ok) throw adUnitError(body, response.status);
  return extractDataArray(body).filter(isRecord).map(toAdUnitResult);
}

function adUnitError(body: unknown, status: number): SulvoApiError {
  if (status === 401) return new SulvoApiError("Sulvo session is unauthenticated or expired. Log in again.", status);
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
