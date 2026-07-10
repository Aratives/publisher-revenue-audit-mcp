import { constants as fsConstants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isIP } from "node:net";
import path from "node:path";

import {
  extractApiErrorMessage,
  fetchJsonWithLimits,
  isLoopbackHttp,
  isRecord,
  validateTimeoutMs,
} from "../client/httpShared.js";
import { PACKAGE_VERSION } from "../version.js";

const DEFAULT_SIGNUP_API_URL = "https://signupapi.relabe.com/v0";
const DEFAULT_SIGNUP_TIMEOUT_MS = 30_000;
const DEFAULT_SIGNUP_MAX_RESPONSE_BYTES = 1_000_000;
export const MAX_SIGNUP_UPLOAD_BYTES = 15_000_000;
export const MAX_SIGNUP_UPLOAD_FILES_PER_FIELD = 5;
export const MAX_SIGNUP_UPLOAD_TOTAL_BYTES = 30_000_000;

// Bounds for fields echoed back from the (intentionally unauthenticated) signup
// backend, so a malicious/compromised backend cannot reflect oversized or
// control-character-laden content into CLI/MCP output.
const MAX_REFLECTED_TEXT = 500;
const MAX_USER_ID_LENGTH = 256;
const MAX_ADS_TXT_LINES = 200;
const MAX_ADS_TXT_LINE_LENGTH = 300;
const CONTROL_CHARS = new RegExp("[\u0000-\u001f\u007f]", "g");

export interface SulvoAccountApplicationInput {
  email: string;
  domain: string;
}

export interface SulvoSignupStartInput extends SulvoAccountApplicationInput {
  monthlyPageviews?: number;
}

export interface SulvoSignupCreateAccountInput {
  email: string;
  domain: string;
  monthlyPageviews: number;
  firstName: string;
  lastName: string;
  password: string;
  phone?: string;
  mixpanelId?: string;
  utmSource?: string;
  utmMedium?: string;
  utmContent?: string;
}

export interface SulvoSignupCompanyInput {
  userId: string;
  website?: string;
  address?: string;
  city?: string;
  zip?: string;
  state?: string;
  country?: string;
  employeeCount?: number;
  monthlyAdRevenue?: number;
}

export interface SulvoSignupDocumentsInput {
  userId: string;
  adsenseFiles: string[];
  earningsFiles: string[];
  createTaglessUnit: boolean;
}

interface PreparedUploadFile {
  filePath: string;
  resolvedPath: string;
  size: number;
  content: Buffer;
}

export interface SulvoAccountApplicationOptions {
  apiUrl?: string;
  maxResponseBytes?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /**
   * Optional containment root for upload paths. When set, every resolved upload file
   * must live inside this directory (symlinks resolved) — defense in depth for any
   * caller that wants to sandbox local-file access. CLI callers omit it (the operator
   * chooses their own files). The hosted MCP server no longer uploads documents (that
   * moved to the Sulvo dashboard), so it does not set this.
   */
  uploadRoot?: string;
}

export interface SulvoAccountApplicationResult {
  status: "submitted" | "domain_unavailable";
  email: string;
  domain: string;
  monthlyPageviews?: number;
  completedAt: string;
  message: string;
  nextSteps: string[];
}

export interface SulvoSignupAccountResult {
  status: "account_created" | "domain_unavailable";
  email: string;
  domain: string;
  monthlyPageviews: number;
  userId?: string;
  hasUnblockerTrial?: boolean;
  completedAt: string;
  message: string;
  nextSteps: string[];
}

export interface SulvoSignupCompanyResult {
  status: "company_updated";
  userId: string;
  completedAt: string;
  message: string;
  nextSteps: string[];
}

export interface SulvoSignupAdsTxtResult {
  status: "ads_txt_lines";
  userId: string;
  requiredLines: string[];
  optionalLines: string[];
  adsTxt: string;
  completedAt: string;
  message: string;
  nextSteps: string[];
}

export interface SulvoSignupAdsTxtVerificationResult {
  status: "ads_txt_verified" | "ads_txt_not_verified";
  userId: string;
  reason?: string;
  completedAt: string;
  message: string;
  nextSteps: string[];
}

