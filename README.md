# Publisher Public Revenue Screen MCP

An MCP server that checks public publisher website evidence for directional monetization-readiness signals. It is built for publishers, ad operations teams, revenue teams, and agencies that want a safe first look before validating details in GAM, analytics, consent tooling, and browser diagnostics.

This is not a revenue-lift, revenue-loss, fill-rate, CPM/RPM, IAB-viewability, Better Ads, policy, or compliance certification tool. It only reports what public crawling and optional caller-supplied metrics can support.

## First Run

Required input:

- A public publisher domain, for example `example.com`

Optional inputs:

- Publisher vertical
- Caller-supplied dashboard metrics such as impressions/session, pageviews/session, dashboard viewability, fill rate, CPM, or revenue/session
- Optional diagnostics for Playwright browser rendering, provider-aware ad request/console errors, selected provider privacy-review signals, and PageSpeed

Expected first result:

- A Markdown or JSON report with public signals, manual-review questions, checks run, limitations, and next validation steps

After npm publication:

```json
{
  "mcpServers": {
    "publisher-revenue-screen": {
      "command": "npx",
      "args": ["-y", "publisher-revenue-audit-mcp"],
      "env": {
        "SULVO_AUDIT_API_URL": "https://your-sulvo-audit-service.example/v1/publisher-revenue-audits"
      }
    }
  }
}
```

Before npm publication, build locally:

```bash
npm install
npm run build
```

Then point your MCP client at:

```json
{
  "mcpServers": {
    "publisher-revenue-screen": {
      "command": "node",
      "args": ["/absolute/path/to/publisher-revenue-audit-mcp/dist/mcp/stdio.js"]
    }
  }
}
```

## Distribution Model

The npm package is designed to be a public adapter: it exposes the CLI, stdio MCP server, checklist, benchmarks, output formatting, and hosted-backend client. The package tarball intentionally omits the private local audit engine and provider-detection internals.

There is no API key or OAuth step anywhere in this package. Installing it and running the signup/account, checklist, and benchmarks tools requires zero configuration — the signup tools default to the public Sulvo signup API. The audit tool is the only feature that benefits from a backend, and it degrades gracefully when none is present.

Execution modes:

- Hosted/public installs: audits are sent to the hosted Sulvo backend without API-key or OAuth gating. A default backend URL is baked in so installs work with no configuration once the hosted backend is deployed; until then, set `SULVO_AUDIT_API_URL` to point at one. `SULVO_AUDIT_API_URL` always overrides the default.
- No backend configured: in auto mode, if no backend URL is resolvable and this build does not include the private local engine, the audit returns a `partial` manual-review report (the public checklist plus next steps) instead of erroring. Installing the package never forces the user to obtain a backend URL or key first.
- Private development builds: use `SULVO_AUDIT_MODE=local` or `--local` to run the local engine from this repository. Explicit `--local` fails loudly if the engine is absent rather than falling back to guidance.
- Auto mode: if a backend URL is resolvable (explicit, env, or baked-in default), hosted execution is used; otherwise the private local engine is used when available, and finally the manual-review fallback.
- Sulvo signup: the CLI/MCP can submit the lead step and continue the normal signup path without website navigation. Audit features stay unauthenticated; account creation still follows the current Sulvo signup requirements and ad-unit generation should stay disabled until Sulvo approves the account. The current signup API does not expose a public approval-status endpoint, so CLI/MCP status checks report that limitation instead of guessing.

## Private Backend Hosting

For Railway or another Node host, run the private HTTP backend:

```bash
npm run build
node dist/http.js
```

The backend listens on `PORT`, serves `GET /healthz`, and accepts unauthenticated `POST /v1/publisher-revenue-audits` requests from the public CLI/MCP adapter. `railway.json` points Railway at this HTTP entrypoint.

> **Security:** the backend has no built-in authentication and performs outbound, SSRF-guarded fetches against the audited domain. Deploy it behind your own access controls (private network, gateway auth, IP allow-list, or rate limiting) — do not expose it directly to the public internet as an open audit endpoint. Use `SULVO_AUDIT_MAX_CONCURRENT` / `SULVO_AUDIT_TIMEOUT_MS` to bound load.

Set `SULVO_AUDIT_MAX_CONCURRENT` to cap active hosted audits and `SULVO_AUDIT_TIMEOUT_MS` to bound each hosted audit. Saturated backends return `503` with `Retry-After`; timed-out audits return `504`.

## CLI

The package also ships a direct CLI for shells, automation, and agents that do not need an MCP client.

After npm publication:

```bash
SULVO_AUDIT_API_URL=https://your-sulvo-audit-service.example/v1/publisher-revenue-audits \
  npx -y -p publisher-revenue-audit-mcp publisher-revenue-audit example.com --json
```

