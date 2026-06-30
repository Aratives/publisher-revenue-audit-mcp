import { randomBytes } from "node:crypto";

import type { Response } from "express";
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from "@modelcontextprotocol/sdk/server/auth/provider.js";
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
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";

import {
  ACCESS_TOKEN_PREFIX,
  decryptSecret,
  encryptSecret,
  nowSeconds,
  type AuthorizationCodeRecord,
  type OAuthStore,
} from "./oauthStore.js";

/** Validates that a Sulvo API key authenticates (resolves to a real account). */
export type SulvoApiKeyValidator = (apiKey: string) => Promise<boolean>;

export interface SulvoOAuthProviderOptions {
  store: OAuthStore;
  validateSulvoApiKey: SulvoApiKeyValidator;
  /** Path of the interactive login POST handler that completes authorize(). */
  loginPath?: string;
  accessTokenTtlSeconds?: number;
  refreshTokenTtlSeconds?: number;
  authorizationCodeTtlSeconds?: number;
  pendingLoginTtlSeconds?: number;
}

const DEFAULT_ACCESS_TTL = 3600; // 1h
const DEFAULT_REFRESH_TTL = 30 * 24 * 3600; // 30d
const DEFAULT_CODE_TTL = 300; // 5m
const DEFAULT_PENDING_TTL = 600; // 10m
const MAX_LOGIN_ATTEMPTS = 5; // wrong-key attempts before a ticket is burned