export interface SulvoSignupDocumentsResult {
  status: "documents_submitted" | "ads_txt_not_verified" | "auto_denied";
  userId: string;
  reason?: string;
  completedAt: string;
  message: string;
  nextSteps: string[];
}

export interface SulvoSignupStatusResult {
  status: "status_unavailable";
  userId: string;
  completedAt: string;
  message: string;
  nextSteps: string[];
}

export type SulvoSignupResult =
  | SulvoAccountApplicationResult
  | SulvoSignupAccountResult
  | SulvoSignupCompanyResult
  | SulvoSignupAdsTxtResult
  | SulvoSignupAdsTxtVerificationResult
  | SulvoSignupDocumentsResult
  | SulvoSignupStatusResult;

export class SulvoAccountApplicationError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "SulvoAccountApplicationError";
    this.status = status;
  }
}

export async function applyForSulvoAccount(
  input: SulvoAccountApplicationInput,
  options: SulvoAccountApplicationOptions = {},
): Promise<SulvoAccountApplicationResult> {
  return startSulvoSignup(input, options);
}

export async function startSulvoSignup(
  input: SulvoSignupStartInput,
  options: SulvoAccountApplicationOptions = {},
): Promise<SulvoAccountApplicationResult> {
  const email = normalizeEmail(input.email);
  const domain = normalizeSignupDomain(input.domain);
  const monthlyPageviews = input.monthlyPageviews === undefined ? undefined : validatePositiveNumber(input.monthlyPageviews, "monthlyPageviews");
  const baseUrl = resolveSignupApiBaseUrl(options.apiUrl);
  const timeoutMs = resolveSignupTimeoutMs(options.timeoutMs);
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_SIGNUP_MAX_RESPONSE_BYTES;
  const fetchImpl = options.fetchImpl ?? fetch;

  const domainAvailable = await verifySignupDomain(domain, { baseUrl, maxResponseBytes, timeoutMs, fetchImpl });
  if (!domainAvailable) {
    return {
      status: "domain_unavailable",
      email,
      domain,
      monthlyPageviews,
      completedAt: new Date().toISOString(),
      message: "Sulvo could not accept this domain for account review.",
      nextSteps: [
        "Use a primary publisher domain that can be reviewed by Sulvo.",
        "Run the audit again on the corrected domain before applying.",
      ],
    };
  }

  await submitSignupLead({ email, domain }, { baseUrl, maxResponseBytes, timeoutMs, fetchImpl });

  return {
    status: "submitted",
    email,
    domain,
    monthlyPageviews,
    completedAt: new Date().toISOString(),
    message: "Sulvo signup started.",
    nextSteps: [
      "Continue with account creation by submitting first name, last name, password, and monthly pageviews.",
      "Current audit tools remain available without login, API key, or OAuth.",
      "Prepare sites and inventory in the Sulvo dashboard; ad requests and live impressions stay disabled until Ad Manager connection, account approval, and site approval are complete.",
    ],
  };
}

