import { createHash, randomBytes } from "node:crypto";

import type { Response } from "express";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import {
  AccessDeniedError,
  InvalidGrantError,
  InvalidRequestError,
  InvalidTargetError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";

import { fetchJsonWithLimits, isRecord } from "../client/httpShared.js";

import {
  ACCESS_TOKEN_PREFIX,
  decryptSecret,
  encryptSecret,
  nowSeconds,
  type AuthorizationCodeRecord,
  type OAuthStore,
  type StoredCredential,
} from "./oauthStore.js";

/** Retained for callers that still validate raw approved API keys. */
export type SulvoApiKeyValidator = (apiKey: string) => Promise<boolean>;

export interface SulvoOAuthProviderOptions {
  store: OAuthStore;
  connectorAuthorizationServerUrl: URL;
  connectorClientId: string;
  connectorRedirectUrl: URL;
  connectorAudience?: string;
  accountResourceUrl?: URL;
  fetchImpl?: typeof fetch;
  accessTokenTtlSeconds?: number;
  refreshTokenTtlSeconds?: number;
  authorizationCodeTtlSeconds?: number;
  pendingLoginTtlSeconds?: number;
}

interface ConnectorTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  scopes: string[];
  subject: string;
  accountId: string;
}

const DEFAULT_ACCESS_TTL = 15 * 60;
const DEFAULT_REFRESH_TTL = 30 * 24 * 3600;
const DEFAULT_CODE_TTL = 300;
const DEFAULT_PENDING_TTL = 600;
const DEFAULT_AUDIENCE = "onboarding-api";
const CONNECTOR_SCOPES = new Set(["onboarding:read", "onboarding:write"]);

