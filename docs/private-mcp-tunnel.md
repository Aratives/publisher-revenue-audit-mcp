# Private MCP Tunnel Deployment

Use this path when a Sulvo MCP server or adjacent internal API must stay private, but OpenAI products still need a normal MCP request path.

OpenAI Secure MCP Tunnel keeps the MCP server behind the Sulvo-controlled network boundary. A tunnel client runs next to the private server, opens an outbound HTTPS connection to OpenAI, receives MCP work for an approved tunnel, forwards that work to the local/private MCP target, and returns responses over the same tunnel connection.

## When To Use It

Use the public npm/desktop adapter for public publisher audit and signup application flows. These flows stay unauthenticated and call the hosted public audit/signup APIs.

Use Secure MCP Tunnel for private/internal Sulvo tools, authenticated account operations, or private deployments that should not accept inbound public traffic.

Use a public hosted MCP endpoint only when the connector is intentionally public, has TLS and auth configured, and the operational model has been reviewed as public internet surface area.

## Architecture

```text
OpenAI product
  -> OpenAI hosted tunnel endpoint
  -> outbound HTTPS tunnel-client
  -> local/private MCP server
  -> private Sulvo service dependencies
```

The private MCP URL or stdio command is only used from inside the private runtime. The tunnel is transport, not authorization: app-level auth, Sulvo account approval, API-key scoping, and write gates still have to be enforced by the MCP server.

## Preconditions

- A tunnel ID from OpenAI Platform tunnel settings.
- A runtime API key for `tunnel-client`.
- Platform tunnel permissions: Read + Use to run/select an existing tunnel; Read + Manage to create or edit one.
- Outbound HTTPS access to `api.openai.com:443` or `mtls.api.openai.com:443`.
- Local/private reachability from `tunnel-client` to the configured MCP server, either over stdio or HTTP.
- Any required enterprise network settings for the MCP hop, such as proxy, custom CA bundle, or mTLS.

If the MCP server uses OAuth and its authorization server is private, make sure the component performing the OAuth flow can reach that authorization server. The tunnel exposes the configured MCP target path; it is not a broad network bridge.

## Public Adapter Test Profile

This is useful for proving the tunnel path with the shipped public adapter. It does not expose private authenticated Sulvo tools.

```bash
export CONTROL_PLANE_API_KEY="sk-..."

tunnel-client init \
  --sample sample_mcp_stdio_local \
  --profile sulvo-public-stdio \
  --tunnel-id <tunnel-id> \
  --mcp-command "npx -y -p publisher-revenue-audit-mcp publisher-revenue-audit-mcp"

tunnel-client doctor --profile sulvo-public-stdio --explain
tunnel-client run --profile sulvo-public-stdio
```

## Private HTTP MCP Profile

For private/internal tools, run the private MCP server inside the Sulvo-controlled boundary and tunnel to its local/private HTTP endpoint.

For raw-bearer/local HTTP checks:

```bash
npm ci
npm run build

MCP_SERVER=1 \
MCP_PUBLIC_URL=http://127.0.0.1:8080 \
PORT=8080 \
node dist/launch.js
```

Then configure `tunnel-client` to reach that local endpoint:

```bash
export CONTROL_PLANE_API_KEY="sk-..."

tunnel-client init \
  --profile sulvo-private-mcp \
  --tunnel-id <tunnel-id> \
  --mcp-server-url http://127.0.0.1:8080/mcp

tunnel-client doctor --profile sulvo-private-mcp --explain
tunnel-client run --profile sulvo-private-mcp
```

For browser-facing OAuth connector tests, do not leave `MCP_PUBLIC_URL` on localhost. Set it to the product-facing/tunnel-backed MCP base URL that the OAuth actor should see, and verify discovery with `tunnel-client doctor --profile sulvo-private-mcp --explain`. If the authorization server is separate from the MCP server, it must also be reachable by the component performing the OAuth flow; the tunnel does not automatically expose arbitrary related services.

Use environment variables or the deployment secret manager for private Sulvo API keys, OAuth encryption keys, signup staging overrides, and Redis/DB connection settings. Do not bake those values into tunnel profiles.

The current shipped npm stdio entrypoint is intentionally public-only. Private authenticated tools should run from the private repository build and be reached by tunnel-client over a private HTTP deployment, unless a separate private stdio entrypoint is intentionally added later.

## Production Checklist

- Keep the MCP destination explicit. Do not configure wildcard or user-controlled private targets.
- Keep current public audit and signup application flows unauthenticated.
- Keep ad-unit generation and authenticated account/report tools gated behind Sulvo account approval and scoped credentials.
- Keep private recommendation, account, and audit-engine logic out of the public npm package.
- Use stable server-side secrets for OAuth token encryption and do not log raw API keys.
- Use a shared Redis/DB token store before running multiple hosted HTTP MCP instances.
- Apply response-size limits, request timeouts, and concurrency caps at the private MCP service boundary.
- If Harpoon-style REST labels are added later, make each label narrow: fixed target, allowed methods, response-size limits, timeout, redirect policy, and explicit owner review.

## References

- OpenAI Secure MCP Tunnel guide: https://developers.openai.com/api/docs/guides/secure-mcp-tunnels
- OpenAI tunnel-client: https://github.com/openai/tunnel-client
