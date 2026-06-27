# Security Policy

## Supported Versions

Security fixes will target the latest minor release once the package reaches `1.0.0`.

## Reporting a Vulnerability

Please open a private security advisory in GitHub or contact the maintainers directly.

## Public Audit Safety Model

This MCP server audits public publisher websites. It must not be used to access private networks, local files, internal services, or authenticated publisher dashboards.

Public safeguards:

- Validate and normalize user-supplied domains.
- Block localhost, internal hostnames, raw IP targets, private IP ranges, reserved IP ranges, link-local IPs, non-HTTP(S) protocols, and non-standard HTTP(S) ports.
- Resolve DNS before connecting, reject private/reserved resolved addresses, and pin Node HTTP/TLS requests to validated public addresses.
- Keep public adapters away from local files except explicit CLI upload paths supplied by the operator.
- Enforce request timeouts and maximum response sizes.
- Avoid shell execution for user-controlled input.
- Return sanitized errors without leaking local file paths or environment values.
