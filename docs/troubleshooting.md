# Troubleshooting

## Node Version

This package supports Node 20 or newer. MCP Inspector may require a newer Node release than the server itself. If Inspector fails but `npm test` and `npm run smoke:mcp` pass, verify the Inspector package's current engine requirement.

## Package Not Found

Before npm publication, use the local compiled server path:

```json
{
  "command": "node",
  "args": ["/absolute/path/to/publisher-revenue-audit-mcp/dist/mcp/stdio.js"]
}
```

After npm publication, use:

```json
{
  "command": "npx",
  "args": ["-y", "publisher-revenue-audit-mcp"],
  "env": {
    "SULVO_AUDIT_API_URL": "https://your-sulvo-audit-service.example/v1/publisher-revenue-audits"
  }
}
```

## Hosted Backend Missing

The public npm package is a CLI/stdio MCP adapter. Set `SULVO_AUDIT_API_URL` for hosted execution. If the adapter reports that the local audit engine is unavailable, either configure the hosted backend URL or run a private development build that includes the local engine.

## Railway Health Check

Railway should run `node dist/http.js`, not the stdio MCP server. The HTTP backend responds on `GET /healthz` and accepts audits on `POST /v1/publisher-revenue-audits`.

Browser CORS is disabled by default because CLI and desktop MCP adapters do not need it. Set `SULVO_AUDIT_CORS_ORIGIN` only for an intentional browser client.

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

Hosted HTTP backends can also return `503` when `SULVO_AUDIT_MAX_CONCURRENT` is saturated or `504` when `SULVO_AUDIT_TIMEOUT_MS` is reached. A `503` response includes `Retry-After`; clients should retry after that delay instead of immediately requeueing.

## Signup Status

The current signup backend does not expose a public approval-status endpoint. CLI and MCP status commands therefore return `status_unavailable` instead of inventing pending or approved state. Continue with the normal ads.txt, document, and Sulvo review path.

## Signup Document Uploads

For MCP document uploads, set `SULVO_SIGNUP_UPLOAD_ROOT` to the folder containing the applicant evidence files, then pass relative image/PDF paths inside that folder. Absolute paths and parent traversal are rejected. CLI uploads can still use explicit shell paths.

## Blocked Domains

The server rejects localhost, raw IP targets, internal hostnames, and hosts resolving to private/reserved IPs. Browser diagnostics also route HTTP(S) resources through the guarded fetch path and may block third-party resources that resolve unsafely.
