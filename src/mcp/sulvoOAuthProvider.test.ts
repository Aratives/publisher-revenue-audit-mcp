import test from "node:test";
import assert from "node:assert/strict";

import {
  AccessDeniedError,
  InvalidGrantError,
  InvalidRequestError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { Response } from "express";

import { InMemoryOAuthStore } from "./oauthStore.js";
import { SulvoOAuthProvider } from "./sulvoOAuthProvider.js";

// A realistic S256 code_challenge is a 43-char base64url SHA-256 digest.
const CHALLENGE = "A".repeat(43);

const CLIENT: OAuthClientInformationFull = {
  client_id: "client-1",
  redirect_uris: ["https://client.example/cb"],
};
const OTHER_CLIENT: OAuthClientInformationFull = {
  client_id: "client-2",
  redirect_uris: ["https://other.example/cb"],
};

function mockRes(): Response & { _body: string } {
  const res = {
    _body: "",
    setHeader() {
      return res;
    },
    status() {
      return res;
    },
    send(body: string) {
      res._body = body;
      return res;
    },
  };
  return res as unknown as Response & { _body: string };
}

function newProvider(validate: (k: string) => Promise<boolean> = async (k) => k === "good-key") {
  const store = new InMemoryOAuthStore();
  const provider = new SulvoOAuthProvider({ store, validateSulvoApiKey: validate });
  return { store, provider };
}

async function startAuthorize(provider: SulvoOAuthProvider, codeChallenge = CHALLENGE) {
  const res = mockRes();
  await provider.authorize(
    CLIENT,
    { codeChallenge, redirectUri: CLIENT.redirect_uris[0]!, state: "xyz", scopes: ["reports"] },
    res,
  );
  const ticket = res._body.match(/name="ticket" value="([^"]+)"/)?.[1];
  assert.ok(ticket, "authorize should render a login form with a ticket");
  return ticket;
}

async function codeFrom(provider: SulvoOAuthProvider, ticket: string, key = "good-key") {
  const { redirectTo } = await provider.completeInteractiveLogin(ticket, key);
  const url = new URL(redirectTo);
  const code = url.searchParams.get("code");
  assert.ok(code, "successful login should redirect with a code");
  assert.equal(url.searchParams.get("state"), "xyz");
  return code!;
}

test("happy path: login -> code -> token -> verify returns the Sulvo key", async () => {
  const { provider } = newProvider();
  const ticket = await startAuthorize(provider);
  const code = await codeFrom(provider, ticket);

  assert.equal(await provider.challengeForAuthorizationCode(CLIENT, code), CHALLENGE);

  const tokens = await provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]);
  assert.equal(tokens.token_type, "Bearer");
  assert.ok(tokens.access_token && tokens.refresh_token);

  const info = await provider.verifyAccessToken(tokens.access_token);
  assert.equal(info.clientId, "client-1");
  assert.equal(info.extra?.sulvoApiKey, "good-key");
});

test("the Sulvo key is encrypted at rest, never stored in plaintext", async () => {
  const { store, provider } = newProvider();
  const ticket = await startAuthorize(provider);
  const code = await codeFrom(provider, ticket);
  const tokens = await provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]);
  // Reach into the store record and confirm the stored blob is not the raw key.
  const record = await store.getAccessToken(tokens.access_token);
  assert.ok(record);
  assert.notEqual(record!.encryptedSulvoKey, "good-key");
  assert.doesNotMatch(record!.encryptedSulvoKey, /good-key/);
});

test("a bad Sulvo key is rejected and the ticket survives for retry", async () => {
  const { provider } = newProvider();
  const ticket = await startAuthorize(provider);
  await assert.rejects(() => provider.completeInteractiveLogin(ticket, "wrong-key"), AccessDeniedError);
  // Same ticket still works with the right key.
  const code = await codeFrom(provider, ticket);
  assert.ok(code);
});

test("authorization codes are single-use", async () => {
  const { provider } = newProvider();
  const code = await codeFrom(provider, await startAuthorize(provider));
  await provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]);
  await assert.rejects(
    () => provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]),
    InvalidGrantError,
  );
});

test("a code cannot be redeemed by a different client", async () => {
  const { provider } = newProvider();
  const code = await codeFrom(provider, await startAuthorize(provider));
  await assert.rejects(
    () => provider.exchangeAuthorizationCode(OTHER_CLIENT, code, undefined, OTHER_CLIENT.redirect_uris[0]),
    InvalidGrantError,
  );
});

test("a code cannot be redeemed with a mismatched redirect_uri", async () => {
  const { provider } = newProvider();
  const code = await codeFrom(provider, await startAuthorize(provider));
  await assert.rejects(
    () => provider.exchangeAuthorizationCode(CLIENT, code, undefined, "https://evil.example/cb"),
    InvalidGrantError,
  );
});

