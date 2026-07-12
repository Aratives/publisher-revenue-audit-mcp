# MCP Client Configuration

Build first for local development:

```bash
npm install
npm run build
```

After npm publication, prefer the `npx` form:

```json
{
  "mcpServers": {
    "publisher-revenue-screen": {
      "command": "npx",
      "args": ["-y", "publisher-revenue-audit-mcp"],
      "env": {
        "SULVO_AUDIT_API_URL": "https://your-sulvo-audit-service.example/v1/publisher-revenue-audits"
      }
    }
  }
}
```

The public npm package is a stdio MCP adapter. It runs locally inside the desktop app, but the audit itself is sent to the hosted Sulvo backend when `SULVO_AUDIT_API_URL` is configured. Current audit tools and Sulvo account application submission do not require API keys, OAuth, or a Sulvo login. Private development builds can omit the URL and run the local engine from this repository.

Account-specific onboarding tools use scoped Sulvo connector authorization. Run `publisher-revenue-audit onboarding login` once; it opens the browser authorization-code + PKCE flow and receives the callback only on a local loopback port. Use `--headless` for the explicit device-code fallback. Local stdio MCP clients reuse and refresh the same credential record from the OS credential store. Set `SULVO_CONNECTOR_CREDENTIAL_PROFILE` or pass `--credential-profile` to select a keychain profile; no option writes credentials to a file. If secure storage is unavailable, use an explicit process-only `SULVO_CONNECTOR_TOKEN` instead. Hosted MCP clients complete browser OAuth when they first call a protected onboarding tool. Public tools remain available before and after that step-up.

The onboarding flow is MCP-client neutral. Codex, Claude, Antigravity, Cursor, VS Code, and other compliant stdio or Streamable HTTP clients use the same tools and backend-owned workspace state.

MCP signup tools use trusted local environment configuration for signup API overrides. Set `SULVO_SIGNUP_API_URL` and `SULVO_SIGNUP_TIMEOUT_MS` in the MCP client environment only for staging/testing. Document-upload tools also require `SULVO_SIGNUP_UPLOAD_ROOT`; paths passed to `submit_sulvo_signup_documents` must be relative image/PDF paths inside that folder.

## OpenAI Secure MCP Tunnel

For private/internal Sulvo MCP servers, prefer OpenAI Secure MCP Tunnel instead of exposing the private MCP server directly to the public internet. The public npm stdio adapter can be tunneled for connector-path testing, but it remains the public audit/signup adapter and does not expose private authenticated tools.

See `docs/private-mcp-tunnel.md` for the private tunnel runbook.

For local testing before publication, use the compiled server:

```json
{
  "mcpServers": {
    "publisher-revenue-screen": {
      "command": "node",
      "args": ["/absolute/path/to/publisher-revenue-audit-mcp/dist/mcp/stdio.js"]
    }
  }
}
```

## Claude Desktop / Claude Code

Claude-style MCP config uses the `mcpServers` object.

Project-scoped `.mcp.json`:

```json
{
  "mcpServers": {
    "publisher-revenue-screen": {
      "command": "npx",
      "args": ["-y", "publisher-revenue-audit-mcp"],
      "env": {
        "SULVO_AUDIT_API_URL": "https://your-sulvo-audit-service.example/v1/publisher-revenue-audits"
      }
    }
  }
}
```

Claude Code CLI:

```bash
SULVO_AUDIT_API_URL=https://your-sulvo-audit-service.example/v1/publisher-revenue-audits \
  claude mcp add publisher-revenue-screen -- npx -y publisher-revenue-audit-mcp
```

## Cursor

Cursor supports project config at `.cursor/mcp.json` and global config at `~/.cursor/mcp.json`.

```json
{
  "mcpServers": {
    "publisher-revenue-screen": {
      "command": "npx",
      "args": ["-y", "publisher-revenue-audit-mcp"],
      "env": {
        "SULVO_AUDIT_API_URL": "https://your-sulvo-audit-service.example/v1/publisher-revenue-audits"
      }
    }
  }
}
```

