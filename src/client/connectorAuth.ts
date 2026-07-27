import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { extractApiErrorMessage, fetchJsonWithLimits, firstNonEmpty, isLoopbackHttp, isRecord } from "./httpShared.js";

const DEFAULT_AUTHORIZATION_SERVER_URL = "https://surge.sulvo.com/connector/oauth";
const DEFAULT_CLIENT_ID = "sulvo-cli";
const MAX_RESPONSE_BYTES = 64_000;
const REQUEST_TIMEOUT_MS = 30_000;
const BROWSER_LOGIN_TIMEOUT_MS = 5 * 60_000;
const LOOPBACK_REDIRECT_URI = "http://127.0.0.1:8787/callback";
const execFileAsync = promisify(execFile);

export interface ConnectorDeviceAuthorizationInput {
  clientId?: string;
  scopes?: string[];
  audience?: string;
}

export interface ConnectorDeviceAuthorizationGrant {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  expiresAt: number;
  intervalSeconds: number;
  clientId: string;
  authorizationServerUrl: string;
  tokenEndpoint?: string;
}

export interface ConnectorTokens {
  accessToken: string;
  refreshToken?: string;
  tokenType: "Bearer";
  expiresAt?: number;
  scopes: string[];
}

export interface ConnectorAuthorizationOptions {
  authorizationServerUrl?: string;
  fetchImpl?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  openBrowser?: (url: string) => Promise<void>;
  browserLoginTimeoutMs?: number;
}

export interface ConnectorBrowserAuthorizationInput extends ConnectorDeviceAuthorizationInput {}

export interface ConnectorBrowserAuthorizationGrant {
  authorizationUrl: string;
  codeVerifier: string;
  state: string;
  redirectUri: string;
  clientId: string;
  authorizationServerUrl: string;
  tokenEndpoint: string;
}

export class ConnectorAuthorizationError extends Error {
  readonly code?: string;
  readonly status?: number;

  constructor(message: string, code?: string, status?: number) {
    super(message);
    this.name = "ConnectorAuthorizationError";
    this.code = code;
    this.status = status;
  }
}

export async function beginConnectorDeviceAuthorization(
  input: ConnectorDeviceAuthorizationInput = {},
  options: ConnectorAuthorizationOptions = {},
): Promise<ConnectorDeviceAuthorizationGrant> {
  const authorizationServer = resolveAuthorizationServerUrl(options.authorizationServerUrl);
  const metadata = await discoverAuthorizationServer(authorizationServer, options.fetchImpl ?? fetch);
  const clientId = validateClientId(input.clientId ?? DEFAULT_CLIENT_ID);
  const scopes = normalizeScopes(input.scopes ?? ["onboarding:read", "onboarding:write"]);
  const body = new URLSearchParams({ client_id: clientId, scope: scopes.join(" ") });
  if (input.audience) body.set("audience", validateAudience(input.audience));

  if (!metadata.deviceAuthorizationEndpoint) {
    throw new ConnectorAuthorizationError("Authorization metadata does not advertise a device authorization endpoint.");
  }
  const result = await requestJson(metadata.deviceAuthorizationEndpoint, "POST", body, options.fetchImpl ?? fetch);
  if (!result.response.ok) throw authorizationResponseError(result.response, result.body, "Device authorization failed.");
  if (!isRecord(result.body)) throw new ConnectorAuthorizationError("Device authorization returned an invalid response.");

  const deviceCode = requiredString(result.body.device_code, "device_code");
  const userCode = requiredString(result.body.user_code, "user_code");
  const verificationUri = validateHttpsUrl(requiredString(result.body.verification_uri, "verification_uri"), "verification_uri").href;
  const verificationUriComplete =
    typeof result.body.verification_uri_complete === "string"
      ? validateHttpsUrl(result.body.verification_uri_complete, "verification_uri_complete").href
      : undefined;
  const expiresIn = boundedInteger(result.body.expires_in, "expires_in", 60, 1_800);
  const intervalSeconds =
    result.body.interval === undefined ? 5 : boundedInteger(result.body.interval, "interval", 1, 60);

  return {
    deviceCode,
    userCode,
    verificationUri,
    verificationUriComplete,
    expiresAt: Date.now() + expiresIn * 1_000,
    intervalSeconds,
    clientId,
    authorizationServerUrl: authorizationServer.href,
    tokenEndpoint: metadata.tokenEndpoint.href,
  };
}

