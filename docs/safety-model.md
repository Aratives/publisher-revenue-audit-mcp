# Safety Model

This MCP server performs public website diagnostics. Public URL analysis can become risky if user input is allowed to target private networks or local services.

## Required Controls

The implementation must:

- Accept only public HTTP(S) domains on standard HTTP(S) ports.
- Normalize bare domains to HTTPS.
- Reject `localhost`, loopback, private IP ranges, link-local IPs, multicast IPs, internal hostnames, and non-standard ports.
- Resolve DNS before connecting, reject private/reserved resolved addresses, and pin the Node HTTP/TLS request to the validated address.
- Route optional browser diagnostics through the same guarded Node fetcher instead of allowing direct browser network access to HTTP(S) resources, block Service Workers, and close WebSocket connections.
- Enforce request timeouts.
- Enforce maximum response size.
- Limit concurrent collection tasks.
- Avoid shell execution for user-controlled input.
- Return only relative artifact paths and avoid exposing absolute local file paths, stack traces, API keys, environment variables, or machine-specific metadata.

## Signup Boundary

The `apply_for_sulvo_account` MCP tool, `publisher-revenue-audit apply` CLI command, and normal `signup` CLI/MCP tools are not audit crawlers. They submit applicant-provided signup fields to the current Sulvo signup API without requiring API keys, OAuth, or an existing Sulvo login.

The lead/start step submits email and publisher domain. The account creation step follows the current signup backend requirement to set a password before ads.txt and review can continue. Company fields are optional. The CLI document step reads only explicit local paths supplied by the caller. The MCP document step requires `SULVO_SIGNUP_UPLOAD_ROOT`, accepts only relative image/PDF paths inside that folder, rejects absolute paths and parent traversal, caps each file at 15 MB, caps each evidence category at 5 files, caps the aggregate upload batch at 30 MB, rejects duplicate paths, and requires `confirmUpload: true` before local files are uploaded.

These tools can create a pending signup and submit review material. They do not approve accounts, grant dashboard access beyond the signup backend's normal pending-account behavior, or create ad units. Ad-unit generation should remain gated by Sulvo account approval.

The current signup backend does not expose a public approval-status endpoint. CLI and MCP status commands report that limitation as `status_unavailable` instead of inferring approval state.

## Allowed Data Sources

- Public homepage HTML
- Public article/content page HTML
- Public `/ads.txt`
- Public browser-rendered page state
- Optional caller-supplied metrics
- Applicant-provided Sulvo signup fields
- Explicit applicant-provided local document paths for signup screening
- Optional public PageSpeed/Lighthouse data

## Disallowed Data Sources

- Internal Sulvo dashboards
- Customer records
- Groove, CRM, or outreach systems
- Private MongoDB data
- Authenticated publisher accounts
- Local network services