export async function createSulvoSignupAccount(
  input: SulvoSignupCreateAccountInput,
  options: SulvoAccountApplicationOptions = {},
): Promise<SulvoSignupAccountResult> {
  const email = normalizeEmail(input.email);
  const domain = normalizeSignupDomain(input.domain);
  const monthlyPageviews = validatePositiveNumber(input.monthlyPageviews, "monthlyPageviews");
  const firstName = normalizeRequiredText(input.firstName, "firstName", 30);
  const lastName = normalizeRequiredText(input.lastName, "lastName", 30);
  const password = normalizePassword(input.password);
  const baseUrl = resolveSignupApiBaseUrl(options.apiUrl);
  const timeoutMs = resolveSignupTimeoutMs(options.timeoutMs);
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_SIGNUP_MAX_RESPONSE_BYTES;
  const fetchImpl = options.fetchImpl ?? fetch;

  const domainAvailable = await verifySignupDomain(domain, { baseUrl, maxResponseBytes, timeoutMs, fetchImpl });
  if (!domainAvailable) {
    return {
      status: "domain_unavailable",
      email,
      domain,
      monthlyPageviews,
      completedAt: new Date().toISOString(),
      message: "Sulvo could not accept this domain for account review.",
      nextSteps: ["Use a primary publisher domain that can be reviewed by Sulvo."],
    };
  }

  const body = await requestJson(buildEndpoint(baseUrl, ""), {
    method: "POST",
    timeoutMs,
    maxResponseBytes,
    fetchImpl,
    body: {
      mixpanelId: input.mixpanelId ?? "",
      email,
      firstName,
      lastName,
      phone: input.phone ?? "",
      password,
      platform: "sulvo",
      domain,
      traffic: monthlyPageviews,
      utmSource: input.utmSource ?? "",
      utmMedium: input.utmMedium ?? "",
      utmContent: input.utmContent ?? "",
    },
  });
  const data = extractResponseData(body, "account creation");
  const userId = sanitizeUserId(data.userId);

  return {
    status: "account_created",
    email,
    domain,
    monthlyPageviews,
    userId,
    hasUnblockerTrial: typeof data.hasUnblockerTrial === "boolean" ? data.hasUnblockerTrial : undefined,
    completedAt: new Date().toISOString(),
    message: "Sulvo account created and placed under review.",
    nextSteps: [
      "Check the submitted inbox for the email verification message.",
      "Continue with optional company info, then ads.txt verification.",
    ],
  };
}

export async function updateSulvoSignupCompany(
  input: SulvoSignupCompanyInput,
  options: SulvoAccountApplicationOptions = {},
): Promise<SulvoSignupCompanyResult> {
  const userId = normalizeRequiredText(input.userId, "userId");
  const baseUrl = resolveSignupApiBaseUrl(options.apiUrl);
  const timeoutMs = resolveSignupTimeoutMs(options.timeoutMs);
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_SIGNUP_MAX_RESPONSE_BYTES;
  const fetchImpl = options.fetchImpl ?? fetch;
  const body = removeUndefined({
    userId,
    website: input.website ? normalizeSignupDomain(input.website) : undefined,
    address: normalizeOptionalText(input.address),
    city: normalizeOptionalText(input.city),
    zip: normalizeOptionalText(input.zip),
    state: normalizeOptionalText(input.state),
    country: normalizeOptionalText(input.country),
    employeeCount: input.employeeCount === undefined ? undefined : validatePositiveNumber(input.employeeCount, "employeeCount"),
    monthlyAdRevenue:
      input.monthlyAdRevenue === undefined ? undefined : validatePositiveNumber(input.monthlyAdRevenue, "monthlyAdRevenue"),
  });

  await requestJson(buildEndpoint(baseUrl, "company"), {
    method: "PUT",
    timeoutMs,
    maxResponseBytes,
    fetchImpl,
    body,
  });

  return {
    status: "company_updated",
    userId,
    completedAt: new Date().toISOString(),
    message: "Sulvo company information saved.",
    nextSteps: ["Continue to ads.txt verification."],
  };
}

export async function getSulvoSignupAdsTxt(
  userIdInput: string,
  options: SulvoAccountApplicationOptions = {},
): Promise<SulvoSignupAdsTxtResult> {
  const userId = normalizeRequiredText(userIdInput, "userId");
  const baseUrl = resolveSignupApiBaseUrl(options.apiUrl);
  const timeoutMs = resolveSignupTimeoutMs(options.timeoutMs);
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_SIGNUP_MAX_RESPONSE_BYTES;
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = buildEndpoint(baseUrl, "ads-txt");
  url.searchParams.set("userId", userId);
  const body = await requestJson(url, { method: "GET", timeoutMs, maxResponseBytes, fetchImpl });
  const data = extractResponseData(body, "ads.txt retrieval");
  const requiredLines = sanitizeAdsTxtLines(readStringArray(data.requiredLines, "requiredLines"));
  const optionalLines = sanitizeAdsTxtLines(readStringArray(data.optionalLines, "optionalLines"));
  const adsTxt = [...requiredLines, ...optionalLines].join("\n");

  return {
    status: "ads_txt_lines",
    userId,
    requiredLines,
    optionalLines,
    adsTxt,
    completedAt: new Date().toISOString(),
    message: "Add these lines to the publisher ads.txt file, then verify.",
    nextSteps: ["Publish the ads.txt lines on the submitted domain.", "Run ads.txt verification after propagation."],
  };
}