function token(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/**
 * OAuth server facade for MCP clients, federated to Surge browser consent. The bearer
 * issued to an MCP client is local; the underlying Surge grant is encrypted in the
 * OAuth store and exposed to onboarding tools only as AuthInfo.extra.connectorToken.
 */
export class SulvoOAuthProvider implements OAuthServerProvider {
  private readonly store: OAuthStore;
  private readonly authorizationServerUrl: URL;
  private readonly connectorClientId: string;
  private readonly connectorRedirectUrl: URL;
  private readonly connectorAudience: string;
  private readonly accountResource: string;
  private readonly fetchImpl: typeof fetch;
  private readonly accessTtl: number;
  private readonly refreshTtl: number;
  private readonly codeTtl: number;
  private readonly pendingTtl: number;

  constructor(options: SulvoOAuthProviderOptions) {
    this.store = options.store;
    this.authorizationServerUrl = secureBaseUrl(options.connectorAuthorizationServerUrl, "connector authorization server");
    this.connectorClientId = nonEmpty(options.connectorClientId, "connector client id");
    this.connectorRedirectUrl = secureUrl(options.connectorRedirectUrl, "connector redirect URL");
    this.connectorAudience = options.connectorAudience ?? DEFAULT_AUDIENCE;
    this.accountResource = secureUrl(options.accountResourceUrl ?? new URL("/mcp", this.connectorRedirectUrl), "account resource").href;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.accessTtl = options.accessTokenTtlSeconds ?? DEFAULT_ACCESS_TTL;
    this.refreshTtl = options.refreshTokenTtlSeconds ?? DEFAULT_REFRESH_TTL;
    this.codeTtl = options.authorizationCodeTtlSeconds ?? DEFAULT_CODE_TTL;
    this.pendingTtl = options.pendingLoginTtlSeconds ?? DEFAULT_PENDING_TTL;
  }

  get callbackPath(): string {
    return this.connectorRedirectUrl.pathname;
  }

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: (clientId) => this.store.getClient(clientId),
      registerClient: (client) => this.store.registerClient(client as OAuthClientInformationFull),
    };
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    if (!params.codeChallenge || !/^[A-Za-z0-9_-]{43}$/.test(params.codeChallenge)) {
      throw new InvalidRequestError("A valid S256 code_challenge is required.");
    }
    const resource = params.resource?.href ?? this.accountResource;
    const scopes = this.scopesForResource(resource, params.scopes);
    const state = token();
    const connectorCodeVerifier = token();
    await this.store.savePending(state, {
      clientId: client.client_id,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      state: params.state,
      scopes,
      resource,
      connectorCodeVerifier,
      expiresAt: nowSeconds() + this.pendingTtl,
      failedAttempts: 0,
    });

    const redirect = new URL("authorize", withTrailingSlash(this.authorizationServerUrl));
    redirect.searchParams.set("response_type", "code");
    redirect.searchParams.set("client_id", this.connectorClientId);
    redirect.searchParams.set("redirect_uri", this.connectorRedirectUrl.href);
    redirect.searchParams.set("code_challenge", pkceChallenge(connectorCodeVerifier));
    redirect.searchParams.set("code_challenge_method", "S256");
    redirect.searchParams.set("scope", scopes.join(" "));
    redirect.searchParams.set("audience", this.connectorAudience);
    redirect.searchParams.set("state", state);
    res.redirect(302, redirect.href);
  }

  /** Complete Surge's browser callback and redirect the original MCP client. */
  async completeConnectorAuthorization(input: {
    state?: string;
    code?: string;
    error?: string;
    errorDescription?: string;
  }): Promise<{ redirectTo: string }> {
    const state = input.state?.trim();
    if (!state) throw new AccessDeniedError("Connector authorization state is missing.");
    const pending = await this.store.consumePending(state);
    if (!pending) throw new AccessDeniedError("Connector authorization has expired. Start again.");

    if (input.error) {
      return { redirectTo: oauthErrorRedirect(pending.redirectUri, pending.state, input.error, input.errorDescription) };
    }
    if (!input.code || !pending.connectorCodeVerifier) {
      throw new AccessDeniedError("Connector authorization code is missing.");
    }

    const connector = await this.exchangeConnectorCode(input.code, pending.connectorCodeVerifier, pending.scopes);
    const code = token();
    await this.store.saveCode(code, {
      clientId: pending.clientId,
      redirectUri: pending.redirectUri,
      codeChallenge: pending.codeChallenge,
      scopes: connector.scopes,
      resource: pending.resource,
      expiresAt: nowSeconds() + this.codeTtl,
      credential: connectorCredential(connector),
    });

    const redirect = new URL(pending.redirectUri);
    redirect.searchParams.set("code", code);
    if (pending.state !== undefined) redirect.searchParams.set("state", pending.state);
    return { redirectTo: redirect.href };
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    return (await this.requireCode(client, authorizationCode)).codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    const record = await this.requireCode(client, authorizationCode);
    if (redirectUri !== record.redirectUri) throw new InvalidGrantError("redirect_uri does not match the authorization request.");
    if (resource && resource.href !== (record.resource ?? this.accountResource)) {
      throw new InvalidGrantError("resource does not match the authorization request.");
    }
    this.scopesForResource(record.resource ?? this.accountResource, record.scopes);
    const issued = await this.issueTokens(record.clientId, record.scopes, record.credential, record.resource ?? this.accountResource);
    let consumed: AuthorizationCodeRecord | undefined;
    try {
      consumed = await this.store.consumeCode(authorizationCode);
    } catch (error) {
      await this.deleteIssuedTokens(issued);
      throw error;
    }
    if (!consumed) {
      await this.deleteIssuedTokens(issued);
      throw new InvalidGrantError("Authorization code has already been used.");
    }
    return issued;
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL,
  ): Promise<OAuthTokens> {
    const record = await this.store.getRefreshToken(refreshToken);
    if (!record || record.clientId !== client.client_id || record.expiresAt < nowSeconds()) {
      throw new InvalidGrantError("Invalid or expired refresh token.");
    }
    if (resource && resource.href !== (record.resource ?? this.accountResource)) {
      throw new InvalidGrantError("resource does not match the original grant.");
    }
    if (scopes?.some((scope) => !record.scopes.includes(scope) || !CONNECTOR_SCOPES.has(scope))) {
      throw new InvalidRequestError("Refresh scopes must be a subset of the original grant.");
    }
    const granted = scopes?.length ? [...new Set(scopes)] : record.scopes;
    this.scopesForResource(record.resource ?? this.accountResource, granted);
    const consumed = await this.store.consumeRefreshToken(refreshToken);
    if (!consumed) throw new InvalidGrantError("Refresh token has already been used.");

    let credential = consumed.credential;
    let identityChanged = false;
    try {
      if (credential.encryptedConnectorRefreshToken) {
        const refreshed = await this.refreshConnectorGrant(
          decryptSecret(credential.encryptedConnectorRefreshToken),
          granted,
        );
        if (
          refreshed.subject !== credential.connectorSubject ||
          refreshed.accountId !== credential.connectorAccountId
        ) {
          // Identity drift on a rotated grant is a security anomaly: fall through to the catch and
          // invalidate the grant cleanly rather than restoring a token bound to a shifted identity.
          identityChanged = true;
          throw new InvalidGrantError("Sulvo connector identity changed during refresh.");
        }
        // The upstream refresh already rotated (and thereby spent) the previous connector refresh
        // token, so bind the local refresh token to the freshly rotated credential BEFORE any later
        // step can fail. If issueTokens then throws, the catch restores a token referencing the
        // still-usable (new) upstream refresh token, so a retry can succeed instead of bricking the
        // grant on the already-spent old one.
        credential = connectorCredential(refreshed);
      }
      return await this.issueTokens(record.clientId, granted, credential, record.resource);
    } catch (error) {
      // On identity drift the previous upstream token is spent and the new identity is untrusted, so
      // leave the local refresh token consumed (invalidate cleanly → clean re-auth). Otherwise restore
      // it bound to `credential`, which now references a usable upstream refresh token, so the client
      // can retry.
      if (!identityChanged) {
        await this.store
          .saveRefreshToken(refreshToken, { ...consumed, credential })
          .catch(() => undefined);
      }
      throw error;
    }
  }

  async verifyAccessToken(accessToken: string): Promise<AuthInfo> {
    const record = await this.store.getAccessToken(accessToken);
    if (!record) throw new InvalidTokenError("Access token is invalid or expired.");
    if (record.resource && record.resource !== this.accountResource) {
      throw new InvalidTokenError("Access token is not valid for the account MCP resource.");
    }
    const extra: Record<string, string> = {};
    if (record.credential.encryptedSulvoKey) {
      extra.sulvoApiKey = decryptSecret(record.credential.encryptedSulvoKey);
    } else if (
      record.credential.encryptedConnectorToken &&
      record.credential.connectorSubject &&
      record.credential.connectorAccountId
    ) {
      if ((record.credential.connectorExpiresAt ?? 0) <= nowSeconds()) {
        throw new InvalidTokenError("Connector access token is expired.");
      }
      extra.connectorToken = decryptSecret(record.credential.encryptedConnectorToken);
      extra.connectorSubject = record.credential.connectorSubject;
      extra.connectorAccountId = record.credential.connectorAccountId;
    } else {
      throw new InvalidTokenError("Access token credential is invalid.");
    }
    return {
      token: accessToken,
      clientId: record.clientId,
      scopes: record.scopes,
      expiresAt: record.expiresAt,
      resource: new URL(record.resource ?? this.accountResource),
      extra,
    };
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const access = await this.store.getAccessToken(request.token);
    if (access) {
      if (access.clientId === client.client_id) await this.store.deleteAccessToken(request.token);
      return;
    }
    const refresh = await this.store.getRefreshToken(request.token);
    if (refresh?.clientId === client.client_id) await this.store.deleteRefreshToken(request.token);
  }

  private async requireCode(client: OAuthClientInformationFull, code: string): Promise<AuthorizationCodeRecord> {
    const record = await this.store.peekCode(code);
    if (!record || record.clientId !== client.client_id) throw new InvalidGrantError("Authorization code is invalid or expired.");
    return record;
  }

  private scopesForResource(resource: string, scopes: string[] | undefined): string[] {
    if (resource !== this.accountResource) {
      throw new InvalidTargetError("resource does not identify the account MCP server.");
    }
    return normalizeScopes(scopes);
  }

  private async exchangeConnectorCode(code: string, verifier: string, requestedScopes: string[]): Promise<ConnectorTokens> {
    return this.connectorTokenRequest(
      new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: this.connectorClientId,
        redirect_uri: this.connectorRedirectUrl.href,
        code_verifier: verifier,
        audience: this.connectorAudience,
      }),
      requestedScopes,
    );
  }

  private async refreshConnectorGrant(refreshToken: string, scopes: string[]): Promise<ConnectorTokens> {
    return this.connectorTokenRequest(
      new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: this.connectorClientId,
        scope: scopes.join(" "),
      }),
      scopes,
      refreshToken,
    );
  }

  private async connectorTokenRequest(
    body: URLSearchParams,
    requestedScopes: string[],
    previousRefreshToken?: string,
  ): Promise<ConnectorTokens> {
    const endpoint = new URL("token", withTrailingSlash(this.authorizationServerUrl));
    const { response, body: value } = await fetchJsonWithLimits({
      url: endpoint,
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      timeoutMs: 15_000,
      maxResponseBytes: 64_000,
      fetchImpl: this.fetchImpl,
      emptyValue: undefined,
      label: "Sulvo connector token response",
      onTimeout: () => new AccessDeniedError("Sulvo connector token exchange timed out."),
      onBodyLimit: () => new AccessDeniedError("Sulvo connector token response was too large."),
      onRequestFailed: () => new AccessDeniedError("Sulvo connector token exchange failed."),
    });
    if (!response.ok || !isRecord(value)) throw new AccessDeniedError("Sulvo connector token exchange was rejected.");
    const accessToken = requiredToken(value.access_token, "access token");
    const refreshToken = typeof value.refresh_token === "string" ? requiredToken(value.refresh_token, "refresh token") : undefined;
    if (previousRefreshToken && (!refreshToken || refreshToken === previousRefreshToken)) {
      throw new InvalidGrantError("Sulvo connector did not rotate the refresh token.");
    }
    const scopes = normalizeScopes(typeof value.scope === "string" ? value.scope.split(/\s+/) : requestedScopes);
    if (requestedScopes.some((scope) => !scopes.includes(scope))) {
      throw new AccessDeniedError("Sulvo connector did not grant the requested scope.");
    }
    if (scopes.some((scope) => !requestedScopes.includes(scope))) {
      throw new AccessDeniedError("Sulvo connector granted an unexpected scope.");
    }
    const expiresIn = Number(value.expires_in);
    if (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > 86_400) {
      throw new AccessDeniedError("Sulvo connector returned an invalid token lifetime.");
    }
    const identity = connectorIdentity(accessToken);
    return {
      accessToken,
      refreshToken,
      scopes,
      subject: identity.subject,
      accountId: identity.accountId,
      expiresAt: Math.min(nowSeconds() + expiresIn, identity.expiresAt ?? Number.MAX_SAFE_INTEGER),
    };
  }

  private async issueTokens(
    clientId: string,
    scopes: string[],
    credential: StoredCredential,
    resource: string | undefined,
  ): Promise<OAuthTokens> {
    const connectorTtl = credential.connectorExpiresAt ? credential.connectorExpiresAt - nowSeconds() : this.accessTtl;
    const accessTtl = Math.min(this.accessTtl, connectorTtl);
    if (accessTtl <= 0) throw new InvalidGrantError("Connector access token is expired.");
    const accessToken = ACCESS_TOKEN_PREFIX + token();
    const refreshToken = token();
    await this.store.saveAccessToken(accessToken, {
      clientId,
      scopes,
      resource,
      credential,
      expiresAt: nowSeconds() + accessTtl,
    });
    try {
      await this.store.saveRefreshToken(refreshToken, {
        clientId,
        scopes,
        resource,
        credential,
        expiresAt: nowSeconds() + this.refreshTtl,
      });
    } catch (error) {
      await this.store.deleteAccessToken(accessToken).catch(() => undefined);
      throw error;
    }
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: accessTtl,
      refresh_token: refreshToken,
      scope: scopes.join(" "),
    };
  }

  private async deleteIssuedTokens(tokens: OAuthTokens): Promise<void> {
    await Promise.allSettled([
      this.store.deleteAccessToken(tokens.access_token),
      tokens.refresh_token ? this.store.deleteRefreshToken(tokens.refresh_token) : Promise.resolve(),
    ]);
  }
}

