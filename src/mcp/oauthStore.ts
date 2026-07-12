import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";

/** Prefix stamped on issued OAuth access tokens so the dual-mode bearer verifier can tell
 *  an OAuth token (verify against the store) from a raw Sulvo API key (no store dependency;
 *  authority enforced downstream by the Sulvo API). A raw key never carries this prefix. */
export const ACCESS_TOKEN_PREFIX = "prma_at_";

// ---- Encryption (Sulvo keys at rest) ----------------------------------------
//
// The user's Sulvo API key is the bearer-of-real-power, so it is encrypted before
// it is stored (AES-256-GCM). In-memory this is belt-and-suspenders; it becomes
// load-bearing the moment the store is swapped for Redis/DB in production, and it
// keeps the raw key out of any accidental store dump or log.

const ENC_ALGO = "aes-256-gcm";
const ENC_IV_BYTES = 12;
const ENC_TAG_BYTES = 16;
// AAD pins the ciphertext to this scheme/version so a blob can't be relabeled or
// relocated into a different format, and gives a clean rotation point.
const ENC_AAD = Buffer.from("sulvo-oauth-key:v1");

let cachedEncKey: Buffer | undefined;
let warnedEphemeralKey = false;

function encryptionKey(): Buffer {
  if (cachedEncKey) return cachedEncKey;
  const configured = process.env.SULVO_OAUTH_ENC_KEY;
  if (configured) {
    const buf = Buffer.from(configured, "base64");
    if (buf.length !== 32) {
      throw new Error("SULVO_OAUTH_ENC_KEY must be a base64-encoded 32-byte key.");
    }
    cachedEncKey = buf;
    return buf;
  }
  // Dev-only fallback: an ephemeral key, regenerated each process start. Tokens do
  // not survive a restart anyway with the in-memory store, so this is acceptable for
  // local development. Production fails closed before reaching here (see startMcpHttpServer).
  if (!warnedEphemeralKey) {
    warnedEphemeralKey = true;
    process.stderr.write(
      "warning: SULVO_OAUTH_ENC_KEY is not set; using an ephemeral encryption key (dev only).\n",
    );
  }
  cachedEncKey = randomBytes(32);
  return cachedEncKey;
}

export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(ENC_IV_BYTES);
  const cipher = createCipheriv(ENC_ALGO, encryptionKey(), iv, { authTagLength: ENC_TAG_BYTES });
  cipher.setAAD(ENC_AAD);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  // iv.ciphertext.tag, each base64url, dot-separated.
  return [iv, ciphertext, tag].map((b) => b.toString("base64url")).join(".");
}

export function decryptSecret(payload: string): string {
  const parts = payload.split(".");
  if (parts.length !== 3) throw new Error("Malformed encrypted secret.");
  const [iv, ciphertext, tag] = parts.map((p) => Buffer.from(p, "base64url"));
  // Pin IV + tag lengths: Node's GCM otherwise accepts a truncated tag (down to 4
  // bytes = 32-bit integrity), which is a forgery downgrade once a shared store can
  // hold attacker-tampered blobs.
  if (iv!.length !== ENC_IV_BYTES || tag!.length !== ENC_TAG_BYTES) {
    throw new Error("Encrypted secret has an invalid IV or auth-tag length.");
  }
  const decipher = createDecipheriv(ENC_ALGO, encryptionKey(), iv!, { authTagLength: ENC_TAG_BYTES });
  decipher.setAAD(ENC_AAD);
  decipher.setAuthTag(tag!);
  return Buffer.concat([decipher.update(ciphertext!), decipher.final()]).toString("utf8");
}

// ---- Records ----------------------------------------------------------------

/** A short-lived federation ticket holding both MCP-client and Surge PKCE state. */
export interface PendingAuthorization {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  scopes: string[];
  resource?: string;
  connectorCodeVerifier?: string;
  expiresAt: number;
  /** Wrong-key attempts so far; the ticket is dropped after a small cap. */
  failedAttempts: number;
}

export interface StoredCredential {
  /** Legacy hosted grants remain readable until they expire. */
  encryptedSulvoKey?: string;
  /** Surge connector grants are kept distinct from Sulvo API keys. */
  encryptedConnectorToken?: string;
  encryptedConnectorRefreshToken?: string;
  connectorSubject?: string;
  connectorAccountId?: string;
  connectorExpiresAt?: number;
}

/** A one-time authorization code bound to a stored credential and MCP PKCE challenge. */
export interface AuthorizationCodeRecord {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scopes: string[];
  resource?: string;
  expiresAt: number;
  credential: StoredCredential;
}

export interface AccessTokenRecord {
  clientId: string;
  scopes: string[];
  resource?: string;
  expiresAt: number;
  credential: StoredCredential;
}

export interface RefreshTokenRecord {
  clientId: string;
  scopes: string[];
  resource?: string;
  expiresAt: number;
  credential: StoredCredential;
}

// ---- Store ------------------------------------------------------------------

/**
 * Storage seam for the OAuth provider. Methods are async so a single interface backs
 * both the in-memory dev store (below) and the Redis store used in production
 * (src/mcp/redisStore.ts), where tokens must survive restarts and scale past one instance.
 *
 * IMPORTANT for any shared (Redis/DB) implementation:
 *  - Single-use of codes and refresh tokens relies on the ATOMIC consume* methods
 *    (get-and-delete in one step, e.g. GETDEL / a Lua script). A naive get-then-delete
 *    lets two concurrent token requests both redeem one code. The peek* reads are
 *    deliberately non-consuming and must not be used as the single-use check.
 *  - The per-ticket wrong-key cap relies on the ATOMIC incrementPendingFailedAttempts;
 *    a read-modify-write of the record would lose updates under concurrency and weaken
 *    the cap (an amplification guard, so the weakening matters).
 */
