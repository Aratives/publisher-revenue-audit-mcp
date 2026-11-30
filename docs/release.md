# Release Guide

## Preflight

Run from the repository root:

```bash
npm ci
npm test
npm run smoke:cli
npm run smoke:mcp
npm run check:public-package
npm run inspect
npm pack .public-package --dry-run --json
npm publish .public-package --dry-run
```

Expected notes:

- `npm run smoke:mcp` starts the compiled MCP server over stdio and makes live calls, including a small `example.com` screen.
- `npm run smoke:cli` calls the compiled CLI for checklist output, benchmark JSON, safe localhost rejection, and compact JSON.
- `npm run check:public-package` confirms the npm tarball contains only the public adapter surface and omits the private local audit engine.
- `npm run inspect` starts MCP Inspector for manual tool listing/call verification. Stop it after confirming the server loads. Current Inspector releases may require Node 22 even though this MCP package supports Node 20.
- `npm publish .public-package --dry-run` may warn that npm login is required even though it does not publish.

To manually check the private hosted backend, run `npm run build && node dist/http.js` in one terminal and request `GET /healthz` from another. Stop the server after confirming the health check responds.

Optional browser diagnostics:

```bash
npx playwright install chromium
```

Then use MCP Inspector to call `run_publisher_revenue_audit` with `enableBrowser=true`.

## GitHub

From the clean repository folder:

```bash
git init
git add .
git commit -m "Initial publisher public revenue screen MCP"
git branch -M main
git remote add origin https://github.com/<owner>/publisher-revenue-audit-mcp.git
git push -u origin main
```

Before pushing, confirm no private automation files, logs, reports, credentials, customer data, or local config files were copied into the repository.

## npm

After the public package boundary check and CI pass:

```bash
npm login
npm run check:public-package
npm pack .public-package --dry-run --json
npm publish .public-package --access public
```

GitHub Actions can publish from releases when `NPM_TOKEN` is configured as a repository secret. See `.github/workflows/publish.yml`.

Then test installation:

```bash
SULVO_AUDIT_API_URL=https://your-sulvo-audit-service.example/v1/publisher-revenue-audits npx -y publisher-revenue-audit-mcp
SULVO_AUDIT_API_URL=https://your-sulvo-audit-service.example/v1/publisher-revenue-audits npx -y -p publisher-revenue-audit-mcp publisher-revenue-audit example.com --compact
```

Use the MCP client configuration in `docs/client-configuration.md`.

## Railway Backend

Deploy the repository to Railway. The hosted MCP service's settings live in `.railway/railway.ts` (Railway Infrastructure as Code). An audit-backend service would use the same build (`npm run build`) and start command (`node dist/launch.js`), without `MCP_SERVER`. Set these production variables on the Railway service:

- `SULVO_AUDIT_CORS_ORIGIN` - optional browser CORS origin; leave unset for CLI/MCP-only access.
- `PAGESPEED_API_KEY` - optional PageSpeed quota.
- `AUDIT_TIMEOUT_MS`, `AUDIT_MAX_HTML_BYTES`, `AUDIT_BROWSER_TIMEOUT_MS`, and `AUDIT_PAGESPEED_TIMEOUT_MS` - optional collection limits.
- `SULVO_AUDIT_MAX_BODY_BYTES` - optional HTTP request body limit.
- `SULVO_AUDIT_TIMEOUT_MS` - optional hosted HTTP audit timeout. Defaults to 120 seconds.
- `SULVO_AUDIT_MAX_CONCURRENT` - optional hosted HTTP audit concurrency cap. Defaults to 4 and returns `503` with `Retry-After` when saturated.
- `SULVO_AUDIT_ARTIFACT_SIGNING_KEY` - required to issue signed, expiring audit handoff artifacts.
- `SULVO_AUDIT_INTERNAL_KEY` - required on the authenticated internal artifact resolver; configure the matching key in Surge.
- `SULVO_INTERNAL_API_KEY` - optional on the hosted MCP service (`SULVO_API_URL`, header `x-auth`); set to match Surge `automationRoutePassword` to record finished diagnostic `{ domain, source, tool }` telemetry to Surge Admin `MCP Runs`.
- `SULVO_SIGNUP_API_URL` - optional signup API base URL override for staging account-application tests. Production defaults to `https://signupapi.relabe.com/v0`.

For desktop MCP clients that should upload signup evidence files, set `SULVO_SIGNUP_UPLOAD_ROOT` in the local MCP client environment. Do not set it on the hosted audit backend unless that backend also intentionally hosts local evidence files.

After deploy, use the Railway service URL plus `/v1/publisher-revenue-audits` as `SULVO_AUDIT_API_URL` in CLI/MCP client configs.

## Optional diagnostic PDF email delivery

Hosted MCP 0.4.0 uses the existing SendGrid transactional sender. Configure `SULVO_REPORT_SENDGRID_KEY` with mail.send permission, `SULVO_REPORT_FROM_EMAIL` with a verified sender, and a random `SULVO_REPORT_HMAC_KEY` of at least 32 characters. The shared `REDIS_URL` is required for quotas and duplicate suppression. All four values are preserved by the Railway IaC partial; keep credentials outside source and logs.

Missing delivery configuration or unavailable Redis disables sending without disabling inline diagnostics. Verify provider acceptance with a controlled mailbox and separately verify actual inbox receipt; a 202 alone is not receipt. A successful release must also confirm that all three public paths have no admin-lead writes, reject old userEmail/unused metric/history arguments, and preserve account OAuth discovery. Publish matching privacy disclosures and a new plugin archive/demo; do not reuse the old sales-lead demo.
