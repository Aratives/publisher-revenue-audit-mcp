# Remote‑hosted MCP migration plan

## 2026-06 OpenAI Secure MCP Tunnel update

OpenAI Secure MCP Tunnel changes the recommendation for private/internal MCP reachability. If the MCP server should remain private, do not make it public just so ChatGPT, Codex, or another OpenAI product can call it. Run `tunnel-client` beside the private MCP server and let it initiate the outbound HTTPS tunnel to OpenAI.

The public npm adapter and public hosted audit/signup APIs remain the right path for unauthenticated publisher audit and signup application flows. Private authenticated Sulvo tools should prefer a private MCP deployment plus Secure MCP Tunnel when they need to be reachable from OpenAI products without public ingress.

The hosted HTTP MCP plan below still applies only when we intentionally want a public connector surface with TLS, OAuth, rate limits, shared token storage, and public operational ownership.

See `docs/private-mcp-tunnel.md` for the runbook.

---

**Goal:** keep the CLI/MCP orchestration code off users' machines. Today the server
runs locally (stdio, spawned via `npx`), so its source is on every user's disk. The
only way to make the code truly unreadable is to run it on infrastructure we control
and expose it as a **remote MCP server** over HTTP. Users connect with a URL + their
own Sulvo API key; they never receive the code.

This is a real build, not a config change. The publish path has already been locked
(`private: true`, `publish.yml` removed) so nothing leaks while we migrate.

---

## Current architecture

- **Transport:** stdio. `src/mcp/stdio.ts` → `createServer()` in `src/mcp/server.ts`.
  The user's MCP client spawns the process locally.
- **CLI:** `src/cli.ts` — a separate local entry point (inherently local code).
- **Auth:** every Sulvo call reads the key from the **process env** via
  `resolveSulvoApiKeyFromEnv()` / `resolveSulvoApiKey()` (`src/account/sulvoSession.ts`).
  One global `SULVO_API_KEY` per process.
- **Tools and where they run:**
  - **Audit** (`run_publisher_revenue_audit`) → already calls a **hosted** backend
    (`DEFAULT_AUDIT_API_URL`, Railway) in `src/client/remote.ts`. Server‑side already.
  - **Reports / ad‑units** → call the Sulvo API (`surge.sulvo.com`) with the user's key.
    No local resources needed.
  - **Signup** → mostly Sulvo API calls, BUT `submit_sulvo_signup_documents` reads
    **local files** (`adsenseFiles` / `earningsFiles` paths) — the one tool that can't
    work from a remote server as‑is.

## Target architecture

- **Transport:** Streamable HTTP (`StreamableHTTPServerTransport` from
  `@modelcontextprotocol/sdk`). One hosted endpoint, e.g. `https://mcp.sulvo.com/mcp`.
  Keep stdio as a **dev‑only** entry for local iteration.
- **Hosting:** a Node service we run (extend the existing Railway backend or a new
  service). TLS, per‑tenant isolation, rate limiting.
- **Auth (per request, not per process):** each user provides **their** Sulvo API key;
  the server uses it for that request's Sulvo calls and holds no long‑lived per‑user
  secret. This reuses the Phase‑4 scoped‑key model directly.
- **Result:** all orchestration runs on our infra; users get a connector URL only.

---

## The work, by area

### 1. Transport (small, additive)
Add an HTTP entry alongside stdio. The SDK supports it; the `McpServer` built in
`server.ts` is reusable as‑is. Roughly:

- New `src/mcp/http.ts`: Express/Node http server mounting `StreamableHTTPServerTransport`
  at `POST /mcp` (+ the SSE/`GET` channel the transport needs), one transport/session.
- Keep `src/mcp/stdio.ts` for local dev (`npm run dev`).

### 2. Auth — the central refactor (medium)
Today the tool handlers call `resolveSulvoApiKeyFromEnv()` (reads `process.env`). For a
multi‑tenant server that's wrong — every request must use the **caller's** key.

- Extract the key from each request (Authorization header, or the MCP auth context) and
  **thread it into the tool handlers** instead of reading the global env.
- Concretely: the Sulvo client functions already accept an explicit key
  (`getReadReport(..., { apiKey })`, `saveAdvancedReport(input, apiKey, ...)`,
  `createSulvoAdUnit(..., apiKey, ...)`), so the change is to stop defaulting to the env
  and instead pass the per‑request key from the transport's session/auth into
  `signupOptionsFrom()`‑style option builders and the tool handlers in `server.ts`.