export async function verifySulvoSignupAdsTxt(
  userIdInput: string,
  options: SulvoAccountApplicationOptions = {},
): Promise<SulvoSignupAdsTxtVerificationResult> {
  const userId = normalizeRequiredText(userIdInput, "userId");
  const baseUrl = resolveSignupApiBaseUrl(options.apiUrl);
  const timeoutMs = resolveSignupTimeoutMs(options.timeoutMs);
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_SIGNUP_MAX_RESPONSE_BYTES;
  const fetchImpl = options.fetchImpl ?? fetch;
  const body = await requestJson(buildEndpoint(baseUrl, "ads-txt/verify"), {
    method: "POST",
    timeoutMs,
    maxResponseBytes,
    fetchImpl,
    body: { userId },
  });
  const data = extractResponseData(body, "ads.txt verification");
  const verified = data.adsTxtVerified === true;

  return {
    status: verified ? "ads_txt_verified" : "ads_txt_not_verified",
    userId,
    reason: sanitizeOptionalReflectedText(data.reason),
    completedAt: new Date().toISOString(),
    message: verified ? "Sulvo ads.txt verification passed." : "Sulvo ads.txt verification did not pass yet.",
    nextSteps: verified
      ? ["Continue to document upload unless this is an unblocker-trial signup."]
      : ["Update ads.txt with the exact Sulvo lines and retry verification."],
  };
}

export async function getSulvoSignupStatus(
  userIdInput: string,
  _options: SulvoAccountApplicationOptions = {},
): Promise<SulvoSignupStatusResult> {
  const userId = normalizeRequiredText(userIdInput, "userId");
  return {
    status: "status_unavailable",
    userId,
    completedAt: new Date().toISOString(),
    message: "The current Sulvo signup API does not expose a public application-status endpoint.",
    nextSteps: [
      "Watch the submitted inbox for Sulvo review and approval updates.",
      "Prepare sites and inventory in the Sulvo dashboard while review continues; ad requests and live impressions stay disabled until Ad Manager connection, account approval, and site approval are complete.",
    ],
  };
}

export async function submitSulvoSignupDocuments(
  input: SulvoSignupDocumentsInput,
  options: SulvoAccountApplicationOptions = {},
): Promise<SulvoSignupDocumentsResult> {
  const userId = normalizeRequiredText(input.userId, "userId");
  if (input.adsenseFiles.length === 0) throw new SulvoAccountApplicationError("At least one AdSense policy-center file is required.");
  if (input.earningsFiles.length === 0) throw new SulvoAccountApplicationError("At least one earnings file is required.");
  // Shared across both fields so the aggregate cap bounds the whole batch (and peak
  // memory) as files are read, not just each field independently.
  const uploadTotals = { totalBytes: 0 };
  const adsenseFiles = await prepareUploadFiles(input.adsenseFiles, "AdSense policy-center", options.uploadRoot, uploadTotals);
  const earningsFiles = await prepareUploadFiles(input.earningsFiles, "earnings", options.uploadRoot, uploadTotals);
  validateUploadBatch([...adsenseFiles, ...earningsFiles]);

  const baseUrl = resolveSignupApiBaseUrl(options.apiUrl);
  const timeoutMs = resolveSignupTimeoutMs(options.timeoutMs);
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_SIGNUP_MAX_RESPONSE_BYTES;
  const fetchImpl = options.fetchImpl ?? fetch;
  const formData = new FormData();
  formData.append("userId", userId);
  formData.append("createTaglessUnit", String(input.createTaglessUnit));
  for (const file of adsenseFiles) appendUploadFile(formData, "adsenseFiles", file);
  for (const file of earningsFiles) appendUploadFile(formData, "earningsFiles", file);

  const body = await requestJson(buildEndpoint(baseUrl, "screening-information"), {
    method: "POST",
    timeoutMs,
    maxResponseBytes,
    fetchImpl,
    body: formData,
  });
  const data = extractResponseData(body, "document upload");

  if (data.autoDenied === true) {
    return {
      status: "auto_denied",
      userId,
      completedAt: new Date().toISOString(),
      message: "Sulvo automatically denied this signup.",
      nextSteps: ["Review the submitted domain and application details before trying again."],
    };
  }
  if (data.adsTxtVerified === false) {
    return {
      status: "ads_txt_not_verified",
      userId,
      reason: sanitizeOptionalReflectedText(data.reason),
      completedAt: new Date().toISOString(),
      message: "Sulvo requires ads.txt verification before document submission can complete.",
      nextSteps: ["Return to ads.txt verification, then retry document submission."],
    };
  }

  return {
    status: "documents_submitted",
    userId,
    completedAt: new Date().toISOString(),
    message: "Sulvo signup documents submitted for review.",
    nextSteps: [
      "Watch for Sulvo approval email.",
      "Prepare sites and inventory in the Sulvo dashboard; ad requests and live impressions stay disabled until Ad Manager connection, account approval, and site approval are complete.",
    ],
  };
}

