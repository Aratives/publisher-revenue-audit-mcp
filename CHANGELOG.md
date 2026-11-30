# Changelog

## 0.4.0

- Replace sales-lead recording on every anonymous diagnostic endpoint with optional, explicitly requested PDF report email. Ordinary scans need no email and create no leads.
- Remove the old contact-email and unused metric fields; reject unrelated/history inputs. Retain only diagnostic-relevant fill/viewability percentages, site vertical and scan controls.
- Generate PDFs from public findings in memory; send via SendGrid with tracking disabled, shared Redis quotas and duplicate suppression. Report provider acceptance and failures accurately; preserve inline results. Account OAuth is unchanged.

## Unreleased

- Mount anonymous five-tool directory endpoints at `/claude/mcp` and `/gemini/mcp` alongside `/chatgpt/mcp`, `/grok/mcp`, and `/grok-bot/mcp` (including 404 OAuth discovery suppression), while keeping account OAuth on `/mcp`.
- Record finished diagnostic runs (`{ domain, source, tool }`, with no email or sales-lead fields) to Surge `POST /internal/mcp-runs` when `SULVO_INTERNAL_API_KEY` is set, distinguishing `Claude`, `GPT`, `Grok`, `Grok Bot`, and `Gemini` by mount path, MCP `clientInfo`, or `User-Agent`.
- Append the post-diagnostic signup recommendation (`https://signup.sulvo.com`) after finished diagnostic runs across tool and CLI outputs (keeping the static checklist, CSV exports, and emailed PDF reports unchanged).
- Account OAuth metadata is also served at `/mcp/.well-known/oauth-authorization-server` and `/mcp/.well-known/oauth-protected-resource`. The origin and public diagnostic discovery URLs stay 404.

## 0.3.6

- A `demand.supply` loader or `demand-supply` slot counts as an active Sulvo tag. Pages that already run that tag are no longer reported as an AdSense conversion yield leak.

## 0.3.5

- Added an ad-weight check against LCP, INP, and CLS, and a short indexation check (canonical, noindex, soft 404, crawl traps) limited to sampled pages that carry ads. The public CLI and the hosted MCP both receive these findings from the audit engine.
- The public `/chatgpt/mcp` path publishes OAuth metadata at `/.well-known/oauth-authorization-server/chatgpt/mcp` and a matching protected-resource document. `/chatgpt/authorize`, `/chatgpt/token`, and `/chatgpt/register` finish that sign-in for OpenAI callback hosts only, without a Sulvo account or API key. A directory connection that still calls the account `/authorize` or `/token` with an OpenAI callback is finished the same way, so ChatGPT's client id is not rejected as unregistered. The MCP path itself still accepts anonymous calls and never sends `WWW-Authenticate`. The origin authorization-server document stays absent. Account OAuth remains only under `/mcp`.
- Production dependencies are patched: `proxy-addr` 2.0.8 and `@modelcontextprotocol/sdk` 1.32.1. The first closes an IPv4-mapped IPv6 trust spoof. The second closes an OAuth client that could send credentials to a server-chosen authorization URL.
- The ChatGPT directory tools take an optional best email. When a diagnostic has one, the server posts that email and the site host to Surge admin with form type `GPT plugin`. A missing or invalid email still returns the diagnostic and files no lead. The four domain tools are marked as an outside send. The checklist tool does not file a lead.
- `issues crawler`, `agentic`, and the matching MCP tools no longer hang when a page is larger than the read cap. The body is kept up to 200 KB (crawler) or 400 KB (agentic), the check settles, and a cut homepage is partial rather than a false fail. The CLI gives up on a stuck issue check after 90 seconds. MCP issue tools stop at 50 seconds, before the client's 60 second drop. `publisher-revenue-audit --version` prints the package version.

## 0.3.4

