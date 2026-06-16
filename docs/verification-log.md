# Verification Log

Last verified locally: 2026-06-15

## Commands Run

```bash
npm run typecheck
npm test
npm run smoke:cli
npm run smoke:mcp
npm run check:public-package
git diff --check
npm audit --audit-level=moderate
npm pack --dry-run --json
npm publish --dry-run
```

## Results

- TypeScript passed.
- Test runner passed: 97 tests: 96 passing with 1 symlink-permission skip on this Windows environment.
- CLI smoke passed for checklist, benchmarks, JSON audit, compact JSON audit, and signup help output.
- MCP smoke passed and listed all eleven tools, including the normal Sulvo signup flow and signup status limitation tool.
- Public package check passed with 41 files included and the private local audit engine omitted.
- Full dependency audit reported 0 moderate-or-greater vulnerabilities.
- Whitespace check passed.
- Targeted tests confirmed audit HTTP/remote paths are unauthenticated, no bearer credentials are sent by the hosted adapter, and the legacy `SULVO_AUDIT_API_KEY` env var does not gate the current audit endpoint.
- Targeted tests confirmed remote audit and signup clients keep timeouts active through response-body reads, reject oversized responses, and expose structured hosted error codes plus `Retry-After` timing to callers.
- Targeted tests confirmed the hosted HTTP backend returns stable non-2xx error envelopes, validates audit input before running, returns `408` for stalled request bodies before audit start, returns `503` with `Retry-After` when audit capacity is saturated, returns `504` when the audit timeout is reached, and releases capacity after timeout or client disconnect.
- Targeted tests confirmed the Sulvo signup adapter verifies domain availability, submits `/v0/signup` with `platform=sulvo`, creates pending accounts, saves company fields, retrieves/verifies ads.txt lines, submits multipart screening documents, enforces file-count/duplicate/per-file/aggregate byte upload limits, formats Markdown/JSON output, and surfaces signup validation errors.
- Targeted tests confirmed MCP signup status is exported from the public root barrel and MCP document uploads require `SULVO_SIGNUP_UPLOAD_ROOT` before local files can be read.
- Targeted tests confirmed hosted HTTP artifact directory validation rejects unsafe paths before running an audit.
- Targeted tests confirmed the public package checker catches omitted runtime script targets.
- Targeted tests confirmed browser, PageSpeed, and the real audit pipeline propagate parent abort signals instead of converting hosted cancellation into ordinary diagnostics.
- npm pack dry-run included 41 files: only public adapter files, docs, package metadata, and the small runtime support files required by the adapter.
- npm publish dry-run completed with the expected npm-login warning.

## Notes

- Optional browser diagnostics were live-run against `example.com` after installing Chromium; the sample was partial because the page has no ad slots, common ad-network requests, or rendered consent APIs to evaluate.
- Optional PageSpeed diagnostics depend on public API availability and optional `PAGESPEED_API_KEY`.