/** Build an authorization-code + PKCE request for a loopback native-client redirect. */
export async function beginConnectorBrowserAuthorization(
  redirectUri: string,
  input: ConnectorBrowserAuthorizationInput = {},
  options: ConnectorAuthorizationOptions = {},
): Promise<ConnectorBrowserAuthorizationGrant> {
  const authorizationServer = resolveAuthorizationServerUrl(options.authorizationServerUrl);
  const metadata = await discoverAuthorizationServer(authorizationServer, options.fetchImpl ?? fetch);
  if (!metadata.authorizationEndpoint) {
    throw new ConnectorAuthorizationError("Authorization metadata does not advertise an authorization endpoint.");
  }
  const callback = validateLoopbackRedirectUri(redirectUri);
  const clientId = validateClientId(input.clientId ?? DEFAULT_CLIENT_ID);
  const scopes = normalizeScopes(input.scopes ?? ["onboarding:read", "onboarding:write"]);
  const state = randomToken(32);
  const codeVerifier = randomToken(48);
  const request = new URL(metadata.authorizationEndpoint.href);
  request.searchParams.set("response_type", "code");
  request.searchParams.set("client_id", clientId);
  request.searchParams.set("redirect_uri", callback.href);
  request.searchParams.set("scope", scopes.join(" "));
  request.searchParams.set("state", state);
  request.searchParams.set("code_challenge", pkceChallenge(codeVerifier));
  request.searchParams.set("code_challenge_method", "S256");
  if (input.audience) request.searchParams.set("audience", validateAudience(input.audience));
  return {
    authorizationUrl: request.href,
    codeVerifier,
    state,
    redirectUri: callback.href,
    clientId,
    authorizationServerUrl: authorizationServer.href,
    tokenEndpoint: metadata.tokenEndpoint.href,
  };
}

export async function exchangeConnectorBrowserAuthorization(
  grant: ConnectorBrowserAuthorizationGrant,
  code: string,
  options: ConnectorAuthorizationOptions = {},
): Promise<ConnectorTokens> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: requiredString(code, "code"),
    client_id: validateClientId(grant.clientId),
    redirect_uri: validateLoopbackRedirectUri(grant.redirectUri).href,
    code_verifier: requiredVerifier(grant.codeVerifier),
  });
  const result = await requestJson(validateHttpsUrl(grant.tokenEndpoint, "token_endpoint"), "POST", body, options.fetchImpl ?? fetch);
  if (!result.response.ok) throw authorizationResponseError(result.response, result.body, "Token exchange failed.");
  return extractTokens(result.body);
}

/**
 * Native CLI login. The loopback listener is local-only and state-bound; device
 * authorization remains available only when callers explicitly select headless mode.
 */