export function formatSulvoAccountApplicationResult(
  result: SulvoAccountApplicationResult,
  format: "markdown" | "json" = "markdown",
): string {
  return formatSulvoSignupResult(result, format);
}

export function formatSulvoSignupResult(
  result: SulvoSignupResult,
  format: "markdown" | "json" = "markdown",
): string {
  if (format === "json") return JSON.stringify(result, null, 2);

  const lines = [
    "# Sulvo Signup",
    "",
    `Status: ${formatStatus(result.status)}`,
    ...formatResultFacts(result),
    "",
    result.message,
  ];
  if ("adsTxt" in result && result.adsTxt) {
    lines.push("", "## ads.txt Lines", "", "```text", result.adsTxt, "```");
  }
  lines.push("", "## Next Steps", ...result.nextSteps.map((step) => `- ${step}`));
  return lines.join("\n");
}

export function resolveSignupApiBaseUrl(value?: string): URL {
  const configured = value ?? process.env.SULVO_SIGNUP_API_URL ?? DEFAULT_SIGNUP_API_URL;
  let parsed: URL;
  try {
    parsed = new URL(configured);
  } catch {
    throw new SulvoAccountApplicationError(`Invalid Sulvo signup API URL: ${configured}`);
  }

  if (parsed.protocol !== "https:" && !isLoopbackHttp(parsed)) {
    throw new SulvoAccountApplicationError("SULVO_SIGNUP_API_URL must use https:// outside localhost development.");
  }

  parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  if (parsed.pathname.endsWith("/signup")) {
    parsed.pathname = parsed.pathname.slice(0, -"/signup".length);
  }
  parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  return parsed;
}

export function normalizeSignupDomain(value: string): string {
  const raw = value.trim();
  if (!raw) throw new SulvoAccountApplicationError("Publisher domain is required.");

  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let parsed: URL;
  try {
    parsed = new URL(withProtocol);
  } catch {
    throw new SulvoAccountApplicationError("Publisher domain is invalid.");
  }

  let hostname = parsed.hostname.replace(/\.$/, "").toLowerCase();
  if (hostname.startsWith("www.")) hostname = hostname.slice(4);
  const ipHost = hostname.replace(/^\[|\]$/g, "");
  const labels = hostname.split(".");
  if (
    !hostname ||
    !hostname.includes(".") ||
    hostname.includes("..") ||
    labels.length < 2 ||
    labels.some((label) => label === "") ||
    isIP(ipHost)
  ) {
    throw new SulvoAccountApplicationError("Publisher domain must be a public root domain.");
  }
  return hostname;
}

function normalizeEmail(value: string): string {
  const email = value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new SulvoAccountApplicationError("A valid email address is required.");
  }
  return email;
}

function resolveSignupTimeoutMs(value?: number): number {
  if (value !== undefined) return validateSignupTimeoutMs(value);
  const configured = process.env.SULVO_SIGNUP_TIMEOUT_MS;
  if (!configured) return DEFAULT_SIGNUP_TIMEOUT_MS;
  return validateSignupTimeoutMs(Number(configured));
}

