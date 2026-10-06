import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";

import { createMcpHttpApp, dualModeVerifier, makeSulvoApiKeyValidator, ownerSubject, perIpRateLimit, requiredScopeForMcpRequest } from "./http.js";
import { ACCESS_TOKEN_PREFIX, encryptSecret, InMemoryOAuthStore, nowSeconds } from "./oauthStore.js";
import { sulvoApiKeyForRequest } from "./server.js";
import { SulvoOAuthProvider } from "./sulvoOAuthProvider.js";
import type { RevenueAuditReport } from "../audit/types.js";

function auth(clientId: string, sulvoApiKey?: string): AuthInfo {
  return { token: "t", clientId, scopes: [], extra: sulvoApiKey ? { sulvoApiKey } : {} };
}

function testProvider(store = new InMemoryOAuthStore()): SulvoOAuthProvider {
  return new SulvoOAuthProvider({
    store,
    connectorAuthorizationServerUrl: new URL("http://localhost:9090/connector/oauth"),
    connectorClientId: "https://mcp.sulvo.com/client-metadata.json",
    connectorRedirectUrl: new URL("http://localhost/oauth/callback"),
    fetchImpl: async () => Response.json({ error: "unused" }, { status: 400 }),
  });
}

test("ownerSubject binds a session to (clientId, key) and resists boundary collisions", () => {
  assert.equal(ownerSubject(auth("c1", "k1")), ownerSubject(auth("c1", "k1")));
  assert.notEqual(ownerSubject(auth("c1", "k1")), ownerSubject(auth("c2", "k1")));
  assert.notEqual(ownerSubject(auth("c1", "k1")), ownerSubject(auth("c1", "k2")));
  // No clientId/key boundary ambiguity (the length prefix disambiguates).
  assert.notEqual(ownerSubject(auth("a b", "c")), ownerSubject(auth("a", "b c")));
  // A missing/empty principal is stable but distinct from a real one.
  assert.equal(ownerSubject(undefined), ownerSubject(auth("")));
  assert.notEqual(ownerSubject(undefined), ownerSubject(auth("c1", "k1")));
});

test("ownerSubject binds connector sessions to subject and account, not the rotating connector token", () => {
  const connector = (token: string, accountId = "account-1"): AuthInfo => ({
    token: "mcp-token",
    clientId: "client-1",
    scopes: ["onboarding:read"],
    extra: { connectorToken: token, connectorSubject: "user-1", connectorAccountId: accountId },
  });
  assert.equal(ownerSubject(connector("connector-1")), ownerSubject(connector("connector-2")));
  assert.notEqual(ownerSubject(connector("connector-1")), ownerSubject(connector("connector-1", "account-2")));
});

test("perIpRateLimit allows N per window, then 429s, with an independent bucket per IP", () => {
  const limit = perIpRateLimit(3, 60_000);
  let allowed = 0;
  let blocked = 0;
  const hit = (ip: string): number => {
    let status = 0;
    const req = { ip } as never;
    const res = {
      status(s: number) {
        status = s;
        return this;
      },
      send() {
        blocked += 1;
        return this;
      },
    } as never;
    limit(req, res, () => {
      allowed += 1;
    });
    return status;
  };

  assert.equal(hit("1.2.3.4"), 0);
  assert.equal(hit("1.2.3.4"), 0);
  assert.equal(hit("1.2.3.4"), 0); // 3 allowed
  assert.equal(allowed, 3);
  assert.equal(hit("1.2.3.4"), 429); // 4th blocked
  assert.equal(blocked, 1);
  // A different IP gets its own allowance.
  assert.equal(hit("5.6.7.8"), 0);
  assert.equal(allowed, 4);
});

