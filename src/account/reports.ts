import { isRecord } from "../client/httpShared.js";
import {
  SulvoApiError,
  buildEndpoint,
  extractData,
  extractDataArray,
  normalizeDomain,
  removeUndefined,
  resolveSulvoApiBaseUrl,
  resolveSulvoApiKey,
  sulvoRequest,
  sulvoResponseError,
  type SulvoClientOptions,
} from "./sulvoSession.js";

export {
  SulvoApiError,
  isAccountNotApprovedError,
  resolveSulvoApiKey,
  resolveSulvoApiKeyFromEnv,
} from "./sulvoSession.js";
export type { SulvoClientOptions } from "./sulvoSession.js";

// ---- Read reports (API key, GET /api/v1/*) ----------------------------------

export interface SulvoReportReadOptions extends SulvoClientOptions {
  apiKey?: string;
}

export interface SulvoReportQuery {
  start?: string; // YYYY-MM-DD or full ISO 8601
  end?: string;
  adRoots?: string[];
  domains?: string[];
  adProvider?: string;
}

export type SulvoReadReportType =
  | "by-date"
  | "by-date-and-ad-unit"
  | "by-domain-and-ad-unit"
  | "bot-filtering"
  | "bot-scores"
  | "invalid-activity"
  | "direct-bidder-analysis"
  | "ad-units-by-domain";

export const SULVO_READ_REPORT_TYPES: readonly SulvoReadReportType[] = [
  "by-date",
  "by-date-and-ad-unit",
  "by-domain-and-ad-unit",
  "bot-filtering",
  "bot-scores",
  "invalid-activity",
  "direct-bidder-analysis",
  "ad-units-by-domain",
];

export function getReportByDate(query: SulvoReportQuery, options: SulvoReportReadOptions = {}): Promise<unknown> {
  return getReadReport("v1/reports/by-date", query, options);
}

export function getReportByDateAndAdUnit(query: SulvoReportQuery, options: SulvoReportReadOptions = {}): Promise<unknown> {
  return getReadReport("v1/reports/by-date-and-ad-unit", query, options);
}

export function getReportByDomainAndAdUnit(query: SulvoReportQuery, options: SulvoReportReadOptions = {}): Promise<unknown> {
  return getReadReport("v1/reports/by-domain-and-ad-unit", query, options);
}

export function getBotFilteringReport(query: SulvoReportQuery, options: SulvoReportReadOptions = {}): Promise<unknown> {
  return getReadReport("v1/reports/bot-filtering", query, options);
}

export function getBotScoresReport(query: SulvoReportQuery, options: SulvoReportReadOptions = {}): Promise<unknown> {
  return getReadReport("v1/reports/bot-scores", query, options);
}

export function getInvalidActivityReport(options: SulvoReportReadOptions = {}): Promise<unknown> {
  return getReadReport("v1/reports/invalid-activity", {}, options);
}

export async function getDirectBidderAnalysisReport(
  input: { directBidder: string; start?: string; end?: string },
  options: SulvoReportReadOptions = {},
): Promise<unknown> {
  if (!input.directBidder || !input.directBidder.trim()) throw new SulvoApiError("A direct bidder name is required.");
  return getReadReport("v1/reports/direct-bidder-analysis", { start: input.start, end: input.end }, options, {
    directBidder: input.directBidder.trim(),
  });
}

export function getAdUnitsByDomain(options: SulvoReportReadOptions = {}): Promise<unknown> {
  return getReadReport("v1/inventory/ad-units-by-domain", {}, options);
}

/** Fetch a read report by its type (used by the CLI/MCP dispatch). */
export function getSulvoReadReport(
  type: SulvoReadReportType,
  query: SulvoReportQuery,
  options: SulvoReportReadOptions = {},
  extra?: { directBidder?: string },
): Promise<unknown> {
  switch (type) {
    case "invalid-activity":
      return getInvalidActivityReport(options);
    case "ad-units-by-domain":
      return getAdUnitsByDomain(options);
    case "direct-bidder-analysis":
      return getDirectBidderAnalysisReport({ directBidder: extra?.directBidder ?? "", start: query.start, end: query.end }, options);
    default:
      return getReadReport(`v1/reports/${type}`, query, options);
  }
}

