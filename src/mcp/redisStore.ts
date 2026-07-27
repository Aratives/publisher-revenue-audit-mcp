import { Redis } from "ioredis";

import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";

import {
  nowSeconds,
  type AccessTokenRecord,
  type AuthorizationCodeRecord,
  type OAuthStore,
  type PendingAuthorization,
  type RefreshTokenRecord,
} from "./oauthStore.js";

/**
 * The narrow set of Redis operations the store needs, expressed semantically so the
 * store is testable against an in-memory fake and the ioredis specifics (GETDEL, Lua,
 * KEEPTTL) live in one adapter. Requires Redis >= 6.2 (GETDEL).
 */
export interface RedisLike {
  get(key: string): Promise<string | null>;
  /** SET key value with an expiry in whole seconds (the record's remaining TTL). */
  setEx(key: string, value: string, ttlSeconds: number): Promise<void>;
  /** SET key value with no expiry (registered clients persist). */
  setPersist(key: string, value: string): Promise<void>;
  del(key: string): Promise<void>;
  /** Atomic GETDEL: return the value and delete the key in one step (single-use redemption). */
  getDel(key: string): Promise<string | null>;
  /**
   * Atomically: JSON-decode the value at `key`, increment numeric `field` by 1, write it
   * back PRESERVING the key's existing TTL, and return the new field value. null if the
   * key is missing/expired or the value is not decodable JSON.
   */
  incrJsonField(key: string, field: string): Promise<number | null>;
  close(): Promise<void>;
}

const KEY_PREFIX = "prma:oauth:";
const k = {
  client: (id: string) => `${KEY_PREFIX}client:${id}`,
  pending: (ticket: string) => `${KEY_PREFIX}pending:${ticket}`,
  code: (code: string) => `${KEY_PREFIX}code:${code}`,
  access: (token: string) => `${KEY_PREFIX}access:${token}`,
  refresh: (token: string) => `${KEY_PREFIX}refresh:${token}`,
};

/**
 * Redis-backed OAuthStore for the hosted MCP. Records are JSON-serialized (the Sulvo key
 * inside is already AES-GCM-encrypted by the provider). Expiry is enforced by Redis TTLs
 * derived from each record's expiresAt; single-use codes/refresh tokens are consumed with
 * an atomic GETDEL, and the per-ticket wrong-key counter is bumped with an atomic Lua
 * read-modify-write (KEEPTTL) so neither can be raced.
 */
export class RedisOAuthStore implements OAuthStore {
  constructor(private readonly redis: RedisLike) {}

  async getClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
    return parse<OAuthClientInformationFull>(await this.redis.get(k.client(clientId)));
  }
  async registerClient(client: OAuthClientInformationFull): Promise<OAuthClientInformationFull> {
    // Registered clients have no expiry (DCR registrations persist).
    await this.redis.setPersist(k.client(client.client_id), JSON.stringify(client));
    return client;
  }

  async savePending(ticket: string, record: PendingAuthorization): Promise<void> {
    await this.saveWithExpiry(k.pending(ticket), record);
  }
  async peekPending(ticket: string): Promise<PendingAuthorization | undefined> {
    return this.read<PendingAuthorization>(await this.redis.get(k.pending(ticket)));
  }
  async consumePending(ticket: string): Promise<PendingAuthorization | undefined> {
    return this.read<PendingAuthorization>(await this.redis.getDel(k.pending(ticket)));
  }
  async deletePending(ticket: string): Promise<void> {
    await this.redis.del(k.pending(ticket));
  }
  async incrementPendingFailedAttempts(ticket: string): Promise<number | undefined> {
    const next = await this.redis.incrJsonField(k.pending(ticket), "failedAttempts");
    return next === null ? undefined : next;
  }

  async saveCode(code: string, record: AuthorizationCodeRecord): Promise<void> {
    await this.saveWithExpiry(k.code(code), record);
  }
  async peekCode(code: string): Promise<AuthorizationCodeRecord | undefined> {
    return this.read<AuthorizationCodeRecord>(await this.redis.get(k.code(code)));
  }
  async consumeCode(code: string): Promise<AuthorizationCodeRecord | undefined> {
    return this.read<AuthorizationCodeRecord>(await this.redis.getDel(k.code(code)));
  }

  async saveAccessToken(token: string, record: AccessTokenRecord): Promise<void> {
    await this.saveWithExpiry(k.access(token), record);
  }
  async getAccessToken(token: string): Promise<AccessTokenRecord | undefined> {
    return this.read<AccessTokenRecord>(await this.redis.get(k.access(token)));
  }
  async deleteAccessToken(token: string): Promise<void> {
    await this.redis.del(k.access(token));
  }

  async saveRefreshToken(token: string, record: RefreshTokenRecord): Promise<void> {
    await this.saveWithExpiry(k.refresh(token), record);
  }
  async getRefreshToken(token: string): Promise<RefreshTokenRecord | undefined> {
    return this.read<RefreshTokenRecord>(await this.redis.get(k.refresh(token)));
  }
  async deleteRefreshToken(token: string): Promise<void> {
    await this.redis.del(k.refresh(token));
  }
  async consumeRefreshToken(token: string): Promise<RefreshTokenRecord | undefined> {
    return this.read<RefreshTokenRecord>(await this.redis.getDel(k.refresh(token)));
  }

  async close(): Promise<void> {
    await this.redis.close();
  }

  /** Persist a record with a Redis TTL = its remaining lifetime. Already-expired records
   *  (ttl <= 0) are not written (and a stale key, if any, is removed). */
  private async saveWithExpiry(key: string, record: { expiresAt: number }): Promise<void> {
    const ttl = record.expiresAt - nowSeconds();
    if (ttl <= 0) {
      await this.redis.del(key);
      return;
    }
    await this.redis.setEx(key, JSON.stringify(record), ttl);
  }

  /** Decode a stored record and defensively drop anything past its own expiresAt (Redis
   *  TTL should have evicted it, but never serve an expired record on a clock skew). */
  private read<T extends { expiresAt: number }>(raw: string | null): T | undefined {
    const record = parse<T>(raw);
    if (!record) return undefined;
    if (record.expiresAt < nowSeconds()) return undefined;
    return record;
  }
}