test("dualModeVerifier routes a prefixed OAuth bearer to the provider, any other bearer to a raw key", async () => {
  // OAuth path: a bearer carrying ACCESS_TOKEN_PREFIX is delegated to the provider's verifier.
  const oauth = dualModeVerifier({
    verifyAccessToken: async (t) => ({ token: t, clientId: "oauth-client", scopes: ["x"], expiresAt: 1, extra: { sulvoApiKey: "from-oauth" } }),
  });
  assert.equal((await oauth.verifyAccessToken(ACCESS_TOKEN_PREFIX + "abc")).clientId, "oauth-client");

  // Raw-key path: a non-prefixed bearer is a Sulvo key, minted WITHOUT touching the provider/store
  // (so the CLI/programmatic path stays up during a store outage).
  let providerCalled = false;
  const rawKey = dualModeVerifier({
    verifyAccessToken: async () => {
      providerCalled = true;
      throw new InvalidTokenError("should not be called for a raw key");
    },
  });
  const info = await rawKey.verifyAccessToken("raw-sulvo-key");
  assert.equal(info.clientId, "sulvo-api-key");
  assert.equal(info.extra?.sulvoApiKey, "raw-sulvo-key");
  assert.equal(providerCalled, false, "raw-key path must not depend on the store");
  // The SDK's bearer middleware rejects an AuthInfo without a numeric, future expiry.
  assert.equal(typeof info.expiresAt, "number");
  assert.ok((info.expiresAt ?? 0) > Math.floor(Date.now() / 1000));
  // An empty bearer is still rejected.
  await assert.rejects(() => rawKey.verifyAccessToken("   "), InvalidTokenError);
});

test("dualModeVerifier surfaces a clean 401 for an expired/unknown OAuth token (no raw-key fallback)", async () => {
  // A prefixed bearer the provider rejects must propagate InvalidTokenError so the connector
  // re-auths — it must NOT be silently downgraded into a raw-key session.
  const verifier = dualModeVerifier({
    verifyAccessToken: async () => {
      throw new InvalidTokenError("Access token is invalid or expired.");
    },
  });
  await assert.rejects(() => verifier.verifyAccessToken(ACCESS_TOKEN_PREFIX + "expired"), InvalidTokenError);
});

test("sulvoApiKeyForRequest prefers the per-request auth key, else the env", () => {
  const original = process.env.SULVO_API_KEY;
  process.env.SULVO_API_KEY = "env-key";
  try {
    assert.equal(sulvoApiKeyForRequest({ authInfo: auth("c1", "req-key") }), "req-key"); // remote/OAuth key wins
    assert.equal(sulvoApiKeyForRequest({ authInfo: auth("c1") }), "env-key"); // no auth key → env
    assert.equal(sulvoApiKeyForRequest({}), "env-key"); // no auth at all → env
    assert.equal(sulvoApiKeyForRequest({ authInfo: auth("c1", "   ") }), "env-key"); // blank auth key → env
  } finally {
    if (original === undefined) delete process.env.SULVO_API_KEY;
    else process.env.SULVO_API_KEY = original;
  }
});