function token(): string {
  return randomBytes(32).toString("base64url");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Self-contained OAuth 2.1 authorization server for the hosted MCP. The user proves
 * Sulvo identity once via a one-time API-key exchange on authorize(); the issued
 * access/refresh tokens carry the (encrypted) key, which verifyAccessToken() returns
 * to the tool handlers via AuthInfo.extra.sulvoApiKey. The SDK's router handles PKCE,
 * DCR, and the metadata/token endpoints; this class supplies the authorization logic.
 */
export class SulvoOAuthProvider implements OAuthServerProvider {
  private readonly store: OAuthStore;
  private readonly validateSulvoApiKey: SulvoApiKeyValidator;
  /** Public so the HTTP app mounts the login route at the same path the form posts to. */
  readonly loginPath: string;
  private readonly accessTtl: number;
  private readonly refreshTtl: number;
  private readonly codeTtl: number;
  private readonly pendingTtl: number;

  constructor(options: SulvoOAuthProviderOptions) {
    this.store = options.store;
    this.validateSulvoApiKey = options.validateSulvoApiKey;
    this.loginPath = options.loginPath ?? "/sulvo-login";
    this.accessTtl = options.accessTokenTtlSeconds ?? DEFAULT_ACCESS_TTL;
    this.refreshTtl = options.refreshTokenTtlSeconds ?? DEFAULT_REFRESH_TTL;
    this.codeTtl = options.authorizationCodeTtlSeconds ?? DEFAULT_CODE_TTL;
    this.pendingTtl = options.pendingLoginTtlSeconds ?? DEFAULT_PENDING_TTL;
  }

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: (clientId) => this.store.getClient(clientId),
      // The SDK's register handler has already assigned client_id/secret before this
      // is called (the Omit in the type is misleading), so we just persist it.
      registerClient: (client) => this.store.registerClient(client as OAuthClientInformationFull),
    };
  }

  /**
   * GET /authorize → render the one-time Sulvo-key login form. The OAuth params are
   * stashed server-side behind a random ticket so nothing is trusted back from the form.
   */
  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    // Make the PKCE binding self-enforcing rather than trusting the SDK schema alone:
    // a present, well-formed S256 challenge (base64url SHA-256 = 43 chars) is required.
    if (!params.codeChallenge || params.codeChallenge.length < 43) {
      throw new InvalidRequestError("A valid S256 code_challenge is required.");
    }
    const ticket = token();
    await this.store.savePending(ticket, {
      clientId: client.client_id,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      state: params.state,
      scopes: params.scopes ?? [],
      resource: params.resource?.href,
      expiresAt: nowSeconds() + this.pendingTtl,
      failedAttempts: 0,
    });
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.send(this.renderLogin(ticket));
  }

  /** Render (or re-render on error) the login form. */
  renderLogin(ticket: string, error?: string): string {
    const errorBlock = error ? `<p class="err">${escapeHtml(error)}</p>` : "";
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect Sulvo</title><style>
body{font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;color:#111}
label{display:block;margin:1rem 0 .25rem;font-weight:600}
input{width:100%;padding:.6rem;border:1px solid #ccc;border-radius:.4rem;font-size:1rem}
button{margin-top:1rem;padding:.6rem 1rem;border:0;border-radius:.4rem;background:#111;color:#fff;font-size:1rem;cursor:pointer}
.err{color:#b00;font-weight:600}.hint{color:#555;font-size:.9rem}a{color:#2563eb}
</style></head><body>
<h1>Connect your Sulvo account</h1>
<p class="hint">Paste your Sulvo API key — get it from <a href="https://surge.sulvo.com/account?tab=api_key" target="_blank" rel="noopener noreferrer">Account → API key</a> in the Sulvo dashboard. It is used to authorize this connection and is stored encrypted; you only enter it once.</p>
${errorBlock}
<form method="post" action="${escapeHtml(this.loginPath)}">
<input type="hidden" name="ticket" value="${escapeHtml(ticket)}">
<label for="k">Sulvo API key</label>
<input id="k" name="sulvoApiKey" type="password" autocomplete="off" autofocus required>
<button type="submit">Connect</button>
</form></body></html>`;
  }

  /**
   * POST {loginPath} → validate the key and mint an authorization code. Returns the
   * redirect URL (back to the OAuth client) on success; throws AccessDeniedError if the
   * key does not authenticate (the route re-renders the form so the user can retry).
   */
  async completeInteractiveLogin(ticket: string, sulvoApiKey: string): Promise<{ redirectTo: string }> {
    const pending = await this.store.peekPending(ticket);
    if (!pending) throw new AccessDeniedError("This login link has expired. Start the connection again.");

    const key = (sulvoApiKey ?? "").trim();
    if (!key || !(await this.validateSulvoApiKey(key))) {
      // Cap wrong-key attempts per ticket so one ticket can't back an unlimited
      // key-guessing / upstream-amplification loop; burn the ticket once exceeded.
      // The increment is atomic in the store so a shared backend can't lose updates
      // (a read-modify-write here would let concurrent guesses race past the cap).
      const failedAttempts = await this.store.incrementPendingFailedAttempts(ticket);
      if (failedAttempts === undefined || failedAttempts >= MAX_LOGIN_ATTEMPTS) {
        await this.store.deletePending(ticket);
        throw new AccessDeniedError("Too many attempts. Start the connection again.");
      }
      throw new AccessDeniedError(
        "That Sulvo API key was not accepted, or this Sulvo account is not approved for connector access. " +
          "Check the key and confirm your Sulvo account is approved, then try again.",
      );
    }

    const code = token();
    await this.store.saveCode(code, {
      clientId: pending.clientId,
      redirectUri: pending.redirectUri,
      codeChallenge: pending.codeChallenge,
      scopes: pending.scopes,
      resource: pending.resource,
      encryptedSulvoKey: encryptSecret(key),
      expiresAt: nowSeconds() + this.codeTtl,
    });
    await this.store.deletePending(ticket);

    const redirect = new URL(pending.redirectUri);
    redirect.searchParams.set("code", code);
    if (pending.state !== undefined) redirect.searchParams.set("state", pending.state);
    return { redirectTo: redirect.href };
  }

  async challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
  ): Promise<string> {
    return (await this.requireCode(client, authorizationCode)).codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    // PKCE is verified by the SDK (via challengeForAuthorizationCode) before this runs.
    // Pre-check client (so a wrong client can't burn a victim's code), then redeem via
    // the atomic consume so single-use holds even on a future async/shared store.
    const record = await this.requireCode(client, authorizationCode);
    // redirect_uri is bound at authorize time, so the token request must present a
    // matching one (an omitted redirect_uri is rejected, not silently accepted).
    if (redirectUri !== record.redirectUri) {
      throw new InvalidGrantError("redirect_uri does not match the authorization request.");
    }
    if (resource && record.resource && resource.href !== record.resource) {
      throw new InvalidGrantError("resource does not match the authorization request.");
    }
    if (!(await this.store.consumeCode(authorizationCode))) {
      throw new InvalidGrantError("Authorization code has already been used.");
    }
    return this.issueTokens(record.clientId, record.scopes, record.encryptedSulvoKey, record.resource);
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
    if (resource && record.resource && resource.href !== record.resource) {
      throw new InvalidGrantError("resource does not match the original grant.");
    }
    // Rotate: a refresh token is single-use. The atomic consume is the single-use
    // guarantee (holds on the shared/async store); narrowing scopes is allowed, widening is not.
    if (!(await this.store.consumeRefreshToken(refreshToken))) {
      throw new InvalidGrantError("Refresh token has already been used.");
    }
    const granted = scopes && scopes.length ? scopes.filter((s) => record.scopes.includes(s)) : record.scopes;
    return this.issueTokens(record.clientId, granted, record.encryptedSulvoKey, record.resource);
  }

  async verifyAccessToken(accessToken: string): Promise<AuthInfo> {
    const record = await this.store.getAccessToken(accessToken);
    if (!record) throw new InvalidTokenError("Access token is invalid or expired.");
    return {
      token: accessToken,
      clientId: record.clientId,
      scopes: record.scopes,
      expiresAt: record.expiresAt,
      resource: record.resource ? new URL(record.resource) : undefined,
      // Delivered to tool handlers as extra.authInfo.extra.sulvoApiKey.
      extra: { sulvoApiKey: decryptSecret(record.encryptedSulvoKey) },
    };
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    // RFC 7009: only the client a token was issued to may revoke it (don't let one
    // client revoke another's token). Unknown tokens are a silent no-op.
    const access = await this.store.getAccessToken(request.token);
    if (access) {
      if (access.clientId === client.client_id) await this.store.deleteAccessToken(request.token);
      return;
    }
    const refresh = await this.store.getRefreshToken(request.token);
    if (refresh && refresh.clientId === client.client_id) await this.store.deleteRefreshToken(request.token);
  }

  private async requireCode(client: OAuthClientInformationFull, code: string): Promise<AuthorizationCodeRecord> {
    const record = await this.store.peekCode(code);
    if (!record || record.clientId !== client.client_id) {
      throw new InvalidGrantError("Authorization code is invalid or expired.");
    }
    return record;
  }

  private async issueTokens(
    clientId: string,
    scopes: string[],
    encryptedSulvoKey: string,
    resource: string | undefined,
  ): Promise<OAuthTokens> {
    // Prefix the access token so the dual-mode bearer verifier routes it to the store
    // (and a miss/expiry yields a clean 401) rather than mistaking it for a raw Sulvo key.
    const accessToken = ACCESS_TOKEN_PREFIX + token();
    const refreshToken = token();
    await this.store.saveAccessToken(accessToken, {
      clientId,
      scopes,
      resource,
      encryptedSulvoKey,
      expiresAt: nowSeconds() + this.accessTtl,
    });
    await this.store.saveRefreshToken(refreshToken, {
      clientId,
      scopes,
      resource,
      encryptedSulvoKey,
      expiresAt: nowSeconds() + this.refreshTtl,
    });
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: this.accessTtl,
      refresh_token: refreshToken,
      scope: scopes.join(" ") || undefined,
    };
  }
}