function parse<T>(raw: string | null): T | undefined {
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

/** Atomic JSON-field increment that preserves the key's TTL. cjson + KEEPTTL are both
 *  built into Redis (>= 6.0; GETDEL elsewhere needs >= 6.2). */
const INCR_JSON_FIELD_LUA = `
local v = redis.call('GET', KEYS[1])
if not v then return nil end
local ok, obj = pcall(cjson.decode, v)
if not ok or type(obj) ~= 'table' then return nil end
obj[ARGV[1]] = (tonumber(obj[ARGV[1]]) or 0) + 1
redis.call('SET', KEYS[1], cjson.encode(obj), 'KEEPTTL')
return obj[ARGV[1]]
`;

/** Build a RedisLike backed by a real ioredis connection. */
export function createIoredisRedisLike(url: string): RedisLike {
  const client = new Redis(url, {
    // Fail fast rather than queue indefinitely if Redis is unreachable; the auth server
    // surfaces the error (a token verify/issue rejects) instead of hanging the request.
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
  });
  // Without a connection-level 'error' listener, ioredis v5 prints "[ioredis] Unhandled
  // error event" to stderr on every reconnect during a Redis outage. Swallow it with a
  // rate-limited structured log so real logs aren't drowned (per-command failures still
  // reject their callers via maxRetriesPerRequest).
  let lastErrorLogAt = 0;
  client.on("error", (err: Error) => {
    const now = Date.now();
    if (now - lastErrorLogAt > 30_000) {
      lastErrorLogAt = now;
      process.stderr.write(
        `${JSON.stringify({ level: "error", component: "redis-oauth-store", status: client.status, message: err.message })}\n`,
      );
    }
  });
  client.defineCommand("incrJsonField", { numberOfKeys: 1, lua: INCR_JSON_FIELD_LUA });
  return {
    get: (key) => client.get(key),
    setEx: async (key, value, ttlSeconds) => {
      await client.set(key, value, "EX", ttlSeconds);
    },
    setPersist: async (key, value) => {
      await client.set(key, value);
    },
    del: async (key) => {
      await client.del(key);
    },
    getDel: (key) => client.getdel(key),
    incrJsonField: (key, field) =>
      (client as unknown as { incrJsonField(k: string, f: string): Promise<number | null> }).incrJsonField(
        key,
        field,
      ),
    close: async () => {
      await client.quit();
    },
  };
}

/** Convenience: a Redis-backed OAuthStore from a connection URL (redis:// or rediss://). */
export function createRedisOAuthStore(url: string): RedisOAuthStore {
  return new RedisOAuthStore(createIoredisRedisLike(url));
}
