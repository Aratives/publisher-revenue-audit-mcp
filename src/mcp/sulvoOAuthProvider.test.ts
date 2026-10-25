import test from "node:test";
import assert from "node:assert/strict";

import { AccessDeniedError, InvalidGrantError, InvalidTargetError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { Response } from "express";

import { decryptSecret, InMemoryOAuthStore } from "./oauthStore.js";
import { SulvoOAuthProvider } from "./sulvoOAuthProvider.js";

const CHALLENGE = "A".repeat(43);
const CLIENT: OAuthClientInformationFull = { client_id: "mcp-client", redirect_uris: ["https://client.example/cb"] };

function jwt(subject = "user-1", accountId = "account-1", expiresAt = Math.floor(Date.now() / 1000) + 900): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: subject, accountId, exp: expiresAt })}.signature`;
}

function mockRes(): Response & { redirectUrl?: string; redirectStatus?: number } {
  const response = {
    redirectUrl: undefined as string | undefined,
    redirectStatus: undefined as number | undefined,
    redirect(status: number, url: string) {
      response.redirectStatus = status;
      response.redirectUrl = url;
      return response;
    },
  };
  return response as unknown as Response & { redirectUrl?: string; redirectStatus?: number };
}

function newProvider(responseScope = "onboarding:read onboarding:write", injectedStore?: InMemoryOAuthStore) {
  const store = injectedStore ?? new InMemoryOAuthStore();
  const tokenRequests: string[] = [];
  let generation = 0;
  const fetchImpl: typeof fetch = async (_input, init) => {
    const body = String(init?.body ?? "");
    tokenRequests.push(body);
    generation += 1;
    return Response.json({
      access_token: jwt(),
      refresh_token: `connector-refresh-${generation}`,
      token_type: "Bearer",
      expires_in: 900,
      scope: body.includes("scope=onboarding%3Aread") && !body.includes("onboarding%3Awrite")
        ? "onboarding:read"
        : responseScope,
    });
  };
  const provider = new SulvoOAuthProvider({
    store,
    connectorAuthorizationServerUrl: new URL("https://surge.example/connector/oauth"),
    connectorClientId: "https://mcp.example/client-metadata.json",
    connectorRedirectUrl: new URL("https://mcp.example/oauth/callback"),
    fetchImpl,
  });
  return { store, provider, tokenRequests };
}

async function begin(provider: SulvoOAuthProvider, scopes = ["onboarding:read", "onboarding:write"]) {
  const res = mockRes();
  await provider.authorize(
    CLIENT,
    { codeChallenge: CHALLENGE, redirectUri: CLIENT.redirect_uris[0]!, state: "mcp-state", scopes },
    res,
  );
  assert.equal(res.redirectStatus, 302);
  const authorizeUrl = new URL(res.redirectUrl!);
  return { authorizeUrl, federationState: authorizeUrl.searchParams.get("state")! };
}

async function complete(provider: SulvoOAuthProvider, state: string) {
  const { redirectTo } = await provider.completeConnectorAuthorization({ state, code: "surge-code" });
  const redirect = new URL(redirectTo);
  assert.equal(redirect.searchParams.get("state"), "mcp-state");
  const code = redirect.searchParams.get("code");
  assert.ok(code);
  return code;
}

test("authorize federates to the configured Surge browser endpoint with PKCE and requested scopes", async () => {
  const { provider } = newProvider();
  const { authorizeUrl } = await begin(provider, ["onboarding:write"]);
  assert.equal(authorizeUrl.href.startsWith("https://surge.example/connector/oauth/authorize?"), true);
  assert.equal(authorizeUrl.searchParams.get("client_id"), "https://mcp.example/client-metadata.json");
  assert.equal(authorizeUrl.searchParams.get("redirect_uri"), "https://mcp.example/oauth/callback");
  assert.equal(authorizeUrl.searchParams.get("scope"), "onboarding:write");
  assert.equal(authorizeUrl.searchParams.get("audience"), "onboarding-api");
  assert.match(authorizeUrl.searchParams.get("code_challenge") ?? "", /^[A-Za-z0-9_-]{43}$/);
  assert.equal(authorizeUrl.searchParams.get("code_challenge_method"), "S256");
});

test("browser callback exchanges the Surge code and returns a local MCP connector grant", async () => {
  const { store, provider, tokenRequests } = newProvider();
  const code = await complete(provider, (await begin(provider)).federationState);
  assert.match(tokenRequests[0] ?? "", /grant_type=authorization_code/);
  assert.match(tokenRequests[0] ?? "", /code_verifier=/);

  const tokens = await provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]);
  const info = await provider.verifyAccessToken(tokens.access_token);
  assert.equal(info.extra?.connectorToken, jwt());
  assert.equal(info.extra?.connectorSubject, "user-1");
  assert.equal(info.extra?.connectorAccountId, "account-1");
  assert.equal(info.extra?.sulvoApiKey, undefined);

  const stored = await store.getAccessToken(tokens.access_token);
  assert.ok(stored?.credential.encryptedConnectorToken);
  assert.notEqual(stored!.credential.encryptedConnectorToken, jwt());
  assert.equal(decryptSecret(stored!.credential.encryptedConnectorRefreshToken!), "connector-refresh-1");
});

test("authorization code remains recoverable when token persistence fails", async () => {
  class FailOnceStore extends InMemoryOAuthStore {
    fail = true;
    override async saveRefreshToken(token: string, record: Parameters<InMemoryOAuthStore["saveRefreshToken"]>[1]) {
      if (this.fail) {
        this.fail = false;
        throw new Error("redis unavailable");
      }
      return super.saveRefreshToken(token, record);
    }
  }
  const store = new FailOnceStore();
  const { provider } = newProvider("onboarding:read onboarding:write", store);
  const code = await complete(provider, (await begin(provider)).federationState);

  await assert.rejects(
    provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]),
    /redis unavailable/,
  );
  const tokens = await provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]);
  assert.ok(tokens.access_token);
});

test("MCP refresh rotates both the local refresh token and the stored Surge connector grant", async () => {
  const { provider, tokenRequests } = newProvider();
  const code = await complete(provider, (await begin(provider)).federationState);
  const first = await provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]);
  const second = await provider.exchangeRefreshToken(CLIENT, first.refresh_token!, ["onboarding:read"]);
  assert.notEqual(second.refresh_token, first.refresh_token);
  assert.equal(second.scope, "onboarding:read");
  assert.match(tokenRequests[1] ?? "", /grant_type=refresh_token/);
  assert.match(tokenRequests[1] ?? "", /refresh_token=connector-refresh-1/);
  await assert.rejects(() => provider.exchangeRefreshToken(CLIENT, first.refresh_token!), InvalidGrantError);
});

test("MCP refresh rejects scope widening before contacting Surge", async () => {
  const { provider, tokenRequests } = newProvider("onboarding:read");
  const code = await complete(provider, (await begin(provider, ["onboarding:read"])).federationState);
  const first = await provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]);
  const requestsBeforeRefresh = tokenRequests.length;
  await assert.rejects(
    () => provider.exchangeRefreshToken(CLIENT, first.refresh_token!, ["onboarding:write"]),
    /subset of the original grant/,
  );
  assert.equal(tokenRequests.length, requestsBeforeRefresh);
});

test("Surge denial is relayed to the original MCP client with its state", async () => {
  const { provider } = newProvider();
  const { federationState } = await begin(provider);
  const { redirectTo } = await provider.completeConnectorAuthorization({
    state: federationState,
    error: "access_denied",
    errorDescription: "Consent denied",
  });
  const redirect = new URL(redirectTo);
  assert.equal(redirect.searchParams.get("error"), "access_denied");
  assert.equal(redirect.searchParams.get("state"), "mcp-state");
});

test("federation state and MCP authorization codes are single-use", async () => {
  const { provider } = newProvider();
  const { federationState } = await begin(provider);
  const code = await complete(provider, federationState);
  await assert.rejects(() => provider.completeConnectorAuthorization({ state: federationState, code: "again" }), AccessDeniedError);
  await provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]);
  await assert.rejects(
    () => provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]),
    InvalidGrantError,
  );
});

test("unknown, revoked, and connector-expired MCP access tokens are rejected", async () => {
  const { provider } = newProvider();
  await assert.rejects(() => provider.verifyAccessToken("unknown"), InvalidTokenError);
  const code = await complete(provider, (await begin(provider)).federationState);
  const tokens = await provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]);
  await provider.revokeToken(CLIENT, { token: tokens.access_token });
  await assert.rejects(() => provider.verifyAccessToken(tokens.access_token), InvalidTokenError);
});

test("account authorization refuses another resource and binds omitted resource to /mcp", async () => {
  const { provider } = newProvider();
  for (const resource of ["https://foreign.example/mcp", "https://mcp.example/chatgpt/mcp", "https://mcp.example/"]) {
    await assert.rejects(provider.authorize(CLIENT, {
      codeChallenge: CHALLENGE, redirectUri: CLIENT.redirect_uris[0]!, scopes: ["onboarding:read"], resource: new URL(resource),
    }, mockRes()), InvalidTargetError);
  }
  const code = await complete(provider, (await begin(provider)).federationState);
  const tokens = await provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]);
  assert.equal((await provider.verifyAccessToken(tokens.access_token)).resource?.href, "https://mcp.example/mcp");
});

test("code, refresh and bearer grants cannot be retargeted to the public directory", async () => {
  const { provider, store } = newProvider();
  const directory = new URL("https://mcp.example/chatgpt/mcp");
  const code = await complete(provider, (await begin(provider)).federationState);
  await assert.rejects(provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0], directory), InvalidGrantError);
  const tokens = await provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]);
  await assert.rejects(provider.exchangeRefreshToken(CLIENT, tokens.refresh_token!, undefined, directory), InvalidGrantError);
  const next = await provider.exchangeRefreshToken(CLIENT, tokens.refresh_token!);
  assert.equal((await provider.verifyAccessToken(next.access_token)).resource?.href, "https://mcp.example/mcp");
  const record = (await store.getAccessToken(next.access_token))!;
  await store.saveAccessToken("wrong-resource", { ...record, resource: directory.href });
  await assert.rejects(provider.verifyAccessToken("wrong-resource"), InvalidTokenError);
});
