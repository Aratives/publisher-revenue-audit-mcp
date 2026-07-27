import {
  refreshConnectorAuthorization,
  type ConnectorAuthorizationOptions,
  type ConnectorTokens,
} from "./connectorAuth.js";
import { open, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const KEYCHAIN_SERVICE = "com.sulvo.publisher-revenue-audit";
const REFRESH_WINDOW_MS = 30_000;
const REFRESH_LOCK_STALE_MS = 30_000;
const REFRESH_LOCK_WAIT_MS = 15_000;

export interface ConnectorCredentialStore {
  getPassword(service: string, account: string): Promise<string | null>;
  setPassword(service: string, account: string, password: string): Promise<void>;
  deletePassword(service: string, account: string): Promise<boolean>;
}

export interface ConnectorCredentialOptions {
  store?: ConnectorCredentialStore;
}

export interface ConnectorAccessTokenProvider {
  getAccessToken(): Promise<string>;
  refreshAccessToken(): Promise<string>;
}

export class ConnectorCredentialError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConnectorCredentialError";
  }
}

/**
 * The value is a keychain profile, never a filesystem path. Keeping this legacy export
 * avoids breaking adapter callers while ensuring no caller can accidentally persist a
 * refresh token in a local JSON file.
 */
export function resolveConnectorCredentialPath(value?: string): string {
  return `keychain://${KEYCHAIN_SERVICE}/${encodeURIComponent(resolveCredentialProfile(value))}`;
}

export async function saveConnectorCredentials(
  tokens: ConnectorTokens,
  value?: string,
  options: ConnectorCredentialOptions = {},
): Promise<string> {
  validateTokens(tokens);
  const store = await resolveCredentialStore(options.store);
  try {
    await store.setPassword(KEYCHAIN_SERVICE, resolveCredentialProfile(value), JSON.stringify(tokens));
  } catch (error) {
    throw credentialStoreError("save", error);
  }
  return resolveConnectorCredentialPath(value);
}

export async function loadConnectorCredentials(
  value?: string,
  options: ConnectorCredentialOptions = {},
): Promise<ConnectorTokens | undefined> {
  const store = await resolveCredentialStore(options.store);
  let serialized: string | null;
  try {
    serialized = await store.getPassword(KEYCHAIN_SERVICE, resolveCredentialProfile(value));
  } catch (error) {
    throw credentialStoreError("read", error);
  }
  if (serialized === null) return undefined;
  try {
    const parsed: unknown = JSON.parse(serialized);
    validateTokens(parsed);
    return parsed;
  } catch (error) {
    if (error instanceof ConnectorCredentialError) throw error;
    throw new ConnectorCredentialError("The Sulvo connector credential in secure storage is invalid. Run onboarding login again.");
  }
}

export async function deleteConnectorCredentials(
  value?: string,
  options: ConnectorCredentialOptions = {},
): Promise<boolean> {
  const store = await resolveCredentialStore(options.store);
  try {
    return await store.deletePassword(KEYCHAIN_SERVICE, resolveCredentialProfile(value));
  } catch (error) {
    throw credentialStoreError("delete", error);
  }
}

export async function loadConnectorAccessToken(
  value?: string,
  authorizationOptions: ConnectorAuthorizationOptions = {},
  credentialOptions: ConnectorCredentialOptions = {},
): Promise<string | undefined> {
  const tokens = await loadConnectorCredentials(value, credentialOptions);
  if (!tokens) return undefined;
  return refreshIfNeeded(tokens, value, authorizationOptions, credentialOptions).then((current) => current.accessToken);
}

export function createStoredConnectorAccessTokenProvider(
  value?: string,
  authorizationOptions: ConnectorAuthorizationOptions = {},
  credentialOptions: ConnectorCredentialOptions = {},
): ConnectorAccessTokenProvider {
  const currentTokens = async (): Promise<ConnectorTokens> => {
    const tokens = await loadConnectorCredentials(value, credentialOptions);
    if (!tokens) {
      throw new ConnectorCredentialError(
        "Sulvo onboarding is not connected. Run `publisher-revenue-audit onboarding login` or set SULVO_CONNECTOR_TOKEN.",
      );
    }
    return tokens;
  };
  return {
    async getAccessToken(): Promise<string> {
      return (await refreshIfNeeded(await currentTokens(), value, authorizationOptions, credentialOptions)).accessToken;
    },
    async refreshAccessToken(): Promise<string> {
      const original = await currentTokens();
      return withRefreshLock(value, async () => {
        const latest = await currentTokens();
        if (latest.refreshToken !== original.refreshToken && isFresh(latest)) return latest.accessToken;
        const refreshed = await refreshConnectorAuthorization(latest, authorizationOptions);
        await saveConnectorCredentials(refreshed, value, credentialOptions);
        return refreshed.accessToken;
      });
    },
  };
}

