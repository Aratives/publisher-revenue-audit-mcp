import { randomUUID } from "node:crypto";

import { PACKAGE_VERSION } from "../version.js";
import { assertMutationAcknowledgement, isSupportedOnboardingContractVersion, unwrapOnboardingEnvelope } from "../contracts/onboardingV1.js";
import {
  extractApiErrorMessage,
  fetchJsonWithLimits,
  firstNonEmpty,
  isLoopbackHttp,
  isRecord,
  parseRetryAfterSeconds,
  validateTimeoutMs,
} from "./httpShared.js";

const DEFAULT_ONBOARDING_API_URL = "https://surge.sulvo.com/api/onboarding/v1";
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RESPONSE_BYTES = 1_000_000;
const MAX_TOKEN_LENGTH = 16_384;

export interface OnboardingNextAction {
  code: string;
  href: string | null;
  blockingReasonCodes: string[];
}

export interface ActivationWorkspaceStatus {
  contractVersion?: string;
  workspaceId: string;
  domain: string;
  stage: string;
  readiness: Record<string, unknown>;
  reasonCodes: string[];
  progress: { completed: number; total: number };
  nextAction: OnboardingNextAction;
  version: number;
  actionResult?: unknown;
  /** Client-generated key for retrying the preceding mutation after an ambiguous outcome. */
  idempotencyKey?: string;
  [key: string]: unknown;
}

export interface OnboardingJourney {
  mode?: "manual" | "agent";
  goal?: "demand" | "adblock_recovery";
  retagTiming?: "now" | "after_approval";
}

export interface CreateActivationWorkspaceInput {
  domain: string;
  auditArtifactId?: string;
  /** Intake decision-tree answers; retagTiming requires goal "demand". */
  journey?: OnboardingJourney;
}

export interface OnboardingClientOptions {
  apiUrl?: string;
  accessToken?: string;
  idempotencyKey?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
  fetchImpl?: typeof fetch;
  accessTokenProvider?: {
    getAccessToken(): Promise<string>;
    refreshAccessToken(): Promise<string>;
  };
}

export class OnboardingConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OnboardingConfigurationError";
  }
}

export class OnboardingRequestError extends Error {
  readonly status?: number;
  readonly code?: string;
  readonly retryAfterSeconds?: number;