test("createMcpHttpApp mounts the unauthenticated audit POST route on the branded host app", async () => {
  const provider = testProvider();
  const app = createMcpHttpApp({
    provider,
    issuerUrl: new URL("http://localhost"),
    makeServer: () => new McpServer({ name: "test", version: "0.1.0" }),
    audit: {
      runAudit: async (input) => ({
        ...sampleAuditReport,
        domain: input.domain,
      }),
    },
  });
  const server = app.listen(0);
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const response = await fetch(`http://127.0.0.1:${address.port}/v1/publisher-revenue-audits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { domain: "example.com", options: { format: "json" } } }),
    });
    assert.equal(response.status, 200);
    const body = await response.json() as { report?: RevenueAuditReport };
    assert.equal(body.report?.domain, "example.com");
    const metadataResponse = await fetch(`http://127.0.0.1:${address.port}/client-metadata.json`);
    assert.equal(metadataResponse.status, 200);
    const metadata = await metadataResponse.json() as { client_id?: string; redirect_uris?: string[] };
    assert.equal(metadata.client_id, "http://localhost/client-metadata.json");
    assert.deepEqual(metadata.redirect_uris, ["http://localhost/oauth/callback"]);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

test("createMcpHttpApp serves the MCP Registry domain proof only when configured", async () => {
  const provider = testProvider();
  const app = createMcpHttpApp({
    provider,
    issuerUrl: new URL("http://localhost"),
    makeServer: () => new McpServer({ name: "test", version: "0.1.0" }),
    audit: false,
  });
  const server = app.listen(0);
  const previousProof = process.env.MCP_REGISTRY_DOMAIN_PROOF;
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const url = `http://127.0.0.1:${address.port}/.well-known/mcp-registry-auth`;

    delete process.env.MCP_REGISTRY_DOMAIN_PROOF;
    const unconfigured = await fetch(url);
    assert.equal(unconfigured.status, 404);

    process.env.MCP_REGISTRY_DOMAIN_PROOF = "v=MCPv1; k=ed25519; p=test-public-key\n";
    const configured = await fetch(url);
    assert.equal(configured.status, 200);
    assert.match(configured.headers.get("content-type") ?? "", /text\/plain/);
    assert.equal(await configured.text(), "v=MCPv1; k=ed25519; p=test-public-key");
  } finally {
    if (previousProof === undefined) {
      delete process.env.MCP_REGISTRY_DOMAIN_PROOF;
    } else {
      process.env.MCP_REGISTRY_DOMAIN_PROOF = previousProof;
    }
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

test("createMcpHttpApp allows UNAUTHENTICATED MCP connections (audit/signup public; report tools self-gate)", async () => {
  const provider = testProvider();
  const app = createMcpHttpApp({
    provider,
    issuerUrl: new URL("http://localhost"),
    makeServer: () => new McpServer({ name: "test", version: "0.1.0" }),
  });
  const server = app.listen(0);
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    // No Authorization header: the auth layer must NOT 401 (OAuth is optional). A non-initialize
    // body then yields the MCP "no valid session" 400 — proving the request passed auth.
    const res = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 }),
    });
    assert.notEqual(res.status, 401, "an unauthenticated connect must not be rejected");
    assert.equal(res.status, 400);
    // A present OAuth bearer IS still verified → an unknown/expired token 401s (which lets a
    // client start OAuth). (A raw Sulvo key bearer would instead mint a session, by design.)
    const withBad = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${ACCESS_TOKEN_PREFIX}not-a-real-token`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 }),
    });
    assert.equal(withBad.status, 401, "a present but invalid OAuth bearer must be rejected");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test("hosted MCP keeps public discovery/calls anonymous, challenges protected tools, then upgrades the same session", async () => {
  const store = new InMemoryOAuthStore();
  const provider = testProvider(store);
  const makeServer = () => {
    const server = new McpServer({ name: "scope-test", version: "0.1.0" });
    server.tool("run_publisher_revenue_audit", "public", {}, async () => ({ content: [{ type: "text", text: "public" }] }));
    server.tool("start_sulvo_revenue_onboarding", "protected", {}, async () => ({ content: [{ type: "text", text: "protected" }] }));
    return server;
  };
  const app = createMcpHttpApp({ provider, issuerUrl: new URL("http://localhost"), makeServer, audit: false });
  const server = app.listen(0);
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const endpoint = `http://127.0.0.1:${address.port}/mcp`;
    const baseHeaders = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    const initialize = await fetch(endpoint, {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } },
      }),
    });
    assert.equal(initialize.status, 200);
    const sessionId = initialize.headers.get("mcp-session-id");
    assert.ok(sessionId);
    const sessionHeaders = { ...baseHeaders, "mcp-session-id": sessionId };

    const list = await fetch(endpoint, {
      method: "POST",
      headers: sessionHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    assert.equal(list.status, 200, "tool listing must remain anonymous");

    const publicCall = await fetch(endpoint, {
      method: "POST",
      headers: sessionHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "run_publisher_revenue_audit", arguments: {} } }),
    });
    assert.equal(publicCall.status, 200, "public tools must dispatch without a bearer");

    const protectedCallBody = JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "start_sulvo_revenue_onboarding", arguments: {} },
    });
    const challenged = await fetch(endpoint, { method: "POST", headers: sessionHeaders, body: protectedCallBody });
    assert.equal(challenged.status, 401);
    const challenge = challenged.headers.get("www-authenticate") ?? "";
    assert.match(challenge, /scope="onboarding:write"/);
    assert.match(challenge, /resource_metadata=/);

    const mcpToken = ACCESS_TOKEN_PREFIX + "step-up";
    await store.saveAccessToken(mcpToken, {
      clientId: "mcp-client",
      scopes: ["onboarding:read", "onboarding:write"],
      expiresAt: nowSeconds() + 600,
      credential: {
        encryptedConnectorToken: encryptSecret("surge-connector-token"),
        connectorSubject: "user-1",
        connectorAccountId: "account-1",
        connectorExpiresAt: nowSeconds() + 600,
      },
    });
    const authorized = await fetch(endpoint, {
      method: "POST",
      headers: { ...sessionHeaders, authorization: `Bearer ${mcpToken}` },
      body: protectedCallBody,
    });
    assert.equal(authorized.status, 200, "the existing anonymous session must accept step-up and retry");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test("/chatgpt/mcp serves the five directory tools anonymously and never challenges for auth", async () => {
  const provider = testProvider();
  const app = createMcpHttpApp({
    provider,
    issuerUrl: new URL("http://localhost"),
    makeServer: () => {
      const server = new McpServer({ name: "full-test", version: "0.1.0" });
      server.tool("start_sulvo_revenue_onboarding", "protected", {}, async () => ({ content: [{ type: "text", text: "protected" }] }));
      return server;
    },
    audit: false,
  });
  const server = app.listen(0);
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    const initialize = (endpoint: string, extraHeaders: Record<string, string> = {}) =>
      fetch(`${base}${endpoint}`, {
        method: "POST",
        headers: { ...headers, ...extraHeaders },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } },
        }),
      });
    const rpc = (endpoint: string, sessionId: string, body: unknown, extraHeaders: Record<string, string> = {}) =>
      fetch(`${base}${endpoint}`, {
        method: "POST",
        headers: { ...headers, "mcp-session-id": sessionId, ...extraHeaders },
        body: JSON.stringify(body),
      });

    // A bearer the /mcp verifier would reject (401) is simply ignored here: no 401, no challenge.
    const badBearer = { authorization: `Bearer ${ACCESS_TOKEN_PREFIX}not-a-real-token` };
    const init = await initialize("/chatgpt/mcp", badBearer);
    assert.equal(init.status, 200);
    assert.equal(init.headers.get("www-authenticate"), null);
    const sessionId = init.headers.get("mcp-session-id");
    assert.ok(sessionId);

    const list = await rpc("/chatgpt/mcp", sessionId, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, badBearer);
    assert.equal(list.status, 200);
    assert.equal(list.headers.get("www-authenticate"), null);
    const listed = parseRpcResult(await list.text()) as { tools: Array<{ name: string; annotations?: Record<string, unknown> }> };
    assert.deepEqual(
      listed.tools.map((tool) => tool.name).sort(),
      [
        "check_crawler_blocks",
        "check_https_certificate",
        "get_publisher_revenue_audit_checklist",
        "run_agentic_readiness_audit",
        "run_publisher_revenue_audit",
      ],
    );
    for (const tool of listed.tools) {
      for (const hint of ["readOnlyHint", "destructiveHint", "openWorldHint"]) {
        assert.equal(typeof tool.annotations?.[hint], "boolean", `${tool.name} ${hint}`);
      }
    }

    const call = await rpc("/chatgpt/mcp", sessionId, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "get_publisher_revenue_audit_checklist", arguments: {} },
    });
    assert.equal(call.status, 200);
    assert.match(await call.text(), /Publisher Public Revenue Screen Checklist/);

    // A /mcp-only tool name is not callable through the directory session.
    const foreignTool = await rpc("/chatgpt/mcp", sessionId, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "start_sulvo_revenue_onboarding", arguments: {} },
    });
    assert.equal(foreignTool.status, 200);
    assert.match(await foreignTool.text(), /not found/i);

    // Sessions are bound to the path that created them, in both directions.
    assert.equal((await rpc("/mcp", sessionId, { jsonrpc: "2.0", id: 5, method: "tools/list", params: {} })).status, 404);
    const mcpInit = await initialize("/mcp");
    const mcpSession = mcpInit.headers.get("mcp-session-id");
    assert.ok(mcpSession);
    assert.equal((await rpc("/chatgpt/mcp", mcpSession, { jsonrpc: "2.0", id: 6, method: "tools/list", params: {} })).status, 404);

    // Directory OAuth is path-specific. The origin document stays absent so it does not
    // advertise the account issuer. Account OAuth remains only under /mcp.
    assert.equal((await fetch(`${base}/.well-known/oauth-protected-resource`)).status, 404);
    assert.equal((await fetch(`${base}/.well-known/oauth-authorization-server`)).status, 404);
    const directoryResource = await fetch(`${base}/.well-known/oauth-protected-resource/chatgpt/mcp`);
    assert.equal(directoryResource.status, 200);
    const directoryResourceBody = (await directoryResource.json()) as { resource?: string; authorization_servers?: string[] };
    assert.equal(directoryResourceBody.resource, "http://localhost/chatgpt/mcp");
    assert.deepEqual(directoryResourceBody.authorization_servers, ["http://localhost/chatgpt/mcp"]);
    const directoryAuth = await fetch(`${base}/.well-known/oauth-authorization-server/chatgpt/mcp`);
    assert.equal(directoryAuth.status, 200);
    const directoryAuthBody = (await directoryAuth.json()) as {
      issuer?: string;
      authorization_endpoint?: string;
      code_challenge_methods_supported?: string[];
    };
    assert.equal(directoryAuthBody.issuer, "http://localhost/chatgpt/mcp");
    assert.equal(directoryAuthBody.authorization_endpoint, "http://localhost/chatgpt/authorize");
    assert.deepEqual(directoryAuthBody.code_challenge_methods_supported, ["S256"]);
    assert.equal((await fetch(`${base}/chatgpt/mcp/.well-known/oauth-authorization-server`)).status, 200);
    const accountResource = await fetch(`${base}/.well-known/oauth-protected-resource/mcp`);
    assert.equal(accountResource.status, 200);
    const accountResourceBody = (await accountResource.json()) as { authorization_servers?: string[] };
    assert.deepEqual(accountResourceBody.authorization_servers, ["http://localhost/mcp"]);
    const accountAuth = await fetch(`${base}/.well-known/oauth-authorization-server/mcp`);
    assert.equal(accountAuth.status, 200);
    const accountAuthBody = (await accountAuth.json()) as { issuer?: string; authorization_endpoint?: string };
    assert.equal(accountAuthBody.issuer, "http://localhost/mcp");
    assert.equal(accountAuthBody.authorization_endpoint, "http://localhost/authorize");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test("directory OAuth finishes for an OpenAI callback and rejects every other redirect", async () => {
  const app = createMcpHttpApp({
    provider: testProvider(),
    issuerUrl: new URL("http://localhost"),
    makeServer: () => new McpServer({ name: "test", version: "0.1.0" }),
    audit: false,
  });
  const server = app.listen(0);
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const authorize = new URL(`${base}/chatgpt/authorize`);
    authorize.searchParams.set("response_type", "code");
    authorize.searchParams.set("client_id", "https://chatgpt.com/oauth/client.json");
    authorize.searchParams.set("redirect_uri", redirectUri);
    authorize.searchParams.set("state", "oauth-state");
    authorize.searchParams.set("code_challenge", challenge);
    authorize.searchParams.set("code_challenge_method", "S256");
    authorize.searchParams.set("resource", "http://localhost/chatgpt/mcp");

    const started = await fetch(authorize, { redirect: "manual" });
    assert.equal(started.status, 302);
    const location = new URL(started.headers.get("location") ?? "");
    assert.equal(`${location.origin}${location.pathname}`, redirectUri);
    assert.equal(location.searchParams.get("state"), "oauth-state");
    assert.equal(location.searchParams.get("iss"), "http://localhost/chatgpt/mcp");
    const code = location.searchParams.get("code");
    assert.ok(code);

    const exchanged = await fetch(`${base}/chatgpt/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: "https://chatgpt.com/oauth/client.json",
        code: code ?? "",
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource: "http://localhost/chatgpt/mcp",
      }),
    });
    assert.equal(exchanged.status, 200);
    const token = (await exchanged.json()) as { token_type?: string; access_token?: string; expires_in?: number };
    assert.equal(token.token_type, "Bearer");
    assert.equal(token.expires_in, 3600);
    assert.ok(token.access_token);

    // A saved directory connection still posts to the account /authorize with ChatGPT's
    // client id. That must finish the public sign-in instead of rejecting the client.
    const saved = new URL(`${base}/authorize`);
    saved.searchParams.set("response_type", "code");
    saved.searchParams.set("client_id", "https://chatgpt.com/oauth/client.json");
    saved.searchParams.set("redirect_uri", redirectUri);
    saved.searchParams.set("state", "saved-state");
    saved.searchParams.set("code_challenge", challenge);
    saved.searchParams.set("code_challenge_method", "S256");
    saved.searchParams.set("resource", "http://localhost/chatgpt/mcp");
    const savedStart = await fetch(saved, { redirect: "manual" });
    assert.equal(savedStart.status, 302);
    const savedLocation = new URL(savedStart.headers.get("location") ?? "");
    assert.equal(savedLocation.searchParams.get("iss"), "http://localhost/");
    assert.equal(savedLocation.searchParams.get("state"), "saved-state");
    const savedCode = savedLocation.searchParams.get("code");
    assert.ok(savedCode);
    const savedToken = await fetch(`${base}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: "https://chatgpt.com/oauth/client.json",
        code: savedCode ?? "",
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource: "http://localhost/",
      }),
    });
    assert.equal(savedToken.status, 200);
    assert.equal(((await savedToken.json()) as { token_type?: string }).token_type, "Bearer");

    // Account resource stays on the account handler, which does not know this client.
    const accountAttempt = new URL(`${base}/authorize`);
    accountAttempt.searchParams.set("response_type", "code");
    accountAttempt.searchParams.set("client_id", "https://chatgpt.com/oauth/client.json");
    accountAttempt.searchParams.set("redirect_uri", redirectUri);
    accountAttempt.searchParams.set("state", "account-state");
    accountAttempt.searchParams.set("code_challenge", challenge);
    accountAttempt.searchParams.set("code_challenge_method", "S256");
    accountAttempt.searchParams.set("resource", "http://localhost/mcp");
    const accountRejected = await fetch(accountAttempt, { redirect: "manual" });
    assert.equal(accountRejected.status, 400);
    const accountBody = (await accountRejected.json()) as { error?: string; error_description?: string };
    assert.equal(accountBody.error, "invalid_client");
    assert.equal(accountBody.error_description, "Invalid client_id");

    const foreign = await fetch(
      `${base}/chatgpt/authorize?response_type=code&client_id=c&redirect_uri=${encodeURIComponent("https://evil.example/cb")}&state=s&code_challenge=${challenge}&code_challenge_method=S256`,
    );
    assert.equal(foreign.status, 400);
    const foreignBody = (await foreign.json()) as { error?: string };
    assert.equal(foreignBody.error, "invalid_request");

    const registered = await fetch(`${base}/chatgpt/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: [redirectUri, "https://evil.example/cb"] }),
    });
    assert.equal(registered.status, 200);
    const client = (await registered.json()) as { redirect_uris?: string[]; token_endpoint_auth_method?: string };
    assert.deepEqual(client.redirect_uris, [redirectUri]);
    assert.equal(client.token_endpoint_auth_method, "none");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test("createMcpHttpApp serves the OpenAI apps challenge token as plain text only when configured", async () => {
  const provider = testProvider();
  const app = createMcpHttpApp({
    provider,
    issuerUrl: new URL("http://localhost"),
    makeServer: () => new McpServer({ name: "test", version: "0.1.0" }),
    audit: false,
  });
  const server = app.listen(0);
  const previous = process.env.OPENAI_APPS_CHALLENGE;
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const url = `http://127.0.0.1:${address.port}/.well-known/openai-apps-challenge`;

    delete process.env.OPENAI_APPS_CHALLENGE;
    assert.equal((await fetch(url)).status, 404);
    process.env.OPENAI_APPS_CHALLENGE = "   ";
    assert.equal((await fetch(url)).status, 404, "a blank value counts as unset");

    process.env.OPENAI_APPS_CHALLENGE = "  oa-challenge-token-123\n";
    const configured = await fetch(url);
    assert.equal(configured.status, 200);
    assert.match(configured.headers.get("content-type") ?? "", /^text\/plain/);
    assert.equal(configured.headers.get("www-authenticate"), null);
    assert.equal(await configured.text(), "oa-challenge-token-123");
  } finally {
    if (previous === undefined) delete process.env.OPENAI_APPS_CHALLENGE;
    else process.env.OPENAI_APPS_CHALLENGE = previous;
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

/** Streamable HTTP may answer as JSON or as one SSE `data:` event; return the JSON-RPC result. */
function parseRpcResult(body: string): unknown {
  const json = body.trimStart().startsWith("{")
    ? body
    : body
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length).trim())
        .join("");
  return (JSON.parse(json) as { result?: unknown }).result;
}