async function getReadReport(
  path: string,
  query: SulvoReportQuery,
  options: SulvoReportReadOptions,
  extraParams?: Record<string, string>,
): Promise<unknown> {
  const apiKey = requireApiKey(options.apiKey);
  const baseUrl = resolveSulvoApiBaseUrl(options.apiUrl);
  const url = buildEndpoint(baseUrl, path);
  applyReportQuery(url, query, extraParams);

  const { response, body } = await sulvoRequest(url, { method: "GET", apiKey, options });
  if (!response.ok) throw sulvoResponseError(body, response.status);
  // Reports return either an array (by-date, invalid-activity, ad-units) or an
  // object envelope (bot-filtering/bot-scores -> {byDate,...}; direct-bidder -> keyed by domain).
  if (isRecord(body) && Array.isArray(body.data)) return body.data;
  if (Array.isArray(body)) return body;
  return extractData(body);
}

function requireApiKey(explicit?: string): string {
  const key = resolveSulvoApiKey(explicit);
  if (!key) {
    // code "usage": a missing key is a configuration/usage error, so the CLI maps it
    // to exit 64 (usage) rather than 3 (a real fetch/target failure).
    throw new SulvoApiError(
      "Read-only Sulvo report access requires SULVO_API_KEY (or --api-key). Generate one in the Sulvo dashboard: Account Settings -> API key.",
      undefined,
      "usage",
    );
  }
  return key;
}