  constructor(message: string, status?: number, code?: string, retryAfterSeconds?: number) {
    super(message);
    this.name = "OnboardingRequestError";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export async function createActivationWorkspace(
  input: CreateActivationWorkspaceInput,
  options: OnboardingClientOptions = {},
): Promise<ActivationWorkspaceStatus> {
  const idempotencyKey = mutationIdempotencyKey(options, "workspace");
  const created = await requestData(
    "workspaces",
    "POST",
    { domain: input.domain, ...(input.journey ? { journey: input.journey } : {}) },
    options,
    idempotencyKey,
  );
  const workspace = extractWorkspaceResource(created);
  if (input.auditArtifactId) {
    await requestData(
      `workspaces/${encodeURIComponent(workspace.workspaceId)}/audit-artifacts`,
      "POST",
      { expectedVersion: workspace.version, auditArtifactId: input.auditArtifactId },
      options,
      derivedIdempotencyKey(idempotencyKey, "audit-artifact"),
    );
  }
  return { ...(await getActivationWorkspace(workspace.workspaceId, options)), idempotencyKey };
}

export async function getActivationWorkspace(
  workspaceId: string,
  options: OnboardingClientOptions = {},
): Promise<ActivationWorkspaceStatus> {
  return requestStatus(workspaceId, options);
}

export async function invokeActivationWorkspaceAction(
  workspaceId: string,
  action: string,
  input: Record<string, unknown> = {},
  options: OnboardingClientOptions = {},
): Promise<ActivationWorkspaceStatus> {
  const id = encodeURIComponent(validateWorkspaceId(workspaceId));
  const request = actionRequest(id, action, input);
  const idempotencyKey = request.method === "POST" ? mutationIdempotencyKey(options, `action:${action}`) : undefined;
  const actionResult = await requestData(request.path, request.method, request.body, options, idempotencyKey);
  const status = await requestStatus(workspaceId, options);
  return { ...status, actionResult, ...(idempotencyKey ? { idempotencyKey } : {}) };
}

export function resolveOnboardingApiUrl(value?: string): URL {
  const configured = firstNonEmpty(value, process.env.SULVO_ONBOARDING_API_URL, DEFAULT_ONBOARDING_API_URL);
  let parsed: URL;
  try {
    parsed = new URL(configured);
  } catch {
    throw new OnboardingConfigurationError(`Invalid Sulvo onboarding API URL: ${configured}`);
  }
  if (parsed.protocol !== "https:" && !isLoopbackHttp(parsed)) {
    throw new OnboardingConfigurationError("SULVO_ONBOARDING_API_URL must use https:// outside localhost development.");
  }
  if (parsed.username || parsed.password) {
    throw new OnboardingConfigurationError("SULVO_ONBOARDING_API_URL must not contain embedded credentials.");
  }
  parsed.search = "";
  parsed.hash = "";
  if (!parsed.pathname.endsWith("/")) parsed.pathname += "/";
  return parsed;
}

async function requestData(
  path: string,
  method: "GET" | "POST",
  input: unknown,
  options: OnboardingClientOptions,
  idempotencyKey?: string,
): Promise<unknown> {
  const endpoint = new URL(path, resolveOnboardingApiUrl(options.apiUrl));
  const timeoutMs = resolveTimeoutMs(options.timeoutMs);
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  if (!Number.isInteger(maxResponseBytes) || maxResponseBytes < 1 || maxResponseBytes > 5_000_000) {
    throw new OnboardingConfigurationError("Onboarding maxResponseBytes must be an integer from 1 to 5000000.");
  }

  const request = async (token: string) => fetchJsonWithLimits({
    url: endpoint,
    method,
    headers: buildHeaders(token, idempotencyKey),
    body: input === undefined ? undefined : JSON.stringify(input),
    timeoutMs,
    maxResponseBytes,
    fetchImpl: options.fetchImpl ?? fetch,
    emptyValue: "",
    label: "Sulvo onboarding response",
    onTimeout: (ms) => new OnboardingRequestError(`Sulvo onboarding request timed out after ${ms}ms.`),
    onBodyLimit: (message) => new OnboardingRequestError(message),
    onRequestFailed: (message) => new OnboardingRequestError(`Sulvo onboarding request failed: ${message}`),
  });
  let { response, body } = await request(await resolveAccessToken(options));
  if (response.status === 401 && options.accessTokenProvider) {
    // Retry exactly once. The original idempotency key protects a mutation whose first
    // response was lost or rejected while the token was being rotated.
    ({ response, body } = await request(await options.accessTokenProvider.refreshAccessToken()));
  }

  if (!response.ok) {
    const remoteError = extractApiErrorMessage(body);
    throw new OnboardingRequestError(
      `Sulvo onboarding returned HTTP ${response.status}${remoteError.message || remoteError.code ? `: ${remoteError.message ?? remoteError.code}` : "."}`,
      response.status,
      remoteError.code,
      parseRetryAfterSeconds(response.headers.get("retry-after")),
    );
  }

  const data = unwrapOnboardingEnvelope(body);
  const contractVersion =
    (isRecord(body) ? body.contractVersion : undefined) ??
    (isRecord(data) ? data.contractVersion : undefined) ??
    (isRecord(data) && isRecord(data.workspace) ? data.workspace.contractVersion : undefined);
  if (!isSupportedOnboardingContractVersion(contractVersion)) {
    throw new OnboardingRequestError("Sulvo onboarding returned an unsupported contract version.");
  }
  if (method === "POST") {
    try {
      assertMutationAcknowledgement(data);
    } catch (error) {
      throw new OnboardingRequestError(error instanceof Error ? error.message : "Sulvo onboarding mutation acknowledgement is invalid.");
    }
  }
  return data;
}

async function requestStatus(
  workspaceId: string,
  options: OnboardingClientOptions,
): Promise<ActivationWorkspaceStatus> {
  const id = encodeURIComponent(validateWorkspaceId(workspaceId));
  return extractWorkspaceStatus(await requestData(`workspaces/${id}/status`, "GET", undefined, options));
}

function actionRequest(
  workspaceId: string,
  action: string,
  input: Record<string, unknown>,
): { path: string; method: "GET" | "POST"; body?: Record<string, unknown> } {
  const provider = input.provider;
  switch (action) {
    case "attach_audit":
      return {
        path: `workspaces/${workspaceId}/audit-artifacts`,
        method: "POST",
        body: {
          expectedVersion: requiredVersion(input),
          auditArtifactId: requiredInputString(input.auditArtifactId, "auditArtifactId", 8192),
        },
      };
    case "submit_site_for_approval":
      // Retag-after-approval journeys: request Google site approval for the bare site.
      return {
        path: `workspaces/${workspaceId}/submit-site`,
        method: "POST",
        body: { expectedVersion: requiredVersion(input) },
      };
    case "set_journey":
      return {
        path: `workspaces/${workspaceId}/journey`,
        method: "POST",
        body: { expectedVersion: requiredVersion(input), journey: requiredJourney(input) },
      };
    case "request_provider_connection":
      return {
        path: `workspaces/${workspaceId}/providers/${encodeProvider(provider)}/authorization`,
        method: "POST",
      };
    case "import_provider_units":
      return {
        path: `workspaces/${workspaceId}/providers/${encodeProvider(provider)}/import`,
        method: "POST",
        body: { expectedVersion: requiredVersion(input) },
      };
    case "save_placement_plan":
      return {
        path: `workspaces/${workspaceId}/revisions`,
        method: "POST",
        body: { expectedVersion: requiredVersion(input), payload: requiredPlacementPayload(input.payload) },
      };
    case "review_recommendations":
      return {
        path: `workspaces/${workspaceId}/recommendations`,
        method: "POST",
        body: {
          expectedVersion: requiredVersion(input),
          decisions: Array.isArray(input.decisions) ? input.decisions : [],
        },
      };
    case "map_placement_backup":
      return {
        path: `workspaces/${workspaceId}/backup-mappings`,
        method: "POST",
        body: {
          expectedVersion: requiredVersion(input),
          stablePlacementId: requiredInputString(input.stablePlacementId, "stablePlacementId"),
          provider: encodeProvider(provider),
          providerId: requiredInputString(input.providerId, "providerId"),
        },
      };
    case "get_installation":
      return { path: `workspaces/${workspaceId}/installation/instructions`, method: "GET" };
    case "verify_installation":
      return { path: `workspaces/${workspaceId}/installation/verify`, method: "POST" };
    case "lock_revision":
      return {
        path: `workspaces/${workspaceId}/revisions/${encodeURIComponent(requiredInputString(input.revisionId, "revisionId"))}/lock`,
        method: "POST",
        body: { expectedVersion: requiredVersion(input) },
      };
    case "run_preflight":
      return { path: `workspaces/${workspaceId}/preflight`, method: "POST" };
    case "verify_ownership":
      return { path: `workspaces/${workspaceId}/ownership/verify`, method: "POST" };
    case "submit_for_approval":
      return {
        path: `workspaces/${workspaceId}/submit`,
        method: "POST",
        body: {
          expectedVersion: requiredVersion(input),
          revisionId: requiredInputString(input.revisionId, "revisionId"),
        },
      };
    case "rollback":
      return {
        path: `workspaces/${workspaceId}/rollback`,
        method: "POST",
        body: typeof input.reason === "string" ? { reason: input.reason } : {},
      };
    case "get_smoke_status":
      return { path: `workspaces/${workspaceId}/smoke-status`, method: "GET" };
    default:
      throw new OnboardingConfigurationError(`Unknown onboarding action: ${action}`);
  }
}

function encodeProvider(value: unknown): string {
  if (value !== "gam" && value !== "adsense") {
    throw new OnboardingConfigurationError("Onboarding provider must be gam or adsense.");
  }
  return value;
}

function requiredJourney(input: Record<string, unknown>): OnboardingJourney {
  const journey: OnboardingJourney = {};
  if (input.mode === "manual" || input.mode === "agent") journey.mode = input.mode;
  if (input.goal === "demand" || input.goal === "adblock_recovery") journey.goal = input.goal;
  if (input.retagTiming === "now" || input.retagTiming === "after_approval") {
    journey.retagTiming = input.retagTiming;
  }
  if (!Object.keys(journey).length) {
    throw new OnboardingRequestError("set_journey requires at least one of mode, goal, retagTiming.");
  }
  return journey;
}

function requiredVersion(input: Record<string, unknown>): number {
  const value = input.expectedVersion;
  if (!Number.isInteger(value) || Number(value) < 1) {
    throw new OnboardingConfigurationError("Onboarding expectedVersion must be a positive integer.");
  }
  return Number(value);
}

function requiredInputString(value: unknown, name: string, maxLength = 512): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength || /[\r\n]/.test(value)) {
    throw new OnboardingConfigurationError(`Onboarding ${name} must be a non-empty safe string.`);
  }
  return value.trim();
}