async function refreshIfNeeded(
  tokens: ConnectorTokens,
  value: string | undefined,
  authorizationOptions: ConnectorAuthorizationOptions,
  credentialOptions: ConnectorCredentialOptions,
): Promise<ConnectorTokens> {
  if (isFresh(tokens)) return tokens;
  return withRefreshLock(value, async () => {
    const latest = await loadConnectorCredentials(value, credentialOptions);
    if (!latest) throw new ConnectorCredentialError("Sulvo onboarding credentials disappeared during refresh.");
    if (isFresh(latest)) return latest;
    const refreshed = await refreshConnectorAuthorization(latest, authorizationOptions);
    await saveConnectorCredentials(refreshed, value, credentialOptions);
    return refreshed;
  });
}

function isFresh(tokens: ConnectorTokens): boolean {
  return tokens.expiresAt === undefined || tokens.expiresAt > Date.now() + REFRESH_WINDOW_MS;
}

async function withRefreshLock<T>(value: string | undefined, action: () => Promise<T>): Promise<T> {
  const profile = resolveCredentialProfile(value);
  const lockPath = join(tmpdir(), `publisher-revenue-audit-refresh-${profile}.lock`);
  const deadline = Date.now() + REFRESH_LOCK_WAIT_MS;
  while (true) {
    try {
      const handle = await open(lockPath, "wx", 0o600);
      try {
        await handle.writeFile(`${process.pid}\n`);
        return await action();
      } finally {
        await handle.close();
        await rm(lockPath, { force: true });
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw error;
      try {
        const info = await stat(lockPath);
        if (Date.now() - info.mtimeMs > REFRESH_LOCK_STALE_MS) {
          await rm(lockPath, { force: true });
          continue;
        }
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw statError;
      }
      if (Date.now() >= deadline) {
        throw new ConnectorCredentialError("Timed out waiting for another Sulvo credential refresh to finish.");
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

function resolveCredentialProfile(value?: string): string {
  const profile = value?.trim() || process.env.SULVO_CONNECTOR_CREDENTIAL_PROFILE?.trim() || "default";
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(profile)) {
    throw new ConnectorCredentialError("Sulvo connector credential profile must use 1-128 letters, numbers, dots, underscores, or hyphens.");
  }
  return profile;
}

async function resolveCredentialStore(injected?: ConnectorCredentialStore): Promise<ConnectorCredentialStore> {
  if (injected) return injected;
  try {
    const imported = await import("keytar");
    const candidate = ("default" in imported ? imported.default : imported) as Partial<ConnectorCredentialStore>;
    if (
      typeof candidate.getPassword !== "function" ||
      typeof candidate.setPassword !== "function" ||
      typeof candidate.deletePassword !== "function"
    ) {
      throw new Error("keytar does not expose the required credential API");
    }
    return candidate as ConnectorCredentialStore;
  } catch {
    throw new ConnectorCredentialError(
      "Secure OS credential storage is unavailable. Install the optional keytar dependency, or set SULVO_CONNECTOR_TOKEN for this process. Refresh tokens are never written to plaintext files.",
    );
  }
}

function credentialStoreError(operation: string, error: unknown): ConnectorCredentialError {
  const message = error instanceof Error ? error.message : String(error);
  return new ConnectorCredentialError(`Could not ${operation} Sulvo connector credentials in secure OS storage: ${message}`);
}

function validateTokens(value: unknown): asserts value is ConnectorTokens {
  if (typeof value !== "object" || value === null) throw new ConnectorCredentialError("Connector tokens are invalid.");
  const token = value as Partial<ConnectorTokens>;
  if (
    typeof token.accessToken !== "string" ||
    !token.accessToken ||
    token.accessToken.length > 16_384 ||
    /[\r\n]/.test(token.accessToken) ||
    token.tokenType !== "Bearer" ||
    !Array.isArray(token.scopes) ||
    token.scopes.some((scope) => typeof scope !== "string") ||
    (token.refreshToken !== undefined && (typeof token.refreshToken !== "string" || token.refreshToken.length > 16_384 || /[\r\n]/.test(token.refreshToken))) ||
    (token.expiresAt !== undefined && (!Number.isFinite(token.expiresAt) || token.expiresAt <= 0))
  ) {
    throw new ConnectorCredentialError("Connector tokens are invalid.");
  }
}