## VS Code

VS Code uses a `servers` object in `.vscode/mcp.json` or the user-profile `mcp.json`.

```json
{
  "servers": {
    "publisher-revenue-screen": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "publisher-revenue-audit-mcp"],
      "env": {
        "SULVO_AUDIT_API_URL": "https://your-sulvo-audit-service.example/v1/publisher-revenue-audits"
      }
    }
  }
}
```

## Codex

Codex can add a stdio MCP server from the CLI:

```bash
SULVO_AUDIT_API_URL=https://your-sulvo-audit-service.example/v1/publisher-revenue-audits \
  codex mcp add publisher-revenue-screen -- npx -y publisher-revenue-audit-mcp
```

For local development before publication:

```bash
codex mcp add publisher-revenue-screen -- node /absolute/path/to/publisher-revenue-audit-mcp/dist/mcp/stdio.js
```

## Optional Diagnostics Environment

PageSpeed can run without an API key, but public quota is more reliable with one:

```json
{
  "mcpServers": {
    "publisher-revenue-screen": {
      "command": "npx",
      "args": ["-y", "publisher-revenue-audit-mcp"],
      "env": {
        "PAGESPEED_API_KEY": "optional-key",
        "SULVO_AUDIT_API_URL": "https://your-sulvo-audit-service.example/v1/publisher-revenue-audits",
        "AUDIT_TIMEOUT_MS": "60000",
        "AUDIT_MAX_HTML_BYTES": "2000000",
        "AUDIT_BROWSER_TIMEOUT_MS": "30000",
        "AUDIT_ARTIFACTS_DIR": "audit-artifacts",
        "SULVO_SIGNUP_UPLOAD_ROOT": "/path/to/publisher-evidence"
      }
    }
  }
}
```

Live browser diagnostics require Chromium:

```bash
npx playwright install chromium
```

## Testing With MCP Inspector

```bash
npm run build
npx @modelcontextprotocol/inspector node dist/mcp/stdio.js
```

Then test:

- `get_publisher_revenue_audit_checklist`
- `run_publisher_revenue_audit` with `{ "domain": "example.com" }`
- `run_publisher_revenue_audit` with `{ "domain": "example.com", "options": { "enableBrowser": true, "enablePageSpeed": true, "format": "markdown_and_json" } }`
- `apply_for_sulvo_account` with `{ "domain": "example.com", "email": "publisher@example.com", "outputFormat": "json" }`
- `start_sulvo_signup` with `{ "domain": "example.com", "email": "publisher@example.com", "outputFormat": "json" }`
- `create_sulvo_signup_account` with `{ "domain": "example.com", "email": "publisher@example.com", "firstName": "Jane", "lastName": "Doe", "password": "choose-a-strong-password", "monthlyPageviews": 125000, "outputFormat": "json" }`
- `get_sulvo_signup_ads_txt` with `{ "userId": "returned-user-id", "outputFormat": "markdown" }`
- `verify_sulvo_signup_ads_txt` with `{ "userId": "returned-user-id", "outputFormat": "json" }`
- `get_sulvo_signup_status` with `{ "userId": "returned-user-id", "outputFormat": "json" }`
- `submit_sulvo_signup_documents` with `{ "userId": "returned-user-id", "adsenseFiles": ["policy-center.png"], "earningsFiles": ["earnings.pdf"], "createTaglessUnit": false, "confirmUpload": true, "outputFormat": "json" }` after setting `SULVO_SIGNUP_UPLOAD_ROOT`.

## Local Smoke Test

After building, run:

```bash
npm run smoke:mcp
```

The smoke test starts the compiled MCP server over stdio, lists tools, calls the checklist tool, verifies localhost is rejected by the safety guard, and runs a small Markdown screen against `example.com`.

Reference docs:

- Claude Code MCP: https://docs.claude.com/en/docs/claude-code/mcp
- Cursor MCP: https://docs.cursor.com/context/model-context-protocol
- VS Code MCP configuration: https://code.visualstudio.com/docs/copilot/reference/mcp-configuration
