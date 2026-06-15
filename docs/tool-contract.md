# MCP Tool Contract

This MCP server exposes a small public tool surface for directional publisher revenue-readiness screening. Outputs are public evidence and validation prompts, not proof of revenue loss, revenue lift, fill, CPM/RPM, IAB viewability, Better Ads status, policy compliance, or consent compliance.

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

## Non-Goals

The public MCP must not:

- Access private dashboards or authenticated publisher data.
- Require Sulvo tags, Sulvo ads.txt lines, or Sulvo customer status.
- Treat keyword-only policy matches as confirmed violations.
- Guarantee revenue lift without ad-server and analytics validation.
- Present public crawl signals as measured fill, measured IAB viewability, Better Ads status, policy compliance, or consent compliance.
- Present selected provider privacy-review signals as accusations or automatic failures; they are prompts to confirm intentional enablement, consent gating, and vendor approval.
