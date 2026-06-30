import test from "node:test";
import assert from "node:assert/strict";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";

import { createMcpHttpApp, dualModeVerifier, makeSulvoApiKeyValidator, ownerSubject, perIpRateLimit } from "./http.js";
import { ACCESS_TOKEN_PREFIX, InMemoryOAuthStore } from "./oauthStore.js";
import { sulvoApiKeyForRequest } from "./server.js";
import { SulvoOAuthProvider } from "./sulvoOAuthProvider.js";
import type { RevenueAuditReport } from "../audit/types.js";

function auth(clientId: string, sulvoApiKey?: string): AuthInfo {
  return { token: "t", clientId, scopes: [], extra: sulvoApiKey ? { sulvoApiKey } : {} };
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
  const provider = new SulvoOAuthProvider({
    store: new InMemoryOAuthStore(),
    validateSulvoApiKey: async () => true,
  });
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
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

test("createMcpHttpApp allows UNAUTHENTICATED MCP connections (audit/signup public; report tools self-gate)", async () => {
  const provider = new SulvoOAuthProvider({ store: new InMemoryOAuthStore(), validateSulvoApiKey: async () => true });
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
