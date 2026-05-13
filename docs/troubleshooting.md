# Troubleshooting

## Node Version

This package supports Node 20 or newer. MCP Inspector may require a newer Node release than the server itself. If Inspector fails but `npm test` and `npm run smoke:mcp` pass, verify the Inspector package's current engine requirement.

## Package Not Found

Before npm publication, use the local compiled server path:

```json
{
  "command": "node",
  "args": ["/absolute/path/to/publisher-revenue-audit-mcp/dist/index.js"]
}
```

After npm publication, use:

```json
{
  "command": "npx",
  "args": ["-y", "publisher-revenue-audit-mcp"]
}
```

## MCP Config

Most MCP clients use `mcpServers`. VS Code uses a `servers` object in `.vscode/mcp.json` or the user profile MCP config. See `docs/client-configuration.md`.

## Chromium

Browser diagnostics are optional. If `enableBrowser=true` returns a manual-review item about Chromium, install it:

```bash
npx playwright install chromium
```

## PageSpeed

PageSpeed diagnostics are optional and can be rate-limited. Set `PAGESPEED_API_KEY` for more reliable public API quota.

## Timeouts Or Partial Results

Public sites may block bots, challenge traffic, redirect slowly, or serve different responses by geography and consent state. Increase `AUDIT_TIMEOUT_MS` or rerun later, then validate important questions in publisher-side systems.

## Blocked Domains

The server rejects localhost, raw IP targets, internal hostnames, and hosts resolving to private/reserved IPs. Browser diagnostics also route HTTP(S) resources through the guarded fetch path and may block third-party resources that resolve unsafely.
