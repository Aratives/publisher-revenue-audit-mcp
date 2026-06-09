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

## Allowed Data Sources

- Public homepage HTML
- Public article/content page HTML
- Public `/ads.txt`
- Public browser-rendered page state
- Optional caller-supplied metrics
- Optional public PageSpeed/Lighthouse data

## Disallowed Data Sources

- Internal Sulvo dashboards
- Customer records
- Groove, CRM, or outreach systems
- Private MongoDB data
- Authenticated publisher accounts
- Local network services
