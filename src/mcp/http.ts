import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import express, { type Express, type Request, type Response, type RequestHandler } from "express";
import { createOAuthMetadata, mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { InvalidTokenError, OAuthError, ServerError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { OAuthTokenVerifier } from "@modelcontextprotocol/sdk/server/auth/provider.js";

import { getSulvoAccountStatus } from "../account/approval.js";
import { type SulvoClientOptions } from "../account/sulvoSession.js";
import { createAuditHttpRequestHandler, type AuditHttpServerOptions } from "../http.js";
import { installChatGptDiscovery } from "./chatgptDiscovery.js";
import { createChatGptDirectoryServer, type ChatGptDirectoryDependencies } from "./chatgptServer.js";
import {
  createMcpRunLogger,
  detectMcpSource,
  extractInitializeClientInfo,
  runWithMcpSource,
  type McpClientInfo,
  type McpRunSource,
  type RecordMcpRun,
} from "./mcpRunLogger.js";
import { createReportDeliveryService, type DeliverDiagnosticReport } from "./reportDelivery.js";
import { createServer } from "./server.js";
import { ACCESS_TOKEN_PREFIX, InMemoryOAuthStore, type OAuthStore } from "./oauthStore.js";
import { createRedisOAuthStore } from "./redisStore.js";
import { SulvoOAuthProvider, type SulvoApiKeyValidator } from "./sulvoOAuthProvider.js";

export const ONBOARDING_SCOPES = ["onboarding:read", "onboarding:write"] as const;

/** Anonymous diagnostics with optional explicitly requested PDF email delivery. */
export const CHATGPT_MCP_PATH = "/chatgpt/mcp";
export const CLAUDE_MCP_PATH = "/claude/mcp";
export const GEMINI_MCP_PATH = "/gemini/mcp";
export const GROK_BOT_MCP_PATH = "/grok-bot/mcp";
export const GROK_PLUGIN_MCP_PATH = "/grok/mcp";
export const ANTIGRAVITY_MCP_PATH = "/antigravity/mcp";

const PROTECTED_TOOL_SCOPES = new Map<string, string>([
  ["start_sulvo_revenue_onboarding", "onboarding:write"],
  ["get_sulvo_revenue_onboarding_status", "onboarding:read"],
  ["attach_sulvo_revenue_audit", "onboarding:write"],
  ["connect_sulvo_backup_provider", "onboarding:write"],
  ["import_sulvo_backup_units", "onboarding:write"],
  ["review_sulvo_placement_recommendations", "onboarding:write"],
  ["save_sulvo_placement_plan", "onboarding:write"],
  ["map_sulvo_placement_backup", "onboarding:write"],
  ["get_sulvo_installation_instructions", "onboarding:read"],
  ["verify_sulvo_placement_installation", "onboarding:write"],
  ["lock_sulvo_placement_revision", "onboarding:write"],
  ["run_sulvo_activation_preflight", "onboarding:write"],
  ["verify_sulvo_site_ownership", "onboarding:write"],
  ["submit_sulvo_activation_workspace", "onboarding:write"],
  ["rollback_sulvo_activation", "onboarding:write"],
  ["get_sulvo_activation_smoke_status", "onboarding:read"],
]);

/** A stable client + Sulvo/connector identity used to bind a session to its owner. */
export function ownerSubject(auth: AuthInfo | undefined): string {
  const clientId = auth?.clientId ?? "";
  const sulvoKey = typeof auth?.extra?.sulvoApiKey === "string" ? auth.extra.sulvoApiKey : "";
  const connectorSubject = typeof auth?.extra?.connectorSubject === "string" ? auth.extra.connectorSubject : "";
  const connectorAccountId = typeof auth?.extra?.connectorAccountId === "string" ? auth.extra.connectorAccountId : "";
  const values = [clientId, sulvoKey ? "api-key" : connectorSubject ? "connector" : "anonymous", sulvoKey, connectorSubject, connectorAccountId];
  const hash = createHash("sha256");
  for (const value of values) hash.update(String(value.length)).update(":").update(value);
  return hash.digest("base64url");
}

/** Minimal fixed-window per-IP limiter (no extra dependency) for browser callback routes. */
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
  /**
   * All directory tools work without authentication. Account OAuth stays on /mcp.
   * Defaults to enabled at CHATGPT_MCP_PATH.
   */
  chatgpt?: PublicDirectoryMount & { path?: string } | false;
  /** Public Claude connector path. Defaults to CLAUDE_MCP_PATH. */
  claude?: PublicDirectoryMount | false;
  /** Public Gemini connector path. Defaults to GEMINI_MCP_PATH. */
  gemini?: PublicDirectoryMount | false;
  /** Public Grok Bot path. Defaults to GROK_BOT_MCP_PATH. */
  grokBot?: PublicDirectoryMount | false;
  /** Public Grok connector path. Defaults to GROK_PLUGIN_MCP_PATH. */
  grokPlugin?: PublicDirectoryMount | false;
  /** Public Antigravity connector path. Defaults to ANTIGRAVITY_MCP_PATH. */
  antigravity?: PublicDirectoryMount | false;
  /** One shared transactional sender across every anonymous path and session. */
  deliverReport?: DeliverDiagnosticReport;
  /** Optional non-PII diagnostic run logger for Surge Admin `MCP Runs`. */
  recordRun?: RecordMcpRun;
}

/** Optional directory stubs for isolated transport tests. */
type PublicDirectoryMount = {
  makeServer?: () => McpServer;
  dependencies?: ChatGptDirectoryDependencies;
};

interface Session {
  transport: StreamableHTTPServerTransport;
  /** Undefined until an anonymous session successfully steps up. */
  owner?: string;
  lastSeen: number;
  /** MCP path that created the session; the session id is honored on that path only. */
  path: string;
  /** Platform classification resolved for this session's diagnostic run logging. */
  source: McpRunSource;
  /** Optional initialize clientInfo held in memory for fallback source refinement. */
  clientInfo?: McpClientInfo;
  /** Initial User-Agent held in memory for fallback source refinement. */
  userAgent?: string;
}

/**
 * Build the Express app for the hosted MCP server: SDK OAuth endpoints (authorize,
 * token, DCR, metadata) + the interactive Sulvo-key login + the authenticated MCP
 * Streamable-HTTP endpoint. Pure factory (no listen) so it is unit-testable.
 */
export function createMcpHttpApp(config: McpHttpAppConfig): Express {
  const mcpPath = config.mcpPath ?? "/mcp";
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
  const scopesSupported = config.scopesSupported ?? [...ONBOARDING_SCOPES];
  const resourceName = config.resourceName ?? "Sulvo Publisher Revenue MCP";
  // Issuer identifier for the account MCP only. OpenAI builds discovery URLs from the
  // connected path, then falls back to the origin. A 200 at the origin
  // /.well-known/oauth-authorization-server makes the directory scanner require sign-in
  // and hides "No authentication" for /chatgpt/mcp. Account clients read this path issuer
  // from the /mcp protected-resource document. Authorize, token, and register stay on the origin.
  const accountIssuer = resourceServerUrl.href;
  const accountOauthMetadata = {
    ...createOAuthMetadata({
      provider: config.provider,
      issuerUrl: config.issuerUrl,
      scopesSupported,
    }),
    issuer: accountIssuer,
  };

  app.get("/.well-known/oauth-authorization-server", (_req, res) => {
    res.status(404).type("text/plain").send("Not found");
  });
  if (mcpPath !== "/") {
    const accountResourceMetadata = {
      resource: accountIssuer,
      authorization_servers: [accountIssuer],
      scopes_supported: scopesSupported,
      bearer_methods_supported: ["header"],
      resource_name: resourceName,
    };
    const sendAccountAuth = (_req: Request, res: Response) => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.json(accountOauthMetadata);
    };
    const sendAccountResource = (_req: Request, res: Response) => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.json(accountResourceMetadata);
    };
    // RFC 8414 inserts the well-known segment. OpenAI and the MCP SDK use that form.
    app.get(`/.well-known/oauth-authorization-server${mcpPath}`, sendAccountAuth);
    app.get(`/.well-known/oauth-protected-resource${mcpPath}`, sendAccountResource);
    // Gemini appends /.well-known to the issuer path and stops on the first 404.
    // These aliases serve the same account documents. Public directory paths stay 404.
    app.get(`${mcpPath}/.well-known/oauth-authorization-server`, sendAccountAuth);
    app.get(`${mcpPath}/.well-known/oauth-protected-resource`, sendAccountResource);
  }

  // Explicit directory discovery 404s prevent the SDK router from advertising account sign-in here.
  if (config.chatgpt !== false) {
    installChatGptDiscovery(app, config.chatgpt?.path ?? CHATGPT_MCP_PATH);
  }
  if (config.claude !== false) installChatGptDiscovery(app, CLAUDE_MCP_PATH);
  if (config.gemini !== false) installChatGptDiscovery(app, GEMINI_MCP_PATH);
  if (config.grokBot !== false) installChatGptDiscovery(app, GROK_BOT_MCP_PATH);
  if (config.grokPlugin !== false) installChatGptDiscovery(app, GROK_PLUGIN_MCP_PATH);
  if (config.antigravity !== false) installChatGptDiscovery(app, ANTIGRAVITY_MCP_PATH);

  // OAuth 2.1 authorization-server + protected-resource endpoints (PKCE, DCR, metadata).
  // The routes above answer first, so the SDK's origin metadata and /mcp resource document
  // do not replace them.
  app.use(
    mcpAuthRouter({
      provider: config.provider,
      issuerUrl: config.issuerUrl,
      resourceServerUrl,
      scopesSupported,
      resourceName,
      clientRegistrationOptions: { clientSecretExpirySeconds: 0 },
    }),
  );

  // Surge browser consent returns here. The provider atomically redeems federation state,
  // exchanges Surge's code with PKCE, and redirects the original MCP OAuth client.
  app.get(config.provider.callbackPath, perIpRateLimit(60, 60_000), async (req, res, next) => {
    try {
      const { redirectTo } = await config.provider.completeConnectorAuthorization({
        state: typeof req.query.state === "string" ? req.query.state : undefined,
        code: typeof req.query.code === "string" ? req.query.code : undefined,
        error: typeof req.query.error === "string" ? req.query.error : undefined,
        errorDescription: typeof req.query.error_description === "string" ? req.query.error_description : undefined,
      });
      res.redirect(redirectTo);
    } catch (error) {
      if (error instanceof OAuthError) {
        res.status(error instanceof ServerError ? 500 : 400).json(error.toResponseObject());
        return;
      }
      next(error);
    }
  });

  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok" });
  });

  // Public, unauthenticated: domain-ownership proof for the official MCP Registry.
  // Serves only when MCP_REGISTRY_DOMAIN_PROOF is set (a "v=MCPv1; k=ed25519; p=..."
  // public-key line — nothing secret; the matching private key stays offline).
  app.get("/.well-known/mcp-registry-auth", (_req, res) => {
    const proof = process.env.MCP_REGISTRY_DOMAIN_PROOF?.trim();
    if (!proof) {
      res.status(404).json({ error: "registry_proof_not_configured" });
      return;
    }
    res.setHeader("Cache-Control", "public, max-age=300");
    res.type("text/plain").send(proof);
  });

  // Public, unauthenticated: OpenAI app-directory domain verification. Serves the exact token from
  // OPENAI_APPS_CHALLENGE as plain text (404 when unset). no-store so a rotated token is never stale.
  app.get("/.well-known/openai-apps-challenge", (_req, res) => {
    const token = process.env.OPENAI_APPS_CHALLENGE?.trim();
    if (!token) {
      res.status(404).json({ error: "openai_apps_challenge_not_configured" });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.type("text/plain").send(token);
  });

  // Public, unauthenticated: the Boost installer bundles the `boost` CLI command
  // downloads. Client-side deploy tooling only — it runs in the publisher's own CDN
  // account with the publisher's own credentials, so there is nothing to protect.
  app.get("/boost/installers/:bundle", perIpRateLimit(30, 60_000), (req, res) => {
    // The CDN installers are tarballs the CLI extracts; WordPress is a zip because that is
    // the only thing Plugins -> Add New -> Upload accepts, and it is downloaded by hand
    // rather than by the CLI. Matching the full filename (not just the stem) keeps the
    // extension authoritative — a wordpress.tgz or cloudflare.zip is a 404, not a mystery.
    const bundle = String(req.params.bundle);
    const match = /^(cloudflare|aws|fastly)\.tgz$/.exec(bundle) ?? /^(wordpress)\.zip$/.exec(bundle);
    if (!match) {
      res.status(404).json({ error: "unknown_boost_bundle" });
      return;
    }
    const isZip = bundle.endsWith(".zip");
    const bundlePath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "assets",
      "boost",
      bundle,
    );
    if (!existsSync(bundlePath)) {
      res.status(404).json({ error: "boost_bundle_not_built" });
      return;
    }
    res.setHeader("Content-Type", isZip ? "application/zip" : "application/gzip");
    if (isZip) {
      // Named download: browsers otherwise save it as "wordpress.zip" from the URL anyway,
      // but WordPress users are told to upload "unblocker-boost.zip" — match the instruction.
      res.setHeader("Content-Disposition", 'attachment; filename="unblocker-boost.zip"');
    }
    // The WordPress zip is cached no longer than the update feed that vouches for it. The two
    // used to be an hour and 15 minutes apart, which left a window where the feed advertised a
    // new version and digest while an intermediary still served the previous bytes — and now
    // that the plugin verifies the digest and fails closed, that window turns a legitimate
    // update into a hard error rather than a silent mismatch. The feed's download_url also
    // carries ?v=<version>, so a new release is a new URL and cannot be served from a warm
    // cache entry at all. CDN tarballs are unversioned and keep the longer cache.
    res.setHeader("Cache-Control", isZip ? "public, max-age=900" : "public, max-age=3600");
    res.sendFile(bundlePath);
  });

  // Update channel for the self-hosted WordPress plugin. The plugin vendors the edge worker
  // sources inside itself, so a publisher frozen on the version they happened to download is
  // also frozen on that worker — a fix to worker.js would never reach them. This is the
  // standard self-hosted update feed: WP polls it and offers the update in wp-admin.
  app.get("/boost/installers/wordpress/version.json", perIpRateLimit(60, 60_000), (_req, res) => {
    const metaPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "assets",
      "boost",
      "wordpress.version.json",
    );
    if (!existsSync(metaPath)) {
      res.status(404).json({ error: "boost_bundle_not_built" });
      return;
    }
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as Record<string, unknown>;
    // The download URL is derived from the incoming request rather than stored in the file:
    // the same build is served from Railway and from any self-hosted deployment, and a baked-in
    // host would send every publisher to whichever one built it.
    res.setHeader("Cache-Control", "public, max-age=900");
    const download = new URL("/boost/installers/wordpress.zip", config.issuerUrl);
    // Version-stamped so each release is a distinct cache key end to end. The route ignores
    // the parameter; it exists purely so a warm cache entry for the previous release can never
    // be handed to a plugin that is verifying this release's digest.
    if (typeof meta.version === "string") download.searchParams.set("v", meta.version);
    res.json({ ...meta, download_url: download.href });
  });

  app.get("/client-metadata.json", (_req, res) => {
    const clientId = new URL("/client-metadata.json", config.issuerUrl).href;
    res.json({
      client_id: clientId,
      client_name: "Sulvo Publisher Revenue MCP",
      redirect_uris: [new URL("/oauth/callback", config.issuerUrl).href],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  });

  if (config.audit !== false) {
    const auditHandler = createAuditHttpRequestHandler(config.audit);
    app.all("/v1/publisher-revenue-audits", (req, res) => {
      void auditHandler(req, res);
    });
    app.get("/internal/audit-artifacts/:artifactId", (req, res) => {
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
  const accountVerifier: OAuthTokenVerifier = {
    async verifyAccessToken(token) {
      const info = await config.provider.verifyAccessToken(token);
      // Legacy account grants had no resource; resource-bound grants cannot cross endpoints.
      if (info.resource && info.resource.href !== resourceServerUrl.href) {
        throw new InvalidTokenError("Access token is not valid for the account MCP resource.");
      }
      return info;
    },
  };
  const verifier = dualModeVerifier(accountVerifier);
  const verifyBearer = requireBearerAuth({ verifier, resourceMetadataUrl });
  const auth: RequestHandler = (req, res, next) => (req.headers.authorization ? verifyBearer(req, res, next) : next());
  const scopedAuth = new Map<string, RequestHandler>(
    ONBOARDING_SCOPES.map((scope) => [scope, requireBearerAuth({ verifier, requiredScopes: [scope], resourceMetadataUrl })]),
  );
  const mcpAuth: RequestHandler = (req, res, next) => {
    const requiredScope = requiredScopeForMcpRequest(req.body);
    if (!requiredScope) return auth(req, res, next);
    return scopedAuth.get(requiredScope)!(req, res, next);
  };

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

  /**
   * Look up a session and reject (404) if it isn't owned by the requesting principal, or was
   * created on another MCP path (a /mcp session never runs against the directory tool set, or
   * the reverse).
   */
  const ownedSession = (req: Request, res: Response, path: string): Session | undefined => {
    const sessionId = req.headers["mcp-session-id"];
    const session = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
    if (!session || session.path !== path) {
      res.status(404).send("Invalid or missing mcp-session-id.");
      return undefined;
    }
    const requestOwner = req.auth ? ownerSubject(req.auth) : undefined;
    if (session.owner === undefined && requestOwner !== undefined) {
      session.owner = requestOwner;
    } else if (session.owner !== requestOwner) {
      res.status(404).send("Invalid or missing mcp-session-id.");
      return undefined;
    }
    session.lastSeen = Date.now();
    return session;
  };

  const chatgptPath = config.chatgpt === false ? CHATGPT_MCP_PATH : (config.chatgpt?.path ?? CHATGPT_MCP_PATH);

  const handleMcpPost = (path: string, makeServer: () => McpServer): RequestHandler => async (req, res) => {
    const sessionId = req.headers["mcp-session-id"];
    const userAgent = typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : undefined;
    if (typeof sessionId === "string" && sessions.has(sessionId)) {
      const session = ownedSession(req, res, path);
      if (!session) return; // 404 already sent (unknown, other path, or not owned by this principal)
      const requestSource =
        session.source === "Unknown" || (path === chatgptPath && session.source === "GPT")
          ? detectMcpSource({
              path: path === chatgptPath ? CHATGPT_MCP_PATH : path,
              clientInfo: session.clientInfo,
              userAgent: userAgent ?? session.userAgent,
            })
          : session.source;
      await runWithMcpSource(requestSource, () => session.transport.handleRequest(req, res, req.body));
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
    const owner = req.auth ? ownerSubject(req.auth) : undefined;
    const clientInfo = extractInitializeClientInfo(req.body);
    const source = detectMcpSource({
      path: path === chatgptPath ? CHATGPT_MCP_PATH : path,
      clientInfo,
      userAgent,
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sid) => {
        sessions.set(sid, { transport, owner, lastSeen: Date.now(), path, source, clientInfo, userAgent });
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    try {
      await runWithMcpSource(source, async () => {
        await makeServer().connect(transport);
        await transport.handleRequest(req, res, req.body);
      });
    } catch {
      // Don't leak a half-open session if init fails; evict it and report cleanly.
      void Promise.resolve(transport.close()).catch(() => undefined);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32000, message: "Failed to start MCP session." }, id: null });
      }
    }
  };

  const handleSessionStream = (path: string): RequestHandler => async (req, res) => {
    const session = ownedSession(req, res, path);
    if (!session) return;
    await runWithMcpSource(session.source, () => session.transport.handleRequest(req, res));
  };

  app.post(mcpPath, express.json(), mcpAuth, handleMcpPost(mcpPath, config.makeServer));
  app.get(mcpPath, auth, handleSessionStream(mcpPath));
  app.delete(mcpPath, auth, handleSessionStream(mcpPath));

  const mountAnonymousDirectory = (path: string, makeServer: () => McpServer) => {
    app.post(path, express.json(), handleMcpPost(path, makeServer));
    app.get(path, handleSessionStream(path));
    app.delete(path, handleSessionStream(path));
  };

  const publicDirectory = (mount?: PublicDirectoryMount): (() => McpServer) =>
    mount?.makeServer ?? (() => createChatGptDirectoryServer({
      deliverReport: config.deliverReport,
      recordRun: config.recordRun,
      ...mount?.dependencies,
    }));

  if (config.chatgpt !== false) {
    mountAnonymousDirectory(chatgptPath, publicDirectory(config.chatgpt));
  }
  if (config.claude !== false) {
    mountAnonymousDirectory(CLAUDE_MCP_PATH, publicDirectory(config.claude));
  }
  if (config.gemini !== false) {
    mountAnonymousDirectory(GEMINI_MCP_PATH, publicDirectory(config.gemini));
  }
  if (config.grokBot !== false) {
    mountAnonymousDirectory(GROK_BOT_MCP_PATH, publicDirectory(config.grokBot));
  }
  if (config.grokPlugin !== false) {
    mountAnonymousDirectory(GROK_PLUGIN_MCP_PATH, publicDirectory(config.grokPlugin));
  }
  if (config.antigravity !== false) {
    mountAnonymousDirectory(ANTIGRAVITY_MCP_PATH, publicDirectory(config.antigravity));
  }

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
  if (!redisUrl && !isLocal) throw new Error("REDIS_URL is required outside localhost for persistent OAuth clients and grants.");
  const store: OAuthStore = redisUrl ? createRedisOAuthStore(redisUrl) : new InMemoryOAuthStore();
  const connectorAuthUrl = process.env.SULVO_CONNECTOR_AUTH_URL;
  if (!connectorAuthUrl) throw new Error("SULVO_CONNECTOR_AUTH_URL must be set to the public Surge connector OAuth issuer URL.");
  const connectorRedirectUrl = new URL(process.env.SULVO_CONNECTOR_REDIRECT_URL ?? "/oauth/callback", issuerUrl);
  const provider = new SulvoOAuthProvider({
    store,
    connectorAuthorizationServerUrl: new URL(connectorAuthUrl),
    connectorClientId:
      process.env.SULVO_CONNECTOR_CLIENT_ID ?? new URL("/client-metadata.json", issuerUrl).href,
    connectorRedirectUrl,
    connectorAudience: process.env.SULVO_CONNECTOR_AUDIENCE ?? "onboarding-api",
    accountResourceUrl: new URL("/mcp", issuerUrl),
  });
  // Hosted = multi-tenant: report/inventory tools must use the per-request key only, never a
  // server-wide SULVO_API_KEY env (which an anonymous caller could otherwise ride).
  const apiKey = process.env.SULVO_REPORT_SENDGRID_KEY;
  const fromEmail = process.env.SULVO_REPORT_FROM_EMAIL;
  const hmacKey = process.env.SULVO_REPORT_HMAC_KEY;
  const reportDelivery = apiKey && fromEmail && hmacKey && redisUrl
    ? createReportDeliveryService({ apiKey, fromEmail, hmacKey, redisUrl })
    : undefined;
  const recordRun = createMcpRunLogger();
  const app = createMcpHttpApp({
    provider,
    issuerUrl,
    deliverReport: reportDelivery?.deliver,
    recordRun,
    makeServer: () => createServer({ requireAuthInfoKey: true, recordRun }),
  });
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
      void Promise.all([store.close(), reportDelivery?.close()])
        .catch(() => undefined)
        .finally(() => process.exit(0));
    });
    // Backstop: don't hang forever if connections won't drain.
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

/** Relative authority of the onboarding scopes; a higher rank subsumes a lower one. */
const SCOPE_RANK = new Map<string, number>([
  ["onboarding:read", 1],
  ["onboarding:write", 2],
]);

/** Required scope for a SINGLE JSON-RPC request object (undefined for public / non-tool calls). */
function scopeForSingleMcpRequest(body: unknown): string | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const request = body as { method?: unknown; params?: { name?: unknown } };
  if (request.method !== "tools/call" || typeof request.params?.name !== "string") return undefined;
  return PROTECTED_TOOL_SCOPES.get(request.params.name);
}

export function requiredScopeForMcpRequest(body: unknown): string | undefined {
  // A JSON-RPC batch arrives as an array and the SDK dispatches each entry, so `typeof body` is
  // still "object" but there is no top-level `.method`. Without handling the array explicitly the
  // request would fall through to OPTIONAL auth with NO required scope, letting a caller smuggle a
  // WRITE tool (e.g. submit/rollback/lock) past scope enforcement by wrapping it in a one-element
  // array. Require the HIGHEST scope among all protected tools/call entries in the batch so it is
  // authorized at least as strictly as the most privileged tool it contains.
  if (Array.isArray(body)) {
    let highestScope: string | undefined;
    let highestRank = 0;
    for (const entry of body) {
      const scope = scopeForSingleMcpRequest(entry);
      if (!scope) continue;
      const rank = SCOPE_RANK.get(scope) ?? 0;
      if (rank > highestRank) {
        highestRank = rank;
        highestScope = scope;
      }
    }
    return highestScope;
  }
  return scopeForSingleMcpRequest(body);
}

// Run directly: node dist/mcp/http.js
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  startMcpHttpServer();
}