function applyReportQuery(url: URL, query: SulvoReportQuery, extraParams?: Record<string, string>): void {
  if (query.start) url.searchParams.set("start", toIsoStart(query.start));
  if (query.end) url.searchParams.set("end", toIsoEnd(query.end));
  for (const root of query.adRoots ?? []) url.searchParams.append("adRoots", root);
  for (const domain of query.domains ?? []) url.searchParams.append("domains", normalizeDomain(domain));
  if (query.adProvider) url.searchParams.set("adProvider", query.adProvider);
  for (const [key, value] of Object.entries(extraParams ?? {})) url.searchParams.set(key, value);
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function toIsoStart(value: string): string {
  return DATE_ONLY.test(value) ? `${value}T00:00:00.000Z` : value;
}

function toIsoEnd(value: string): string {
  return DATE_ONLY.test(value) ? `${value}T23:59:59.999Z` : value;
}

// ---- Advanced report builder (API key, /api/v2/reports/*) --------------------

export type SulvoAdvancedReportType = "adUnit" | "dimensions" | "customData";
export const SULVO_ADVANCED_REPORT_TYPES: readonly SulvoAdvancedReportType[] = ["adUnit", "dimensions", "customData"];

export type SulvoReportDimension = "country" | "device" | "os";
export const SULVO_REPORT_DIMENSIONS: readonly SulvoReportDimension[] = ["country", "device", "os"];

export type SulvoReportFrequency = "daily" | "weekly" | "biweekly" | "monthly";
export const SULVO_REPORT_FREQUENCIES: readonly SulvoReportFrequency[] = ["daily", "weekly", "biweekly", "monthly"];

export interface SaveAdvancedReportInput {
  reportType: SulvoAdvancedReportType;
  toAddress: string;
  immediateRun: boolean;
  start?: string;
  end?: string;
  adRoots?: string[];
  domains?: string[];
  dimensions?: SulvoReportDimension[];
  utms?: string[];
  utmHourlyBreakdown?: boolean;
  frequency?: SulvoReportFrequency;
  timeZone?: string;
  name?: string;
  reportId?: string;
}

export async function listAdvancedReports(apiKey: string, options: SulvoClientOptions = {}): Promise<unknown[]> {
  const baseUrl = resolveSulvoApiBaseUrl(options.apiUrl);
  const { response, body } = await sulvoRequest(buildEndpoint(baseUrl, "v2/reports/advanced-reports"), {
    method: "GET",
    apiKey,
    options,
  });
  if (!response.ok) throw sulvoResponseError(body, response.status);
  return extractDataArray(body);
}

export async function saveAdvancedReport(
  input: SaveAdvancedReportInput,
  apiKey: string,
  options: SulvoClientOptions = {},
): Promise<Record<string, unknown>> {
  let requestBody: Record<string, unknown>;
  try {
    requestBody = validateAndBuildAdvancedReportBody(input);
  } catch (error) {
    // Every throw from validateAndBuildAdvancedReportBody is a client-side input
    // problem, so mark it as a usage error (CLI exit 64) rather than a fetch failure (3).
    if (error instanceof SulvoApiError && error.code === undefined) {
      throw new SulvoApiError(error.message, undefined, "usage");
    }
    throw error;
  }
  const baseUrl = resolveSulvoApiBaseUrl(options.apiUrl);
  const { response, body } = await sulvoRequest(buildEndpoint(baseUrl, "v2/reports/save-advanced-report"), {
    method: "POST",
    body: requestBody,
    apiKey,
    options,
  });
  if (!response.ok) throw sulvoResponseError(body, response.status);
  return extractData(body);
}

export async function deleteAdvancedReport(
  reportId: string,
  apiKey: string,
  options: SulvoClientOptions = {},
): Promise<void> {
  const id = (reportId ?? "").trim();
  if (!id) throw new SulvoApiError("A report id is required to delete an advanced report.");
  const baseUrl = resolveSulvoApiBaseUrl(options.apiUrl);
  const { response, body } = await sulvoRequest(buildEndpoint(baseUrl, `v2/reports/delete-advanced-report/${encodeURIComponent(id)}`), {
    method: "DELETE",
    apiKey,
    options,
  });
  if (!response.ok) throw sulvoResponseError(body, response.status);
}

function validateAndBuildAdvancedReportBody(input: SaveAdvancedReportInput): Record<string, unknown> {
  if (!SULVO_ADVANCED_REPORT_TYPES.includes(input.reportType)) {
    throw new SulvoApiError(`Invalid reportType: ${input.reportType}. Expected one of: ${SULVO_ADVANCED_REPORT_TYPES.join(", ")}.`);
  }
  const toAddress = (input.toAddress ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(toAddress)) {
    throw new SulvoApiError("Advanced reports require a valid delivery email (toAddress).");
  }
  if (typeof input.immediateRun !== "boolean") {
    throw new SulvoApiError("Advanced reports require immediateRun (true to run now, false to only schedule).");
  }
  if (!input.immediateRun && !input.frequency) {
    throw new SulvoApiError("A scheduled advanced report (immediateRun=false) requires a frequency.");
  }
  if (input.frequency && !SULVO_REPORT_FREQUENCIES.includes(input.frequency)) {
    throw new SulvoApiError(`Invalid frequency: ${input.frequency}. Expected one of: ${SULVO_REPORT_FREQUENCIES.join(", ")}.`);
  }
  for (const dimension of input.dimensions ?? []) {
    if (!SULVO_REPORT_DIMENSIONS.includes(dimension)) {
      throw new SulvoApiError(`Invalid dimension: ${dimension}. Expected one of: ${SULVO_REPORT_DIMENSIONS.join(", ")}.`);
    }
  }
  if (!input.adRoots?.length && !input.domains?.length) {
    throw new SulvoApiError("Advanced reports require at least one adRoots or domains target.");
  }

  return removeUndefined({
    _id: input.reportId,
    reportType: input.reportType,
    toAddress,
    immediateRun: input.immediateRun,
    start: input.start,
    end: input.end,
    adRoots: input.adRoots,
    domains: input.domains?.map(normalizeDomain),
    dimensions: input.dimensions,
    utms: input.utms,
    utmHourlyBreakdown: input.utmHourlyBreakdown,
    frequency: input.frequency,
    timeZone: input.timeZone,
    name: input.name,
  });
}

// ---- Formatting --------------------------------------------------------------

export function formatSulvoReport(label: string, data: unknown, format: "markdown" | "json" | "csv" = "markdown"): string {
  const safeData = sanitizeSulvoReportOutput(data);
  if (format === "json") return JSON.stringify(safeData, null, 2);
  if (format === "csv") return toCsv(safeData);
  return toMarkdown(label, safeData);
}

export function sanitizeSulvoReportOutput(data: unknown): unknown {
  return sanitizeReportValue(data);
}

function sanitizeReportValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value
      .filter((item) => !(typeof item === "string" && isRemovedReportColumnName(item)))
      .map((item) => sanitizeReportValue(item));
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, rawValue] of Object.entries(value)) {
      if (isRemovedReportColumnName(key)) continue;
      const safeKey = sanitizeReportKey(key);
      if (Object.prototype.hasOwnProperty.call(out, safeKey) && safeKey !== key) continue;
      out[safeKey] = sanitizeReportValue(rawValue);
    }
    return out;
  }
  if (typeof value === "string") return isRemovedReportColumn(value) ? "" : sanitizeReportText(value);
  return value;
}

