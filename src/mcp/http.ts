import { createHash, randomUUID } from "node:crypto";

import express, { type Express, type Request, type Response, type RequestHandler } from "express";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { AccessDeniedError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { OAuthTokenVerifier } from "@modelcontextprotocol/sdk/server/auth/provider.js";

import { getSulvoAccountStatus } from "../account/approval.js";
import { type SulvoClientOptions } from "../account/sulvoSession.js";
import { createAuditHttpRequestHandler, type AuditHttpServerOptions } from "../http.js";
import { createServer } from "./server.js";
import { ACCESS_TOKEN_PREFIX, InMemoryOAuthStore, type OAuthStore } from "./oauthStore.js";
import { createRedisOAuthStore } from "./redisStore.js";
import { SulvoOAuthProvider, type SulvoApiKeyValidator } from "./sulvoOAuthProvider.js";

/** A stable per-user subject (client + Sulvo key) used to bind a session to its owner. */
export function ownerSubject(auth: AuthInfo | undefined): string {
  const clientId = auth?.clientId ?? "";
  const key = typeof auth?.extra?.sulvoApiKey === "string" ? auth.extra.sulvoApiKey : "";
  // Length-prefix clientId so no choice of clientId/key boundary collides two distinct
  // principals onto one subject (e.g. ("a b","c") vs ("a","b c")).
  return createHash("sha256").update(String(clientId.length)).update(".").update(clientId).update(key).digest("base64url");
}

/** Minimal fixed-window per-IP limiter (no extra dependency) for the unauthenticated login route. */
export function perIpRateLimit(maxPerWindow: number, windowMs: number): RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req, res, next) => {
    const now = Date.now();
    // Opportunistic sweep so a scan across many distinct IPs can't grow the map without bound.
    if (hits.size > 10_000) {
      for (const [ip, entry] of hits) if (entry.resetAt < now) hits.delete(ip);
    }
    const ip = req.ip ?? "unknown";
    const entry = hits.get(ip);
    if (!entry || entry.resetAt < now) {
      hits.set(ip, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (entry.count >= maxPerWindow) {
      res.status(429).send("Too many requests. Try again shortly.");
      return;
    }
    entry.count += 1;
    next();
  };
}

/**
 * Token verifier that accepts EITHER an OAuth access token (Claude custom connectors)
 * OR a raw Sulvo API key as the bearer (CLI / programmatic clients that can't do the
 * OAuth UI flow). An unknown bearer is treated as a Sulvo key — its authority is enforced
 * by the Sulvo API on each tool call, so a bogus key yields a session but reads nothing.
 */
/** Rolling validity window stamped on a raw-key session. The SDK's bearer middleware
 *  rejects an AuthInfo without a future expiresAt; verifyAccessToken runs on every request,
 *  so this is re-minted each call. The key's real authority is enforced by the Sulvo API
 *  on each tool call (a bogus key yields a session but reads/writes nothing). */
const RAW_KEY_SESSION_TTL_SECONDS = 3600;

export function dualModeVerifier(provider: OAuthTokenVerifier): OAuthTokenVerifier {
  return {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      const key = token.trim();
      // Issued OAuth access tokens carry ACCESS_TOKEN_PREFIX → verify against the store; a
      // miss/expiry surfaces a clean InvalidTokenError (401) that drives the connector's
      // re-auth, and a store outage propagates (fail closed). Any other non-empty bearer is
      // a raw Sulvo key: mint a session WITHOUT touching the store, so the CLI/programmatic
      // path stays available during a store (Redis) outage — the key's authority is enforced
      // by the Sulvo API on every tool call (a bogus key reads/writes nothing).
      if (key.startsWith(ACCESS_TOKEN_PREFIX)) {
        return provider.verifyAccessToken(key);
      }
      if (key) {
        return {
          token,
          clientId: "sulvo-api-key",
          scopes: [],
          expiresAt: Math.floor(Date.now() / 1000) + RAW_KEY_SESSION_TTL_SECONDS,
          extra: { sulvoApiKey: key },
        };
      }
      throw new InvalidTokenError("Empty bearer token.");
    },
  };
}

export interface McpHttpAppConfig {
  provider: SulvoOAuthProvider;
  /** Public issuer/base URL of this server (e.g. https://mcp.sulvo.com). */
  issuerUrl: URL;
  /** Factory for a fresh MCP server per session. */
  makeServer: () => McpServer;
  mcpPath?: string;
  scopesSupported?: string[];
  resourceName?: string;
  /** Mount the public audit POST route on the same branded host. Defaults to enabled. */
  audit?: AuditHttpServerOptions | false;
  /** Cap on concurrent MCP sessions (bounds authenticated memory growth). */
  maxSessions?: number;
  /** Sessions idle longer than this are reaped (default 30 min). */
  sessionIdleMs?: number;
}

interface Session {
  transport: StreamableHTTPServerTransport;
  owner: string;
  lastSeen: number;
}

