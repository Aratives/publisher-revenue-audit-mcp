# Security Policy

## Supported Versions

Security fixes will target the latest minor release once the package reaches `1.0.0`.

## Reporting a Vulnerability

Please open a private security advisory in GitHub or contact the maintainers directly.

## Public Audit Safety Model

This MCP server audits public publisher websites. It must not be used to access private networks, local files, internal services, or authenticated publisher dashboards.

Planned safeguards:

- Validate and normalize user-supplied domains.
- Block localhost, private IP ranges, link-local IPs, and non-HTTP(S) protocols.
- Enforce request timeouts and maximum response sizes.
- Avoid shell execution for user-controlled input.
- Return sanitized errors without leaking local file paths or environment values.
