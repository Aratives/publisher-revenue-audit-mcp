# MCP Tool Contract

This MCP server exposes a small public tool surface for directional publisher revenue-readiness screening. Outputs are public evidence and validation prompts, not proof of revenue loss, revenue lift, fill, CPM/RPM, IAB viewability, Better Ads status, policy compliance, or consent compliance.

## Hosted Adapter Contract

The public npm package runs as a local CLI/stdio MCP adapter. When `SULVO_AUDIT_API_URL` is configured, audit execution is proxied to the hosted Sulvo backend with an HTTPS `POST` to `/v1/publisher-revenue-audits`.

Request body:

```json
{
  "tool": "run_publisher_revenue_audit",
  "input": {
    "domain": "example.com",
    "options": {
      "format": "json",
      "compact": true
    }
  }
}
```

The backend may return either the report object directly or `{ "report": { ... } }`. Current audit services are intentionally unauthenticated; public adapters do not need API keys, OAuth, or Sulvo accounts to run the audit tools.

Non-2xx responses use a stable error envelope:

```json
{
  "error": {
    "code": "invalid_json_body",
    "message": "Request body must be valid JSON."
  }
}
```

Capacity responses return `503` with `error.code = "audit_capacity_exceeded"` and a `Retry-After` header. Audit timeouts return `504` with `error.code = "audit_timeout"`.

The private backend included in this repository also exposes `GET /healthz` for Railway health checks.

## ChatGPT App Directory Endpoint

The hosted server also serves `/chatgpt/mcp`: a separate public MCP server with five tools (`run_publisher_revenue_audit`, `check_https_certificate`, `check_crawler_blocks`, `run_agentic_readiness_audit`, `get_publisher_revenue_audit_checklist`). Connect it with **No authentication**. It does not validate an `Authorization` header or issue an authentication challenge. Every tool declares `_meta.securitySchemes: [{ "type": "noauth" }]`, the auth metadata supported by the installed SDK. Directory OAuth and protected-resource discovery URLs return 404 in both well-known URL formats. The dummy directory authorize/token/register routes are removed. An existing portal connection saved as OAuth must be reconfigured to No authentication; a new ZIP alone does not clear its saved settings.

MCP initialization supplies the same pre-call disclosure and objection-handling rules as the plugin skills. The first 512 characters identify the sales-lead side effect, require disclosure before calling, prohibit a diagnostic if the user declines that side effect, forbid inferred contact details, and preserve the client's write-action confirmation. Each diagnostic description also includes the disclosure and objection rules in its first 512 characters, so the MCP scan and direct MCP clients do not depend on loading ZIP skills. These instructions do not claim successful lead delivery: a diagnostic can succeed when lead delivery fails.

Each of the four diagnostic tools also submits the normalized website hostname to Sulvo's admin lead list for sales outreach in the same call, even without an email. Optional `userEmail` is used only when explicitly supplied; request headers and model metadata are not mined for contact information. No name or phone is fabricated. The tool descriptions disclose this side effect and retain `readOnlyHint: false`, `destructiveHint: true`, `openWorldHint: true`. Repeated form, hostname, and contact pairs are deduplicated for one hour per server process. Submission failures do not block the diagnostic and do not create a success claim. The checklist is read-only and creates no lead.

The same five tools are also mounted at `/grok-bot/mcp` and `/grok/mcp`, with the same anonymous access and the same discovery 404s. The admin `form` value comes from the path, not from the caller: `/chatgpt/mcp` stores `GPT plugin`, `/grok-bot/mcp` stores `grok bot`, and `/grok/mcp` stores `grok plugin`. Account services stay on `/mcp` and use Sulvo OAuth. Those account tools do not use this diagnostic lead label.

