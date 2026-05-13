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
      "args": ["-y", "publisher-revenue-audit-mcp"]
    }
  }
}
```

For local testing before publication, use the compiled server:

```json
{
  "mcpServers": {
    "publisher-revenue-screen": {
      "command": "node",
      "args": ["/absolute/path/to/publisher-revenue-audit-mcp/dist/index.js"]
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
      "args": ["-y", "publisher-revenue-audit-mcp"]
    }
  }
}
```

Claude Code CLI:

```bash
claude mcp add publisher-revenue-screen -- npx -y publisher-revenue-audit-mcp
```

## Cursor

Cursor supports project config at `.cursor/mcp.json` and global config at `~/.cursor/mcp.json`.

```json
{
  "mcpServers": {
    "publisher-revenue-screen": {
      "command": "npx",
      "args": ["-y", "publisher-revenue-audit-mcp"]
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
      "args": ["-y", "publisher-revenue-audit-mcp"]
    }
  }
}
```

## Codex

Codex can add a stdio MCP server from the CLI:

```bash
codex mcp add publisher-revenue-screen -- npx -y publisher-revenue-audit-mcp
```

For local development before publication:

```bash
codex mcp add publisher-revenue-screen -- node /absolute/path/to/publisher-revenue-audit-mcp/dist/index.js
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
        "AUDIT_TIMEOUT_MS": "60000",
        "AUDIT_MAX_HTML_BYTES": "2000000",
        "AUDIT_BROWSER_TIMEOUT_MS": "30000",
        "AUDIT_ARTIFACTS_DIR": "audit-artifacts"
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
npx @modelcontextprotocol/inspector node dist/index.js
```

Then test:

- `get_publisher_revenue_audit_checklist`
- `run_publisher_revenue_audit` with `{ "domain": "example.com" }`
- `run_publisher_revenue_audit` with `{ "domain": "example.com", "options": { "enableBrowser": true, "enablePageSpeed": true, "format": "markdown_and_json" } }`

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