/**
 * Build the Express app for the hosted MCP server: SDK OAuth endpoints (authorize,
 * token, DCR, metadata) + the interactive Sulvo-key login + the authenticated MCP
 * Streamable-HTTP endpoint. Pure factory (no listen) so it is unit-testable.
 */
export function createMcpHttpApp(config: McpHttpAppConfig): Express {
  const mcpPath = config.mcpPath ?? "/mcp";
  // Single source of truth: the login route mounts at the same path the form posts to.
  const loginPath = config.provider.loginPath;
  const maxSessions = config.maxSessions ?? 5000;
  const sessionIdleMs = config.sessionIdleMs ?? 30 * 60_000;

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1); // real client IP behind the platform proxy (per-IP limiter)
  // RFC 8707 lets a client send `resource` more than once; Express then parses it as an array,
  // but the SDK's authorize schema requires a single string (otherwise the authorize request
  // fails with invalid_request "expected string, received array" — the error users hit on the
  // first connect). Collapse any repeated query param to its last value; no endpoint here needs
  // an array-valued query param.
  app.set("query parser", (str: string) => {
    const params = new URLSearchParams(str);
    const out: Record<string, string> = {};
    for (const key of params.keys()) {
      const all = params.getAll(key);
      out[key] = all[all.length - 1] ?? "";
    }
    return out;
  });

  const resourceServerUrl = new URL(mcpPath, config.issuerUrl);
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(resourceServerUrl);

  // OAuth 2.1 authorization-server + protected-resource endpoints (PKCE, DCR, metadata).
  app.use(
    mcpAuthRouter({
      provider: config.provider,
      issuerUrl: config.issuerUrl,
      resourceServerUrl,
      scopesSupported: config.scopesSupported,
      resourceName: config.resourceName ?? "Sulvo Publisher Revenue MCP",
    }),
  );

  // Interactive login: completes authorize() by exchanging the user's Sulvo key for a code.
  app.post(loginPath, perIpRateLimit(20, 60_000), express.urlencoded({ extended: false }), async (req, res, next) => {
    const ticket = typeof req.body?.ticket === "string" ? req.body.ticket : "";
    const sulvoApiKey = typeof req.body?.sulvoApiKey === "string" ? req.body.sulvoApiKey : "";
    try {
      const { redirectTo } = await config.provider.completeInteractiveLogin(ticket, sulvoApiKey);
      res.redirect(redirectTo);
    } catch (error) {
      if (error instanceof AccessDeniedError) {
        res.status(401).setHeader("content-type", "text/html; charset=utf-8");
        res.send(config.provider.renderLogin(ticket, error.message));
        return;
      }
      next(error);
    }
  });

  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok" });
  });

  if (config.audit !== false) {
    const auditHandler = createAuditHttpRequestHandler(config.audit);
    app.all("/v1/publisher-revenue-audits", (req, res) => {
      void auditHandler(req, res);
    });
  }

  // Optional auth so the MCP is usable by ALL without OAuth: audit + signup tools are public,
  // so an ABSENT Authorization header yields an unauthenticated session (no OAuth prompt on
  // connect). A PRESENT bearer is still verified — a raw Sulvo key (CLI) or an OAuth token —
  // so report/inventory tools can resolve a per-user key; an invalid bearer is rejected (401
  // with the resource metadata, which lets a client start OAuth). The report/inventory tools
  // self-gate on the resolved key (createServer({ requireAuthInfoKey: true })), so an
  // anonymous caller is blocked from any account data even though it can connect.
  const verifyBearer = requireBearerAuth({ verifier: dualModeVerifier(config.provider), resourceMetadataUrl });
  const auth: RequestHandler = (req, res, next) => (req.headers.authorization ? verifyBearer(req, res, next) : next());

  // One transport per MCP session; the per-request Sulvo identity flows via req.auth →
  // authInfo → the tool handlers' sulvoApiKeyForRequest(extra).
  const sessions = new Map<string, Session>();

  /** Close + drop sessions that have gone idle, so abandoned ones don't hold slots/memory. */
  const reapIdleSessions = (): void => {
    const cutoff = Date.now() - sessionIdleMs;
    for (const [id, session] of sessions) {
      if (session.lastSeen < cutoff) {
        sessions.delete(id);
        void Promise.resolve(session.transport.close()).catch(() => undefined);
      }
    }
  };

  /** Look up a session and reject (404) if it isn't owned by the requesting principal. */
  const ownedSession = (req: Request, res: Response): StreamableHTTPServerTransport | undefined => {
    const sessionId = req.headers["mcp-session-id"];
    const session = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
    if (!session || session.owner !== ownerSubject(req.auth)) {
      res.status(404).send("Invalid or missing mcp-session-id.");
      return undefined;
    }
    session.lastSeen = Date.now();
    return session.transport;
  };

  app.post(mcpPath, auth, express.json(), async (req, res) => {
    const sessionId = req.headers["mcp-session-id"];
    if (typeof sessionId === "string" && sessions.has(sessionId)) {
      const transport = ownedSession(req, res);
      if (!transport) return; // 404 already sent (unknown or not owned by this principal)
      await transport.handleRequest(req, res, req.body);
      return;
    }
    if (!isInitializeRequest(req.body)) {
      res.status(400).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "No valid session; send an initialize request first." },
        id: null,
      });
      return;
    }
    reapIdleSessions(); // reclaim idle slots before enforcing the cap
    if (sessions.size >= maxSessions) {
      res.status(503).json({ jsonrpc: "2.0", error: { code: -32000, message: "Server busy; retry shortly." }, id: null });
      return;
    }
    const owner = ownerSubject(req.auth);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sid) => {
        sessions.set(sid, { transport, owner, lastSeen: Date.now() });
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    try {
      await config.makeServer().connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch {
      // Don't leak a half-open session if init fails; evict it and report cleanly.
      void Promise.resolve(transport.close()).catch(() => undefined);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32000, message: "Failed to start MCP session." }, id: null });
      }
    }
  });

  const handleSessionStream = async (req: Request, res: Response): Promise<void> => {
    const transport = ownedSession(req, res);
    if (!transport) return;
    await transport.handleRequest(req, res);
  };
  app.get(mcpPath, auth, handleSessionStream);
  app.delete(mcpPath, auth, handleSessionStream);

  return app;
}

