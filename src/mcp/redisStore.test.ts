import test from "node:test";
import assert from "node:assert/strict";

import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { Response } from "express";

import {
  nowSeconds,
  type AccessTokenRecord,
  type AuthorizationCodeRecord,
  type PendingAuthorization,
  type RefreshTokenRecord,
} from "./oauthStore.js";
import { RedisOAuthStore, type RedisLike } from "./redisStore.js";
import { SulvoOAuthProvider } from "./sulvoOAuthProvider.js";

/** In-memory RedisLike with TTL + the same atomic semantics the real adapter relies on. */
class FakeRedis implements RedisLike {
  readonly map = new Map<string, { value: string; expireAtMs?: number }>();

  private live(key: string): { value: string; expireAtMs?: number } | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.expireAtMs !== undefined && e.expireAtMs <= Date.now()) {
      this.map.delete(key); // TTL eviction
      return undefined;
    }
    return e;
  }
  async get(key: string): Promise<string | null> {
    return this.live(key)?.value ?? null;
  }
  async setEx(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.map.set(key, { value, expireAtMs: Date.now() + ttlSeconds * 1000 });
  }
  async setPersist(key: string, value: string): Promise<void> {
    this.map.set(key, { value });
  }
  async del(key: string): Promise<void> {
    this.map.delete(key);
  }
  async getDel(key: string): Promise<string | null> {
    const e = this.live(key);
    this.map.delete(key);
    return e?.value ?? null;
  }
  async incrJsonField(key: string, field: string): Promise<number | null> {
    const e = this.live(key);
    if (!e) return null;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(e.value) as Record<string, unknown>;
    } catch {
      return null;
    }
    if (typeof obj !== "object" || obj === null) return null;
    const next = (Number(obj[field]) || 0) + 1;
    obj[field] = next;
    this.map.set(key, { value: JSON.stringify(obj), expireAtMs: e.expireAtMs }); // KEEPTTL
    return next;
  }
  async close(): Promise<void> {}
}

const access = (o: Partial<AccessTokenRecord> = {}): AccessTokenRecord => ({
  clientId: "c1",
  scopes: ["reports"],
  encryptedSulvoKey: "enc-blob",
  expiresAt: nowSeconds() + 3600,
  ...o,
});
const refresh = (o: Partial<RefreshTokenRecord> = {}): RefreshTokenRecord => ({
  clientId: "c1",
  scopes: ["reports"],
  encryptedSulvoKey: "enc-blob",
  expiresAt: nowSeconds() + 86400,
  ...o,
});
const codeRec = (o: Partial<AuthorizationCodeRecord> = {}): AuthorizationCodeRecord => ({
  clientId: "c1",
  redirectUri: "https://client.example/cb",
  codeChallenge: "x".repeat(43),
  scopes: ["reports"],
  encryptedSulvoKey: "enc-blob",
  expiresAt: nowSeconds() + 300,
  ...o,
});
const pendingRec = (o: Partial<PendingAuthorization> = {}): PendingAuthorization => ({
  clientId: "c1",
  redirectUri: "https://client.example/cb",
  codeChallenge: "x".repeat(43),
  scopes: ["reports"],
  expiresAt: nowSeconds() + 600,
  failedAttempts: 0,
  ...o,
});

test("RedisOAuthStore round-trips records as JSON and deletes them", async () => {
  const store = new RedisOAuthStore(new FakeRedis());
  const rec = access();
  await store.saveAccessToken("tok", rec);
  assert.deepEqual(await store.getAccessToken("tok"), rec);
  await store.deleteAccessToken("tok");
  assert.equal(await store.getAccessToken("tok"), undefined);
});

test("consumeCode / consumeRefreshToken are atomic single-use (GETDEL)", async () => {
  const store = new RedisOAuthStore(new FakeRedis());
  const c = codeRec();
  await store.saveCode("abc", c);
  assert.deepEqual(await store.consumeCode("abc"), c);
  assert.equal(await store.consumeCode("abc"), undefined); // gone after first redemption

  const r = refresh();
  await store.saveRefreshToken("rt", r);
  assert.deepEqual(await store.consumeRefreshToken("rt"), r);
  assert.equal(await store.consumeRefreshToken("rt"), undefined);
});

test("peekCode is non-consuming", async () => {
  const store = new RedisOAuthStore(new FakeRedis());
  await store.saveCode("abc", codeRec());
  assert.ok(await store.peekCode("abc"));
  assert.ok(await store.peekCode("abc")); // still there
  assert.ok(await store.consumeCode("abc")); // consume removes it
  assert.equal(await store.peekCode("abc"), undefined);
});

