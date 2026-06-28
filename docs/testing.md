# Testing

## Unit Tests

Run:

```bash
npm test
```

The test script builds TypeScript and runs compiled tests:

```bash
npm run build && node dist/test-runner.test.js
```

The single compiled runner imports the `node:test` modules directly. This avoids Node's per-file child-process test runner behavior while keeping the command compatible with Node 20.

## Covered Areas

- Domain normalization and unsafe target rejection.
- Private/reserved IP classification.
- Rebinding-style resolved-address rejection before public requests.
- ads.txt parsing, variables, duplicates, malformed lines, and accessibility evaluation.
- Static HTML ad-stack and policy checks.
- The screen runner's safe failure path for localhost.
- Concurrency limit behavior.
- Readable Markdown report rendering and artifact section output.
- Hosted backend adapter request/response validation.
- Private HTTP backend health and unauthenticated audit response behavior.
- Sulvo signup adapter behavior, including lead capture, account creation, company fields, ads.txt retrieval/verification, and multipart document upload.
- MCP tool listing, schema shape, and safe JSON call behavior through the SDK in-memory transport.

## Fixtures

Fixtures live in `test/fixtures`:

- `ads-good.txt`
- `ads-problem.txt`
- `clean-homepage.html`
- `risky-homepage.html`

Fixtures are intentionally small and synthetic so public CI can run without contacting live websites.

## MCP Smoke Test

Run after build:

```bash
npm run smoke:cli
npm run smoke:mcp
npm run check:public-package
```

The CLI smoke test calls the compiled CLI for checklist output, benchmark JSON, safe localhost rejection, and compact JSON output. Unit coverage also checks equals-style boolean flags, subcommand help behavior, and normal Sulvo signup command parsing.

The MCP smoke test starts the compiled MCP server over stdio, lists tools, calls the checklist tool, verifies localhost is rejected, and runs a small screen against `example.com`. Unit coverage also verifies the MCP compact JSON option, the signup status limitation tool, the signup document-upload confirmation schema, and the `SULVO_SIGNUP_UPLOAD_ROOT` boundary for MCP local-file uploads.

The MCP smoke test contacts a public website and may be less deterministic than unit tests.

The public package check stages `.public-package`, runs `npm pack .public-package --dry-run --json`, and fails if the tarball includes private local-engine files, provider check internals, test files, or source maps.

## Private HTTP Backend

Railway uses the private HTTP backend entrypoint:

```bash
npm run build
node dist/http.js
```

The backend listens on `PORT` or `3000`, responds to `GET /healthz`, and accepts `POST /v1/publisher-revenue-audits`. Browser CORS is disabled unless `SULVO_AUDIT_CORS_ORIGIN` is set. Unit coverage verifies the stable non-2xx error envelope, `503` saturation handling with `Retry-After`, and `504` audit timeout behavior.

## MCP Inspector CLI

For non-interactive Inspector verification:

```bash
npx @modelcontextprotocol/inspector --cli node dist/mcp/stdio.js --method tools/list
```

Some Inspector versions may fail to resolve package metadata from an arbitrary working directory. If that happens, rerun the same command from the Inspector package cache directory or use the interactive Inspector UI command in `docs/client-configuration.md`.

## Optional Browser and PageSpeed Checks

The default unit tests do not launch Chromium or call PageSpeed. To manually exercise those paths:

```bash
npx playwright install chromium
npm run build
```

Then call the MCP tool with:

```json
{
  "domain": "example.com",
  "options": {
    "enableBrowser": true,
    "includeScreenshots": true,
    "enablePageSpeed": true,
    "format": "markdown_and_json"
  }
}
```