test("protected onboarding tool scope mapping distinguishes reads from mutations", () => {
  const call = (name: string) => requiredScopeForMcpRequest({ method: "tools/call", params: { name } });
  assert.equal(call("get_sulvo_revenue_onboarding_status"), "onboarding:read");
  assert.equal(call("start_sulvo_revenue_onboarding"), "onboarding:write");
  assert.equal(call("review_sulvo_placement_recommendations"), "onboarding:write");
  assert.equal(call("verify_sulvo_placement_installation"), "onboarding:write");
  assert.equal(call("lock_sulvo_placement_revision"), "onboarding:write");
  assert.equal(call("run_publisher_revenue_audit"), undefined);
  assert.equal(requiredScopeForMcpRequest({ method: "tools/list" }), undefined);

  // A JSON-RPC batch (array) must be gated by the HIGHEST scope among its protected tool calls, so a
  // write tool can't be smuggled past optional auth by wrapping it in a one-element array.
  const batchCall = (...names: string[]) =>
    requiredScopeForMcpRequest(names.map((name) => ({ method: "tools/call", params: { name } })));
  assert.equal(batchCall("submit_sulvo_activation_workspace"), "onboarding:write");
  assert.equal(batchCall("get_sulvo_revenue_onboarding_status"), "onboarding:read");
  assert.equal(batchCall("get_sulvo_revenue_onboarding_status", "rollback_sulvo_activation"), "onboarding:write");
  assert.equal(batchCall("run_publisher_revenue_audit"), undefined);
  assert.equal(requiredScopeForMcpRequest([]), undefined);
});

