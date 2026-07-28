# MCP Registry & Directory Publication Runbook

Goal: make the hosted server (`https://publisher-revenue-audit.sulvo.com/mcp`) discoverable in MCP directories. The official MCP Registry is the single upstream that matters: PulseMCP (and a growing set of aggregators) no longer take direct submissions and instead ingest the official registry daily.

## What is already in place

- `server.json` at the repo root: registry metadata for `com.sulvo.publisher-revenue-audit/audit` with a `streamable-http` remote pointing at the hosted URL.
- `GET /.well-known/mcp-registry-auth` route in `src/mcp/http.ts`: serves the domain-ownership proof when `MCP_REGISTRY_DOMAIN_PROOF` is set, 404s otherwise.
- `mcpName` in `package.json` (`com.sulvo.publisher-revenue-audit/audit`), carried through `scripts/prepare-public-package.mjs` into the published npm manifest. This lets a future registry entry also attach the npm package (registry validates the published artifact contains a matching `mcpName`; releases before 0.2.x do not have it).
- Ed25519 domain-proof keypair (generated 2026-07-27, held offline — see below). Public proof line:

  ```
  v=MCPv1; k=ed25519; p=x5wB7j0t0/Smu/5yVmEf3ut/sZM4R6THdGUP0GdYotQ=
  ```

  The private key is NOT in this repo. Key material lives at `C:/Users/romeo/.mcp-registry/publisher-revenue-audit/` (`key.pem`, `private-key-hex.txt`) — move it to the team secret store; the registry login signs with it every time we publish or update the listing.

## Remaining steps (in order)

1. **Ship this branch** (push to `main`) so the well-known route deploys. This branch also carries the fix for the Jul-27 Railway deploy failure: 0.2.0's build script runs `scripts/copy-runtime-assets.mjs`, but the Dockerfile build stage never copied `scripts/`/`assets/` (Cannot find module → build failed in seconds), and `.dockerignore`'s `*.tgz` would additionally have stripped the Boost installer bundles from the image. Fixed by copying both into the build stage and adding the `!assets/boost/*.tgz` exception.
2. **Set the Railway env var** on the `publisher-revenue-mcp` service, production environment:
   `MCP_REGISTRY_DOMAIN_PROOF` = the `v=MCPv1; ...` line above. Redeploy, then verify:

   ```bash
   curl https://publisher-revenue-audit.sulvo.com/.well-known/mcp-registry-auth
   ```

3. **Install mcp-publisher and log in** with HTTP domain verification (from the repo root; `key.pem` from the key directory):

   ```bash
   PRIVATE_KEY="$(openssl pkey -in /path/to/key.pem -noout -text | grep -A3 'priv:' | tail -n +2 | tr -d ' :\n')"
   mcp-publisher login http --domain publisher-revenue-audit.sulvo.com --private-key "${PRIVATE_KEY}"
   ```

4. **Publish**:

   ```bash
   mcp-publisher publish
   curl "https://registry.modelcontextprotocol.io/v0.1/servers?search=com.sulvo"
   ```

5. **PulseMCP** picks the entry up automatically (daily ingest, weekly processing). If nothing appears after a week, email hello@pulsemcp.com.
6. **After the next npm release** (first one carrying `mcpName`), add a `packages` entry to `server.json` (`registryType: npm`, identifier `publisher-revenue-audit-mcp`, transport stdio) and re-publish so the listing also shows the npx install path.

## Anthropic Claude Connectors Directory (separate track)

Submission happens in the claude.ai **submission portal** (Admin settings → Directory → Submissions) and requires a Team/Enterprise org owner. Docs: <https://claude.com/docs/connectors/building/submission>.

Prerequisites not yet met:

- **Tool annotations**: every tool must declare `title` and `readOnlyHint`/`destructiveHint`. The tools in `src/mcp/server.ts` / `src/mcp/onboardingTools.ts` currently have none — this is a hard requirement and must land first.
- Privacy policy URL (public HTTPS, covering collection/usage/retention/sharing/contact).
- Listing assets: icon, tagline (≤55 chars), description (≤2000 chars), categories, docs URL, support contact (`info@arative.com`).
- Test-account credentials + step-by-step reviewer access instructions (reviewer runs every tool).
- OAuth: the server's existing OAuth provider flow satisfies the OAuth 2.0 requirement for the authenticated tools; note in the submission that the server starts unauthenticated and individual tools self-gate.

## mcp.so / Glama (optional, low priority)

Both primarily index public GitHub repos; this repo is private on GHE, so the main flows don't apply. mcp.so accepts non-open-source listings via a support ticket. Revisit only if the registry + PulseMCP coverage proves insufficient.