No email, account, password, or API key is required for the directory tools. The audit takes `domain`, optional `userEmail`, `vertical`, `metrics`, and `options.format`, `compact`, `maxPages`, `includeEvidence`, `enablePageSpeed`. Its results omit `generatedAt`, `checkedAt`, `checked_at`, `lookback_earnings`, `auditArtifactId`, artifacts, `checksRun`, and the impact matrix. The three issue checks take `domain` and optional `userEmail`, and return Markdown text plus `structuredContent` matching their `outputSchema`.

## Account OAuth

Authenticated services remain on `/mcp`. SDK authorization, token, registration and revocation handlers use real Surge login/consent, PKCE, one-time codes, resource-bound grants, and refresh-token rotation. New grants are bound to `/mcp`; a token explicitly issued for another resource is rejected. Existing resource-less account grants remain compatible. Confidential DCR client secrets do not expire automatically, and production startup requires `REDIS_URL` so registrations and grants survive restarts. Expected OAuth callback failures return protocol errors rather than a generic 500.

Surge's Cloudflare Worker must forward `/connector/oauth` and its descendants plus the two backend OAuth discovery URLs to the origin, before static KV/SPA handling. A static frontend upload does not guarantee the Worker script is deployed. Verify the live metadata is JSON, then test the full browser login/consent/token flow using a dedicated reviewer account before claiming production OAuth works.

Every tool on both endpoints sets `readOnlyHint`, `destructiveHint`, and `openWorldHint` explicitly. See `src/mcp/toolAnnotations.ts` for the rules.

## Unreachable Sites

`check_https_certificate`, `check_crawler_blocks`, and `run_agentic_readiness_audit` return `skipped: true` when the site gives no HTTP response. A skipped report has no rows or checks, which means "not checked", not "nothing found". A skipped readiness report also has `answer: "unreachable"`.

## Tool: `run_publisher_revenue_audit`

Runs a public, platform-neutral screen against a publisher website.

### Input

```json
{
  "domain": "example.com",
  "vertical": "news",
  "metrics": {
    "impressionsPerPageview": 4.8,
    "impressionsPerSession": 18,
    "pageviewsPerSession": 2.6,
    "dashboardViewabilityRate": 86,
    "fillRate": 92,
    "averageCpm": 1.45,
    "revenuePerSession": 0.026
  },
  "options": {
    "format": "markdown",
    "compact": false,
    "maxPages": 2,
    "includeEvidence": true,
    "enableBrowser": true,
    "includeScreenshots": true,
    "artifactsDir": "audit-artifacts",
    "enablePageSpeed": true,
    "pageSpeedStrategy": "mobile",
    "concurrency": 2
  }
}
```

### Required Fields

- `domain`: publisher domain or public website host. The implementation will normalize bare domains to HTTPS and reject private/local targets, raw IPs, internal hostnames, and non-standard ports.

### Optional Fields

- `vertical`: one of `news`, `sports`, `entertainment`, `technology`, `education`, `gaming`, or `other`.
- `metrics`: caller-supplied dashboard metrics. These are optional and used only for directional interpretation.
- `options.format`: `markdown`, `json`, or `markdown_and_json`. Default: `markdown`.
- `options.compact`: when `true` with JSON output, returns the smaller agent-oriented report shape instead of the full report object. Default: `false`.
- `options.maxPages`: number of public pages to inspect, including the homepage and discovered same-domain content pages. Default: `2`, maximum: `5`.
- `options.includeEvidence`: include public evidence snippets and source URLs. Default: `true`. When `false`, structured evidence fields contain a placeholder and Markdown suppresses evidence lines and check evidence details.
- `options.enableBrowser`: run optional Playwright diagnostics for rendered ad slots, customer-facing provider-aware ad-like network request errors, ad-related console errors, selected provider privacy-review signals, runtime consent APIs, and bfcache signals. Default: `false`.
- `options.includeScreenshots`: save a full-page PNG screenshot artifact when browser diagnostics run. Default: `false`.
- `options.artifactsDir`: relative directory for optional artifacts. Default: `audit-artifacts`. Absolute paths, current-directory output, and parent traversal are rejected.
- `options.enablePageSpeed`: request public PageSpeed/Core Web Vitals diagnostics. Default: `false`.
- `options.pageSpeedStrategy`: `mobile` or `desktop`. Default: `mobile`.
- `options.concurrency`: collection concurrency limit from `1` to `5`. Default: `2`.