function connectorCredential(tokens: ConnectorTokens): StoredCredential {
  return {
    encryptedConnectorToken: encryptSecret(tokens.accessToken),
    encryptedConnectorRefreshToken: tokens.refreshToken ? encryptSecret(tokens.refreshToken) : undefined,
    connectorSubject: tokens.subject,
    connectorAccountId: tokens.accountId,
    connectorExpiresAt: tokens.expiresAt,
  };
}

function connectorIdentity(accessToken: string): { subject: string; accountId: string; expiresAt?: number } {
  const payloadPart = accessToken.split(".")[1];
  if (!payloadPart) throw new AccessDeniedError("Sulvo connector access token has no identity claims.");
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new AccessDeniedError("Sulvo connector access token has invalid identity claims.");
  }
  if (typeof payload.sub !== "string" || !payload.sub || typeof payload.accountId !== "string" || !payload.accountId) {
    throw new AccessDeniedError("Sulvo connector access token is missing identity claims.");
  }
  return {
    subject: payload.sub,
    accountId: payload.accountId,
    expiresAt: typeof payload.exp === "number" ? payload.exp : undefined,
  };
}

function normalizeScopes(scopes: string[] | undefined): string[] {
  const normalized = [...new Set((scopes?.length ? scopes : ["onboarding:read"]).map((scope) => scope.trim()).filter(Boolean))];
  if (normalized.some((scope) => !CONNECTOR_SCOPES.has(scope))) throw new InvalidRequestError("Unsupported connector scope.");
  return normalized;
}

