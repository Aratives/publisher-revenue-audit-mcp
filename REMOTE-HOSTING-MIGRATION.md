# Remote‑hosted MCP migration plan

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

## Open questions for you
- **Auth:** paste‑key bearer (recommended) or full OAuth 2.1?
- **Signup uploads:** presigned/web flow, or drop document upload from MCP?
- **CLI:** keep a thin authenticated client, or MCP‑only?
- **Hosting:** extend the current Railway backend, or stand up a separate MCP service?