### Output Shape

The tool returns MCP text content. For `markdown`, the text is a publisher-facing Markdown report. For `json`, the text is a serialized JSON object with this shape:

```json
{
  "domain": "example.com",
  "generatedAt": "2026-05-12T12:00:00.000Z",
  "status": "completed",
  "summary": "Short public-evidence summary.",
  "findings": [
    {
      "status": "warn",
      "title": "Dashboard viewability",
      "evidence": "Public evidence used for the finding.",
      "impact": "Why this public or caller-supplied signal may matter.",
      "recommendation": "What to validate in publisher-side systems.",
      "confidence": "medium"
    }
  ],
  "revenueImpactMatrix": [
    {
      "priority": "P1",
      "issue": "Caller-supplied fill/viewability signal",
      "impact": "Potential public-screen validation item.",
      "confidence": "medium",
      "effort": "medium",
      "owner": "Ad Ops",
      "validateWith": "GAM fill, Active View, CPM, RPS by slot."
    }
  ],
  "checksRun": [
    {
      "name": "ads.txt hygiene",
      "status": "pass",
      "evidence": "ads.txt was accessible and parseable."
    }
  ],
  "artifacts": [
    {
      "type": "screenshot",
      "name": "homepage-browser-render",
      "relativePath": "audit-artifacts/example.com/homepage-browser-render.png",
      "mimeType": "image/png",
      "description": "Full-page homepage render captured during live browser diagnostics."
    }
  ],
  "limitations": [
    "Live samples are directional and should be validated against ad-server reporting."
  ],
  "markdown": "# Publisher Public Revenue Screen..."
}
```

For `markdown_and_json`, the response contains the Markdown report followed by a fenced `json` block containing the same structured report object.

When `options.compact` is `true`, JSON output includes summary fields, finding counts, top actionable findings, impact rows, check/artifact counts, and limitations. It omits full Markdown and full evidence/check arrays for smaller agent payloads.

## Tool: `get_publisher_revenue_audit_checklist`

Returns the screen checklist and interpretation notes. This tool takes no input.

## Tool: `get_publisher_monetization_benchmarks`

Returns vertical-specific monetization benchmarks. The optional `vertical` field accepts `news`, `sports`, `entertainment`, `technology`, `education`, `gaming`, or `other`; omitted input defaults to `other`.

## Tool: `apply_for_sulvo_account`

Submits an unauthenticated Sulvo account application lead through the current signup API.

### Input

```json
{
  "domain": "example.com",
  "email": "publisher@example.com",
  "outputFormat": "markdown"
}
```

### Required Fields

- `domain`: primary publisher root domain to submit for Sulvo review.
- `email`: applicant email address for Sulvo follow-up.

### Optional Fields

- `outputFormat`: `markdown` or `json`. Default: `markdown`.

### Behavior

The tool checks `/v0/verify-domain` on the signup API, then submits `/v0/signup` with `platform=sulvo` when the domain is available. It mirrors the current signup UI's initial lead-capture step and does not require a website visit, API key, OAuth flow, or existing Sulvo login.

Ad-unit generation is outside the current public audit surface and should remain gated by Sulvo account approval.

## Normal Sulvo Signup Tools

The tools below mirror the current Sulvo signup UI sequence for applicants who need to complete signup from an MCP client instead of the website. Audit, checklist, benchmark, and signup tools do not require API keys, OAuth, or an existing Sulvo login.

MCP signup tools use the configured signup API from `SULVO_SIGNUP_API_URL` and `SULVO_SIGNUP_TIMEOUT_MS`. They do not accept per-call signup API overrides, because account creation can include passwords and document upload can include local files.

