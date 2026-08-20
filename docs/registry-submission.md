# MCP Registry submission

One-time steps to publish this server to the official MCP Registry (registry.modelcontextprotocol.io). Requires someone with GitHub access to the `Aratives` org (device-flow login).

## Prereqs

- `server.json` at repo root (already present). Its `version` must match the version currently published on npm — bump both together on releases.
- mcp-publisher CLI: `npm i -g @modelcontextprotocol/mcp-publisher` (or download the binary from the registry repo releases).

## Publish

```bash
# from the repo root (where server.json lives)
mcp-publisher login github        # device flow: opens a URL, enter the code
mcp-publisher publish
```

The `io.github.aratives/publisher-revenue-audit-mcp` namespace is proven by GitHub login. To later use a `com.sulvo/*` namespace instead, add DNS verification per the registry docs.

## After publishing

Verify the listing appears at https://registry.modelcontextprotocol.io and then submit the same listing to the unofficial directories (see `docs/launch/distribution-checklist.md` in the Sulvo-automation repo).