test("already-expired records are not written", async () => {
  const fake = new FakeRedis();
  const store = new RedisOAuthStore(fake);
  await store.saveAccessToken("old", access({ expiresAt: nowSeconds() - 5 }));
  assert.equal(await store.getAccessToken("old"), undefined);
  assert.equal(fake.map.size, 0, "an expired record should not occupy a key");
});

test("reads defensively drop a record whose own expiresAt is past (clock-skew safety)", async () => {
  const fake = new FakeRedis();
  const store = new RedisOAuthStore(fake);
  // Redis still holds the key (TTL not yet evicted) but the record's expiresAt is in the past.
  await fake.setEx("prma:oauth:access:skew", JSON.stringify(access({ expiresAt: nowSeconds() - 1 })), 60);
  assert.equal(await store.getAccessToken("skew"), undefined);
});

test("incrementPendingFailedAttempts is atomic, preserves the record, and reports missing", async () => {
  const store = new RedisOAuthStore(new FakeRedis());
  await store.savePending("t1", pendingRec());
  assert.equal(await store.incrementPendingFailedAttempts("t1"), 1);
  assert.equal(await store.incrementPendingFailedAttempts("t1"), 2);
  const after = await store.peekPending("t1");
  assert.equal(after?.failedAttempts, 2);
  assert.equal(after?.clientId, "c1", "the rest of the record survives the increment");
  assert.equal(after?.redirectUri, "https://client.example/cb");
  assert.equal(await store.incrementPendingFailedAttempts("missing"), undefined);
});

test("registered clients persist (no TTL)", async () => {
  const store = new RedisOAuthStore(new FakeRedis());
  const client: OAuthClientInformationFull = { client_id: "client-1", redirect_uris: ["https://client.example/cb"] };
  assert.deepEqual(await store.registerClient(client), client);
  assert.deepEqual(await store.getClient("client-1"), client);
  assert.equal(await store.getClient("nope"), undefined);
});

// ---- Integration: RedisOAuthStore is a drop-in for the provider --------------

const CLIENT: OAuthClientInformationFull = { client_id: "client-1", redirect_uris: ["https://client.example/cb"] };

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

test("end-to-end OAuth flow works against the Redis store", async () => {
  const provider = new SulvoOAuthProvider({
    store: new RedisOAuthStore(new FakeRedis()),
    validateSulvoApiKey: async (k) => k === "good-key",
  });
  const res = mockRes();
  await provider.authorize(
    CLIENT,
    { codeChallenge: "x".repeat(43), redirectUri: CLIENT.redirect_uris[0]!, state: "s", scopes: ["reports"] },
    res,
  );
  const ticket = res._body.match(/name="ticket" value="([^"]+)"/)?.[1];
  assert.ok(ticket);

  // A wrong key is rejected but the ticket survives.
  await assert.rejects(() => provider.completeInteractiveLogin(ticket!, "bad"));

  const { redirectTo } = await provider.completeInteractiveLogin(ticket!, "good-key");
  const code = new URL(redirectTo).searchParams.get("code")!;
  assert.ok(code);

  const tokens = await provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]);
  assert.equal((await provider.verifyAccessToken(tokens.access_token)).extra?.sulvoApiKey, "good-key");

  // Single-use code + rotating, single-use refresh token hold on the Redis store too.
  await assert.rejects(() => provider.exchangeAuthorizationCode(CLIENT, code, undefined, CLIENT.redirect_uris[0]));
  const rotated = await provider.exchangeRefreshToken(CLIENT, tokens.refresh_token!);
  assert.notEqual(rotated.refresh_token, tokens.refresh_token);
  await assert.rejects(() => provider.exchangeRefreshToken(CLIENT, tokens.refresh_token!));
});

test("the per-ticket wrong-key cap burns the ticket on the Redis store", async () => {
  const provider = new SulvoOAuthProvider({
    store: new RedisOAuthStore(new FakeRedis()),
    validateSulvoApiKey: async (k) => k === "good-key",
  });
  const res = mockRes();
  await provider.authorize(
    CLIENT,
    { codeChallenge: "x".repeat(43), redirectUri: CLIENT.redirect_uris[0]! },
    res,
  );
  const ticket = res._body.match(/name="ticket" value="([^"]+)"/)?.[1]!;
  for (let i = 0; i < 5; i += 1) {
    await assert.rejects(() => provider.completeInteractiveLogin(ticket, "wrong"));
  }
  // Burned: even the right key no longer works.
  await assert.rejects(() => provider.completeInteractiveLogin(ticket, "good-key"));
});