export async function loginWithConnectorBrowserAuthorization(
  input: ConnectorBrowserAuthorizationInput = {},
  options: ConnectorAuthorizationOptions = {},
): Promise<ConnectorTokens> {
  const server = createServer();
  const timeoutMs = options.browserLoginTimeoutMs ?? BROWSER_LOGIN_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 10 * 60_000) {
    throw new ConnectorAuthorizationError("Browser login timeout must be an integer from 1000 to 600000 milliseconds.");
  }
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(8787, "127.0.0.1", () => resolve());
    });
  } catch (error) {
    const detail = isRecord(error) && error.code === "EADDRINUSE" ? " Port 8787 is already in use." : "";
    throw new ConnectorAuthorizationError(`Could not start the local OAuth callback listener.${detail}`);
  }
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new ConnectorAuthorizationError("Could not start the local OAuth callback listener.");
  }
  try {
    const redirectUri = LOOPBACK_REDIRECT_URI;
    const grant = await beginConnectorBrowserAuthorization(redirectUri, input, options);
    const callback = await new Promise<{ code?: string; error?: string; state?: string }>((resolve, reject) => {
      const finish = (result: { code?: string; error?: string; state?: string } | Error) => {
        clearTimeout(timer);
        server.off("request", onRequest);
        if (result instanceof Error) reject(result);
        else resolve(result);
      };
      const timer = setTimeout(() => finish(new ConnectorAuthorizationError("Sulvo browser login timed out. Start login again.")), timeoutMs);
      const onRequest = (request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse) => {
        const url = new URL(request.url ?? "/", redirectUri);
        if (request.method !== "GET" || url.pathname !== "/callback") {
          response.statusCode = 404;
          response.end("Not found");
          return;
        }
        response.setHeader("content-type", "text/plain; charset=utf-8");
        response.end("Sulvo sign-in complete. You may close this window.");
        finish({ code: url.searchParams.get("code") ?? undefined, error: url.searchParams.get("error") ?? undefined, state: url.searchParams.get("state") ?? undefined });
      };
      server.on("request", onRequest);
      void openBrowser(grant.authorizationUrl, options.openBrowser).catch((error) => {
        finish(error instanceof Error ? error : new ConnectorAuthorizationError(String(error)));
      });
    });
    if (callback.state !== grant.state) throw new ConnectorAuthorizationError("Sulvo browser login state did not match. Start login again.");
    if (callback.error) throw new ConnectorAuthorizationError("Sulvo browser login was denied.", callback.error);
    if (!callback.code) throw new ConnectorAuthorizationError("Sulvo browser login did not return an authorization code.");
    return exchangeConnectorBrowserAuthorization(grant, callback.code, options);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

export async function pollConnectorDeviceAuthorization(
  grant: ConnectorDeviceAuthorizationGrant,
  options: ConnectorAuthorizationOptions = {},
): Promise<ConnectorTokens> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const authorizationServer = resolveAuthorizationServerUrl(grant.authorizationServerUrl);
  const tokenEndpoint = grant.tokenEndpoint
    ? validateHttpsUrl(grant.tokenEndpoint, "token endpoint")
    : (await discoverAuthorizationServer(authorizationServer, fetchImpl)).tokenEndpoint;
  let intervalSeconds = boundedInteger(grant.intervalSeconds, "intervalSeconds", 1, 60);

  while (Date.now() < grant.expiresAt) {
    await sleep(intervalSeconds * 1_000);
    if (Date.now() >= grant.expiresAt) break;
    const body = new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: grant.deviceCode,
      client_id: validateClientId(grant.clientId),
    });
    const result = await requestJson(tokenEndpoint, "POST", body, fetchImpl);
    if (result.response.ok) return extractTokens(result.body);

    const code = isRecord(result.body) && typeof result.body.error === "string" ? result.body.error : undefined;
    if (code === "authorization_pending") continue;
    if (code === "slow_down") {
      intervalSeconds = Math.min(60, intervalSeconds + 5);
      continue;
    }
    if (code === "access_denied") {
      throw new ConnectorAuthorizationError("Sulvo connector authorization was denied.", code, result.response.status);
    }
    if (code === "expired_token") {
      throw new ConnectorAuthorizationError("Sulvo connector authorization expired. Start login again.", code, result.response.status);
    }
    throw authorizationResponseError(result.response, result.body, "Token request failed.");
  }

  throw new ConnectorAuthorizationError("Sulvo connector authorization expired. Start login again.", "expired_token");
}

export async function refreshConnectorAuthorization(
  tokens: ConnectorTokens,
  options: ConnectorAuthorizationOptions & { clientId?: string } = {},
): Promise<ConnectorTokens> {
  if (!tokens.refreshToken || tokens.refreshToken.length > 16_384 || /[\r\n]/.test(tokens.refreshToken)) {
    throw new ConnectorAuthorizationError("Sulvo connector refresh token is missing or invalid.", "invalid_grant");
  }
  const authorizationServer = resolveAuthorizationServerUrl(options.authorizationServerUrl);
  const metadata = await discoverAuthorizationServer(authorizationServer, options.fetchImpl ?? fetch);
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: tokens.refreshToken,
    client_id: validateClientId(options.clientId ?? DEFAULT_CLIENT_ID),
  });
  const result = await requestJson(metadata.tokenEndpoint, "POST", body, options.fetchImpl ?? fetch);
  if (!result.response.ok) throw authorizationResponseError(result.response, result.body, "Token refresh failed.");
  const refreshed = extractTokens(result.body);
  if (!refreshed.refreshToken || refreshed.refreshToken === tokens.refreshToken) {
    throw new ConnectorAuthorizationError("Sulvo connector did not rotate the refresh token.", "invalid_grant");
  }
  return refreshed;
}