function requiredToken(value: unknown, label: string): string {
  if (typeof value !== "string" || !value || value.length > 16_384 || /[\r\n]/.test(value)) {
    throw new AccessDeniedError(`Sulvo connector returned an invalid ${label}.`);
  }
  return value;
}

function nonEmpty(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048 || /[\r\n]/.test(trimmed)) throw new Error(`Invalid ${label}.`);
  return trimmed;
}

function secureBaseUrl(input: URL, label: string): URL {
  const url = secureUrl(input, label);
  url.search = "";
  url.hash = "";
  url.pathname = url.pathname.replace(/\/$/, "");
  return url;
}

function secureUrl(input: URL, label: string): URL {
  const url = new URL(input.href);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) throw new Error(`${label} must use HTTPS outside localhost.`);
  if (url.username || url.password) throw new Error(`${label} must not contain credentials.`);
  return url;
}

function withTrailingSlash(url: URL): URL {
  const copy = new URL(url.href);
  if (!copy.pathname.endsWith("/")) copy.pathname += "/";
  return copy;
}

function oauthErrorRedirect(redirectUri: string, state: string | undefined, error: string, description?: string): string {
  const redirect = new URL(redirectUri);
  redirect.searchParams.set("error", /^[a-z_]+$/.test(error) ? error : "access_denied");
  if (description) redirect.searchParams.set("error_description", description.slice(0, 512));
  if (state !== undefined) redirect.searchParams.set("state", state);
  return redirect.href;
}