- Decide the client‑facing scheme:
  - **(Recommended) Paste‑key bearer:** user pastes their Sulvo API key into the
    connector config; client sends `Authorization: Bearer <sulvo key>`; server relays it.
    Simplest, reuses Phase‑4, no new token store.
  - **OAuth 2.1** (the MCP spec's flow): more standard for public connectors, heavier —
    a token‑exchange layer in front of the Sulvo key. Defer unless required by the client.
- Enforce isolation: never let one request's key/data reach another session.

### 3. Signup document upload — the one blocker (medium)
A remote server can't read the user's local files, so `submit_sulvo_signup_documents`
(paths) must change. Options:
- **(Recommended) Presigned / web upload:** a tool call returns a short‑lived upload URL
  (to Sulvo storage); the user uploads the file(s) via browser or a direct PUT; a second
  call registers them. Server never handles raw bytes; no local‑file dependency.
- **Drop it from the remote MCP** and do document upload purely in the Sulvo web app.
- (Not recommended) accept base64 content inline — bulky over MCP and still needs the
  client to read local files.

The other signup tools (`start`, `company`, `ads_txt`, `status`) work unchanged.

### 4. Audit (easy)
Already hosted. From the MCP server, call the audit backend **internally** (same infra /
private network) rather than the public Railway URL. The Playwright/browser work already
runs server‑side. The `--local` engine path stays a private‑dev option and is irrelevant
to hosted users.

### 5. CLI (decision)
A CLI is local code by definition. Choose:
- **Drop it** (MCP‑only) — simplest for secrecy.
- **Thin HTTP client** — a small CLI that just calls the hosted API with the user's key;
  heavy logic stays server‑side (still exposes the API shape, not the logic).

---

## Suggested rollout

1. Lock the publish path. ✅ done (`private: true`, `publish.yml` removed).
2. Land the verified hardening fixes (PR with this branch) so the hosted server is built
   from the hardened code.
3. Add the HTTP transport (`src/mcp/http.ts`); keep stdio for dev.
4. Refactor auth to per‑request keys; remove the global‑env default from the tool path.
5. Replace `submit_sulvo_signup_documents` with the presigned/web upload flow (or drop it).
6. Point audit at the internal backend.
7. Deploy behind TLS + auth + rate limiting; smoke‑test with a real Sulvo key.
8. Ship a connector URL + setup instructions; decide CLI fate.
9. Remove/trim now‑stale public‑package machinery (`scripts/check-public-package.mjs`,
   the `files` allowlist, the publish/release docs under `docs/`) once the npm path is
   formally retired.

## Decisions (locked 2026-06-25)
- **Auth → OAuth 2.1.** Required: Claude custom connectors only accept OAuth (PKCE S256);
  static bearer / user‑pasted keys are not supported in the connector UI. The CLI + API +
  `mcp-remote` may still use a plain bearer (Sulvo key) since they bypass that UI, so the
  server supports **both** modes over the same per‑request‑key seam.
- **Signup uploads → dropped from MCP.** Direct users to the Sulvo dashboard to upload
  earnings or connect their AdSense account (both already in Surge). No presigned plumbing.
- **CLI → thin public client.** Publicly available, but only arg‑parsing + authenticated
  HTTP calls to the hosted server; all real logic stays in the private hosted brain.
- **Hosting → Railway, one service** (extend the existing backend; split later if needed).

## OAuth 2.1 implementation (SDK‑grounded)

The MCP SDK (`@modelcontextprotocol/sdk` v1.29.0) ships the OAuth machinery, so we implement
a provider, not the protocol:
- `server/auth/router.js` `mcpAuthRouter({ provider, issuerUrl, ... })` installs `/authorize`,
  `/token`, `/register` (DCR), `/revoke`, and the AS + protected‑resource metadata endpoints,
  with PKCE S256 and rate limiting handled for us.
- `server/streamableHttp.js` `StreamableHTTPServerTransport` is the HTTP transport.
- We implement `OAuthServerProvider`: `authorize()`, `challengeForAuthorizationCode()`,
  `exchangeAuthorizationCode()`, `exchangeRefreshToken()`, `verifyAccessToken()`, `clientsStore`.

**Identity model (v1 = self‑contained AS, no Surge changes).** Surge's `oauth.js` is Surge
acting as an OAuth *client* to external providers (the AdSense connect flow) — it is NOT a
Sulvo authorization server we can proxy to. So for v1 the MCP server is its own AS and the
`authorize()` step authenticates the user by a **one‑time Sulvo API‑key exchange**: our hosted
authorize page takes the user's Sulvo key, validates it against the Sulvo API, and issues OAuth
tokens bound to it. The user pastes the key **once** at connector setup; thereafter Claude uses
OAuth access/refresh tokens. **v2 upgrade:** swap that page for a real Surge SSO login redirect
(needs a small Surge "authenticate + return identity" endpoint) without touching the rest.

**Per‑request key flow.** `verifyAccessToken(token)` returns `AuthInfo` with
`extra: { sulvoApiKey }`; the SDK delivers `authInfo` to every tool handler via the request
`extra`. A new `resolveSulvoApiKeyForRequest(extra)` reads `extra.authInfo.extra.sulvoApiKey`
and falls back to `SULVO_API_KEY` (so stdio/dev still works). This replaces the global
`resolveSulvoApiKeyFromEnv()` reads in the tool handlers — the seam every auth mode shares.

**Token store.** Authorization codes (short‑lived), access + refresh tokens, and the
token→Sulvo‑key map. The Sulvo key is sensitive → encrypt at rest. In‑memory is fine for a
single dev instance; production on Railway needs a shared store (Redis/DB) so tokens survive
restarts and scale to >1 instance. Flag as a prod prerequisite.

### Staged build
1. **Per‑request key seam** — `resolveSulvoApiKeyForRequest(extra)` + thread `extra` through the
   tool handlers (env fallback). Decision‑independent foundation; unit‑testable.
2. **HTTP transport** — `src/mcp/http.ts` mounting `StreamableHTTPServerTransport` (keep stdio dev).
3. **OAuth provider** — `SulvoOAuthProvider` (Option‑C key exchange) + `mcpAuthRouter`, token store.
4. **Drop signup upload tool**, point to the dashboard; **audit** → internal backend URL.
5. **Thin CLI** over the hosted API; **deploy** on Railway behind TLS; smoke‑test with a real key.
6. Retire the public‑package machinery + stale publish docs.

### Implementation status (2026-06-25)
- ✅ **Stage 1** — per‑request key seam (`sulvoApiKeyForRequest`).
- ✅ **Stage 2** — `src/mcp/http.ts`: Express app, `mcpAuthRouter` + `StreamableHTTPServerTransport`
  at `/mcp` behind `requireBearerAuth`, per‑session transports, `/healthz`.
- ✅ **Stage 3** — `SulvoOAuthProvider` + `InMemoryOAuthStore` (AES‑256‑GCM‑encrypted keys) +
  the `/sulvo-login` key‑exchange + 9 security tests. Adversarially verified.
- ✅ **Stage 4** — `submit_sulvo_signup_documents` is now a dashboard pointer (no local-file params);
  the MCP upload machinery (`resolveMcpUploadPath`, `SULVO_SIGNUP_UPLOAD_ROOT`) is removed. The
  library upload path stays for the CLI. Audit → internal backend URL is a deploy-time env (`SULVO_AUDIT_API_URL`).
- ⏳ **Stage 5** — thin public CLI over the hosted API. Deferred: needs its own small design (the CLI
  talks to the hosted brain via MCP‑over‑HTTP or a small REST surface).

### Deploy (Railway)
- Start command: `npm run start:mcp` (`node dist/mcp/http.js`).
- Required env: `MCP_PUBLIC_URL` (the server's public https URL, e.g. `https://mcp.sulvo.com`),
  `SULVO_OAUTH_ENC_KEY` (base64 32‑byte key — **stable** so tokens survive restarts),
  `SULVO_API_URL` (internal Sulvo API base), `PORT` (Railway provides it).
- **Before real load:** swap `InMemoryOAuthStore` for a shared Redis/DB store (multi‑instance +
  restart durability) and front it with TLS (Railway terminates TLS).

### Security verification (Stage 3)
Two adversarial passes (6‑agent + a focused re‑review) found **0 flaws** (no auth‑bypass,
token forgery, PKCE downgrade, or cross‑tenant key leak). All flagged hardening was applied:
refresh‑token expiry (30d) + atomic single‑use consume (codes + refresh), session‑identity
binding (owner = length‑prefixed hash of client + key), GCM auth‑tag pinning + AAD, per‑IP +
per‑ticket login throttling, fail‑closed key validation, client‑bound revoke, strict
redirect_uri, PKCE‑challenge length guard, prod encryption‑key requirement, `trust proxy`.

**Residual hardening (tracked, accepted for v1 — none exploitable as configured):**
- **Redis migration is not a drop‑in:** single‑use relies on the store's *atomic* `consume*`
  (the interface documents this — a naive get‑then‑delete on Redis would allow double‑redeem).
- **Login‑CSRF / ticket binding:** the login form isn't bound to the browser session; bounded
  (needs the victim to submit a valid key into an attacker page ≈ phishing). Add a `SameSite`
  cookie binding when convenient.
- **Refresh‑token family revocation** (RFC 9700) and **RFC 8707 audience enforcement** are not
  implemented (single self‑contained AS+RS makes them low‑value today); scopes are decorative
  (authorization is the Sulvo key). Revisit if a second resource server is added.
