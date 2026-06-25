import { createHash, randomUUID } from "node:crypto";

import express, { type Express, type Request, type RequestHandler } from "express";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { AccessDeniedError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";

/** A stable per-user subject (client + Sulvo key) used to bind a session to its owner. */
function ownerSubject(auth: AuthInfo | undefined): string {
  const clientId = auth?.clientId ?? "";
  const key = typeof auth?.extra?.sulvoApiKey === "string" ? auth.extra.sulvoApiKey : "";
  return createHash("sha256").update(String(clientId.length)).update(".").update(clientId).update(key).digest("base64url");
}

/** Minimal fixed-window per-IP limiter (no extra dependency) for the unauthenticated login route. */
function perIpRateLimit(maxPerWindow: number, windowMs: number): RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req, res, next) => {
    const now = Date.now();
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

import { listAdvancedReports } from "../account/reports.js";
import { SulvoApiError } from "../account/sulvoSession.js";
import { createServer } from "./server.js";
import { InMemoryOAuthStore } from "./oauthStore.js";
import { SulvoOAuthProvider, type SulvoApiKeyValidator } from "./sulvoOAuthProvider.js";

export interface McpHttpAppConfig {
  provider: SulvoOAuthProvider;
  /** Public issuer/base URL of this server (e.g. https://mcp.sulvo.com). */
  issuerUrl: URL;
  /** Factory for a fresh MCP server per session. */
  makeServer: () => McpServer;
  mcpPath?: string;
  loginPath?: string;
  scopesSupported?: string[];
  resourceName?: string;
  /** Cap on concurrent MCP sessions (bounds authenticated memory growth). */
  maxSessions?: number;
}

/**
 * Build the Express app for the hosted MCP server: SDK OAuth endpoints (authorize,
 * token, DCR, metadata) + the interactive Sulvo-key login + the authenticated MCP
 * Streamable-HTTP endpoint. Pure factory (no listen) so it is unit-testable.
 */
export function createMcpHttpApp(config: McpHttpAppConfig): Express {
  const mcpPath = config.mcpPath ?? "/mcp";
  const loginPath = config.loginPath ?? "/sulvo-login";
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1); // real client IP behind the platform proxy (per-IP limiter)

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

  const auth = requireBearerAuth({ verifier: config.provider, resourceMetadataUrl });

  // One transport per MCP session; the per-request Sulvo identity flows via req.auth →
  // authInfo → the tool handlers' sulvoApiKeyForRequest(extra).
  const maxSessions = config.maxSessions ?? 5000;
  const sessions = new Map<string, { transport: StreamableHTTPServerTransport; owner: string }>();

  /** Look up a session and reject (404) if it isn't owned by the requesting principal. */
  const ownedSession = (req: Request, res: express.Response): StreamableHTTPServerTransport | undefined => {
    const sessionId = req.headers["mcp-session-id"];
    const entry = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
    if (!entry || entry.owner !== ownerSubject(req.auth)) {
      res.status(404).send("Invalid or missing mcp-session-id.");
      return undefined;
    }
    return entry.transport;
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
    if (sessions.size >= maxSessions) {
      res.status(503).json({ jsonrpc: "2.0", error: { code: -32000, message: "Server busy; retry shortly." }, id: null });
      return;
    }
    const owner = ownerSubject(req.auth);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sid) => {
        sessions.set(sid, { transport, owner });
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    await config.makeServer().connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  const handleSessionStream = async (req: Request, res: express.Response): Promise<void> => {
    const transport = ownedSession(req, res);
    if (!transport) return;
    await transport.handleRequest(req, res);
  };
  app.get(mcpPath, auth, handleSessionStream);
  app.delete(mcpPath, auth, handleSessionStream);

  return app;
}

/** Validate that a Sulvo API key authenticates (resolves to a real account). */
export const validateSulvoApiKey: SulvoApiKeyValidator = async (apiKey) => {
  try {
    await listAdvancedReports(apiKey, {});
    return true; // authenticated (and has reports:read)
  } catch (error) {
    // Fail-closed: accept only an authenticated-but-unscoped 403. Reject 401 (bad key),
    // 5xx / timeouts / network (undefined status — can't confirm), and anything else, so
    // a transient upstream error never mints a token for an unverified key.
    if (error instanceof SulvoApiError) return error.status === 403;
    return false;
  }
};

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

  const provider = new SulvoOAuthProvider({ store: new InMemoryOAuthStore(), validateSulvoApiKey });
  const app = createMcpHttpApp({ provider, issuerUrl, makeServer: () => createServer() });
  const port = Number(process.env.PORT ?? 8080);
  app.listen(port, () => {
    process.stderr.write(`Sulvo MCP server listening on :${port} (issuer ${issuerUrl.href})\n`);
  });
}

// Run directly: node dist/mcp/http.js
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  startMcpHttpServer();
}