export function resolveAuthorizationServerUrl(value?: string): URL {
  const configured = firstNonEmpty(value, process.env.SULVO_CONNECTOR_AUTH_URL, DEFAULT_AUTHORIZATION_SERVER_URL);
  let parsed: URL;
  try {
    parsed = new URL(configured);
  } catch {
    throw new ConnectorAuthorizationError(`Invalid Sulvo connector authorization URL: ${configured}`);
  }
  if (parsed.protocol !== "https:" && !isLoopbackHttp(parsed)) {
    throw new ConnectorAuthorizationError("SULVO_CONNECTOR_AUTH_URL must use https:// outside localhost development.");
  }
  if (parsed.username || parsed.password) {
    throw new ConnectorAuthorizationError("SULVO_CONNECTOR_AUTH_URL must not contain embedded credentials.");
  }
  parsed.pathname = parsed.pathname.replace(/\/$/, "");
  parsed.search = "";
  parsed.hash = "";
  return parsed;
}

async function discoverAuthorizationServer(authorizationServer: URL, fetchImpl: typeof fetch) {
  let lastFailure: ConnectorAuthorizationError | undefined;
  for (const metadataUrl of metadataUrls(authorizationServer)) {
    const result = await requestJson(metadataUrl, "GET", undefined, fetchImpl);
    if (!result.response.ok) {
      lastFailure = authorizationResponseError(result.response, result.body, "Authorization discovery failed.");
      continue;
    }
    if (!isRecord(result.body)) throw new ConnectorAuthorizationError("Authorization discovery returned an invalid response.");
    const issuer = validateHttpsUrl(requiredString(result.body.issuer, "issuer"), "issuer");
    if (issuer.href.replace(/\/$/, "") !== authorizationServer.href.replace(/\/$/, "")) {
      throw new ConnectorAuthorizationError("Authorization metadata issuer does not match the configured server.");
    }
    return {
      tokenEndpoint: validateHttpsUrl(requiredString(result.body.token_endpoint, "token_endpoint"), "token_endpoint"),
      authorizationEndpoint: optionalHttpsUrl(result.body.authorization_endpoint, "authorization_endpoint"),
      deviceAuthorizationEndpoint: optionalHttpsUrl(result.body.device_authorization_endpoint, "device_authorization_endpoint"),
    };
  }
  throw lastFailure ?? new ConnectorAuthorizationError("Authorization discovery failed.");
}

function metadataUrls(issuer: URL): URL[] {
  const path = issuer.pathname.replace(/\/$/, "");
  const base = `${issuer.protocol}//${issuer.host}`;
  return [...new Map([
    new URL(`/.well-known/oauth-authorization-server${path}`, base),
    new URL(`/.well-known/openid-configuration${path}`, base),
    // Compatibility for the original connector endpoint while staged issuers migrate.
    new URL(".well-known/oauth-authorization-server", `${issuer.href.replace(/\/$/, "")}/`),
  ].map((url) => [url.href, url])).values()];
}

async function requestJson(url: URL, method: "GET" | "POST", body: URLSearchParams | undefined, fetchImpl: typeof fetch) {
  return fetchJsonWithLimits({
    url,
    method,
    headers: body
      ? { accept: "application/json", "content-type": "application/x-www-form-urlencoded" }
      : { accept: "application/json" },
    body: body?.toString(),
    timeoutMs: REQUEST_TIMEOUT_MS,
    maxResponseBytes: MAX_RESPONSE_BYTES,
    fetchImpl,
    emptyValue: "",
    label: "Sulvo connector authorization response",
    onTimeout: (ms) => new ConnectorAuthorizationError(`Sulvo connector authorization timed out after ${ms}ms.`),
    onBodyLimit: (message) => new ConnectorAuthorizationError(message),
    onRequestFailed: (message) => new ConnectorAuthorizationError(`Sulvo connector authorization failed: ${message}`),
  });
}

