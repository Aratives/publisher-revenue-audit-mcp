# Pre-Approval Onboarding Rollout

## Invariants

- Audit, checklist, benchmark, account application, and signup remain anonymous.
- Onboarding access requires a verified account and only `onboarding:read` or `onboarding:write`.
- Report and production-inventory access keep their existing approval gates.
- MCP and CLI display backend state; they do not infer Google approval or activation.

## Configuration

- Set `MCP_PUBLIC_URL` to the public hosted MCP origin.
- Set `SULVO_CONNECTOR_AUTH_URL` to the Surge issuer ending in `/connector/oauth`.
- CLI browser sign-in listens on the registered native redirect `http://127.0.0.1:8787/callback`; keep that exact URI on the `sulvo-cli` client.
- Set `SULVO_OAUTH_ENC_KEY` and `REDIS_URL` for durable hosted grants.
- Set `SULVO_AUDIT_ARTIFACT_SIGNING_KEY` on the hosted audit service. Set
  `SULVO_AUDIT_INTERNAL_KEY` to the same secret that Surge uses for its
  `automationRoutePassword` when resolving `/internal/audit-artifacts/:id`.
- Use `SULVO_CONNECTOR_CLIENT_ID` and `SULVO_CONNECTOR_REDIRECT_URL` only when the public origin differs from the published client metadata document.
- Set matching activation-readiness HMAC keys in New Bruce
  (`ACTIVATION_READINESS_KEY_ID`, `ACTIVATION_READINESS_SIGNING_KEY`) and Surge
  (`ACTIVATION_READINESS_SIGNING_KEYS`).
- Set the edge envelope signing key in Surge and the matching keyring in AdServer.
  Set AdServer `ACTIVATION_EVIDENCE_URL` to Surge's public
  `/api/onboarding/v1/smoke-evidence` endpoint.

## Rollout

1. Deploy Surge connector discovery and read-only status.
2. Verify anonymous MCP tools still work without an Authorization header.
3. Complete browser OAuth as a verified pending account and confirm report/inventory calls remain blocked.
4. Enable onboarding mutation tools for an internal account.
5. Compare CLI, stdio MCP, hosted MCP, and Surge Front status for one workspace.
6. Expand only after the backend activation canary and rollback gates pass.

Rollback by disabling onboarding admission in Surge. Existing audit/signup tools and saved workspaces remain readable.
