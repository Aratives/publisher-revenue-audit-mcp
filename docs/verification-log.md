# Verification Log

Last verified locally: 2026-06-09

## Commands Run

```bash
npm run typecheck
npm test
npm run smoke:mcp
npm audit --omit=dev --omit=optional --audit-level=moderate
npm audit --audit-level=moderate
npm pack --dry-run --json
npm publish --dry-run
npx playwright install chromium
targeted live browser diagnostic with enableBrowser=true against example.com
targeted IPv4-compatible IPv6 rebinding reproducer
```

## Results

- TypeScript passed.
- Test runner passed: 39 tests.
- MCP smoke passed and listed all three tools.
- Production dependency audit and full dependency audit both reported 0 moderate-or-greater vulnerabilities.
- Targeted checks confirmed reserved IPv4/IPv6 addresses are blocked, invalid URL input is normalized as unsafe, non-standard ports are rejected, white-label output omits Sulvo brand strings, `includeEvidence=false` redacts evidence snippets, artifact path traversal and unsafe artifact extensions are rejected, the live browser diagnostic renders with Service Workers blocked and WebSockets closed, and the benchmark tool defaults to `other`.
- Targeted IPv4-compatible IPv6 reproducer confirmed `::127.0.0.1` is classified private/reserved and rejected by public resolved-address validation.
- Live browser diagnostic rendered `https://example.com/` with HTTP 200, passed the browser SSRF guard, and produced no artifacts because screenshots were disabled.
- npm pack dry-run included only package files, docs, scripts, and built `dist` output.
- npm publish dry-run completed with the expected npm-login warning.

## Notes

- Optional browser diagnostics were live-run against `example.com` after installing Chromium; the sample was partial because the page has no ad slots, common ad-network requests, or rendered consent APIs to evaluate.
- Optional PageSpeed diagnostics depend on public API availability and optional `PAGESPEED_API_KEY`.
