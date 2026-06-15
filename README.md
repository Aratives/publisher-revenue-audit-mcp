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
      "args": ["-y", "publisher-revenue-audit-mcp"]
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
      "args": ["/absolute/path/to/publisher-revenue-audit-mcp/dist/index.js"]
    }
  }
}
```

## CLI

The package also ships a direct CLI for shells, automation, and agents that do not need an MCP client.

After npm publication:

```bash
npx -y -p publisher-revenue-audit-mcp publisher-revenue-audit example.com --json
```

After a local build:

```bash
node dist/cli.js example.com --format markdown
node dist/cli.js example.com --compact --max-pages 1
node dist/cli.js checklist
node dist/cli.js benchmarks --vertical technology --json
```

Useful audit flags:

- `--json`, `--markdown`, or `--format markdown_and_json`
- `--compact` for a smaller JSON payload with counts, top findings, impact rows, artifacts, and limitations
- `--browser`, `--pagespeed`, and `--screenshots` for optional diagnostics
- `--no-evidence` to redact evidence snippets
- `--average-cpm`, `--monthly-pageviews`, `--monthly-sessions`, and related metric flags for directional scenario modeling
- `--out path` to write the report to a file

CLI exit codes are typed for automation: `0` completed, `2` partial, `3` failed target validation/fetch, `4` runtime error, and `64` usage error.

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
- No customer/account data is required.
- Public-domain inputs only; localhost, private networks, raw IPs, internal hosts, and non-standard ports are rejected.
- Browser diagnostics route HTTP(S) resources through the same public-network guard, block Service Workers, close WebSockets, include customer-facing ad-provider error/privacy-review summaries, avoid raw DevTools dumps, and return only relative artifact paths.
- Results are directional and should be validated against publisher-side systems before operational or commercial decisions.