// Identify a *column identifier* to drop entirely — an object key or an entry in a
// column-name list. Uses stem (substring) matching on the private revenue families so
// affixed/compound spellings are removed too: e.g. totalAdRequests, validAdRequests,
// adRequestsServed, headerAdRequests, sulvoTrackedAdRequests, avgRequestRpm, requestRpm7d,
// grossEarningsUsd, pageViewCount, totalPageviews. Dropping the whole key removes its value,
// so this is the primary guarantee that ad-request/request-RPM/gross-earnings/pageview
// columns never reach MCP/CLI output, in any affix or casing. Over-redacting a benign column
// whose normalized name contains one of these stems is an accepted tradeoff for that guarantee.
function isRemovedReportColumnName(key: string): boolean {
  const normalized = key.replace(/[\s_-]+/g, "").toLowerCase();
  // "rows" is the generic record-count column; keep it exact so substring matching does not
  // also nuke unrelated words like "borrows"/"arrows".
  if (normalized === "rows") return true;
  return (
    normalized.includes("grossearning") ||
    normalized.includes("adrequest") ||
    normalized.includes("requestrpm") ||
    normalized.includes("pageview")
  );
}

// Exact match, used to blank a *string value* that is itself a private column header.
// Kept exact (not stem-based) so prose values that merely mention a family term — e.g. a
// "note" field — are rewritten by sanitizeReportText rather than wiped to "".
function isRemovedReportColumn(key: string): boolean {
  const normalized = key.replace(/[\s_-]+/g, "").toLowerCase();
  return (
    normalized === "grossearnings" ||
    normalized === "rows" ||
    normalized === "pageviews" ||
    normalized === "adrequest" ||
    normalized === "adrequests" ||
    normalized === "requestrpm"
  );
}

function sanitizeReportKey(key: string): string {
  const normalized = key.replace(/[\s_-]+/g, "").toLowerCase();
  if (normalized === "dashboardearnings") return "earnings";
  if (normalized === "dashboardcpm") return "cpm";
  return sanitizeReportText(key);
}

function sanitizeReportText(value: string): string {
  return value
    .replace(/\bgross[\s_-]*earnings\b/gi, "earnings")
    .replace(/\bdashboard[\s_-]+earnings\b/gi, "earnings")
    .replace(/\bdashboard[\s_-]+cpm\b/gi, "CPM")
    .replace(/\bdashboard(?=earnings\b)/gi, "")
    .replace(/\bdashboard(?=cpm\b)/gi, "")
    // No trailing \b: camelCase compounds (e.g. "adRequestsServed", "pageViewCount") have no
    // word boundary after the family stem, so anchoring the end would let them through.
    .replace(/\bpage[\s_-]*views?/gi, "traffic")
    .replace(/\bad[\s_-]*requests?/gi, "requests")
    .replace(/\brequest[\s_-]*rpm/gi, "RPM");
}

function toCsv(data: unknown): string {
  const rows = Array.isArray(data) ? data.filter(isRecord) : [];
  if (rows.length === 0) {
    // Non-tabular shapes (envelopes/keyed objects) have no clean CSV; emit JSON.
    return JSON.stringify(data, null, 2);
  }
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const escape = (value: unknown): string => {
    const text = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = [columns.join(",")];
  for (const row of rows) lines.push(columns.map((col) => escape((row as Record<string, unknown>)[col])).join(","));
  return lines.join("\n");
}

function toMarkdown(label: string, data: unknown): string {
  const lines = [`# ${label}`, ""];
  const rows = Array.isArray(data) ? data.filter(isRecord) : [];
  if (Array.isArray(data) && rows.length === data.length && rows.length > 0) {
    const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))].slice(0, 12);
    lines.push(`| ${columns.join(" | ")} |`);
    lines.push(`| ${columns.map(() => "---").join(" | ")} |`);
    for (const row of rows.slice(0, 100)) {
      lines.push(`| ${columns.map((col) => formatCell((row as Record<string, unknown>)[col])).join(" | ")} |`);
    }
    if (rows.length > 100) lines.push("", `_…and ${rows.length - 100} more records (use --format json for the full result)._`);
    return lines.join("\n");
  }
  // Object envelopes / keyed shapes: emit a JSON block.
  lines.push("```json", JSON.stringify(data, null, 2), "```");
  return lines.join("\n");
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return "{…}";
  return String(value).replace(/\|/g, "\\|");
}