After a local build:

```bash
node dist/cli.js example.com --format markdown
node dist/cli.js example.com --compact --max-pages 1
node dist/cli.js apply example.com --email publisher@example.com
node dist/cli.js signup start example.com --email publisher@example.com
SULVO_SIGNUP_PASSWORD="choose-a-strong-password" node dist/cli.js signup create-account example.com --email publisher@example.com --first-name Jane --last-name Doe --password-env SULVO_SIGNUP_PASSWORD --monthly-pageviews 125000
node dist/cli.js signup ads-txt --user-id returned-user-id
node dist/cli.js checklist
node dist/cli.js benchmarks --vertical technology --json
```

Useful audit flags:

- `--json`, `--markdown`, or `--format markdown_and_json`
- `--compact` for a smaller JSON payload with counts, top findings, impact rows, artifacts, and limitations
- `--remote`, `--api-url`, and `--api-timeout-ms` for hosted backend execution
- `--local` for private builds that include the local audit engine
- `--browser`, `--pagespeed`, and `--screenshots` for optional diagnostics
- `--no-evidence` to redact evidence snippets
- `--average-cpm`, `--monthly-pageviews`, `--monthly-sessions`, and related metric flags for directional scenario modeling
- `--out path` to write the report to a file

CLI exit codes are typed for automation: `0` completed, `2` partial, `3` failed target validation/fetch, `4` runtime error, and `64` usage error.

Useful Sulvo signup commands:

```bash
publisher-revenue-audit apply example.com --email publisher@example.com
publisher-revenue-audit signup start example.com --email publisher@example.com
SULVO_SIGNUP_PASSWORD="choose-a-strong-password" \
  publisher-revenue-audit signup create-account example.com --email publisher@example.com --first-name Jane --last-name Doe --password-env SULVO_SIGNUP_PASSWORD --monthly-pageviews 125000
publisher-revenue-audit signup company --user-id returned-user-id --website example.com --country "United States"
publisher-revenue-audit signup ads-txt --user-id returned-user-id
publisher-revenue-audit signup verify-ads-txt --user-id returned-user-id
publisher-revenue-audit signup status --user-id returned-user-id
publisher-revenue-audit signup documents --user-id returned-user-id --adsense-file ./policy-center.png --earnings-file ./earnings.pdf --create-tagless-unit false
```

`apply` and `signup start` check the same signup domain availability endpoint used by the Sulvo signup UI, then submit the current `/v0/signup` lead record with `platform=sulvo`. They do not require an API key, OAuth, or a Sulvo login. The signup UI collects expected traffic on step 1 but stores traffic on the account-creation API call; the CLI/MCP therefore keep `--monthly-pageviews` optional on `signup start` and require it on `signup create-account`.

The normal `signup create-account` step mirrors the current UI requirement to set a password before ads.txt and review can continue. Prefer `--password-env` over `--password` so the password is not written directly into shell history. The CLI `signup documents` step reads only the explicit local paths supplied with `--adsense-file` and `--earnings-file`; each file is capped at 15 MB, each evidence category accepts at most 5 files, and the upload batch is capped at 30 MB total. Use `--signup-api-url` only for CLI staging/testing overrides.

## Ad Units (authenticated, approved accounts)

Once a Sulvo account is approved, the CLI can create and delete ad units directly against the `/api/v2/*` API (`PUT /api/v2/inventory/unit`, `DELETE /api/v2/inventory/unit/:adId`). Authorization is a **write-scoped API key** (`inventory:write`) — an account **owner** mints it in the Sulvo dashboard (**Account Settings → API key**); no password is involved. The Sulvo backend enforces scope + ownership and rejects accounts that are not approved (`Account must be upgraded in order to create ads`), which the CLI surfaces as a clear error.

```bash
# Create a 300x250 display unit (API key read from an env var, never argv)
publisher-revenue-audit ad-unit create example.com --type display --width 300 --height 250 \
  --api-key-env SULVO_API_KEY --json

# Batch helpers + delete
publisher-revenue-audit ad-unit interstitial example.com --ad-type interstitial_desktop --ad-type interstitial_mobile --api-key-env SULVO_API_KEY
publisher-revenue-audit ad-unit auto-sticky example.com --ad-type sticky_display --ad-type sticky_mobile --api-key-env SULVO_API_KEY
publisher-revenue-audit ad-unit delete <adId> --api-key-env SULVO_API_KEY
```

`SULVO_API_URL` overrides the API base (defaults to `https://surge.sulvo.com/api`; point at `https://staging.sulvo.com/api` to test). The create response includes the unit `_id` and container `root` used to build the on-page tag. CLI exit codes: `0` ok, `2` account not yet approved, `3` auth/API error, `64` usage error.