- Prebid checks now cover a rendered sample as well as static HTML. Static HTML still warns when `bidderTimeout` or `PREBID_TIMEOUT` is outside 800-1500ms, warns when more than one Prebid script is present, and says when Ezoic, Freestar, Mediavine, or another wrapper may inject Prebid after the first response. The rendered sample waits up to 8s for `pbjs` and 6s for `auctionEnd`, then reports timeout (500-1500ms), floors configured or not, bidder participation as counts, duplicate loads, a consent module when one is configured, server-side config, and GPT slot matches. It does not print floor amounts or bidder names. A missing wrapper stays info, so a non-Prebid page is not marked partial. Failed header-bidding hosts such as `hbopenbid.pubmatic.com` are labeled `Prebid.js (pubmatic)` instead of a generic Prebid or the vendor's direct tag. When the rendered sample is off, the report says those runtime signals were not collected.
- The public CLI no longer treats a leading audit flag as an unknown option, or an unknown command as a second domain. `publisher-revenue-audit --json` reports a missing domain. `publisher-revenue-audit bogus-command example.com` reports an unknown command.
- A hosted audit that runs out of time now says so. The HTTP audit returns 504 with `Retry-After`. The CLI gives up at 110s, under the server's 120s cut, and says to retry with fewer pages. MCP audit tools stop at 50s, before the SDK's 60s client timeout, and return that same kind of message instead of a bare request timeout. They also send progress for clients that opt in to extending the timer. The server cannot raise the client's 60s limit.
- `smoke:mcp` now requires `run_agentic_readiness_audit`, `check_https_certificate`, and `check_crawler_blocks`.
- Railway settings moved from `railway.json` (Config as Code, which Railway retires on 2026-12-01) to `.railway/railway.ts` (Infrastructure as Code). The file is a named partial that owns only the `publisher-revenue-mcp` service: the NIXPACKS build, the start command, the `/healthz` check, the custom domain, and the service's variables, kept with `preserve()`. Redis and its volume stay outside it. Railway's IaC package lives in `.railway/package.json`, apart from the app's dependencies and the published package.

## 0.3.3

- New unauthenticated `/chatgpt/mcp` endpoint on the hosted server for the ChatGPT app directory. It exposes five read-only tools (`run_publisher_revenue_audit`, `check_https_certificate`, `check_crawler_blocks`, `run_agentic_readiness_audit`, `get_publisher_revenue_audit_checklist`) with neutral "Use this when…" descriptions. It never sends an OAuth challenge or `WWW-Authenticate`, and no protected-resource metadata names it. Responses are minimized: no timestamps, artifact IDs, check logs, or impact matrix. The audit is forced through the public adapter, commercial findings are filtered a second time, and the summary is rebuilt from what remains. The three issue checks also return `structuredContent` with an `outputSchema`. Sessions are bound to the path that created them, so a `/mcp` session id is rejected on `/chatgpt/mcp` and the reverse. `/mcp` keeps its 41 tools.
- Every tool on the hosted `/mcp` server and the public npm stdio server now sets `readOnlyHint`, `destructiveHint`, and `openWorldHint` explicitly (`src/mcp/toolAnnotations.ts`). Signup form submissions and emailed advanced reports are marked destructive and open-world, deletes, overwrites, locks, approvals, and rollbacks are destructive, and public website checks are open-world.
- `GET /.well-known/openai-apps-challenge` serves the trimmed `OPENAI_APPS_CHALLENGE` value as `text/plain` for OpenAI domain verification, and returns 404 when the variable is unset.
- `check_crawler_blocks` now returns `skipped: true` when no host answers, instead of an empty `rows` list that looked like "no blocks found". `run_agentic_readiness_audit` returns `skipped: true`, `answer: "unreachable"`, no checks, and a summary saying the site could not be reached, instead of failing all four checks. This matches `check_https_certificate`. Inside the hosted audit, an unreachable site is now logged as info for both checks rather than as a pass or a fail.
- `check_https_certificate`, `check_crawler_blocks`, and `run_agentic_readiness_audit` now refuse private and reserved addresses. Before, they checked only the `www` host, so the bare domain, and every redirect hop, could reach an internal address. Each check now rejects a domain whose DNS answer is private, with a clear error. Every connection, including redirects and TLS probes, also goes through a lookup that refuses private addresses at connect time, which closes the DNS-rebinding window. Redirects to private IP literals are refused too. The IPv6 classifier now matches the audit's: IPv4-mapped, NAT64, link-local, ULA, multicast, and documentation ranges.
- `get_sulvo_boost_setup` no longer suggests that an agent with shell access run the installer and relay its prompts. The prompts ask for CDN API tokens, so the text now tells the publisher to run the installer in their own terminal and says an assistant should not collect or relay those credentials. The x402 disclosure is unchanged.

