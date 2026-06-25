import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";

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

/** A short-lived interactive-login ticket: the OAuth authorize params held server-side
 *  while the user proves their Sulvo identity, so none of them are trusted from the form. */
export interface PendingAuthorization {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  scopes: string[];
  resource?: string;
  expiresAt: number;
  /** Wrong-key attempts so far; the ticket is dropped after a small cap. */
  failedAttempts: number;
}

/** A one-time authorization code, bound to the (encrypted) Sulvo key and the PKCE challenge. */
export interface AuthorizationCodeRecord {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scopes: string[];
  resource?: string;
  encryptedSulvoKey: string;
  expiresAt: number;
}

export interface AccessTokenRecord {
  clientId: string;
  scopes: string[];
  resource?: string;
  encryptedSulvoKey: string;
  expiresAt: number;
}

export interface RefreshTokenRecord {
  clientId: string;
  scopes: string[];
  resource?: string;
  encryptedSulvoKey: string;
  expiresAt: number;
}

// ---- Store ------------------------------------------------------------------

/**
 * Storage seam for the OAuth provider. The in-memory implementation below is for a
 * single dev instance; production on Railway must back this with a shared store
 * (Redis/DB) so tokens survive restarts and scale beyond one instance.
 *
 * IMPORTANT for that migration: single-use of codes and refresh tokens relies on the
 * ATOMIC consume* methods (get-and-delete in one step). A Redis/DB implementation MUST
 * make consumeCode / consumeRefreshToken atomic (e.g. GETDEL / a Lua script); a naive
 * get-then-delete would let two concurrent token requests both redeem one code. The
 * peek* reads are deliberately non-consuming and must not be used for single-use checks.
 */
export interface OAuthStore {
  getClient(clientId: string): OAuthClientInformationFull | undefined;
  registerClient(client: OAuthClientInformationFull): OAuthClientInformationFull;

  savePending(ticket: string, record: PendingAuthorization): void;
  peekPending(ticket: string): PendingAuthorization | undefined;
  deletePending(ticket: string): void;

  saveCode(code: string, record: AuthorizationCodeRecord): void;
  peekCode(code: string): AuthorizationCodeRecord | undefined;
  /** Atomic single-use redemption: returns the (unexpired) record and deletes it. */
  consumeCode(code: string): AuthorizationCodeRecord | undefined;

  saveAccessToken(token: string, record: AccessTokenRecord): void;
  getAccessToken(token: string): AccessTokenRecord | undefined;
  deleteAccessToken(token: string): void;

  saveRefreshToken(token: string, record: RefreshTokenRecord): void;
  getRefreshToken(token: string): RefreshTokenRecord | undefined;
  deleteRefreshToken(token: string): void;
  /** Atomic single-use rotation: returns the (unexpired) record and deletes it. */
  consumeRefreshToken(token: string): RefreshTokenRecord | undefined;
}

export class InMemoryOAuthStore implements OAuthStore {
  private readonly clients = new Map<string, OAuthClientInformationFull>();
  private readonly pending = new Map<string, PendingAuthorization>();
  private readonly codes = new Map<string, AuthorizationCodeRecord>();
  private readonly accessTokens = new Map<string, AccessTokenRecord>();
  private readonly refreshTokens = new Map<string, RefreshTokenRecord>();

  getClient(clientId: string): OAuthClientInformationFull | undefined {
    return this.clients.get(clientId);
  }
  registerClient(client: OAuthClientInformationFull): OAuthClientInformationFull {
    this.clients.set(client.client_id, client);
    return client;
  }

  savePending(ticket: string, record: PendingAuthorization): void {
    this.pending.set(ticket, record);
  }
  peekPending(ticket: string): PendingAuthorization | undefined {
    return notExpired(this.pending, ticket);
  }
  deletePending(ticket: string): void {
    this.pending.delete(ticket);
  }

  saveCode(code: string, record: AuthorizationCodeRecord): void {
    this.codes.set(code, record);
  }
  peekCode(code: string): AuthorizationCodeRecord | undefined {
    return notExpired(this.codes, code);
  }
  consumeCode(code: string): AuthorizationCodeRecord | undefined {
    const record = notExpired(this.codes, code);
    this.codes.delete(code);
    return record;
  }

  saveAccessToken(token: string, record: AccessTokenRecord): void {
    this.accessTokens.set(token, record);
  }
  getAccessToken(token: string): AccessTokenRecord | undefined {
    return notExpired(this.accessTokens, token);
  }
  deleteAccessToken(token: string): void {
    this.accessTokens.delete(token);
  }

  saveRefreshToken(token: string, record: RefreshTokenRecord): void {
    this.refreshTokens.set(token, record);
  }
  getRefreshToken(token: string): RefreshTokenRecord | undefined {
    return this.refreshTokens.get(token);
  }
  deleteRefreshToken(token: string): void {
    this.refreshTokens.delete(token);
  }
  consumeRefreshToken(token: string): RefreshTokenRecord | undefined {
    const record = notExpired(this.refreshTokens, token);
    this.refreshTokens.delete(token);
    return record;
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