async function verifySignupDomain(
  domain: string,
  options: Required<Pick<SulvoAccountApplicationOptions, "maxResponseBytes" | "timeoutMs" | "fetchImpl">> & { baseUrl: URL },
): Promise<boolean> {
  const url = buildEndpoint(options.baseUrl, "verify-domain");
  url.searchParams.set("domain", domain);
  const body = await requestJson(url, {
    method: "GET",
    timeoutMs: options.timeoutMs,
    maxResponseBytes: options.maxResponseBytes,
    fetchImpl: options.fetchImpl,
  });

  if (!isRecord(body) || !isRecord(body.data) || typeof body.data.valid !== "boolean") {
    throw new SulvoAccountApplicationError("Sulvo signup API returned an invalid domain verification response.");
  }
  return body.data.valid;
}

async function submitSignupLead(
  input: { email: string; domain: string },
  options: Required<Pick<SulvoAccountApplicationOptions, "maxResponseBytes" | "timeoutMs" | "fetchImpl">> & { baseUrl: URL },
): Promise<void> {
  const url = buildEndpoint(options.baseUrl, "signup");
  await requestJson(url, {
    method: "POST",
    timeoutMs: options.timeoutMs,
    maxResponseBytes: options.maxResponseBytes,
    fetchImpl: options.fetchImpl,
    body: {
      email: input.email,
      domain: input.domain,
      platform: "sulvo",
    },
  });
}

async function requestJson(
  url: URL,
  options: {
    method: "GET" | "POST" | "PUT";
    maxResponseBytes: number;
    timeoutMs: number;
    fetchImpl: typeof fetch;
    body?: BodyInit | Record<string, unknown>;
  },
): Promise<unknown> {
  const isFormData = typeof FormData !== "undefined" && options.body instanceof FormData;
  const requestBody: BodyInit | undefined =
    options.body === undefined ? undefined : isFormData ? (options.body as BodyInit) : JSON.stringify(options.body);

  const { response, body } = await fetchJsonWithLimits({
    url,
    method: options.method,
    headers: {
      "accept": "application/json",
      ...(options.body && !isFormData ? { "content-type": "application/json" } : {}),
      "user-agent": `publisher-revenue-audit-mcp/${PACKAGE_VERSION}`,
      "x-sulvo-client": "publisher-revenue-audit-mcp",
      "x-sulvo-client-version": PACKAGE_VERSION,
    },
    body: requestBody,
    timeoutMs: options.timeoutMs,
    maxResponseBytes: options.maxResponseBytes,
    fetchImpl: options.fetchImpl,
    emptyValue: {},
    label: "Sulvo signup response",
    onTimeout: (ms) => new SulvoAccountApplicationError(`Sulvo signup request timed out after ${ms}ms.`),
    onBodyLimit: (message) => new SulvoAccountApplicationError(message),
    onRequestFailed: (message) => new SulvoAccountApplicationError(`Sulvo signup request failed: ${message}`),
  });

  if (!response.ok) {
    throw new SulvoAccountApplicationError(formatSignupApiError(body, response.status), response.status);
  }
  return body;
}

function buildEndpoint(baseUrl: URL, path: string): URL {
  const url = new URL(baseUrl.href);
  const suffix = path.replace(/^\/+/, "");
  url.pathname = suffix ? `${url.pathname.replace(/\/+$/, "")}/${suffix}` : url.pathname.replace(/\/+$/, "/");
  url.search = "";
  return url;
}

async function prepareUploadFiles(
  filePaths: string[],
  label: string,
  uploadRoot?: string,
  accumulator?: { totalBytes: number },
): Promise<PreparedUploadFile[]> {
  if (filePaths.length > MAX_SIGNUP_UPLOAD_FILES_PER_FIELD) {
    throw new SulvoAccountApplicationError(`${label} uploads support at most ${MAX_SIGNUP_UPLOAD_FILES_PER_FIELD} files.`);
  }
  // Resolve the containment root once (symlinks included) so every file is checked
  // against the same real directory.
  const realRoot = uploadRoot ? await realpath(path.resolve(uploadRoot)) : undefined;
  // Sequential (not Promise.all) so the running aggregate-size guard in
  // prepareUploadFile can reject an over-budget batch BEFORE the next file's bytes are
  // read into memory — bounding peak memory to the aggregate cap rather than the sum
  // of all per-file caps.
  const prepared: PreparedUploadFile[] = [];
  for (const filePath of filePaths) {
    prepared.push(await prepareUploadFile(filePath, realRoot, accumulator));
  }
  return prepared;
}