## 0.3.2

- Hosted MCP and the public stdio adapter now share the allowed tool set: `get_sulvo_boost_setup` is registered on both, and hosted `run_publisher_revenue_audit` forces `publicAdapter` so compact reports no longer add the Sulvo Premium finding that CLI/stdio omit. Public audit accepts `vertical` and `metrics`. Inventory, reports, checklist, and benchmarks stay hosted-only.

## 0.3.1

- Added Issues-tab checkers to the MCP and CLI: `check_https_certificate` / `publisher-revenue-audit issues https <domain>` and `check_crawler_blocks` / `publisher-revenue-audit issues crawler <domain>`. HTTPS records cert expiry, hostname, trust, HTTP upgrade, and a 14-day warn; it does not write a row when both HTTP and HTTPS are down. Crawler checks robots.txt (AmazonAdBot / Googlebot family) plus a live AmazonAdBot probe, and treats WAF 403s as medium-confidence warns. The same checks also run inside the hosted audit.
- Added the free top-of-funnel **Agentic readiness** audit: `publisher-revenue-audit agentic <domain>` (alias `issues agentic`) and MCP `run_agentic_readiness_audit`. It answers “could a buyer agent find and buy you?” from public files only — AdCP `/.well-known/adagents.json`, standardized taxonomy tagging, audience segments in a readable schema, and a product/deals catalog — and prints what a buyer agent would see versus what it cannot.

## 0.3.0

- The WordPress plugin is now actually served. The download link the dashboard shows returned 404 until now. `/boost/installers/wordpress/version.json` is generated by the bundler from the plugin's own `Version` header, so the feed and the header cannot disagree and offer publishers a perpetual update to the version they already run; it carries a sha256 the plugin verifies before installing and fails closed on a mismatch. Cache lifetimes are aligned and the download URL is version-stamped, closing a window where the feed advertised a new digest while an intermediary still served the old bytes.
- The CLI help and the `get_sulvo_boost_setup` MCP tool mention the WordPress plugin, with its limitation attached inline rather than a link away: the plugin routes the worker to the script path only, so it recovers ad-blocked impressions but does not enable x402 agent payments. Stated together, because an agent reading a bare "WordPress plugin available" would present it as equivalent to the CLI and the publisher would believe agents were being charged when nothing was gating their pages.
- `boost` accepts `--contribution micropayment|paid-subscription|email-capture`, `--product-name` and `--publisher-redirect-url`, validated at parse time — including the rule that the subscription flow needs somewhere to send a subscriber. They are **printed as instructions rather than applied**: `/api/unblocker/*` is behind the dashboard session check, it is not in the API-key scope table, and the only authenticated client shipped here is pinned to the onboarding base URL. Printing where to set them is worth doing; pretending to set them is not.
- The bundled Boost installers carry a fix to the first-party proxy: `br` now rides every proxied request rather than the script request alone. Because the proxy drops `Referer`, `br` is the only publisher identifier that survives it, so without it `/sub`, `/tok`, `/pay` and `/evt` resolved no domain and fell back to the global stablecoin receiver instead of the site's own. Fixed in all four workers (Cloudflare, AWS, Fastly, WordPress).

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
