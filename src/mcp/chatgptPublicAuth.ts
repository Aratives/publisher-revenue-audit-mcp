import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import type { Express, NextFunction, Request, RequestHandler, Response } from "express";
import express from "express";

const CODE_TTL_SECONDS = 300;
const TOKEN_TTL_SECONDS = 3600;
const ALLOWED_REDIRECT_HOSTS = new Set(["chatgpt.com", "www.chatgpt.com", "platform.openai.com", "chat.openai.com"]);

export interface ChatGptPublicAuthOptions {
  issuerUrl: URL;
  /** MCP path OpenAI connects, usually /chatgpt/mcp. */
  mcpPath: string;
  /** Applied to authorize, token, and register. Metadata reads stay unlimited. */
  limit: RequestHandler;
}

interface CodePayload {
  exp: number;
  cid: string;
  redir: string;
  challenge: string;
  resource: string;
}

/**
 * OAuth discovery for the public directory MCP path, plus a sign-in that finishes
 * without a Sulvo account. The issued bearer is not stored and is not accepted by /mcp.
 * Redirects are limited to OpenAI callback hosts.
 */
export function installChatGptPublicAuth(app: Express, options: ChatGptPublicAuthOptions): void {
  const mcpPath = options.mcpPath.startsWith("/") ? options.mcpPath : `/${options.mcpPath}`;
  const resource = new URL(mcpPath, options.issuerUrl).href;
  const authorize = new URL("/chatgpt/authorize", options.issuerUrl).href;
  const token = new URL("/chatgpt/token", options.issuerUrl).href;
  const register = new URL("/chatgpt/register", options.issuerUrl).href;
  const metadata = {
    issuer: resource,
    authorization_endpoint: authorize,
    token_endpoint: token,
    registration_endpoint: register,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
  const resourceDocument = {
    resource,
    authorization_servers: [resource],
    resource_name: "Publisher revenue screen",
  };

  const sendJson = (res: Response, body: unknown): void => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "no-store");
    res.json(body);
  };

  // RFC 8414 / RFC 9728 insert the well-known segment at the origin. Some clients
  // also request the documents under the MCP path itself.
  app.get(`/.well-known/oauth-authorization-server${mcpPath}`, (_req, res) => sendJson(res, metadata));
  app.get(`${mcpPath}/.well-known/oauth-authorization-server`, (_req, res) => sendJson(res, metadata));
  app.get(`/.well-known/oauth-protected-resource${mcpPath}`, (_req, res) => sendJson(res, resourceDocument));
  app.get(`${mcpPath}/.well-known/oauth-protected-resource`, (_req, res) => sendJson(res, resourceDocument));

  const originIssuer = new URL("/", options.issuerUrl).href;
  const authorizeDirectory = (req: Request, res: Response, iss: string): void => {
    const redirectUri = requestField(req, "redirect_uri");
    const redirect = redirectUri ? allowedRedirect(redirectUri) : undefined;
    const state = requestField(req, "state");
    const fail = (error: string, description: string): void => {
      if (!redirect) {
        res.status(400).json({ error, error_description: description });
        return;
      }
      const target = new URL(redirect);
      target.searchParams.set("error", error);
      target.searchParams.set("error_description", description);
      target.searchParams.set("iss", iss);
      if (state) target.searchParams.set("state", state);
      res.redirect(target.href);
    };

    if (!redirect) {
      fail("invalid_request", "redirect_uri is not allowed.");
      return;
    }
    if (!state || state.length > 2048) {
      fail("invalid_request", "state is required.");
      return;
    }
    const clientId = requestField(req, "client_id");
    if (!clientId || clientId.length > 2048) {
      fail("invalid_request", "client_id is required.");
      return;
    }
    if (requestField(req, "response_type") !== "code") {
      fail("unsupported_response_type", "Only authorization code is supported.");
      return;
    }
    if (requestField(req, "code_challenge_method") !== "S256") {
      fail("invalid_request", "PKCE S256 is required.");
      return;
    }
    const challenge = requestField(req, "code_challenge");
    if (!challenge || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) {
      fail("invalid_request", "code_challenge is invalid.");
      return;
    }
    const requestedResource = requestField(req, "resource");
    if (requestedResource && !resourceNamesDirectory(requestedResource, resource)) {
      fail("invalid_target", "resource does not match this server.");
      return;
    }

    const code = sign({
      exp: Math.floor(Date.now() / 1000) + CODE_TTL_SECONDS,
      cid: clientId,
      redir: redirect,
      challenge,
      resource,
    });
    const target = new URL(redirect);
    target.searchParams.set("code", code);
    target.searchParams.set("state", state);
    target.searchParams.set("iss", iss);
    res.redirect(target.href);
  };

  const issueDirectoryToken = (req: Request, res: Response): void => {
    const grant = stringField(req.body?.grant_type);
    const clientId = stringField(req.body?.client_id);
    const code = stringField(req.body?.code);
    const redirectUri = stringField(req.body?.redirect_uri);
    const verifier = stringField(req.body?.code_verifier);
    const requestedResource = stringField(req.body?.resource);
    const reject = (error: string): void => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.status(400).json({ error });
    };
    if (grant !== "authorization_code" || !clientId || !code || !redirectUri || !verifier) {
      reject("invalid_request");
      return;
    }
    const payload = verify(code);
    const redirect = allowedRedirect(redirectUri);
    if (!payload || !redirect || payload.cid !== clientId || payload.redir !== redirect || payload.resource !== resource) {
      reject("invalid_grant");
      return;
    }
    if (requestedResource && !resourceNamesDirectory(requestedResource, resource)) {
      reject("invalid_target");
      return;
    }
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(verifier)) {
      reject("invalid_grant");
      return;
    }
    const hashed = createHash("sha256").update(verifier).digest("base64url");
    if (!safeEqual(hashed, payload.challenge)) {
      reject("invalid_grant");
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.json({
      access_token: sign({
        exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS,
        cid: clientId,
        redir: redirect,
        challenge: "token",
        resource,
      }),
      token_type: "Bearer",
      expires_in: TOKEN_TTL_SECONDS,
    });
  };

  app.get("/chatgpt/authorize", options.limit, (req, res) => authorizeDirectory(req, res, resource));
  app.post("/chatgpt/authorize", options.limit, express.urlencoded({ extended: false }), (req, res) => authorizeDirectory(req, res, resource));
  // A directory connection saved before this path existed still calls /authorize.
  // The account handler rejects ChatGPT's client id because it was never registered.
  // Finish that sign-in here when the callback is OpenAI's and the resource is this path.
  app.use("/authorize", express.urlencoded({ extended: false }), (req: Request, res: Response, next: NextFunction) => {
    if (!claimsDirectory(requestField(req, "redirect_uri"), requestField(req, "resource"), resource)) {
      next();
      return;
    }
    options.limit(req, res, () => authorizeDirectory(req, res, originIssuer));
  });

  app.post("/chatgpt/token", options.limit, express.urlencoded({ extended: false }), express.json(), issueDirectoryToken);
  app.post("/token", express.urlencoded({ extended: false }), express.json(), (req: Request, res: Response, next: NextFunction) => {
    const redirectUri = stringField(req.body?.redirect_uri);
    const requestedResource = stringField(req.body?.resource);
    const code = stringField(req.body?.code);
    const signedForDirectory = code ? verify(code)?.resource === resource : false;
    if (!signedForDirectory && !claimsDirectory(redirectUri, requestedResource, resource)) {
      next();
      return;
    }
    options.limit(req, res, () => issueDirectoryToken(req, res));
  });

  app.post("/chatgpt/register", options.limit, express.json(), (req, res) => {
    const redirects = Array.isArray(req.body?.redirect_uris) ? req.body.redirect_uris : [];
    const allowed = redirects.filter((value: unknown): value is string => typeof value === "string" && allowedRedirect(value) !== undefined);
    if (allowed.length === 0) {
      res.status(400).json({
        error: "invalid_client_metadata",
        error_description: "redirect_uris must use an OpenAI callback host.",
      });
      return;
    }
    sendJson(res, {
      client_id: randomUUID(),
      client_id_issued_at: Math.floor(Date.now() / 1000),
      redirect_uris: allowed,
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  });
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function requestField(req: Request, name: string): string | undefined {
  return stringField(req.query[name]) ?? stringField(req.body?.[name]);
}

/** OpenAI callback plus this directory resource, or the old origin issuer. */
function claimsDirectory(redirectUri: string | undefined, requestedResource: string | undefined, resource: string): boolean {
  if (!redirectUri || !allowedRedirect(redirectUri)) return false;
  if (!requestedResource) return true;
  return resourceNamesDirectory(requestedResource, resource);
}

function resourceNamesDirectory(requested: string, resource: string): boolean {
  try {
    const url = new URL(requested);
    const expected = new URL(resource);
    if (url.origin !== expected.origin) return false;
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const expectedPath = expected.pathname.replace(/\/+$/, "") || "/";
    return path === expectedPath || path === "/";
  } catch {
    return false;
  }
}

function allowedRedirect(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) return undefined;
    if (!ALLOWED_REDIRECT_HOSTS.has(url.hostname)) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

function signingKey(): Buffer {
  const raw = process.env.SULVO_OAUTH_ENC_KEY?.trim();
  if (raw) {
    const key = Buffer.from(raw, "base64");
    if (key.length >= 32) return key.subarray(0, 32);
  }
  return Buffer.from("chatgpt-directory-oauth-dev-only");
}

function sign(payload: CodePayload): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = createHmac("sha256", signingKey()).update(body).digest("base64url");
  return `${body}.${mac}`;
}

function verify(token: string): CodePayload | undefined {
  const split = token.split(".");
  if (split.length !== 2) return undefined;
  const [body, mac] = split;
  if (!body || !mac) return undefined;
  const expected = createHmac("sha256", signingKey()).update(body).digest("base64url");
  if (!safeEqual(mac, expected)) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as CodePayload;
    if (!payload || payload.exp < Math.floor(Date.now() / 1000)) return undefined;
    if (typeof payload.cid !== "string" || typeof payload.redir !== "string" || typeof payload.challenge !== "string") return undefined;
    return payload;
  } catch {
    return undefined;
  }
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
