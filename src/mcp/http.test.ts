import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";

import { createMcpHttpApp, dualModeVerifier, makeSulvoApiKeyValidator, ownerSubject, perIpRateLimit, requiredScopeForMcpRequest } from "./http.js";
import { getCurrentMcpSource, type RecordMcpRunInput } from "./mcpRunLogger.js";
import { registerIssueTools } from "../issues/register.js";
import { ACCESS_TOKEN_PREFIX, encryptSecret, InMemoryOAuthStore, nowSeconds } from "./oauthStore.js";
import { sulvoApiKeyForRequest } from "./server.js";
import { SulvoOAuthProvider } from "./sulvoOAuthProvider.js";
import { createChatGptDirectoryServer } from "./chatgptServer.js";
import type { DeliverDiagnosticReport } from "./reportDelivery.js";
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

test("production startup refuses nonpersistent OAuth registration storage", () => {
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    'import { startMcpHttpServer } from "./src/mcp/http.ts"; startMcpHttpServer();',
  ], {
    cwd: process.cwd(), encoding: "utf8", timeout: 10_000,
    env: { MCP_PUBLIC_URL: "https://mcp.example", SULVO_OAUTH_ENC_KEY: Buffer.alloc(32, 1).toString("base64"), TSX_DISABLE_CACHE: "1" },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /REDIS_URL is required outside localhost/);
});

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
  const deliveries: unknown[] = [];
  const app = createMcpHttpApp({
    provider,
    issuerUrl: new URL("http://localhost"),
    makeServer: () => {
      const server = new McpServer({ name: "full-test", version: "0.1.0" });
      server.tool("start_sulvo_revenue_onboarding", "protected", {}, async () => ({ content: [{ type: "text", text: "protected" }] }));
      return server;
    },
    audit: false,
    chatgpt: {
      makeServer: () => createChatGptDirectoryServer({
        checkHttps: async (domain) => ({ domain, hosts: [domain], skipped: false, checkedAt: "2026-10-24T00:00:00.000Z", rows: [] }),
        deliverReport: async (input) => { deliveries.push(input); return { status: "accepted" }; },
      }),
    },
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
    const initialized = parseRpcResult(await init.text()) as { instructions?: string };
    assert.match(initialized.instructions ?? "", /explicitly requests a PDF by email/);
    assert.match(initialized.instructions ?? "", /Do not ask for email for an ordinary scan/);
    const sessionId = init.headers.get("mcp-session-id");
    assert.ok(sessionId);

    const list = await rpc("/chatgpt/mcp", sessionId, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, badBearer);
    assert.equal(list.status, 200);
    assert.equal(list.headers.get("www-authenticate"), null);
    const listed = parseRpcResult(await list.text()) as { tools: Array<{ name: string; annotations?: Record<string, unknown>; _meta?: Record<string, unknown> }> };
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
      assert.deepEqual(tool._meta?.securitySchemes, [{ type: "noauth" }], `${tool.name} authentication`);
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

    const diagnostic = await rpc("/chatgpt/mcp", sessionId, {
      jsonrpc: "2.0", id: 30, method: "tools/call",
      params: { name: "check_https_certificate", arguments: { domain: "example.com" } },
    });
    assert.equal(diagnostic.status, 200);
    const diagnosticResult = parseRpcResult(await diagnostic.text()) as { isError?: boolean };
    assert.notEqual(diagnosticResult.isError, true);
    assert.deepEqual(deliveries, [], "ordinary diagnostic never emails or records a lead");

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

    // Public diagnostics must not advertise a sign-in flow. Check both discovery URL
    // conventions and the origin fallback; account OAuth remains discoverable under /mcp.
    assert.equal((await fetch(`${base}/.well-known/oauth-protected-resource`)).status, 404);
    assert.equal((await fetch(`${base}/.well-known/oauth-authorization-server`)).status, 404);
    for (const path of [
      "/.well-known/oauth-protected-resource/chatgpt/mcp",
      "/.well-known/oauth-authorization-server/chatgpt/mcp",
      "/chatgpt/mcp/.well-known/oauth-protected-resource",
      "/chatgpt/mcp/.well-known/oauth-authorization-server",
      "/.well-known/oauth-protected-resource/claude/mcp",
      "/.well-known/oauth-authorization-server/claude/mcp",
      "/claude/mcp/.well-known/oauth-protected-resource",
      "/claude/mcp/.well-known/oauth-authorization-server",
      "/.well-known/oauth-protected-resource/gemini/mcp",
      "/.well-known/oauth-authorization-server/gemini/mcp",
      "/gemini/mcp/.well-known/oauth-protected-resource",
      "/gemini/mcp/.well-known/oauth-authorization-server",
      "/.well-known/oauth-protected-resource/grok-bot/mcp",
      "/.well-known/oauth-authorization-server/grok-bot/mcp",
      "/grok-bot/mcp/.well-known/oauth-protected-resource",
      "/grok-bot/mcp/.well-known/oauth-authorization-server",
      "/.well-known/oauth-protected-resource/grok/mcp",
      "/.well-known/oauth-authorization-server/grok/mcp",
      "/grok/mcp/.well-known/oauth-protected-resource",
      "/grok/mcp/.well-known/oauth-authorization-server",
      "/.well-known/oauth-protected-resource/antigravity/mcp",
      "/.well-known/oauth-authorization-server/antigravity/mcp",
      "/antigravity/mcp/.well-known/oauth-protected-resource",
      "/antigravity/mcp/.well-known/oauth-authorization-server",
    ]) {
      const response = await fetch(`${base}${path}`);
      assert.equal(response.status, 404, path);
      assert.equal(response.headers.get("www-authenticate"), null, path);
    }
    const accountResource = await fetch(`${base}/.well-known/oauth-protected-resource/mcp`);
    assert.equal(accountResource.status, 200);
    const accountResourceBody = (await accountResource.json()) as { authorization_servers?: string[]; bearer_methods_supported?: string[] };
    assert.deepEqual(accountResourceBody.authorization_servers, ["http://localhost/mcp"]);
    assert.deepEqual(accountResourceBody.bearer_methods_supported, ["header"]);
    const accountAuth = await fetch(`${base}/.well-known/oauth-authorization-server/mcp`);
    assert.equal(accountAuth.status, 200);
    const accountAuthBody = (await accountAuth.json()) as { issuer?: string; authorization_endpoint?: string; response_types_supported?: string[]; code_challenge_methods_supported?: string[]; registration_endpoint?: string };
    assert.equal(accountAuthBody.issuer, "http://localhost/mcp");
    assert.equal(accountAuthBody.authorization_endpoint, "http://localhost/authorize");
    const geminiAuth = await fetch(`${base}/mcp/.well-known/oauth-authorization-server`);
    assert.equal(geminiAuth.status, 200);
    const geminiAuthBody = (await geminiAuth.json()) as typeof accountAuthBody;
    assert.deepEqual(geminiAuthBody, accountAuthBody);
    assert.ok(geminiAuthBody.response_types_supported?.includes("code"));
    assert.ok(geminiAuthBody.code_challenge_methods_supported?.includes("S256"));
    assert.equal(geminiAuthBody.registration_endpoint, "http://localhost/register");
    const geminiResource = await fetch(`${base}/mcp/.well-known/oauth-protected-resource`);
    assert.equal(geminiResource.status, 200);
    assert.deepEqual(await geminiResource.json(), accountResourceBody);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test("all public paths share opt-in PDF delivery, log platform source, and account services stay separate", async () => {
  const deliveries: Parameters<DeliverDiagnosticReport>[0][] = [];
  const recordedRuns: Array<RecordMcpRunInput & { resolvedSource: string | undefined }> = [];
  const recordRun = (input: RecordMcpRunInput) => {
    recordedRuns.push({ ...input, resolvedSource: input.source ?? getCurrentMcpSource() });
  };
  const directory = {
    checkHttps: async (domain: string) => ({ domain, hosts: [domain], skipped: false, checkedAt: "2026-10-24T00:00:00.000Z", rows: [] }),
  };
  const app = createMcpHttpApp({
    provider: testProvider(),
    issuerUrl: new URL("http://localhost"),
    makeServer: () => {
      const server = new McpServer({ name: "account-test", version: "0.1.0" });
      server.tool("get_sulvo_report", "account report", {}, async () => ({ content: [{ type: "text", text: "report" }] }));
      registerIssueTools(server, { recordRun });
      return server;
    },
    audit: false,
    deliverReport: async (input) => { deliveries.push(input); return { status: "accepted" }; },
    recordRun,
    chatgpt: { dependencies: directory },
    claude: { dependencies: directory },
    gemini: { dependencies: directory },
    grokBot: { dependencies: directory },
    grokPlugin: { dependencies: directory },
    antigravity: { dependencies: directory },
  });
  const server = app.listen(0);
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    const initialize = (
      endpoint: string,
      clientInfo: { name: string; version: string } = { name: "test", version: "1" },
      extraHeaders: Record<string, string> = {},
    ) =>
      fetch(`${base}${endpoint}`, {
        method: "POST",
        headers: { ...headers, ...extraHeaders },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo },
        }),
      });
    const rpc = (
      endpoint: string,
      sessionId: string,
      id: number,
      method: string,
      params: unknown,
      extraHeaders: Record<string, string> = {},
    ) =>
      fetch(`${base}${endpoint}`, {
        method: "POST",
        headers: { ...headers, ...extraHeaders, "mcp-session-id": sessionId },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      });
    const paths = [
      ["/chatgpt/mcp"],
      ["/claude/mcp"],
      ["/gemini/mcp"],
      ["/grok-bot/mcp"],
      ["/grok/mcp"],
      ["/antigravity/mcp"],
    ] as const;
    const sessions: string[] = [];

    for (const [endpoint] of paths) {
      const init = await initialize(endpoint);
      assert.equal(init.status, 200, endpoint);
      assert.equal(init.headers.get("www-authenticate"), null, endpoint);
      const sessionId = init.headers.get("mcp-session-id");
      assert.ok(sessionId, endpoint);
      sessions.push(sessionId);
      const list = await rpc(endpoint, sessionId, 2, "tools/list", {});
      assert.equal(list.status, 200, endpoint);
      const listed = parseRpcResult(await list.text()) as { tools: Array<{ name: string }> };
      assert.deepEqual(
        listed.tools.map((tool) => tool.name).sort(),
        [
          "check_crawler_blocks",
          "check_https_certificate",
          "get_publisher_revenue_audit_checklist",
          "run_agentic_readiness_audit",
          "run_publisher_revenue_audit",
        ],
        endpoint,
      );
      const checklist = await rpc(endpoint, sessionId, 3, "tools/call", {
        name: "get_publisher_revenue_audit_checklist",
        arguments: {},
      });
      assert.equal(checklist.status, 200, endpoint);
      assert.match(await checklist.text(), /Publisher Public Revenue Screen Checklist/);
    }
    assert.equal(deliveries.length, 0, "the checklist sends nothing on any public path");
    assert.equal(recordedRuns.length, 0, "the checklist logs no diagnostic runs");

    for (const [index, [endpoint]] of paths.entries()) {
      const diagnostic = await rpc(paths[index][0], sessions[index], 4, "tools/call", {
        name: "check_https_certificate",
        arguments: { domain: "example.com" },
      });
      assert.equal(diagnostic.status, 200, endpoint);
      const diagnosticResult = parseRpcResult(await diagnostic.text()) as { isError?: boolean };
      assert.notEqual(diagnosticResult.isError, true, endpoint);
    }
    assert.equal(deliveries.length, 0, "ordinary diagnostics have no delivery side effect");
    assert.deepEqual(
      recordedRuns.map((run) => run.resolvedSource),
      ["GPT", "Claude", "Gemini", "Grok Bot", "Grok", "Antigravity"],
    );

    // Claude clients connecting via the live /chatgpt/mcp connector URL are classified as Claude.
    const claudeViaSharedInit = await initialize("/chatgpt/mcp", { name: "claude-ai", version: "1.0" });
    const claudeViaSharedSession = claudeViaSharedInit.headers.get("mcp-session-id");
    assert.ok(claudeViaSharedSession);
    const claudeDiagnostic = await rpc("/chatgpt/mcp", claudeViaSharedSession, 40, "tools/call", {
      name: "check_https_certificate",
      arguments: { domain: "claude-shared.example" },
    });
    assert.equal(claudeDiagnostic.status, 200);
    assert.equal(recordedRuns[recordedRuns.length - 1]?.resolvedSource, "Claude");
    assert.equal(recordedRuns[recordedRuns.length - 1]?.domain, "claude-shared.example");
    recordedRuns.length = 0;

    for (const [index, [endpoint]] of paths.entries()) {
      const invalid = await rpc(endpoint, sessions[index], 5, "tools/call", {
        name: "check_https_certificate", arguments: { domain: "example.com", form: "GPT plugin", userEmail: "unused@example.org" },
      });
      assert.equal((parseRpcResult(await invalid.text()) as { isError?: boolean }).isError, true);
      const requested = await rpc(endpoint, sessions[index], 6, "tools/call", {
        name: "check_https_certificate", arguments: { domain: "example.com", reportEmail: "report@example.org" },
      });
      const result = parseRpcResult(await requested.text()) as { isError?: boolean; structuredContent: { emailDelivery: { status: string } } };
      assert.notEqual(result.isError, true);
      assert.equal(result.structuredContent.emailDelivery.status, "accepted");
    }
    assert.equal(deliveries.length, paths.length, "all public mounts use the shared sender only for explicit delivery");
    assert.ok(deliveries.every((input) => input.recipient === "report@example.org" && input.reportType === "check_https_certificate"));

    const accountInit = await initialize("/mcp");
    assert.equal(accountInit.status, 200);
    const accountSession = accountInit.headers.get("mcp-session-id");
    assert.ok(accountSession);
    const accountList = await rpc("/mcp", accountSession, 2, "tools/list", {});
    const accountTools = parseRpcResult(await accountList.text()) as { tools: Array<{ name: string }> };
    assert.deepEqual(accountTools.tools.map((tool) => tool.name).sort(), [
      "check_crawler_blocks",
      "check_https_certificate",
      "get_sulvo_report",
      "run_agentic_readiness_audit",
    ]);
    assert.equal(deliveries.length, paths.length, "account /mcp does not use public report delivery");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test("account OAuth uses persistent clients, real federation, PKCE, resource binding and refresh rotation", async () => {
  const store = new InMemoryOAuthStore();
  let generation = 0;
  const upstreamRequests: URLSearchParams[] = [];
  const provider = new SulvoOAuthProvider({
    store,
    connectorAuthorizationServerUrl: new URL("http://localhost:9090/connector/oauth"),
    connectorClientId: "https://mcp.example/client-metadata.json",
    connectorRedirectUrl: new URL("http://localhost/oauth/callback"),
    fetchImpl: async (url, init) => {
      assert.equal(String(url), "http://localhost:9090/connector/oauth/token");
      const body = new URLSearchParams(String(init?.body));
      upstreamRequests.push(body);
      generation += 1;
      const payload = Buffer.from(JSON.stringify({ sub: "review-user", accountId: "review-account", exp: nowSeconds() + 900 })).toString("base64url");
      return Response.json({
        access_token: `header.${payload}.test-signature`,
        refresh_token: `upstream-refresh-${generation}`,
        expires_in: 900,
        scope: body.get("scope") ?? "onboarding:read onboarding:write",
        token_type: "Bearer",
      });
    },
  });
  const app = createMcpHttpApp({
    provider,
    issuerUrl: new URL("http://localhost"),
    makeServer: () => {
      const mcp = new McpServer({ name: "account-flow", version: "1" });
      mcp.tool("get_sulvo_revenue_onboarding_status", "protected", {}, async (_input, extra) => ({
        content: [{ type: "text", text: String(extra.authInfo?.extra?.connectorSubject) }],
      }));
      return mcp;
    },
    audit: false,
  });
  const server = app.listen(0);
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
    const register = await fetch(`${base}/register`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: [redirectUri], token_endpoint_auth_method: "client_secret_post", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
    });
    assert.equal(register.status, 201);
    const client = await register.json() as { client_id: string; client_secret: string; client_secret_expires_at: number };
    assert.ok(client.client_id && client.client_secret);
    assert.equal(client.client_secret_expires_at, 0, "review client secret must not silently expire after 30 days");
    assert.equal((await testProvider(store).clientsStore.getClient(client.client_id))?.client_secret, client.client_secret);

    // The previous directory facade must not mint unverified tokens or intercept account OAuth.
    for (const [path, method] of [["/chatgpt/authorize", "GET"], ["/chatgpt/token", "POST"], ["/chatgpt/register", "POST"]]) {
      assert.equal((await fetch(`${base}${path}`, { method })).status, 404, path);
    }
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const authorize = new URL(`${base}/authorize`);
    for (const [key, value] of Object.entries({ response_type: "code", client_id: client.client_id, redirect_uri: redirectUri,
      state: "review-state", code_challenge: challenge, code_challenge_method: "S256", resource: "http://localhost/mcp", scope: "onboarding:read onboarding:write" })) {
      authorize.searchParams.set(key, value);
    }
    const unknownClient = new URL(authorize);
    unknownClient.searchParams.set("client_id", "https://chatgpt.com/oauth/client.json");
    assert.equal((await fetch(unknownClient, { redirect: "manual" })).status, 400);
    const wrongRedirect = new URL(authorize);
    wrongRedirect.searchParams.set("redirect_uri", "https://unregistered.example/callback");
    assert.equal((await fetch(wrongRedirect, { redirect: "manual" })).status, 400);

    const started = await fetch(authorize, { redirect: "manual" });
    assert.equal(started.status, 302);
    const consent = new URL(started.headers.get("location")!);
    assert.equal(consent.origin + consent.pathname, "http://localhost:9090/connector/oauth/authorize");
    assert.equal(consent.searchParams.get("audience"), "onboarding-api");
    assert.equal(consent.searchParams.get("code"), null, "a local authorization code requires successful Surge sign-in first");
    const callback = new URL(`${base}/oauth/callback`);
    callback.searchParams.set("state", consent.searchParams.get("state")!);
    callback.searchParams.set("code", "authenticated-upstream-code");
    const completed = await fetch(callback, { redirect: "manual" });
    assert.equal(completed.status, 302);
    const returnTo = new URL(completed.headers.get("location")!);
    assert.equal(returnTo.origin + returnTo.pathname, redirectUri);
    assert.equal(returnTo.searchParams.get("state"), "review-state");
    const code = returnTo.searchParams.get("code")!;
    assert.ok(code);
    assert.equal(upstreamRequests[0]?.get("grant_type"), "authorization_code");
    assert.ok(upstreamRequests[0]?.get("code_verifier"));

    const exchange = (fields: Record<string, string>) => fetch(`${base}/token`, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: client.client_id, client_secret: client.client_secret, ...fields }),
    });
    const grant = { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier, resource: "http://localhost/mcp" };
    assert.equal((await exchange({ ...grant, client_secret: "wrong-secret" })).status, 400);
    assert.equal((await exchange({ ...grant, code_verifier: "x".repeat(43) })).status, 400);
    assert.equal((await exchange({ ...grant, resource: "http://localhost/chatgpt/mcp" })).status, 400);
    const exchanged = await exchange(grant);
    assert.equal(exchanged.status, 200);
    const tokens = await exchanged.json() as { access_token: string; refresh_token: string };
    assert.ok(tokens.access_token.startsWith(ACCESS_TOKEN_PREFIX));
    assert.equal((await provider.verifyAccessToken(tokens.access_token)).resource?.href, "http://localhost/mcp");
    assert.equal((await exchange(grant)).status, 400, "authorization code cannot be replayed");
    assert.equal((await fetch(callback, { redirect: "manual" })).status, 400, "upstream callback cannot be replayed");

    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    const initialized = await fetch(`${base}/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "oauth-test", version: "1" } } }) });
    assert.equal(initialized.status, 200);
    const sessionId = initialized.headers.get("mcp-session-id")!;
    const call = (bearer?: string) => fetch(`${base}/mcp`, {
      method: "POST", headers: { ...headers, "mcp-session-id": sessionId, ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_sulvo_revenue_onboarding_status", arguments: {} } }),
    });
    assert.equal((await call()).status, 401);
    const record = (await store.getAccessToken(tokens.access_token))!;
    const wrongAudience = ACCESS_TOKEN_PREFIX + "wrong-resource";
    await store.saveAccessToken(wrongAudience, { ...record, resource: "http://localhost/chatgpt/mcp" });
    assert.equal((await call(wrongAudience)).status, 401);
    const noScope = ACCESS_TOKEN_PREFIX + "missing-scope";
    await store.saveAccessToken(noScope, { ...record, scopes: [] });
    assert.equal((await call(noScope)).status, 403);
    const called = await call(tokens.access_token);
    assert.equal(called.status, 200);
    assert.match(await called.text(), /review-user/);

    const refresh = { grant_type: "refresh_token", refresh_token: tokens.refresh_token, resource: "http://localhost/mcp", scope: "onboarding:read" };
    assert.equal((await exchange({ ...refresh, resource: "http://localhost/chatgpt/mcp" })).status, 400);
    assert.equal((await exchange({ ...refresh, scope: "unsupported:scope" })).status, 400);
    const refreshed = await exchange(refresh);
    assert.equal(refreshed.status, 200);
    const next = await refreshed.json() as { access_token: string; refresh_token: string; scope: string };
    assert.notEqual(next.refresh_token, tokens.refresh_token);
    assert.equal(next.scope, "onboarding:read");
    assert.equal((await exchange(refresh)).status, 400);
    assert.equal((await call(next.access_token)).status, 200, "rotated token retains session ownership");
    const revoked = await fetch(`${base}/revoke`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: client.client_id, client_secret: client.client_secret, token: next.access_token }) });
    assert.equal(revoked.status, 200);
    assert.equal((await call(next.access_token)).status, 401);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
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