/**
 * Build the Sulvo-API-key validator for the OAuth login gate: accept only a key whose
 * account is FULLY APPROVED (so unapproved accounts can't even establish a connection).
 * `options` (apiUrl/fetchImpl) are exposed so the fail-closed matrix is unit-testable.
 */
export function makeSulvoApiKeyValidator(options: SulvoClientOptions = {}): SulvoApiKeyValidator {
  return async (apiKey) => {
    try {
      const { approved } = await getSulvoAccountStatus(apiKey, options);
      return approved; // only a fully-approved account may connect
    } catch {
      // Fail-closed: a bad key (401), missing scope (403), upstream error (5xx/timeout), or a
      // network failure all mean we can't confirm approval — reject rather than mint a token.
      return false;
    }
  };
}

/** Default validator (production: live Sulvo API). A short timeout keeps a login POST
 *  from hanging on the upstream's full 30s budget while a key is verified. */
export const validateSulvoApiKey: SulvoApiKeyValidator = makeSulvoApiKeyValidator({ timeoutMs: 10_000 });

/** Build the production provider + app from the environment and start listening. */
export function startMcpHttpServer(): void {
  const publicUrl = process.env.MCP_PUBLIC_URL;
  if (!publicUrl) throw new Error("MCP_PUBLIC_URL must be set to the server's public https URL.");
  const issuerUrl = new URL(publicUrl);
  const isLocal = issuerUrl.hostname === "localhost" || issuerUrl.hostname === "127.0.0.1";
  if (issuerUrl.protocol !== "https:" && !isLocal) {
    throw new Error("MCP_PUBLIC_URL must use https:// outside localhost.");
  }
  // Fail closed in production: a stable encryption key is required so issued tokens
  // remain decryptable across restarts/instances (the ephemeral dev fallback would
  // silently invalidate live sessions on a persisted/multi-instance deployment).
  if (!isLocal && !process.env.SULVO_OAUTH_ENC_KEY) {
    throw new Error("SULVO_OAUTH_ENC_KEY (base64 32-byte key) is required outside localhost.");
  }

  // Shared store in production so tokens survive restarts and span instances; in-memory
  // is the single-instance dev default. Single-use codes/refresh tokens stay atomic in both.
  const redisUrl = process.env.REDIS_URL;
  const store: OAuthStore = redisUrl ? createRedisOAuthStore(redisUrl) : new InMemoryOAuthStore();
  if (!redisUrl && !isLocal) {
    process.stderr.write(
      "warning: REDIS_URL is not set; using the in-memory OAuth store (tokens reset on restart, single instance only).\n",
    );
  }
  const provider = new SulvoOAuthProvider({ store, validateSulvoApiKey });
  // Hosted = multi-tenant: report/inventory tools must use the per-request key only, never a
  // server-wide SULVO_API_KEY env (which an anonymous caller could otherwise ride).
  const app = createMcpHttpApp({ provider, issuerUrl, makeServer: () => createServer({ requireAuthInfoKey: true }) });
  const port = Number(process.env.PORT ?? 8080);
  const server = app.listen(port, () => {
    process.stderr.write(`Sulvo MCP server listening on :${port} (issuer ${issuerUrl.href})\n`);
  });

  // Clean shutdown on a PaaS SIGTERM (e.g. a Railway redeploy): stop accepting connections,
  // then release the store (QUIT the Redis connection) before exiting.
  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stderr.write(`Received ${signal}, shutting down...\n`);
    server.close(() => {
      void store
        .close()
        .catch(() => undefined)
        .finally(() => process.exit(0));
    });
    // Backstop: don't hang forever if connections won't drain.
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

// Run directly: node dist/mcp/http.js
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  startMcpHttpServer();
}