function requiredRecord(value: unknown, name: string): Record<string, unknown> {
  if (!isRecord(value) || Array.isArray(value)) {
    throw new OnboardingConfigurationError(`Onboarding ${name} must be an object.`);
  }
  return value;
}

function requiredPlacementPayload(value: unknown): Record<string, unknown> {
  const payload = requiredRecord(value, "payload");
  if (!Array.isArray(payload.placements) || payload.placements.length < 1 || payload.placements.length > 50) {
    throw new OnboardingConfigurationError("Onboarding payload must contain from 1 to 50 placements.");
  }
  return payload;
}

async function resolveAccessToken(options: OnboardingClientOptions): Promise<string> {
  const token = options.accessTokenProvider
    ? await options.accessTokenProvider.getAccessToken()
    : firstNonEmpty(options.accessToken, process.env.SULVO_CONNECTOR_TOKEN);
  if (!token) {
    throw new OnboardingConfigurationError(
      "Sulvo onboarding requires connector authorization. Sign in first or set SULVO_CONNECTOR_TOKEN.",
    );
  }
  if (token.length > MAX_TOKEN_LENGTH || /[\r\n]/.test(token)) {
    throw new OnboardingConfigurationError("SULVO_CONNECTOR_TOKEN is invalid.");
  }
  return token;
}

