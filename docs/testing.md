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
```

The CLI smoke test calls the compiled CLI for checklist output, benchmark JSON, safe localhost rejection, and compact JSON output. Unit coverage also checks equals-style boolean flags and subcommand help behavior.

The MCP smoke test starts the compiled MCP server over stdio, lists tools, calls the checklist tool, verifies localhost is rejected, and runs a small screen against `example.com`. Unit coverage also verifies the MCP compact JSON option.

The MCP smoke test contacts a public website and may be less deterministic than unit tests.

## MCP Inspector CLI

For non-interactive Inspector verification:

```bash
npx @modelcontextprotocol/inspector --cli node dist/index.js --method tools/list
```

On Windows, Inspector `0.21.2` may fail to resolve its package metadata from an arbitrary working directory. If that happens, rerun the same command from the Inspector package cache directory or use the interactive Inspector UI command in `docs/client-configuration.md`.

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
