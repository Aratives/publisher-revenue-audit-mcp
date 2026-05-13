# Changelog

## 0.1.0

- Initial public MCP repository scaffold.
- Added package metadata, TypeScript config, security notes, and initial MCP tools.
- Added public tool contract documentation.
- Added initial portable static audit engine with domain safety checks, public fetches, ads.txt parsing, static HTML/ad-stack checks, and Markdown report assembly.
- Wired MCP output formatting for Markdown, JSON, and combined responses.
- Added a compiled stdio MCP smoke test.
- Added offline unit tests and synthetic fixtures for domain safety, ads.txt parsing/evaluation, static HTML checks, and safe audit failure behavior.
- Added package export metadata and cleaned npm package contents to exclude compiled test files.
- Added release guide and verified npm publish dry-run.
- Added optional Playwright browser diagnostics, screenshot artifacts, browser SSRF blocking, PageSpeed/Core Web Vitals checks, and concurrency controls.
- Added MCP SDK in-memory schema/call tests and readable report snapshot coverage.
- Added Claude, Cursor, VS Code, and Codex client configuration examples plus npm publish workflow.
- Reframed public copy and report output as directional public evidence screening.
- Hardened public resource fetching with DNS validation plus pinned Node HTTP/TLS requests.
- Changed ads.txt OWNERDOMAIN/MANAGERDOMAIN handling to contextual manual review.
- Added multi-page same-domain sampling, finding deduplication/materiality sorting, sample report, and troubleshooting docs.