function buildHeaders(token: string, idempotencyKey?: string): HeadersInit {
  const headers = new Headers({
    accept: "application/json",
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    "user-agent": `publisher-revenue-audit-mcp/${PACKAGE_VERSION}`,
    "x-sulvo-client": "publisher-revenue-audit-mcp",
    "x-sulvo-client-version": PACKAGE_VERSION,
  });
  if (idempotencyKey) {
    if (idempotencyKey.length > 128 || /[\r\n]/.test(idempotencyKey)) {
      throw new OnboardingConfigurationError("Onboarding idempotency key must be at most 128 safe characters.");
    }
    headers.set("idempotency-key", idempotencyKey);
  }
  return headers;
}

function mutationIdempotencyKey(options: OnboardingClientOptions, purpose: string): string {
  const supplied = options.idempotencyKey?.trim();
  // A key emitted to CLI/MCP output must be reusable verbatim after an ambiguous
  // result. Only a newly generated internal key receives an operation suffix.
  return supplied ? validateIdempotencyKey(supplied) : derivedIdempotencyKey(randomUUID(), purpose);
}

function derivedIdempotencyKey(base: string, purpose: string): string {
  validateIdempotencyKey(base, 96);
  const suffix = purpose.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 28);
  const key = `${base}.${suffix}`;
  if (key.length > 128) throw new OnboardingConfigurationError("Onboarding idempotency key is too long for this operation.");
  return key;
}

function validateIdempotencyKey(value: string, maxLength = 128): string {
  if (!value || value.length > maxLength || /[\r\n]/.test(value)) {
    throw new OnboardingConfigurationError(`Onboarding idempotency key must be at most ${maxLength} safe characters.`);
  }
  return value;
}

function resolveTimeoutMs(value?: number): number {
  if (value !== undefined) return validateOnboardingTimeout(value);
  const configured = process.env.SULVO_ONBOARDING_TIMEOUT_MS;
  return configured ? validateOnboardingTimeout(Number(configured)) : DEFAULT_TIMEOUT_MS;
}

function validateOnboardingTimeout(value: number): number {
  return validateTimeoutMs(value, {
    min: 1_000,
    max: 120_000,
    label: "Sulvo onboarding timeout",
    makeError: (message) => new OnboardingConfigurationError(message),
  });
}

function validateWorkspaceId(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128 || /[\r\n]/.test(trimmed)) {
    throw new OnboardingConfigurationError("Workspace id must be from 1 to 128 safe characters.");
  }
  return trimmed;
}

function extractWorkspaceResource(value: unknown): { workspaceId: string; version: number } {
  if (!isRecord(value) || typeof value.workspaceId !== "string" || !Number.isInteger(value.version)) {
    throw new OnboardingRequestError("Sulvo onboarding response did not include a valid activation workspace.");
  }
  return value as unknown as { workspaceId: string; version: number };
}

function extractWorkspaceStatus(candidate: unknown): ActivationWorkspaceStatus {
  if (
    !isRecord(candidate) ||
    typeof candidate.workspaceId !== "string" ||
    typeof candidate.domain !== "string" ||
    typeof candidate.stage !== "string" ||
    !isRecord(candidate.readiness) ||
    !Array.isArray(candidate.reasonCodes) ||
    !isProgress(candidate.progress) ||
    !isNextAction(candidate.nextAction) ||
    !Number.isInteger(candidate.version)
  ) {
    throw new OnboardingRequestError("Sulvo onboarding response did not include a valid activation workspace.");
  }
  return candidate as unknown as ActivationWorkspaceStatus;
}

function isNextAction(value: unknown): value is OnboardingNextAction {
  return (
    isRecord(value) &&
    typeof value.code === "string" &&
    (value.href === null || typeof value.href === "string") &&
    Array.isArray(value.blockingReasonCodes) &&
    value.blockingReasonCodes.every((code) => typeof code === "string")
  );
}

function isProgress(value: unknown): value is { completed: number; total: number } {
  return (
    isRecord(value) &&
    Number.isInteger(value.completed) &&
    Number.isInteger(value.total)
  );
}