// O_NOFOLLOW (where the platform defines it) makes the final open fail if the
// validated path was swapped for a symlink after realpath; platforms without it
// (e.g. Windows) fall back to a plain read-only open.
const UPLOAD_OPEN_FLAGS = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);

async function prepareUploadFile(
  filePath: string,
  realRoot?: string,
  accumulator?: { totalBytes: number },
): Promise<PreparedUploadFile> {
  // Resolve symlinks so the dedup/size accounting keys on the real inode: two
  // paths (or symlinks) pointing at the same file collapse to one entry instead
  // of being counted/uploaded twice.
  const resolvedPath = await realpath(path.resolve(filePath));
  // Defense in depth: when a containment root is supplied (the MCP layer always
  // does), the symlink-resolved file must stay inside it, so a direct library
  // caller can't read arbitrary local files. CLI callers pass no root by design.
  if (realRoot) {
    const relative = path.relative(realRoot, resolvedPath);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new SulvoAccountApplicationError(`Upload path escapes the allowed upload root: ${filePath}`);
    }
  }
  // Open once and drive BOTH the size check and the read from the same descriptor,
  // so the bytes uploaded are exactly the file we validated — closing the realpath
  // time-of-check/time-of-use window (a swap between stat and read can no longer make
  // us upload a different/oversized file).
  const handle = await open(resolvedPath, UPLOAD_OPEN_FLAGS);
  try {
    const fileStat = await handle.stat();
    if (!fileStat.isFile()) throw new SulvoAccountApplicationError(`Upload path is not a file: ${filePath}`);
    if (fileStat.size > MAX_SIGNUP_UPLOAD_BYTES) {
      throw new SulvoAccountApplicationError(`Upload file exceeds ${MAX_SIGNUP_UPLOAD_BYTES} bytes: ${filePath}`);
    }
    // Enforce the batch aggregate from the fstat size BEFORE reading bytes, so an
    // over-budget batch is rejected without first loading every file into memory.
    if (accumulator) {
      accumulator.totalBytes += fileStat.size;
      if (accumulator.totalBytes > MAX_SIGNUP_UPLOAD_TOTAL_BYTES) {
        throw new SulvoAccountApplicationError(`Upload batch exceeds ${MAX_SIGNUP_UPLOAD_TOTAL_BYTES} total bytes.`);
      }
    }
    const content = await handle.readFile();
    // Guard a grow-after-fstat race: the actual bytes read must also be within cap.
    if (content.byteLength > MAX_SIGNUP_UPLOAD_BYTES) {
      throw new SulvoAccountApplicationError(`Upload file exceeds ${MAX_SIGNUP_UPLOAD_BYTES} bytes: ${filePath}`);
    }
    return {
      filePath,
      resolvedPath,
      size: content.byteLength,
      content,
    };
  } finally {
    await handle.close();
  }
}

function validateUploadBatch(files: PreparedUploadFile[]): void {
  const seen = new Set<string>();
  let totalBytes = 0;

  for (const file of files) {
    if (seen.has(file.resolvedPath)) {
      throw new SulvoAccountApplicationError(`Upload file was provided more than once: ${file.filePath}`);
    }
    seen.add(file.resolvedPath);
    totalBytes += file.size;
  }

  if (totalBytes > MAX_SIGNUP_UPLOAD_TOTAL_BYTES) {
    throw new SulvoAccountApplicationError(`Upload batch exceeds ${MAX_SIGNUP_UPLOAD_TOTAL_BYTES} total bytes.`);
  }
}

function appendUploadFile(formData: FormData, field: string, file: PreparedUploadFile): void {
  // Use the bytes already read (under the same descriptor we validated) — no second
  // filesystem access that could resolve to a different file. The Uint8Array wrapper
  // is required for a sound BlobPart type (Node's Buffer<ArrayBufferLike> isn't
  // assignable directly); the transient copy is bounded by the per-file upload cap.
  const blob = new Blob([new Uint8Array(file.content)], { type: "application/octet-stream" });
  formData.append(field, blob, path.basename(file.resolvedPath));
}