test("makeSulvoApiKeyValidator is fail-closed: only a fully-approved key passes", async () => {
  const respond =
    (status: number, body: unknown = {}): typeof fetch =>
    (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as typeof fetch;
  const validate = (status: number, body?: unknown): Promise<boolean> =>
    makeSulvoApiKeyValidator({ fetchImpl: respond(status, body) })("key");

  assert.equal(await validate(200, { data: { status: "approved", approved: true } }), true); // approved
  assert.equal(await validate(200, { data: { status: "limited" } }), false); // instant-approved, not full
  assert.equal(await validate(200, { data: { status: "denied" } }), false);
  assert.equal(await validate(403), false); // forbidden/unscoped → can't confirm approval
  assert.equal(await validate(401), false); // bad key
  assert.equal(await validate(500), false); // upstream error → can't confirm
  // A network failure (fetch throws) must also reject.
  const netFail = makeSulvoApiKeyValidator({
    fetchImpl: (async () => {
      throw new Error("boom");
    }) as typeof fetch,
  });
  assert.equal(await netFail("key"), false);
});

const sampleAuditReport: RevenueAuditReport = {
  domain: "example.com",
  generatedAt: "2026-06-15T00:00:00.000Z",
  status: "completed",
  summary: "Sample.",
  findings: [],
  revenueImpactMatrix: [],
  checksRun: [],
  artifacts: [],
  limitations: [],
  markdown: "# Sample",
};