export interface OAuthStore {
  getClient(clientId: string): Promise<OAuthClientInformationFull | undefined>;
  registerClient(client: OAuthClientInformationFull): Promise<OAuthClientInformationFull>;

  savePending(ticket: string, record: PendingAuthorization): Promise<void>;
  peekPending(ticket: string): Promise<PendingAuthorization | undefined>;
  /** Atomic single-use federation callback redemption. */
  consumePending(ticket: string): Promise<PendingAuthorization | undefined>;
  deletePending(ticket: string): Promise<void>;
  /** Atomically increment the ticket's failed-attempt counter (preserving its TTL) and
   *  return the new count; undefined if the ticket no longer exists / has expired. */
  incrementPendingFailedAttempts(ticket: string): Promise<number | undefined>;

  saveCode(code: string, record: AuthorizationCodeRecord): Promise<void>;
  peekCode(code: string): Promise<AuthorizationCodeRecord | undefined>;
  /** Atomic single-use redemption: returns the (unexpired) record and deletes it. */
  consumeCode(code: string): Promise<AuthorizationCodeRecord | undefined>;

  saveAccessToken(token: string, record: AccessTokenRecord): Promise<void>;
  getAccessToken(token: string): Promise<AccessTokenRecord | undefined>;
  deleteAccessToken(token: string): Promise<void>;

  saveRefreshToken(token: string, record: RefreshTokenRecord): Promise<void>;
  getRefreshToken(token: string): Promise<RefreshTokenRecord | undefined>;
  deleteRefreshToken(token: string): Promise<void>;
  /** Atomic single-use rotation: returns the (unexpired) record and deletes it. */
  consumeRefreshToken(token: string): Promise<RefreshTokenRecord | undefined>;

  /** Release any underlying resources (e.g. a Redis connection) on shutdown. */
  close(): Promise<void>;
}

export class InMemoryOAuthStore implements OAuthStore {
  private readonly clients = new Map<string, OAuthClientInformationFull>();
  private readonly pending = new Map<string, PendingAuthorization>();
  private readonly codes = new Map<string, AuthorizationCodeRecord>();
  private readonly accessTokens = new Map<string, AccessTokenRecord>();
  private readonly refreshTokens = new Map<string, RefreshTokenRecord>();

  async getClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
    return this.clients.get(clientId);
  }
  async registerClient(client: OAuthClientInformationFull): Promise<OAuthClientInformationFull> {
    this.clients.set(client.client_id, client);
    return client;
  }

  async savePending(ticket: string, record: PendingAuthorization): Promise<void> {
    this.pending.set(ticket, record);
  }
  async peekPending(ticket: string): Promise<PendingAuthorization | undefined> {
    return notExpired(this.pending, ticket);
  }
  async consumePending(ticket: string): Promise<PendingAuthorization | undefined> {
    const record = notExpired(this.pending, ticket);
    this.pending.delete(ticket);
    return record;
  }
  async deletePending(ticket: string): Promise<void> {
    this.pending.delete(ticket);
  }
  async incrementPendingFailedAttempts(ticket: string): Promise<number | undefined> {
    const record = notExpired(this.pending, ticket);
    if (!record) return undefined;
    record.failedAttempts += 1;
    return record.failedAttempts;
  }

  async saveCode(code: string, record: AuthorizationCodeRecord): Promise<void> {
    this.codes.set(code, record);
  }
  async peekCode(code: string): Promise<AuthorizationCodeRecord | undefined> {
    return notExpired(this.codes, code);
  }
  async consumeCode(code: string): Promise<AuthorizationCodeRecord | undefined> {
    const record = notExpired(this.codes, code);
    this.codes.delete(code);
    return record;
  }

  async saveAccessToken(token: string, record: AccessTokenRecord): Promise<void> {
    this.accessTokens.set(token, record);
  }
  async getAccessToken(token: string): Promise<AccessTokenRecord | undefined> {
    return notExpired(this.accessTokens, token);
  }
  async deleteAccessToken(token: string): Promise<void> {
    this.accessTokens.delete(token);
  }

  async saveRefreshToken(token: string, record: RefreshTokenRecord): Promise<void> {
    this.refreshTokens.set(token, record);
  }
  async getRefreshToken(token: string): Promise<RefreshTokenRecord | undefined> {
    // Expiry-filtered like every sibling getter (and the Redis impl); the provider also
    // re-checks expiry on the rotation path, but a non-filtering read here was a latent trap.
    return notExpired(this.refreshTokens, token);
  }
  async deleteRefreshToken(token: string): Promise<void> {
    this.refreshTokens.delete(token);
  }
  async consumeRefreshToken(token: string): Promise<RefreshTokenRecord | undefined> {
    const record = notExpired(this.refreshTokens, token);
    this.refreshTokens.delete(token);
    return record;
  }

  async close(): Promise<void> {
    // Nothing to release for the in-memory store.
  }
}

/** Read a record, evicting (and returning undefined for) anything past its expiry. */
function notExpired<T extends { expiresAt: number }>(map: Map<string, T>, key: string): T | undefined {
  const record = map.get(key);
  if (!record) return undefined;
  if (record.expiresAt < nowSeconds()) {
    map.delete(key);
    return undefined;
  }
  return record;
}

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}