function extractTokens(value: unknown): ConnectorTokens {
  if (!isRecord(value)) throw new ConnectorAuthorizationError("Token endpoint returned an invalid response.");
  const accessToken = requiredString(value.access_token, "access_token");
  if (accessToken.length > 16_384 || /[\r\n]/.test(accessToken)) {
    throw new ConnectorAuthorizationError("Token endpoint returned an invalid access token.");
  }
  const tokenType = requiredString(value.token_type, "token_type");
  if (tokenType.toLowerCase() !== "bearer") throw new ConnectorAuthorizationError("Token endpoint returned an unsupported token type.");
  const refreshToken = typeof value.refresh_token === "string" ? value.refresh_token : undefined;
  const expiresIn = value.expires_in === undefined ? undefined : boundedInteger(value.expires_in, "expires_in", 1, 86_400);
  return {
    accessToken,
    refreshToken,
    tokenType: "Bearer",
    expiresAt: expiresIn ? Date.now() + expiresIn * 1_000 : undefined,
    scopes: typeof value.scope === "string" ? normalizeScopes(value.scope.split(/\s+/)) : [],
  };
}

function authorizationResponseError(response: Response, body: unknown, fallback: string): ConnectorAuthorizationError {
  const extracted = extractApiErrorMessage(body);
  const oauthCode = isRecord(body) && typeof body.error === "string" ? body.error : extracted.code;
  return new ConnectorAuthorizationError(
    `${fallback} HTTP ${response.status}${extracted.message ? `: ${extracted.message}` : "."}`,
    oauthCode,
    response.status,
  );
}

function validateHttpsUrl(value: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ConnectorAuthorizationError(`${label} is not a valid URL.`);
  }
  if (parsed.protocol !== "https:" && !isLoopbackHttp(parsed)) {
    throw new ConnectorAuthorizationError(`${label} must use https:// outside localhost development.`);
  }
  if (parsed.username || parsed.password) throw new ConnectorAuthorizationError(`${label} must not contain credentials.`);
  return parsed;
}

function optionalHttpsUrl(value: unknown, label: string): URL | undefined {
  return value === undefined ? undefined : validateHttpsUrl(requiredString(value, label), label);
}

function validateLoopbackRedirectUri(value: string): URL {
  const parsed = validateHttpsUrl(value, "redirect_uri");
  if (!isLoopbackHttp(parsed) || parsed.search || parsed.hash || parsed.username || parsed.password) {
    throw new ConnectorAuthorizationError("redirect_uri must be an exact http://127.0.0.1, localhost, or ::1 loopback callback without credentials, query, or fragment.");
  }
  return parsed;
}

function randomToken(bytes: number): string {
  return randomBytes(bytes).toString("base64url");
}

function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function requiredVerifier(value: string): string {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(value)) throw new ConnectorAuthorizationError("Connector PKCE verifier is invalid.");
  return value;
}

async function openBrowser(url: string, injected?: (url: string) => Promise<void>): Promise<void> {
  if (injected) return injected(url);
  const command = process.platform === "win32"
    ? { file: "rundll32.exe", args: ["url.dll,FileProtocolHandler", url] }
    : process.platform === "darwin"
      ? { file: "open", args: [url] }
      : { file: "xdg-open", args: [url] };
  try {
    await execFileAsync(command.file, command.args, { windowsHide: true, timeout: 15_000 });
  } catch {
    throw new ConnectorAuthorizationError(`Could not open a browser. Open this URL manually: ${url}`);
  }
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ConnectorAuthorizationError(`Authorization response is missing ${field}.`);
  }
  return value.trim();
}

function boundedInteger(value: unknown, field: string, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new ConnectorAuthorizationError(`Authorization response ${field} must be an integer from ${min} to ${max}.`);
  }
  return parsed;
}

function validateClientId(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512 || /[\r\n]/.test(trimmed)) {
    throw new ConnectorAuthorizationError("Connector client id is invalid.");
  }
  return trimmed;
}

function validateAudience(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 256 || /[\r\n]/.test(trimmed)) {
    throw new ConnectorAuthorizationError("Connector audience is invalid.");
  }
  return trimmed;
}

function normalizeScopes(scopes: string[]): string[] {
  const normalized = [...new Set(scopes.map((scope) => scope.trim()).filter(Boolean))];
  if (normalized.length === 0 || normalized.length > 16 || normalized.some((scope) => !/^[a-z][a-z0-9:_-]{0,63}$/.test(scope))) {
    throw new ConnectorAuthorizationError("Connector scopes are invalid.");
  }
  return normalized;
}