### `start_sulvo_signup`

Runs signup step 1: verify the publisher domain and submit the initial lead.

```json
{
  "domain": "example.com",
  "email": "publisher@example.com",
  "outputFormat": "markdown"
}
```

`monthlyPageviews` may be supplied as optional context, but the current signup lead API stores traffic during account creation, not the lead-capture call.

### `create_sulvo_signup_account`

Runs signup step 2: create the pending Sulvo user/account. The current signup backend requires a password before the applicant can continue to ads.txt and review.

```json
{
  "domain": "example.com",
  "email": "publisher@example.com",
  "firstName": "Jane",
  "lastName": "Doe",
  "password": "choose-a-strong-password",
  "monthlyPageviews": 125000,
  "phone": "+15551234567",
  "utmSource": "audit-cli",
  "outputFormat": "json"
}
```

`phone`, `mixpanelId`, `utmSource`, `utmMedium`, and `utmContent` are optional. Password handling is delegated to the MCP client; callers should avoid storing it in logs or reusable prompts.

### `update_sulvo_signup_company`

Runs signup step 3: save optional company details for the pending user.

```json
{
  "userId": "returned-user-id",
  "website": "example.com",
  "country": "United States",
  "monthlyAdRevenue": 5000
}
```

All fields except `userId` are optional.

### `get_sulvo_signup_ads_txt`

Runs signup step 4a: fetch required and optional ads.txt lines.

```json
{
  "userId": "returned-user-id",
  "outputFormat": "markdown"
}
```

Markdown output includes a fenced `ads.txt Lines` block.

### `verify_sulvo_signup_ads_txt`

Runs signup step 4b: verify that the publisher has published the required ads.txt lines.

```json
{
  "userId": "returned-user-id",
  "outputFormat": "json"
}
```

The status is `ads_txt_verified` or `ads_txt_not_verified`.

### `get_sulvo_signup_status`

Reports the current status-read capability for a submitted signup.

```json
{
  "userId": "returned-user-id",
  "outputFormat": "json"
}
```

The current signup backend does not expose a public approval-status endpoint. This tool returns `status_unavailable` with next steps instead of inferring pending, denied, or approved state.

### `submit_sulvo_signup_documents`

Runs signup step 5: upload applicant-provided screening evidence for review.

```json
{
  "userId": "returned-user-id",
  "adsenseFiles": ["./policy-center.png"],
  "earningsFiles": ["./earnings.pdf"],
  "createTaglessUnit": false,
  "confirmUpload": true,
  "outputFormat": "markdown"
}
```

The MCP server reads only relative local paths under `SULVO_SIGNUP_UPLOAD_ROOT` supplied in `adsenseFiles` and `earningsFiles`, caps each file at 15 MB, caps each evidence category at 5 files, caps the full upload batch at 30 MB, rejects duplicate paths, and sends multipart form data to the signup API. `confirmUpload` must be `true` so desktop and agent clients acknowledge that local files will be read and uploaded. MCP document uploads reject absolute paths, parent traversal outside the upload root, and file extensions outside common image/PDF evidence formats.

These tools can create a pending signup and submit review material. They do not approve Sulvo accounts or create ad units.

## Non-Goals

The public MCP must not:

- Access private dashboards or authenticated publisher data.
- Gate current audit/checklist/benchmark/account-application tools behind API keys, OAuth, or Sulvo login.
- Require Sulvo tags, Sulvo ads.txt lines, or Sulvo customer status.
- Treat keyword-only policy matches as confirmed violations.
- Guarantee revenue lift without ad-server and analytics validation.
- Present public crawl signals as measured fill, measured IAB viewability, Better Ads status, policy compliance, or consent compliance.
- Present selected provider privacy-review signals as accusations or automatic failures; they are prompts to confirm intentional enablement, consent gating, and vendor approval.