The MCP equivalents — `create_sulvo_ad_unit`, `create_sulvo_interstitial_units`, `create_sulvo_auto_sticky_units`, `delete_sulvo_ad_unit` — read `SULVO_API_KEY` from the MCP server's environment rather than accepting a credential as a tool argument, so the key stays out of the model context and transcript.

## Reports (authenticated)

All report access — reads **and** the advanced-report builder — uses one self-service **API key** (`Authorization: Bearer`). Generate it in the Sulvo dashboard under **Account Settings → API key**, then set `SULVO_API_KEY` (or pass `--api-key-env ENV`). The Sulvo backend has no OAuth flow for programmatic clients; the key's scopes decide what it can do:

- **Read reports** (hit `/api/v1/*` or `/api/v2/*`, return rows inline) need `reports:read` / `inventory:read` — present on every key by default.
- **The advanced-report builder** (`adUnit` / `dimensions` / `customData`) writes via `/api/v2/*` and needs `reports:write`, which an account **owner** grants when minting the key. Advanced reports are delivered by **email** (immediate or on a recurring schedule), not returned inline; the saved-report **list** needs `reports:read`.

```bash
# Read reports
SULVO_API_KEY=… publisher-revenue-audit report by-date --start 2026-06-01 --end 2026-06-07 --domain example.com --json
publisher-revenue-audit report by-domain-and-ad-unit --start 2026-06-01 --end 2026-06-07 --api-key-env SULVO_API_KEY --csv
publisher-revenue-audit report bot-scores --start 2026-06-01 --end 2026-06-07 --ad-root <root> --api-key-env SULVO_API_KEY
publisher-revenue-audit report direct-bidder <bidder> --start 2026-06-01 --end 2026-06-01 --api-key-env SULVO_API_KEY
publisher-revenue-audit report ad-units --api-key-env SULVO_API_KEY

# Advanced report builder (emailed/scheduled; needs a key with reports:write)
publisher-revenue-audit report advanced create --report-type dimensions --to-address you@example.com \
  --immediate --start 2026-06-01 --end 2026-06-07 --domain example.com --dimension country \
  --api-key-env SULVO_API_KEY
publisher-revenue-audit report advanced create --report-type customData --to-address you@example.com \
  --schedule --frequency weekly --domain example.com --utm campaign --timezone America/Los_Angeles --name "Weekly UTM" \
  --api-key-env SULVO_API_KEY
publisher-revenue-audit report advanced list --api-key-env SULVO_API_KEY
publisher-revenue-audit report advanced delete <reportId> --api-key-env SULVO_API_KEY
```

Read report types: `by-date`, `by-date-and-ad-unit`, `by-domain-and-ad-unit`, `bot-filtering`, `bot-scores`, `invalid-activity`, `direct-bidder-analysis` (`direct-bidder`), `ad-units-by-domain` (`ad-units`). Tabular reads support `--format json|markdown|csv`; envelope shapes (e.g. bot reports) fall back to JSON for csv. Read exit codes: `0` ok, `3` auth/API error, `64` usage.

The MCP equivalents all read `SULVO_API_KEY` from the server env: `get_sulvo_report`, `list_sulvo_advanced_reports`, `save_sulvo_advanced_report`, `delete_sulvo_advanced_report`.

## Tools

### `run_publisher_revenue_audit`

Runs a public external revenue-readiness screen for a publisher domain.

Inputs:

- `domain` required, for example `example.com`
- `vertical` optional, for example `news`, `sports`, `entertainment`, `technology`, `education`, or `gaming`. Drives the CPM multiplier and lift percentage in the yield simulator.
- `metrics` optional, caller-supplied dashboard values used only for directional interpretation:
  - `impressionsPerPageview` - average ad impressions per pageview
  - `impressionsPerSession` - average ad impressions per session
  - `pageviewsPerSession` - average pageviews per session
  - `dashboardViewabilityRate` - dashboard viewability percentage (0-100)
  - `fillRate` - fill rate percentage (0-100)
  - `averageCpm` - current average CPM in USD. When provided, activates the directional yield scenario model with dynamic USD projections.
  - `revenuePerSession` - revenue per session in USD
  - `monthlyPageviews` - actual monthly pageview volume. When provided, the yield simulator uses this scale instead of the standard 100k baseline.
  - `monthlySessions` - actual monthly session count. Used with `pageviewsPerSession` to derive scale when `monthlyPageviews` is not supplied directly.
