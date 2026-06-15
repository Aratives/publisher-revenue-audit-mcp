# Release Guide

## Preflight

Run from the repository root:

```bash
npm ci
npm test
npm run smoke:cli
npm run smoke:mcp
npm run inspect
npm pack --dry-run --json
npm publish --dry-run
```

Expected notes:

- `npm run smoke:mcp` starts the compiled MCP server over stdio and makes live calls, including a small `example.com` screen.
- `npm run smoke:cli` calls the compiled CLI for checklist output, benchmark JSON, safe localhost rejection, and compact JSON.
- `npm run inspect` starts MCP Inspector for manual tool listing/call verification. Stop it after confirming the server loads. Current Inspector releases may require Node 22 even though this MCP package supports Node 20.
- `npm publish --dry-run` may warn that npm login is required even though it does not publish.

Optional browser diagnostics:

```bash
npx playwright install chromium
```

Then use MCP Inspector to call `run_publisher_revenue_audit` with `enableBrowser=true`.

## GitHub

From the clean repository folder:

```bash
git init
git add .
git commit -m "Initial publisher public revenue screen MCP"
git branch -M main
git remote add origin https://github.com/<owner>/publisher-revenue-audit-mcp.git
git push -u origin main
```

Before pushing, confirm no private automation files, logs, reports, credentials, customer data, or local config files were copied into the repository.

## npm

After the GitHub repo is public and CI passes:

```bash
npm login
npm publish --access public
```

GitHub Actions can publish from releases when `NPM_TOKEN` is configured as a repository secret. See `.github/workflows/publish.yml`.

Then test installation:

```bash
npx -y publisher-revenue-audit-mcp
npx -y -p publisher-revenue-audit-mcp publisher-revenue-audit example.com --compact
```

Use the MCP client configuration in `docs/client-configuration.md`.
