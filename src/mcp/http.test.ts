import test from "node:test";
import assert from "node:assert/strict";

import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";

import { dualModeVerifier, makeSulvoApiKeyValidator, ownerSubject, perIpRateLimit } from "./http.js";
import { sulvoApiKeyForRequest } from "./server.js";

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

test("dualModeVerifier accepts an OAuth token OR a raw Sulvo key bearer", async () => {
  // OAuth path: delegate to the provider's verifier.
  const oauth = dualModeVerifier({
    verifyAccessToken: async (t) => ({ token: t, clientId: "oauth-client", scopes: ["x"], extra: { sulvoApiKey: "from-oauth" } }),
  });
  assert.equal((await oauth.verifyAccessToken("oauth-tok")).clientId, "oauth-client");

  // Raw-key path: provider rejects with InvalidTokenError → treat the bearer as a Sulvo key.
  const rawKey = dualModeVerifier({
    verifyAccessToken: async () => {
      throw new InvalidTokenError("not a known token");
    },
  });
  const info = await rawKey.verifyAccessToken("raw-sulvo-key");
  assert.equal(info.clientId, "sulvo-api-key");
  assert.equal(info.extra?.sulvoApiKey, "raw-sulvo-key");
  // An empty bearer is still rejected.
  await assert.rejects(() => rawKey.verifyAccessToken("   "), InvalidTokenError);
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

test("makeSulvoApiKeyValidator is fail-closed: only an authenticated key passes", async () => {
  const respond =
    (status: number, body: unknown = {}): typeof fetch =>
    (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as typeof fetch;
  const validate = (status: number, body?: unknown): Promise<boolean> =>
    makeSulvoApiKeyValidator({ fetchImpl: respond(status, body) })("key");

  assert.equal(await validate(200, { data: [] }), true); // authenticated + scoped
  assert.equal(await validate(403), true); // authenticated, unscoped
  assert.equal(await validate(401), false); // bad key
  assert.equal(await validate(500), false); // upstream error → can't confirm
  // A network failure (fetch throws → undefined status) must also reject.
  const netFail = makeSulvoApiKeyValidator({
    fetchImpl: (async () => {
      throw new Error("boom");
    }) as typeof fetch,
  });
  assert.equal(await netFail("key"), false);
});
