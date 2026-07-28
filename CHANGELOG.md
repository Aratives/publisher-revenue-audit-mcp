# Changelog

## Unreleased

## 0.2.1

- Fixed the hosted Docker image build broken in 0.2.0: the build stage never copied `scripts/` (the build script's `copy-runtime-assets.mjs` step failed with MODULE_NOT_FOUND) or `assets/`, and `.dockerignore`'s blanket `*.tgz` rule silently excluded the Boost installer bundles from the image, which would have 404'd `/boost/installers/*`.
- Added `GET /.well-known/mcp-registry-auth` to the hosted MCP app: serves the official MCP Registry domain-ownership proof from `MCP_REGISTRY_DOMAIN_PROOF` (404 when unset). The proof line is a public key; the matching private key stays offline.
- Added `mcpName` (`com.sulvo.publisher-revenue-audit/audit`) to the package manifest and carried it into the staged public npm manifest so registry package validation can match the published artifact. Added `server.json` registry metadata and `docs/runbooks/mcp-registry-publication.md`.

## 0.2.0

- New `boost` command: sets up Sulvo Boost on Cloudflare, AWS or Fastly. The installer bundle ships **inside this package**, so npm's integrity check covers it; the bundle is extracted and run from there. Downloading from the hosted service is now only a fallback, used when the packaged bundle is absent or `--bundle-url` / `SULVO_BOOST_BUNDLE_URL` is given — that download has nothing to verify it against, so the packaged copy is preferred. Public MCP tool `get_sulvo_boost_setup` returns the same guidance.
- `boost --receiver` is validated as an EIP-55 checksummed address before it is baked into an edge worker, so a mistyped treasury is refused up front rather than silently collecting nothing. A rejected address turns x402 off and says so.
- `onboarding start` accepts `--goal demand|adblock-recovery` and `--retag now|after-approval`, recording the intake journey on the workspace (mode is always `agent` from this package). The adblock-recovery goal prints Boost setup guidance.
- New onboarding steps: `submit-site` (retag-after-approval site submission) and `set-journey` (adjust intake answers while the workspace is in draft).
- MCP `start_sulvo_revenue_onboarding` mirrors the goal/retagTiming fields; workspace output includes the journey.
- `check:public-package` now asserts the Boost bundles are actually present in the published artifact, so the packaged-installer path cannot regress to an unverified download without failing the release.

## 0.1.2

- Fixed the public CLI bin entrypoint when launched through an npm/npx symlink.
- Added a CLI smoke assertion that runs the built public CLI through a symlinked bin path.

## 0.1.1

- Publish npm releases from a staged public package manifest that omits backend-only dependencies, optional browser automation dependencies, lifecycle scripts, dev dependencies, and private runtime files.
- Extended `check:public-package` to verify the staged manifest and fail if non-adapter runtime dependencies or consumer-unnecessary manifest fields would be published.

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
- Made the public install zero-config: added an env-overridable baked-in default hosted audit URL and a graceful manual-review fallback so an auto-mode audit with no backend URL and no local engine returns a `partial` checklist report instead of erroring. Explicit `--local`/`SULVO_AUDIT_MODE=local` still fails loudly when the engine is absent.
- Code-review hardening pass:
  - HTTP backend: pre-buffer in-flight admission gate + `server.maxConnections`, early Content-Length rejection, a short dedicated body-read timeout decoupled from the audit budget, server headers/request/keep-alive timeouts, a CORS allow-list that refuses `*`, and rejection of attacker-forced browser/PageSpeed diagnostics unless `SULVO_AUDIT_ALLOW_BROWSER=true`.
  - Treat blank/whitespace `SULVO_AUDIT_MODE` and `SULVO_AUDIT_API_URL` as unset (was: hard error / silently disabled the default); detect a missing local engine via `error.code` instead of message matching; redact `checksRun` evidence (not just findings) when `includeEvidence=false`.
  - Added a PageSpeed response byte cap; reject https→http redirect downgrades and drop a redundant per-redirect DNS lookup; sanitize/bound reflected signup-API fields (userId, reason, ads.txt lines); resolve upload paths via realpath for dedup and re-check the extension against the symlink target; reject empty-label domains; accept single-dash CLI option values.
  - Extracted shared HTTP-client helpers (`src/client/httpShared.ts`) and abort utilities; added an import-graph assertion to the public-package check so a shipped module importing an omitted file fails the gate.
  - Tests: executor routing via dependency injection, `responseBody` byte-limit/abort coverage, cross-platform MCP upload-sandbox rejections, HTTP backend input-validation/bare-body/diagnostics-gate cases, and retry-after date parsing.
- Deployed the audit backend to Railway and pointed `DEFAULT_AUDIT_API_URL` at it; fixed the Nixpacks `buildCommand` (the redundant `npm ci` failed with EBUSY against the mounted build cache).
- Added the Sulvo reports service (`src/account/reports.ts`) with a hybrid auth model. Read reports use the self-service read-only API key (`Authorization: Bearer`, `SULVO_API_KEY`) against `/api/v1/*` — `by-date`, `by-date-and-ad-unit`, `by-domain-and-ad-unit`, `bot-filtering`, `bot-scores`, `invalid-activity`, `direct-bidder-analysis`, `ad-units-by-domain`. The advanced-report builder (`adUnit`/`dimensions`/`customData`, immediate or scheduled, emailed) is a write and uses the password session (`save`/`list`/`delete-advanced-report`). Exposed as CLI commands (`report <type>`, `report advanced create|list|delete`, with `--format json|markdown|csv`) and MCP tools (`get_sulvo_report`, `list_/save_/delete_sulvo_advanced_report`). Extracted the shared authenticated client into `src/account/sulvoSession.ts` (login, cookie capture, API-key Bearer requests) and repointed the ad-unit client at it. OAuth was evaluated and ruled out — Sulvo's API offers no OAuth flow for programmatic clients.
- Added authenticated Sulvo ad-unit creation for approved accounts (`src/account/adUnits.ts`): cookie-based login to the dashboard API (`POST /api/sessions`) plus `create` (`PUT /api/inventory/unit`) and the batch interstitial / auto-sticky endpoints. Exposed as CLI commands (`ad-unit create | interstitial | auto-sticky`, credentials via `--email` + `--password-env`) and MCP tools (`create_sulvo_ad_unit`, `create_sulvo_interstitial_units`, `create_sulvo_auto_sticky_units`) that read `SULVO_EMAIL`/`SULVO_PASSWORD` from the server env rather than tool arguments. `SULVO_API_URL` defaults to production. The server-side approval gate is surfaced as a clear, typed error.
- **Retired the password session for all authenticated actions (`SULVO_EMAIL`/`SULVO_PASSWORD` no longer used by ad-unit or report tools).** Ad-unit create/batch/**delete** and the advanced-report **save/delete/list** now authorize with a single scoped `SULVO_API_KEY` (`Authorization: Bearer`) against the `/api/v2/*` surface — the key carries `inventory:write` / `reports:write` (an account owner mints it in the dashboard) and `reports:read` for the saved-report list. Removed `loginToSulvo`, `resolveSulvoCredentialsFromEnv`, the `SulvoSession`/`SulvoCredentials` types, and cookie handling from `sulvoSession.ts`. CLI write commands take `--api-key-env` / `--api-key` (falling back to `SULVO_API_KEY`); added `ad-unit delete <adId>`; added the `delete_sulvo_ad_unit` MCP tool. Signup/account-application commands keep their own email/password (account creation, not a session). The Sulvo backend enforces scope + ownership.
