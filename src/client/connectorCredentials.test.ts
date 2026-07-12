import test from "node:test";
import assert from "node:assert/strict";
import {
  ConnectorCredentialError,
  createStoredConnectorAccessTokenProvider,
  deleteConnectorCredentials,
  loadConnectorAccessToken,
  loadConnectorCredentials,
  resolveConnectorCredentialPath,
  saveConnectorCredentials,
} from "./connectorCredentials.js";

function memoryStore() {
  const values = new Map<string, string>();
  return {
    values,
    store: {
      async getPassword(service: string, account: string) { return values.get(`${service}:${account}`) ?? null; },
      async setPassword(service: string, account: string, password: string) { values.set(`${service}:${account}`, password); },
      async deletePassword(service: string, account: string) { return values.delete(`${service}:${account}`); },
    },
  };
}

test("connector credentials use the injected OS credential adapter without exposing tokens", async () => {
  const { store, values } = memoryStore();
  await saveConnectorCredentials(
      {
        accessToken: "access-1",
        refreshToken: "refresh-1",
        tokenType: "Bearer",
        expiresAt: Date.now() + 60_000,
        scopes: ["onboarding:read"],
      },
      "test-profile",
      { store },
    );
  assert.match(resolveConnectorCredentialPath("test-profile"), /^keychain:\/\//);
  assert.equal([...values.values()].some((value) => value.includes("refresh-1")), true);
  const loaded = await loadConnectorCredentials("test-profile", { store });
  assert.equal(loaded?.accessToken, "access-1");
  assert.equal(loaded?.refreshToken, "refresh-1");
  assert.equal(await loadConnectorAccessToken("test-profile", {}, { store }), "access-1");
  await deleteConnectorCredentials("test-profile", { store });
  assert.equal(await loadConnectorCredentials("test-profile", { store }), undefined);
});

test("credential storage failure is explicit and does not create a plaintext fallback", async () => {
  const unavailable = {
    async getPassword() { throw new Error("unavailable"); },
    async setPassword() { throw new Error("unavailable"); },
    async deletePassword() { throw new Error("unavailable"); },
  };
  await assert.rejects(loadConnectorCredentials("default", { store: unavailable }), ConnectorCredentialError);
});

test("stored token provider refreshes inside the shared 30 second window", async () => {
  const { store } = memoryStore();
  await saveConnectorCredentials({
    accessToken: "access-1", refreshToken: "refresh-1", tokenType: "Bearer", expiresAt: Date.now() + 1, scopes: ["onboarding:read"],
  }, "refresh", { store });
  const provider = createStoredConnectorAccessTokenProvider("refresh", {
    authorizationServerUrl: "https://connect.sulvo.test",
    fetchImpl: async (input) => String(input).includes(".well-known")
      ? Response.json({ issuer: "https://connect.sulvo.test", token_endpoint: "https://connect.sulvo.test/token" })
      : Response.json({ access_token: "access-2", refresh_token: "refresh-2", token_type: "Bearer", expires_in: 3600, scope: "onboarding:read" }),
  }, { store });
  assert.equal(await provider.getAccessToken(), "access-2");
});

test("concurrent stored providers serialize refresh and reuse the rotated credential", async () => {
  const { store } = memoryStore();
  await saveConnectorCredentials({
    accessToken: "access-1", refreshToken: "refresh-1", tokenType: "Bearer", expiresAt: Date.now() + 1, scopes: ["onboarding:read"],
  }, "concurrent-refresh", { store });
  let tokenRequests = 0;
  const authorizationOptions = {
    authorizationServerUrl: "https://connect.sulvo.test",
    fetchImpl: async (input: string | URL | Request) => String(input).includes(".well-known")
      ? Response.json({ issuer: "https://connect.sulvo.test", token_endpoint: "https://connect.sulvo.test/token" })
      : (tokenRequests += 1, Response.json({ access_token: "access-2", refresh_token: "refresh-2", token_type: "Bearer", expires_in: 3600, scope: "onboarding:read" })),
  };
  const first = createStoredConnectorAccessTokenProvider("concurrent-refresh", authorizationOptions, { store });
  const second = createStoredConnectorAccessTokenProvider("concurrent-refresh", authorizationOptions, { store });

  assert.deepEqual(await Promise.all([first.getAccessToken(), second.getAccessToken()]), ["access-2", "access-2"]);
  assert.equal(tokenRequests, 1);
});
