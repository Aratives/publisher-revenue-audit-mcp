# Audit Engine Status

## Implemented

- MCP server is wired to the audit engine via `run_publisher_revenue_audit`.
- MCP responses honor `options.format`: `markdown`, `json`, and `markdown_and_json`.
- Domain normalization for bare domains and HTTP(S) URLs.
- Rejection of localhost, internal hostnames, raw IP targets, private IP ranges, reserved IP ranges, and non-HTTP(S) protocols.
- DNS resolution before public fetches, with private/reserved records rejected and Node HTTP/TLS requests pinned to the validated address.
- Redirect-aware public resource fetches with timeout and maximum response-size limits.
- Homepage static HTML analysis.
- Same-domain article/content page discovery and static analysis up to `options.maxPages`.
- ads.txt fetch, parser, and hygiene checks.
- Static checks for:
  - server-side warning/error output
  - GPT library presence/duplication
  - Prebid presence and visible timeout
  - CMP/consent signals
  - ad refresh review signals
  - mixed-content script/iframe risk
  - static ad-container density
  - legal/transparency links
  - policy keyword screen
  - caller-supplied revenue metrics
- Markdown report assembly using readable Revenue Impact Matrix sections instead of wide tables.
- Configurable collection concurrency limits.
- Optional Playwright browser diagnostics for rendered ad-like slot inventory, provider-aware ad-like network request errors, ad-related console errors, selected provider privacy-review signals, runtime consent APIs, bfcache signals, and browser SSRF blocking through the guarded Node fetch path with Service Workers blocked and WebSockets closed.
- Optional screenshot artifacts with relative artifact paths only.
- Optional public PageSpeed/Core Web Vitals diagnostics, including performance score, field metric summary when available, and PageSpeed bfcache audit signals.
- Compiled stdio smoke test for MCP tool listing and calls.
- Offline unit tests and synthetic fixtures for domain safety, ads.txt, static HTML analysis, safe audit failure behavior, concurrency, readable report rendering, and MCP tool/schema behavior.

## Not Yet Implemented

- Per-slot measured IAB viewability. Current browser diagnostics use rendered visibility and collapsed-slot signals, not timed 50%/1s viewability measurement.
- Better Ads status, policy compliance, consent compliance, revenue lift/loss, fill, CPM/RPM, or measured dashboard outcomes.
- Deep GPT runtime slot metadata and fill/empty-slot attribution by ad unit.
- Mobile browser rendering pass. Current live browser sample is desktop viewport; PageSpeed can run mobile or desktop.
- Deep supply-chain sellers.json validation.
- Consent-region testing through real EU/UK geography.