- `options` optional:
  - `format` - output format: `markdown`, `json`, or `markdown_and_json`
  - `compact` - when `true` with JSON output, returns the smaller agent-oriented report shape
  - `maxPages` - max pages to sample (1-5, default 2)
  - `concurrency` - max concurrent requests (1-5, default 2)
  - `includeEvidence` - when `false`, replaces structured evidence snippets with placeholders and suppresses evidence lines in Markdown
  - `enableBrowser` - run Playwright browser diagnostics
  - `enablePageSpeed` - run PageSpeed/Core Web Vitals diagnostics
  - `includeScreenshots` - capture full-page screenshots during browser diagnostics
  - `whiteLabel` - when `true`, strips all "Sulvo" branding from the report, replacing it with generic "Premium Ad Units". Designed for consultants and agencies presenting audits under their own brand.
  - `partnerId` - partner referral ID threaded into non-white-label CTA/onboarding URLs
  - `artifactsDir` - relative directory for generated artifacts; absolute paths, current-directory output, and parent traversal are rejected
  - `pageSpeedStrategy` - `mobile` or `desktop`

### `get_publisher_revenue_audit_checklist`

Returns the checklist and interpretation notes used by the screen.

### `get_publisher_monetization_benchmarks`

Returns vertical-specific industry monetization benchmarks including CPM ranges, yield lift factors, and the multiplier table used by the invoice simulator. Takes an optional `vertical` parameter.

### `apply_for_sulvo_account`

Submits a Sulvo account application lead without sending the user to the website.

Inputs:

- `domain` required, for example `example.com`
- `email` required
- `outputFormat` optional: `markdown` or `json`

The tool checks domain availability through the signup API and submits the same unauthenticated `/v0/signup` record the signup UI creates at the start of the flow. Audit tools remain usable without auth; generating ad units should be enabled only after Sulvo account approval.

### Normal Sulvo Signup Tools

These MCP tools expose the same signup path as the Sulvo UI, while keeping public audit tools unauthenticated:

- `start_sulvo_signup`: verify the domain and submit the initial lead with email and domain. `monthlyPageviews` is optional here and required later on account creation.
- `create_sulvo_signup_account`: create the pending Sulvo user/account with email, name, password, domain, and traffic.
- `update_sulvo_signup_company`: save optional company information for the pending user.
- `get_sulvo_signup_ads_txt`: fetch the ads.txt lines the publisher must publish.
- `verify_sulvo_signup_ads_txt`: verify whether those ads.txt lines are live.
- `get_sulvo_signup_status`: report that the current signup API has no public approval-status endpoint. This avoids guessing pending/approved state.
- `submit_sulvo_signup_documents`: upload explicit local AdSense policy-center and earnings proof file paths for review. Requires `confirmUpload: true` and `SULVO_SIGNUP_UPLOAD_ROOT`; MCP file paths must be relative image/PDF paths inside that configured upload root.

The signup tools can create a pending account and submit review material, but they do not approve accounts or create ad units.

### Authenticated Ad-Unit Tools

For approved accounts, these tools create real inventory against the `/api/v2/*` API. They read a write-scoped `SULVO_API_KEY` (`inventory:write`) from the MCP server environment (never as tool arguments), and the Sulvo backend enforces scope, ownership, and the approval gate:

- `create_sulvo_ad_unit`: create one ad unit (`domain`, `type`, optional `size`/`placement`/`custom`/`focusedAd`). Returns the unit id and container root.
- `create_sulvo_interstitial_units`: create interstitial units for one or more `adTypes`.
- `create_sulvo_auto_sticky_units`: create auto-sticky units for one or more `adTypes`.
- `delete_sulvo_ad_unit`: delete an ad unit by `adId` (the key's account must own it).

## Optional Diagnostics

Live browser diagnostics require Chromium:

```bash
npx playwright install chromium
```

PageSpeed can run without an API key, but public quota is more reliable with `PAGESPEED_API_KEY`.

## Documentation

- [MCP tool contract](docs/tool-contract.md)
- [Client configuration](docs/client-configuration.md)
- [Report format](docs/report-format.md)
- [Safety model](docs/safety-model.md)
- [Audit engine status](docs/engine-status.md)
- [Testing](docs/testing.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Sample report](docs/sample-report.md)
- [Verification log](docs/verification-log.md)
- [Release guide](docs/release.md)
- [Publication checklist](docs/publication-checklist.md)

## Public Safety Goals

- No private data sources are used by default.
- Audit tools require no customer/account data. Signup tools submit only the applicant-provided signup fields needed for Sulvo review, and document uploads require explicit file paths.
- Public-domain inputs only; localhost, private networks, raw IPs, internal hosts, and non-standard ports are rejected.
- Browser diagnostics route HTTP(S) resources through the same public-network guard, block Service Workers, close WebSockets, include customer-facing ad-provider error/privacy-review summaries, avoid raw DevTools dumps, and return only relative artifact paths.
- Results are directional and should be validated against publisher-side systems before operational or commercial decisions.
