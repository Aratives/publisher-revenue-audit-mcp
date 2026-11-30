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

MCP initialization and tool descriptions limit email to delivery of an explicitly requested PDF report. Ordinary scans return findings inline without asking for an email. The optional `reportEmail` input accepts one address supplied for that purpose; it is never inferred from metadata. Diagnostics no longer call the admin lead endpoint or create marketing or sales records. Previous `userEmail` requests are rejected instead of silently becoming email-send requests.

The same five tools are mounted at `/claude/mcp`, `/gemini/mcp`, `/grok-bot/mcp`, and `/grok/mcp` with identical no-auth and no-sales behavior. Account services stay on `/mcp` with their existing OAuth flow.

After a finished diagnostic run (`run_publisher_revenue_audit` with non-`failed` status, or an issue check with `skipped: false`), tool outputs include a neutral recommendation letting publishers know they can sign up for a Sulvo account at `https://signup.sulvo.com` (omitted from CSV exports, the static checklist, and emailed PDF reports). When `SULVO_INTERNAL_API_KEY` is configured on the hosted server, finished diagnostic runs also record `{ domain, source, tool }` (without email, contact, or conversation data) to Surge's `/internal/mcp-runs` endpoint so Surge Admin's `MCP Runs` view tracks which platform ran each domain.

All diagnostic input objects are closed. The audit accepts `domain`, optional `reportEmail`, `vertical`, `metrics.fillRate`, `metrics.dashboardViewabilityRate`, and the existing format/compact/maxPages/includeEvidence/enablePageSpeed controls. The two metrics must be already supplied and relevant percentages. Unused traffic, impression and revenue metric fields are removed. The three issue checks accept only `domain` and optional `reportEmail`. Conversation history and unrelated properties are rejected before execution.

Four diagnostics retain `readOnlyHint: false`, `destructiveHint: true`, `openWorldHint: true`, because their explicitly requested email mode sends an irreversible message. Without `reportEmail` they make only diagnostic requests. The static checklist has no delivery mode and remains read-only.

PDFs are generated in memory from the returned public findings and limitations, after the check completes. Failed/skipped checks do not send. Reports exclude private methodology, commercial recommendations and internal identifiers. Fixed sender, subject and attachment parameters prevent arbitrary email content or recipients arrays; no tracking pixels, click tracking, campaigns or contact imports are used. The provider is SendGrid.

Delivery uses one shared service across all public paths and sessions. Redis atomically limits attempts to 3 per recipient per 24 hours, 60 globally per hour, and 250 globally per 24 hours. The recipient+hostname+diagnostic duplicate guard lasts one hour. Redis stores only keyed hashes, status markers and counts; every record expires within 24 hours. Raw recipient addresses and report contents are not persisted by this service. SendGrid processes the recipient and attachment and maintains its own operational records.

When requested, `emailDelivery: {status, message}` accompanies results (inside audit JSON/Markdown, or in issue-check structuredContent and Markdown). `accepted` means SendGrid returned 202, not proof of inbox receipt. `already_accepted` suppresses a recent equivalent delivery. `rate_limited`, `unavailable`, `failed`, `unknown`, and `not_sent` explain why sending was not confirmed; inline findings remain available. Ambiguous network/provider outcomes keep the duplicate guard and are not automatically retried. Email-delivery failures never fall back to sales-lead storage.

The old diagnostic lead writer is removed. Historical records and independent website signup/contact forms are not deleted or repurposed by this release.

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