test("refresh tokens rotate and are single-use", async () => {
  const { provider } = newProvider();
  const code = await codeFrom(provider, await startAuthorize(provider));
  const first = await provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]);

  const second = await provider.exchangeRefreshToken(CLIENT, first.refresh_token!);
  assert.ok(second.access_token && second.refresh_token);
  assert.notEqual(second.refresh_token, first.refresh_token);
  // The new access token still resolves to the same Sulvo key.
  assert.equal((await provider.verifyAccessToken(second.access_token)).extra?.sulvoApiKey, "good-key");
  // The old refresh token is now invalid.
  await assert.rejects(() => provider.exchangeRefreshToken(CLIENT, first.refresh_token!), InvalidGrantError);
});

test("verifyAccessToken rejects unknown and revoked tokens", async () => {
  const { provider } = newProvider();
  await assert.rejects(() => provider.verifyAccessToken("nope"), InvalidTokenError);

  const code = await codeFrom(provider, await startAuthorize(provider));
  const tokens = await provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]);
  await provider.revokeToken(CLIENT, { token: tokens.access_token });
  await assert.rejects(() => provider.verifyAccessToken(tokens.access_token), InvalidTokenError);
});

test("expired refresh tokens are rejected", async () => {
  const provider = new SulvoOAuthProvider({
    store: new InMemoryOAuthStore(),
    validateSulvoApiKey: async () => true,
    refreshTokenTtlSeconds: -1, // already expired the instant it is issued
  });
  const code = await codeFrom(provider, await startAuthorize(provider));
  const tokens = await provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]);
  await assert.rejects(() => provider.exchangeRefreshToken(CLIENT, tokens.refresh_token!), InvalidGrantError);
});

test("a client cannot revoke another client's token", async () => {
  const { provider } = newProvider();
  const code = await codeFrom(provider, await startAuthorize(provider));
  const tokens = await provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]);
  // OTHER_CLIENT tries to revoke CLIENT's token → no-op (token stays valid).
  await provider.revokeToken(OTHER_CLIENT, { token: tokens.access_token });
  assert.equal((await provider.verifyAccessToken(tokens.access_token)).extra?.sulvoApiKey, "good-key");
  // The owning client can revoke it.
  await provider.revokeToken(CLIENT, { token: tokens.access_token });
  await assert.rejects(() => provider.verifyAccessToken(tokens.access_token), InvalidTokenError);
});

test("authorize rejects a missing or too-short PKCE challenge", async () => {
  const { provider } = newProvider();
  await assert.rejects(() => provider.authorize(CLIENT, { codeChallenge: "", redirectUri: CLIENT.redirect_uris[0]! }, mockRes()), InvalidRequestError);
  await assert.rejects(() => provider.authorize(CLIENT, { codeChallenge: "short", redirectUri: CLIENT.redirect_uris[0]! }, mockRes()), InvalidRequestError);
});

test("a token-request redirect_uri that does not match the grant is rejected", async () => {
  const { provider } = newProvider();
  const code = await codeFrom(provider, await startAuthorize(provider));
  // Omitting redirect_uri is also rejected (it is bound at authorize time).
  await assert.rejects(() => provider.exchangeAuthorizationCode(CLIENT, code, undefined, undefined), InvalidGrantError);
});

test("a ticket is burned after too many wrong-key attempts", async () => {
  const { provider } = newProvider(async (k) => k === "good-key");
  const ticket = await startAuthorize(provider);
  for (let i = 0; i < 4; i += 1) {
    await assert.rejects(() => provider.completeInteractiveLogin(ticket, "wrong"), AccessDeniedError);
  }
  // 5th wrong attempt burns the ticket; even the right key no longer works.
  await assert.rejects(() => provider.completeInteractiveLogin(ticket, "wrong"), AccessDeniedError);
  await assert.rejects(() => provider.completeInteractiveLogin(ticket, "good-key"), AccessDeniedError);
});

test("an expired login ticket cannot be redeemed", async () => {
  const { provider } = newProvider();
  const expiredProvider = new SulvoOAuthProvider({
    store: new InMemoryOAuthStore(),
    validateSulvoApiKey: async () => true,
    pendingLoginTtlSeconds: -1, // already expired the instant it is saved
  });
  const ticket = await startAuthorize(expiredProvider);
  await assert.rejects(() => expiredProvider.completeInteractiveLogin(ticket, "good-key"), AccessDeniedError);
  // The non-expired provider is unaffected (sanity).
  assert.ok(await startAuthorize(provider));
});
