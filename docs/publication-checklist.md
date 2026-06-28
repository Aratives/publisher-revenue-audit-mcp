# Publication Checklist

Before publishing this MCP server publicly:

- [x] Remove all private automation code, reports, logs, drafts, and local config.
- [x] Keep the public npm package as an adapter and omit the private local audit engine.
- [x] Confirm the package runs with documented dependencies.
- [x] Replace placeholder audit runner with initial portable TypeScript modules.
- [x] Add domain validation and SSRF protections.
- [x] Add timeout and max-size controls for public fetches.
- [x] Pin public HTTP/TLS requests to validated DNS addresses to avoid DNS rebinding between validation and connection.
- [x] Add concurrency controls for live/browser checks.
- [x] Add offline fixtures and unit tests for safety, ads.txt, and static HTML checks.
- [x] Add resolved-address safety tests for private/local network rejection.
- [x] Add tests for MCP tool schemas and full-report snapshots.
- [x] Run MCP Inspector against the built server and capture manual confirmation.
- [x] Verify npm package contents with `npm run check:public-package` and `npm pack .public-package --dry-run --json`.
- [x] Verify npm publish simulation with `npm publish .public-package --dry-run`.
- [x] Add GitHub Actions CI.
- [x] Review README/docs examples for Claude, Cursor, VS Code, and Codex-style MCP clients.
- [x] Confirm license, package name, and maintainer metadata.
- [x] Reframe public copy as a directional public evidence screen rather than revenue/compliance proof.
- [x] Add sample report and troubleshooting docs.

Manual final checks before public release:

- [x] Set the real GitHub repository URL after creating the public repo.
- [ ] Configure `NPM_TOKEN` for the publish workflow.
- [ ] Optionally install Chromium and verify `enableBrowser=true` through MCP Inspector.