function formatSignupApiError(body: unknown, status: number): string {
  const extracted = extractApiErrorMessage(body);
  if (extracted.message) return extracted.message;
  if (isRecord(body) && isRecord(body.error) && Array.isArray(body.error.validations) && body.error.validations.length > 0) {
    const messages = body.error.validations
      .map((validation) => (isRecord(validation) && typeof validation.message === "string" ? validation.message : ""))
      .filter(Boolean);
    if (messages.length > 0) return messages.join("; ");
  }
  return `Sulvo signup API returned HTTP ${status}.`;
}

function validateSignupTimeoutMs(value: number): number {
  return validateTimeoutMs(value, {
    min: 1_000,
    max: 120_000,
    label: "Sulvo signup timeout",
    makeError: (message) => new SulvoAccountApplicationError(message),
  });
}

function extractResponseData(body: unknown, context: string): Record<string, unknown> {
  if (isRecord(body) && isRecord(body.data)) return body.data;
  if (isRecord(body)) return body;
  throw new SulvoAccountApplicationError(`Sulvo signup API returned an invalid ${context} response.`);
}

function readStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new SulvoAccountApplicationError(`Sulvo signup API response is missing ${field}.`);
  return value.map((item) => String(item));
}

function normalizePassword(value: string): string {
  if (typeof value !== "string" || value.length < 6) {
    throw new SulvoAccountApplicationError("Signup password must contain at least 6 characters.");
  }
  return value;
}

function normalizeRequiredText(value: string, field: string, maxLength?: number): string {
  const text = value.trim();
  if (!text) throw new SulvoAccountApplicationError(`${field} is required.`);
  if (maxLength !== undefined && text.length > maxLength) {
    throw new SulvoAccountApplicationError(`${field} must be ${maxLength} characters or fewer.`);
  }
  return text;
}

function normalizeOptionalText(value: string | undefined): string | undefined {
  const text = value?.trim();
  return text ? text : undefined;
}

function validatePositiveNumber(value: number, field: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new SulvoAccountApplicationError(`${field} must be a positive number.`);
  return value;
}

function removeUndefined(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}

function formatStatus(status: SulvoSignupResult["status"]): string {
  return status
    .split("_")
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join(" ");
}

function formatResultFacts(result: SulvoSignupResult): string[] {
  const facts: string[] = [];
  if ("domain" in result) facts.push(`Domain: ${result.domain}`);
  if ("email" in result) facts.push(`Email: ${result.email}`);
  if ("monthlyPageviews" in result && result.monthlyPageviews !== undefined) {
    facts.push(`Monthly pageviews: ${result.monthlyPageviews}`);
  }
  if ("userId" in result && result.userId) facts.push(`User ID: ${result.userId}`);
  if ("reason" in result && result.reason) facts.push(`Reason: ${result.reason}`);
  return facts;
}

function sanitizeReflectedText(value: string, max: number = MAX_REFLECTED_TEXT): string {
  return value.replace(CONTROL_CHARS, " ").trim().slice(0, max);
}

function sanitizeOptionalReflectedText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = sanitizeReflectedText(value);
  return cleaned ? cleaned : undefined;
}

function sanitizeUserId(value: unknown): string {
  if (typeof value !== "string") {
    throw new SulvoAccountApplicationError("Sulvo signup API did not return a userId.");
  }
  const cleaned = value.replace(CONTROL_CHARS, "").replace(/\s+/g, "").slice(0, MAX_USER_ID_LENGTH);
  if (!cleaned) {
    throw new SulvoAccountApplicationError("Sulvo signup API did not return a userId.");
  }
  return cleaned;
}

function sanitizeAdsTxtLines(lines: string[]): string[] {
  return lines
    .slice(0, MAX_ADS_TXT_LINES)
    .map((line) => line.replace(CONTROL_CHARS, "").trim().slice(0, MAX_ADS_TXT_LINE_LENGTH))
    .filter((line) => line !== "");
}
