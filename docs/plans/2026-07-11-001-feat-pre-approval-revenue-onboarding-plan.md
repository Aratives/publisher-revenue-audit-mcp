---
title: Pre-Approval Revenue Onboarding - Plan
type: feat
date: 2026-07-11
topic: pre-approval-revenue-onboarding
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: ce-brainstorm
execution: code
deepened: 2026-07-11
---

# Pre-Approval Revenue Onboarding - Plan

## Goal Capsule

- **Objective:** Let a publisher prepare a revenue migration end to end so Google approval is the last external gate before automatic Sulvo activation.
- **Product authority:** The Sulvo backend owns durable setup state and activation. New Bruce and Google remain authoritative for MCM and site readiness. MCP, CLI, and web clients guide the user through the same backend-owned journey.
- **Open blockers:** None before implementation planning. Provider compatibility rules and transport choices are deferred to planning.

---

## Product Contract

### Summary

Build a resumable onboarding journey that turns a public revenue audit into fully configured, backup-serving placements. Keep Sulvo demand inactive until every approval gate passes, then promote one validated workspace revision without requiring another site deployment.

### Problem Frame

Publishers currently face a gap between discovering monetization opportunities and becoming eligible to serve through Sulvo. Waiting to define inventory until after MCM and site approval delays revenue, while replacing existing tags too early can create blank placements or unauthorized demand requests.

The existing systems already support public audits, account signup, GAM and AdSense connections, traditional campaigns, inventory creation, and Google status synchronization. They do not yet present those capabilities as one pre-approval journey with durable draft ownership, zero-downtime tag replacement, and automatic promotion.

### Key Decisions

- **Activation workspace plus stable placement IDs:** Intended sites, placements, and passback mappings live in a durable workspace. Public placement IDs can be installed before production records exist.
- **Verified identity before persistence:** Audits and signup remain public, but saved configuration and OAuth connections require an account with verified email.
- **Native-first bridge serving:** Before approval, a compatible GAM mapping renders through normal page-level GPT and an eligible AdSense mapping renders through native AdSense. Sulvo demand stays disabled.
- **Passback after activation:** After Sulvo becomes primary, mapped GAM demand moves to isolated GPT passback mode and remains available as fallback demand.
- **One next best action:** Every client exposes the same journey state and directs the publisher to the highest-priority incomplete or failed step.
- **Event-driven activation:** New Bruce and Google status changes trigger backend orchestration. MCP and CLI do not poll Google per user or per placement.

### Actors

- A1. **Publisher:** Audits a site, verifies identity and ownership, connects demand sources, maps placements, installs containers, and resolves setup issues.
- A2. **MCP, CLI, and web clients:** Guide, resume, validate, and explain the journey without owning durable onboarding state.
- A3. **Sulvo backend:** Owns workspaces, revisions, provider connections, quotas, readiness, promotion, and rollback state.
- A4. **New Bruce:** Synchronizes MCM and Google site status and emits authoritative readiness changes.
- A5. **Google GAM, MCM, and AdSense:** Authorize publisher demand and determine account and site serving eligibility.

### Requirements

**Public discovery and identity**

- R1. The public revenue audit must remain usable without a Sulvo account, API key, or OAuth connection.
- R2. Audit findings must become a prioritized checklist with one next best action and clear reasons for ordering.
- R3. A publisher must create a Sulvo account and verify email before saving setup state or connecting GAM or AdSense.

**Workspace and demand preparation**

- R4. A verified publisher must be able to create, resume, revise, and abandon one durable activation workspace per account and domain.
- R5. The journey must let the publisher connect either GAM or AdSense through OAuth before defining Sulvo placements.
- R6. The workspace must import only provider units that are eligible for supported traditional backup serving.
- R7. Placement recommendations must use audit findings and the actual sizes and formats available from imported demand.
- R8. Each compatible display placement must have an explicit GAM or AdSense backup mapping before the workspace is activation-ready.
- R9. Each planned placement must receive a stable public identifier that does not change when the workspace becomes production inventory.
- R10. Workspace changes must create a new revision, and submission must lock the exact revision intended for approval and activation.

**Zero-downtime bridge serving**

- R11. Before Sulvo activation, a compatible GAM placement must use the publisher's normal page-level GPT context and original authorized ad-unit path.
- R12. Before Sulvo activation, an eligible AdSense placement must use the publisher's imported AdSense client, slot, and supported native attributes.
- R13. Backup-only mode must not request Sulvo GAM, MCM, bidder, premium, tagless, interstitial, or other production demand.
- R14. After activation, a mapped GAM unit must render as an isolated GPT passback when Sulvo selects it as fallback demand.
- R15. Provider scripts, slot identifiers, page settings, consent signals, and display calls must not be duplicated or race with the publisher's remaining page-level integrations.
- R16. A placement that cannot preserve required targeting, format, refresh, layout, or policy behavior must remain on the existing tag until a supported migration path is confirmed.
- R17. Bridge configuration must be cacheable at the edge and must not require a backend database or API call per impression.
- R18. A bridge configuration failure must remain backup-only or fail closed; it must never infer Sulvo activation.

**Proof, approval, and activation**

- R19. The complete activation preflight must validate installed containers, imported demand access, mappings, duplicate requests, supported behavior, and setup completeness.
- R20. After preflight, the journey must guide the publisher through ads.txt and inert head-tag ownership proof before MCM or site submission continues.
- R21. The user must see account, MCM, site, ownership, provider, and preflight readiness through one consistent status model.
- R22. Approval status must be synchronized from authoritative backend systems rather than guessed by MCP, CLI, or public-site evidence.
- R23. Activation must revalidate the locked workspace revision, ownership evidence, provider access, and installed containers after Google approval.
- R24. Promotion must be idempotent and resumable so retries cannot duplicate domains, placements, campaigns, or external GAM work.
- R25. Production serving must begin only when the Sulvo account, MCM relationship, Google site, ownership proof, provider access, and locked revision are all ready.
- R26. Activation must run a live smoke check and report either a verified outcome or precise remediation without hiding partial failures.
- R27. Operations must be able to return a placement or domain to backup-only mode without requiring a publisher code deployment.

**User experience and system protection**

- R28. MCP, CLI, and web clients must expose equivalent journey stages, progress, errors, and recovery actions.
- R29. Users must be able to pause and resume without repeating completed provider imports, mappings, or site installation steps.
- R30. The backend must enforce bounded domains, placements, revisions, payload sizes, request rates, and inactive-workspace lifetime.
- R31. OAuth credentials must remain encrypted and separated from public placement configuration and MCP or CLI output.
- R32. Setup validation and provider synchronization must run at bounded checkpoints or asynchronously rather than on every field edit.
- R33. Concurrent edits, repeated commands, client disconnects, and activation retries must preserve one authoritative workspace state.

### Journey

```mermaid
flowchart TB
  S1["1. Run public revenue audit"] --> S2["2. Prioritize setup checklist"]
  S2 --> S3["3. Create account and verify email"]
  S3 --> S4["4. Connect GAM or AdSense"]
  S4 --> S5["5. Import eligible passback units"]
  S5 --> S6["6. Define or accept Sulvo placements"]
  S6 --> S7["7. Map each display placement"]
  S7 --> S8["8. Install stable backup-serving containers"]
  S8 --> S9["9. Run complete activation preflight"]
  S9 --> S10["10. Prove site control"]
  S10 --> S11["11. Submit or continue Google approval"]
  S11 --> S12["12. Auto-provision and activate"]
  S12 --> S13["13. Run live smoke check and report"]
```

### Key Flows

- F1. **Prepare a new site**
  - **Trigger:** A publisher runs the public audit and chooses to address the resulting revenue checklist.
  - **Actors:** A1, A2, A3, A5
  - **Steps:** Complete the thirteen journey stages in order, preserving resumable state after verified identity begins.
  - **Outcome:** The locked workspace is ready for Google approval with compatible placements already serving publisher-owned backup demand.
  - **Covers:** R1-R21, R28-R33

- F2. **Activate without another site deployment**
  - **Trigger:** New Bruce observes that all Google and Sulvo approval gates are ready.
  - **Actors:** A3, A4, A5
  - **Steps:** Revalidate the locked revision, promote production records idempotently, switch stable placement resolution to Sulvo-live mode, preserve mapped fallbacks, and run a smoke check.
  - **Outcome:** The same installed containers begin Sulvo serving or remain backup-only with actionable failure status.
  - **Covers:** R14, R22-R27, R33

- F3. **Recover from changed or expired readiness**
  - **Trigger:** OAuth expires, ownership evidence changes, Google denies the site, preflight becomes stale, or provisioning fails.
  - **Actors:** A1, A2, A3, A4
  - **Steps:** Stop promotion, preserve the workspace and current serving mode, identify the exact failed gate, guide remediation, and resume from that gate.
  - **Outcome:** No partial activation, duplicate production records, or unnecessary repetition of valid setup work.
  - **Covers:** R18, R21-R29, R33

### Serving Lifecycle

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> BackupOnly: Compatible mapping installed
  BackupOnly --> WaitingForApproval: Preflight and ownership pass
  WaitingForApproval --> ReconnectRequired: Provider access expires
  ReconnectRequired --> WaitingForApproval: Provider reconnects
  WaitingForApproval --> Provisioning: All approval gates ready
  Provisioning --> SulvoLive: Promotion and smoke check pass
  Provisioning --> ActivationFailed: Promotion or smoke check fails
  ActivationFailed --> Provisioning: Retry idempotently
  SulvoLive --> BackupOnly: Operational rollback
  Draft --> Expired: Inactive workspace exceeds retention
```

### Acceptance Examples

- AE1. **Pending approval with eligible GAM backup:** Given an installed compatible placement and a valid publisher GAM connection, when Sulvo and Google approval gates are incomplete, then the placement uses native GPT for the publisher's original unit and makes no Sulvo production-demand request.
- AE2. **Approved placement cutover:** Given a locked, valid workspace and all approval gates ready, when activation completes, then the same placement identifier resolves to Sulvo-live mode and the mapped GAM unit is available through isolated passback behavior.
- AE3. **Expired OAuth during review:** Given a workspace waiting for Google, when provider access expires, then the workspace becomes reconnect-required, stays backup-only where safe, and creates no partial production inventory.
- AE4. **Unsupported complex tag:** Given a unit whose targeting or runtime behavior cannot be preserved, when compatibility validation runs, then the original tag remains untouched and the checklist explains why automatic replacement is unavailable.
- AE5. **Repeated activation event:** Given an activation event that has already partially or fully run, when the event is delivered again, then the system resumes or no-ops without duplicating production or external records.
- AE6. **Post-approval validation regression:** Given Google approval but a missing installed container or failed ownership check, when activation revalidates, then serving remains backup-only and the publisher receives the failed next action.

### Success Criteria

- Compatible publishers can reach Google review with their intended placements installed and their existing authorized demand still serving.
- A successful approval requires no second publisher code deployment to start Sulvo serving.
- Pre-approval traffic generates no Sulvo production-demand request and no per-impression onboarding API load.
- Repeated commands, status events, and activation retries produce no duplicate production records.
- MCP, CLI, and web surfaces identify the same current stage and next action for a workspace.
- Unsupported integrations are identified before replacement and never silently degraded.
- Operators can return a live placement to backup-only mode through configuration.

### Scope Boundaries

**Included**

- Public audit through post-activation smoke verification.
- Verified-account workspaces for one or more publisher domains within enforced quotas.
- Native GAM and AdSense backup serving for compatible display and fluid placements.
- Stable placement identifiers, automatic promotion, recovery, and backup-only rollback.
- Status and guided recovery through MCP, CLI, and web clients.

**Deferred for later**

- Automatic replacement of AdSense Auto Ads, AMP, video, roadblocks, companion ads, custom Prebid coordination, and integrations whose runtime behavior cannot be preserved safely in the first compatibility matrix.
- Automatic optimization or remapping after activation beyond maintaining the publisher-approved fallback.
- Anonymous persisted setup or anonymous OAuth connections.

**Outside this product's identity**

- Serving Sulvo demand before approvals are complete.
- Using MCP or CLI as a database, approval authority, or provider credential store.
- Bypassing Google, AdSense, consent, ownership, or publisher-account eligibility rules.

### Dependencies and Assumptions

- The publisher's imported GAM or AdSense unit is already authorized to serve on the site independently of Sulvo MCM approval.
- The signup and account systems can expose verified identity to the onboarding backend without gating the public audit.
- Current GAM and AdSense OAuth imports can be extended to produce the compatibility information needed by the workspace.
- New Bruce can provide authoritative account and site readiness changes to the activation orchestrator.
- The Sulvo AdServer can add backup-only placement resolution without routing pre-approval traffic through the production auction.
- Edge configuration can support bounded caching, explicit versions, rapid activation, and operational rollback.

### Deferred to Planning

- Define the first supported compatibility matrix and the exact evidence required to classify a placement as automatic, review-required, or unsupported.
- Choose the workspace revision, placement-resolution, event-delivery, and promotion boundaries that preserve idempotency across the affected repositories.
- Determine how native GPT bridge slots coordinate with existing page-level GPT, SRA, targeting, lazy loading, refresh, and consent configuration.
- Plan migration or selective reuse of the held-inventory prototype without carrying its stale branch history or provisional production-record model forward.
- Set concrete quotas, retention periods, cache lifetimes, timeouts, retry limits, and activation service objectives.

### Sources and Research

- `github/publisher-revenue-audit-mcp` documents pre-approval preparation but does not add the required MCP or CLI workflow.
- `github/surge-back` prototypes held inventory, serving gates, delayed activation, and approval-aware tests.
- `github/surge-front` prototypes staged inventory creation and pending-approval user messaging.
- Current `surge-back`, `surge-front`, `new-bruce`, and `adserver_v2` contain provider imports, traditional campaign mappings, Google status synchronization, and native/passback renderers that planning should reuse selectively.
- Google Publisher Tag documentation defines normal GPT slot behavior, page-level configuration, and isolated passback requirements: https://developers.google.com/publisher-tag/guides/get-started and https://developers.google.com/publisher-tag/guides/passback-tags
- Google documents MCM readiness and site readiness as separate serving gates: https://support.google.com/admanager/answer/9728004 and https://support.google.com/admanager/answer/10111490
- Google requires an AdSense site to be ready before it can serve AdSense ads: https://support.google.com/adsense/answer/12131223

---

## Planning Contract

**Product Contract preservation:** Product Contract unchanged. The implementation decisions below resolve the planning questions without changing R1-R33.

### Key Technical Decisions

| ID | Decision | Rationale |
|---|---|---|
| KTD1 | `surge-back` owns activation workspaces, revisions, readiness, and promotion state. | MCP, CLI, Surge Front, and New Bruce must converge on one durable state rather than maintaining client-specific onboarding state. |
| KTD2 | Verified pending accounts receive narrowly scoped connector authorization through browser authorization-code + PKCE. | Existing API keys are approval-oriented and unsuitable for pre-approval setup. Public audit/signup stay anonymous, while onboarding gains `onboarding:read` and `onboarding:write` without weakening report or inventory gates. |
| KTD3 | Hosted MCP uses per-tool step-up authorization; CLI uses a loopback redirect with a device-code fallback. | Public and protected MCP tools can coexist, and native CLI clients should not collect or persist Sulvo passwords. Tokens must be audience-bound, short lived, refresh-rotated, and stored using each client's secure credential facility. |
| KTD4 | Workspace metadata, immutable revisions, and idempotency events use separate collections. | Bounded immutable snapshots avoid oversized mutable documents, preserve the exact submitted revision, and give retries a durable deduplication boundary. Production `domains`, `ads`, and `traditional_campaigns` remain absent until activation. |
| KTD5 | Journey state is derived from orthogonal readiness dimensions. | Account, email, provider, mapping, installation, ownership, MCM, site, preflight, and activation can change independently. A derived `nextAction` avoids contradictory client logic and a brittle all-purpose status enum. |
| KTD6 | Pre-approval serving uses a dedicated backup-only loader selected from the existing domain KV path. | The current loader starts Sulvo implementation, prefetch, and auction behavior. A small bridge bundle can serve publisher-owned GAM or AdSense without invoking Sulvo demand or adding a per-impression backend dependency. |
| KTD7 | Native GPT is used before activation; isolated GPT passback is used only after Sulvo becomes primary. | Normal page-level GPT preserves the publisher's authorized demand context before approval. Google requires passback tags to be isolated in an iframe when they become third-party fallback demand. |
| KTD8 | Compatibility is conservative and evidence based. | Standard display/fluid GAM and supported native AdSense can be automated when size, runtime, targeting, consent, and layout behavior are reproducible. Anything ambiguous remains on the original tag and is labeled review-required or unsupported. |
| KTD9 | New Bruce emits idempotent authoritative readiness events; it does not provision staged inventory. | Google polling belongs in New Bruce, while promotion ownership belongs in Surge. Existing direct provisioning remains as a legacy path only for accounts without an activation workspace. |
| KTD10 | Activation is a checkpointed saga with compensating rollback, not one distributed transaction. | Mongo, Google, Cloudflare KV, and live traffic cannot commit atomically. Durable checkpoints and operation keys make retries resumable and let operations force `backup_only` without a publisher deployment. |
| KTD11 | Smoke verification combines active configuration checks, server-observed serving events, and first-page telemetry. | An HTTP check proves tag/config reachability, while an AdServer-side event plus correlated browser outcome proves the selected mode reached a real page. No-traffic sites report `pending_traffic` rather than a false success. Smoke evidence never grants approval or triggers promotion. |
| KTD12 | The public npm package remains an adapter. | Public schemas, command parsing, and API clients may ship, but audit tests, recommendation scoring, provider eligibility rules, and activation policy remain hosted in private services. |

### High-Level Architecture

```mermaid
flowchart TB
  Client["MCP, CLI, or Surge Front"] -->|"public audit/signup"| MCP["Publisher Revenue MCP"]
  Client -->|"PKCE connector authorization"| Auth["Sulvo connector authorization"]
  Auth --> Back["Surge onboarding API"]
  MCP -->|"scoped subject call"| Back
  Back --> Workspaces["Activation workspaces and revisions"]
  Back --> Providers["GAM and AdSense provider services"]
  Back --> Queue["Preflight and activation jobs"]
  Bruce["New Bruce Google synchronizers"] -->|"idempotent readiness events"| Back
  Back -->|"versioned backup_only or sulvo_live config"| KV["Cloudflare domain KV"]
  KV --> Loader["AdServer loader selector"]
  Loader --> Bridge["Backup-only GPT or AdSense bridge"]
  Loader --> Live["Sulvo live implementation"]
  Queue --> Prod["Production domains, ads, and traditional campaigns"]
  Bridge -->|"first-page telemetry"| Queue
  Live -->|"first-page telemetry"| Queue
```

### Authorization Design

```mermaid
sequenceDiagram
  participant C as MCP client or CLI
  participant M as Hosted MCP resource
  participant A as Sulvo connector authorization
  participant S as Surge onboarding API

  C->>M: Call protected onboarding tool
  M-->>C: 401 plus protected-resource metadata and required scope
  C->>A: Authorization code request with PKCE and audience
  A->>A: Existing Sulvo login, verified-email check, consent
  A-->>C: Single-use authorization code
  C->>A: Code plus verifier
  A-->>C: Audience-bound access and rotating refresh token
  C->>M: Retry with MCP audience token
  M->>A: Validate token or introspect cached grant
  M->>S: Service-authenticated request carrying validated subject and scopes
  S-->>M: Workspace result
  M-->>C: Tool result
```

The hosted MCP must not pass its bearer token through to Surge. It validates the MCP-audience token, then calls Surge with service authentication plus a signed, short-lived subject assertion. The CLI requests a Surge-onboarding audience directly. Existing API-key report and inventory routes remain unchanged and approval-gated.

Surge prefers OAuth Client ID Metadata Documents for general MCP clients and uses a preregistered public client for the Sulvo CLI. Any compatibility DCR endpoint is rate-limited, validates exact HTTPS or loopback redirects, issues no client secret to public clients, and bounds registration metadata. Authorization requests use state, PKCE S256, explicit consent, clickjacking protections, and no open return URL. MCP-to-Surge subject assertions carry issuer, audience, subject, scopes, expiry, and single-use `jti`, live for at most 60 seconds, and are rejected on replay.

### Workspace Model

- `activation_workspaces` stores account/domain ownership, stable placement IDs, draft pointer, locked revision pointer, readiness dimensions, derived journey stage, `nextAction`, retention timestamps, and optimistic concurrency version.
- `activation_workspace_revisions` stores immutable normalized snapshots of imported provider references, recommendations accepted by the publisher, placements, fallback mappings, installation expectations, and compatibility evidence.
- `activation_events` stores provider-sync, preflight, readiness, promotion, rollback, and smoke events with a unique idempotency key and checkpoint result.
- Provider OAuth credentials remain on the encrypted user/provider boundary already used by Surge. Revisions store provider object identifiers and safe rendering attributes, never refresh tokens or authorization codes.
- Stable placement IDs are generated once from cryptographic random identifiers, are independent of production ad roots, and survive revision and promotion. Human-readable names are metadata, not routing keys.

### Readiness Model

The API returns raw readiness dimensions and one backend-derived `journeyStage` plus `nextAction`. Clients render those values and do not reimplement ordering.

| Dimension | Ready evidence | Invalidating events |
|---|---|---|
| Identity | Account exists and at least one owner email is verified | Email or account suspension |
| Provider | GAM or AdSense grant is valid and latest bounded sync completed | Revocation, expiry, network/client mismatch |
| Plan | Locked revision has at least one compatible placement and every compatible display placement has a backup mapping | New draft revision, deleted provider unit |
| Installation | Expected head tag and every stable container are observed for the locked revision | Revision change, missing or duplicate container |
| Preflight | Full preflight passed against the locked revision and is within its validity window | Revision, provider, installation, or ownership change |
| Ownership | Required ads.txt lines and inert head tag are verified | ads.txt regression or head-tag mismatch |
| Google | Sulvo account, MCM relationship, and site are authoritative-ready | New Bruce reports pending, rejected, or revoked |
| Activation | Promotion checkpoints complete, KV is `sulvo_live`, and smoke verification passes | Rollback or failed live verification |

### Compatibility Matrix

| Classification | First-release criteria | Journey behavior |
|---|---|---|
| Automatic | Standard display or fluid GAM unit with an exact authorized path and reproducible sizes, or a supported AdSense display/in-article/in-feed/multiplex unit with allowlisted attributes; no detected custom refresh, roadblock, companion, video, AMP, Auto Ads, or custom Prebid dependency. | Generate stable container and bridge configuration; include in automatic preflight. |
| Review required | Page-level GPT targeting, SRA ordering, lazy loading, refresh, responsive size mapping, consent wiring, or layout behavior exists but can potentially be represented by the bridge contract. | Keep the original tag live until a reviewer or explicit publisher confirmation supplies the missing runtime contract. |
| Unsupported | AMP, video, interstitial, roadblock/companion, AdSense Auto Ads, custom Prebid ownership, non-reproducible dynamic targeting, or any provider unit that cannot be proven authorized for the site. | Do not generate replacement code; explain the unsupported behavior and leave the original integration untouched. |

The classifier records evidence and reason codes. It must never upgrade a placement based only on a model recommendation or a publisher's desire to proceed.

### Bridge and Cutover Contract

- The inert Sulvo head tag identifies the domain and loads `/up.js`; it carries no provider secret or activation decision.
- `loader-selector` reads a bounded, versioned domain configuration from `DOMAIN_CONFIGS`. During onboarding it selects `up.bridge.js`, prepends only safe placement configuration, and uses a two-minute browser cache. A successful mode change purges the domain loader URL; cache expiry is the fallback.
- `up.bridge.js` does not load the Sulvo implementation bundle, prefetch ads, call `/a` or `/p4`, initialize bidders, create Sulvo GAM slots, or emit production impression requests.
- For GAM, the bridge adopts `window.googletag`, loads GPT only when no GPT script or load promise exists, defines each bridge-owned slot once, preserves declared page-level settings, and uses the original imported ad-unit path. It rejects duplicate element IDs, duplicate slot paths where unsafe, and incompatible SRA/refresh ownership.
- Each GAM mapping declares `gptOwnership` (`publisher` or `bridge`) and `serviceEnablement` (`publisher` or `bridge`). Automatic replacement is allowed only when one owner can be proven for the GPT script, slot definition, `enableServices`, display, refresh, and SRA batch. Unknown or mixed ownership is review-required; the bridge does not claim to preserve page settings it cannot observe or represent.
- For AdSense, the bridge reuses the allowlisted native renderer attributes and one page-level `adsbygoogle.js` load per client. Consent behavior follows the existing `ExternalAdsenseAd` protections without exposing private campaign scoring.
- `sulvo_live` is an explicit server-published mode containing the locked revision hash and activation epoch. Missing, malformed, stale, or unverified config resolves to `backup_only`; the browser never infers activation from account or Google state.
- The KV value uses a canonical envelope containing schema version, key ID, issued/expiry timestamps, mode, revision hash, activation epoch, and payload signature. The worker verifies the envelope with a rotated secret binding before prepending browser configuration; unknown keys, bad signatures, expired envelopes, and rollback epochs fail closed.
- After activation, normal Sulvo loading resumes. A mapped GAM unit enters the existing isolated `ExternalGamAd` passback path only when selected as fallback in the Sulvo waterfall. The native bridge slot is disposed before live initialization so the same container cannot double request.
- A rollback prevents new live initialization immediately after cache purge and takes full effect on the next page load. It does not attempt to tear down and reconstruct already-rendered slots in place on an active pageview.

### Promotion Sequence

```mermaid
sequenceDiagram
  participant B as New Bruce
  participant S as Surge activation orchestrator
  participant M as MongoDB
  participant G as Google work
  participant K as Cloudflare KV
  participant P as Publisher page

  B->>S: Readiness event with eventId and observedAt
  S->>M: Upsert event and acquire workspace lease
  S->>S: Revalidate locked revision and every readiness dimension
  S->>M: Create or reconcile domain, ads, and fallback campaigns by operation key
  S->>G: Reconcile required external records by operation key
  S->>K: Publish sulvo_live revision hash and activation epoch
  S->>K: Purge domain loader cache
  S->>P: Active reachability/config probe
  P-->>S: First live page telemetry
  S->>M: Mark verified live or precise remediation state
```

### Capacity and Retention Defaults

Defaults are configuration, enforced in API validation and job admission, and may be lowered per environment before rollout:

- Maximum 10 non-expired domain workspaces per account and exactly one active workspace per account/domain.
- Maximum 50 placements per revision, 100 retained immutable revisions per workspace, and a 256 KiB normalized revision payload.
- Maximum one provider sync in flight per account/provider, one user-triggered sync per five minutes, and ten full preflights per account per hour.
- Maximum one activation lease per workspace, five automatic activation attempts with exponential backoff capped at 30 minutes, and manual retry thereafter.
- Draft workspaces expire after 90 inactive days. Abandoned/expired workspace payloads are deleted after 30 additional days; minimal audit events retain the existing operational retention policy.
- Public edge configuration is limited to the fields needed to render the mapped provider unit and capped at 256 KiB per domain. Publishing fails closed when the cap is exceeded.

### Sequencing and Branch Boundaries

- Implement U1-U3 first in isolated worktrees based on `surge-back` `origin/master`.
- Implement U4 in an isolated `adserver_v2` worktree based on `origin/prototype`, where the external GAM and AdSense renderer work exists. Do not build this unit from the dirty local branch or from `origin/master`.
- Implement U5 in an isolated `new-bruce` worktree based on `origin/master`; do not touch the existing dirty pagination branch.
- Implement U7 on `publisher-revenue-audit-mcp` branch `feature/pre-approval-site-setup` after the Surge API contract is stable.
- Implement U8 in an isolated `surge-front` worktree based on `origin/master`; do not reuse or delete unrelated local `docs/plans/` work.
- Selectively port tests, copy, and behavior from the historical `surge-back` and `surge-front` staged-inventory branches. Do not merge their production-shaped held-record model or stale branch history.

Release in independently reversible vertical slices: foundation in dark mode; read-only workspace/status; GAM backup-only for internal accounts; Google-event shadow comparison; manual promotion canary; automatic GAM activation canary; AdSense backup-only and activation; then MCP/CLI/web cohort expansion. Each slice keeps later behavior disabled behind its own admission flag, so the system does not require all five repos to switch simultaneously.

### Risks and Mitigations

| Risk | Mitigation |
|---|---|
| Backup-only code accidentally invokes Sulvo demand | Separate bundle entrypoint and dependency-deny test; browser network test asserts no Sulvo auction, prefetch, bidder, or production ad endpoints. |
| GPT conflicts with an existing publisher integration | Adopt one global GPT queue, define bridge-owned slots once, classify custom SRA/refresh/targeting as review-required, and test mixed ordering. |
| Stale edge config activates early | Explicit mode, locked revision hash, activation epoch, worker-side schema validation, fail-closed fallback, short onboarding cache, and cache purge. |
| Duplicate promotion creates inventory or Google objects | Unique operation keys, workspace lease, checkpointed saga, reconcile-before-create behavior, and repeated-event tests. |
| OAuth broadens pending-account access | Separate connector scopes and audiences; verified-email and ownership checks; no access to report or production inventory routes. |
| Provider API load grows with interactive edits | Snapshot imports asynchronously, debounce user sync, cache normalized provider inventory, and run full validation only at explicit checkpoints. |
| No traffic prevents immediate render proof | Report `pending_traffic` after active checks, retain backup-only if live behavior is unsafe, and complete verification on the first bounded telemetry event. |
| Public package reveals private commercial logic | Keep policy, scoring, compatibility thresholds, and audit engine in hosted/private services; package only schemas, transport, and presentation-neutral clients. |

---

## Implementation Units

### U1. Pending-account connector authorization

- **Goal:** Let verified but unapproved publishers authorize onboarding access without exposing passwords to MCP/CLI or weakening existing approval gates.
- **Requirements:** R1, R3, R5, R28, R31, R33; F1, F3; AE3.
- **Dependencies:** None.
- **Target repo:** `surge-back`.
- **Files:**
  - `src/endpoints/routes/connector-oauth.js` (new)
  - `src/endpoints/middlewares/has-valid-connector-token.js` (new)
  - `src/services/connector-auth/authorize.js` (new)
  - `src/services/connector-auth/exchange-code.js` (new)
  - `src/services/connector-auth/refresh-token.js` (new)
  - `src/services/connector-auth/validate-token.js` (new)
  - `src/services/connector-auth/device-authorization.js` (new)
  - `src/config/connector-scopes.js` (new)
  - `src/db/schemas/connector-oauth-grants.js` (new)
  - `src/gateways/mongo.js`
  - `src/endpoints/endpoints.js`
  - `specs/endpoints/routes/connector-oauth.spec.js` (new)
  - `specs/endpoints/middlewares/has-valid-connector-token.spec.js` (new)
  - `specs/services/connector-auth/exchange-code.spec.js` (new)
  - `specs/services/connector-auth/refresh-token.spec.js` (new)
  - `specs/services/connector-auth/validate-token.spec.js` (new)
- **Approach:** Add OAuth authorization-server metadata and authorization-code, token, refresh, revocation, and device endpoints dedicated to connector access. Prefer Client ID Metadata Documents for MCP clients, preregister the CLI, and keep any DCR fallback bounded and rate-limited. Reuse the existing authenticated Sulvo session to identify the user, require an owner email with `verified: true`, show explicit scope consent, hash stored refresh/device secrets, rotate refresh tokens, bind access tokens to audience and scope, and expose a service-authenticated short-lived subject assertion path for hosted MCP. Do not add connector scopes to `src/config/api-scopes.js`; existing API-key semantics remain stable.
- **Patterns to follow:** Session identity in `src/services/auth/validate-session.js`; refresh-token invalidation concepts in user sessions; route validation with `celebrate`; API-key scope vocabulary in `src/config/api-scopes.js`; token algorithm allowlists in `src/services/user/api-key/validate-key.js`.
- **Test scenarios:**
  1. A verified limited account completes PKCE authorization for `onboarding:read` and receives an audience-bound token.
  2. An unverified, suspended, non-owner, or mismatched-account user is denied without creating a grant.
  3. A code is single-use, expires, binds exact redirect URI/audience/challenge, and cannot be redeemed by another client.
  4. Refresh rotation invalidates the old token family on reuse and never widens scopes.
  5. Device authorization expires, rate-limits polling, and can be denied from the browser.
  6. Connector tokens cannot reach report or production inventory routes; existing approved API keys retain current behavior.
  7. Open redirects, non-S256 challenges, untrusted client metadata, CSRF state mismatch, clickjacking, subject-assertion replay, and cross-audience use are rejected.
- **Verification:** Targeted endpoint, middleware, and service tests pass; metadata is MCP-compatible; token logs and API responses contain no credential material.

### U2. Durable activation workspace and journey API

- **Goal:** Create the authoritative, bounded, resumable staging model and return the same readiness and next action to every client.
- **Requirements:** R2-R4, R8-R10, R21, R28-R30, R33; F1, F3; AE3-AE6.
- **Dependencies:** U1.
- **Target repo:** `surge-back`.
- **Files:**
  - `src/db/schemas/activation-workspaces.js` (new)
  - `src/db/schemas/activation-workspace-revisions.js` (new)
  - `src/db/schemas/activation-events.js` (new)
  - `contracts/activation-onboarding/v1/workspace.schema.json` (new)
  - `contracts/activation-onboarding/v1/readiness-event.schema.json` (new)
  - `contracts/activation-onboarding/v1/edge-config.schema.json` (new)
  - `src/gateways/mongo.js`
  - `src/endpoints/routes/activation-workspaces.js` (new)
  - `src/endpoints/endpoints.js`
  - `src/services/activation-workspaces/create-workspace.js` (new)
  - `src/services/activation-workspaces/save-revision.js` (new)
  - `src/services/activation-workspaces/lock-revision.js` (new)
  - `src/services/activation-workspaces/get-journey-status.js` (new)
  - `src/services/activation-workspaces/derive-next-action.js` (new)
  - `src/services/activation-workspaces/abandon-workspace.js` (new)
  - `src/services/activation-workspaces/enforce-limits.js` (new)
  - `specs/endpoints/routes/activation-workspaces.spec.js` (new)
  - `specs/services/activation-workspaces/save-revision.spec.js` (new)
  - `specs/services/activation-workspaces/lock-revision.spec.js` (new)
  - `specs/services/activation-workspaces/get-journey-status.spec.js` (new)
  - `specs/services/activation-workspaces/enforce-limits.spec.js` (new)
- **Approach:** Add unique indexes for account/domain and event idempotency, immutable normalized revision snapshots, cryptographically random stable placement IDs, optimistic concurrency through an expected version, and conditional locking of one submitted revision. Define versioned neutral JSON contracts for workspace/status, readiness events, and edge config; consumers pin a contract version and validate fixtures in CI. Return readiness dimensions, reason codes, progress, and one ordered `nextAction` from backend services. Make commands repeatable and return the current resource when an idempotency key has already succeeded.
- **Patterns to follow:** Collection registration in `src/gateways/mongo.js`; JSON schema style in `src/db/schemas/ads.js`; ownership checks in inventory services; `withTransaction` for atomic Mongo-only updates; service error mapping in `src/errors/service-errors.js`.
- **Test scenarios:**
  1. Only a verified account member with connector write scope can create or mutate its domain workspace.
  2. Repeated create/save calls with one idempotency key return the same workspace or revision.
  3. Concurrent saves with a stale expected version return a conflict and preserve the winning revision.
  4. A locked revision is immutable; a later edit creates a new draft and invalidates affected preflight state without changing the lock until resubmission.
  5. Stable placement IDs survive revision changes and promotion mapping.
  6. Domain, placement, revision, payload, rate, and retention limits fail with structured remediation.
  7. `nextAction` ordering is identical for equivalent readiness inputs and never asks users to repeat completed work.
- **Verification:** Schema/index tests, service tests, and route authorization tests pass; no staged request writes production inventory collections.

### U3. Provider import, compatibility, planning, and preflight

- **Goal:** Convert provider inventory and audit findings into a safe, explicit, activation-ready locked revision without re-querying providers on every edit.
- **Requirements:** R2, R5-R8, R10, R16, R19, R21, R29-R32; F1, F3; AE3, AE4, AE6.
- **Dependencies:** U1, U2.
- **Target repo:** `surge-back`.
- **Files:**
  - `src/endpoints/routes/activation-workspaces.js`
  - `src/services/oauth/oauth-provider-handler.js`
  - `src/services/oauth/enqueue-gam-data-sync.js`
  - `src/endpoints/routes/oauth.js`
  - `src/gateways/oauth.js`
  - `src/services/buyers/get-traditional-gam-units.js`
  - `src/services/buyers/get-traditional-adsense-units.js`
  - `src/services/buyers/get-gam-data-readiness.js`
  - `src/services/activation-workspaces/import-provider-units.js` (new)
  - `src/services/activation-workspaces/attach-audit-artifact.js` (new)
  - `src/services/activation-workspaces/classify-provider-unit.js` (new)
  - `src/services/activation-workspaces/build-placement-recommendations.js` (new)
  - `src/services/activation-workspaces/map-placement-backup.js` (new)
  - `src/services/activation-workspaces/run-preflight.js` (new)
  - `src/services/activation-workspaces/verify-installation.js` (new)
  - `src/services/activation-workspaces/verify-ownership.js` (new)
  - `src/services/unblocker/validate-unblocker-head-tag.js`
  - `specs/services/activation-workspaces/import-provider-units.spec.js` (new)
  - `specs/services/activation-workspaces/attach-audit-artifact.spec.js` (new)
  - `specs/services/activation-workspaces/classify-provider-unit.spec.js` (new)
  - `specs/services/activation-workspaces/build-placement-recommendations.spec.js` (new)
  - `specs/services/activation-workspaces/map-placement-backup.spec.js` (new)
  - `specs/services/activation-workspaces/run-preflight.spec.js` (new)
  - `specs/services/activation-workspaces/verify-ownership.spec.js` (new)
  - `specs/services/unblocker/validate-unblocker-head-tag.spec.js`
  - `specs/endpoints/routes/oauth.spec.js` (new)
  - `specs/gateways/oauth.spec.js`
- **Approach:** Snapshot normalized eligible provider inventory after OAuth or explicit refresh, attach compatibility evidence and stable reason codes, and feed only safe facts plus audit finding identifiers into private recommendation policy. The hosted audit service issues an opaque, domain-bound, expiring `auditArtifactId`; after login, Surge resolves it over a service-authenticated path and copies only normalized findings needed by the workspace. Forged, expired, cross-domain, or unavailable artifacts are rejected without blocking a fresh audit. Extend Google OAuth state with a fixed onboarding return route rather than accepting arbitrary return URLs. Let publishers accept, edit, or reject recommendations. Preflight operates on the locked revision and validates provider access, mappings, sizes, installation observations, duplicate ownership, consent/runtime declarations, ads.txt evidence, inert head-tag evidence, and freshness. Reuse existing safe public-domain fetching and head-tag validation, but bind expected proof to the account, domain, and locked revision. Queue provider sync and full preflight jobs; field edits run local schema validation only.
- **Patterns to follow:** Existing GAM readiness and traditional-unit services; `src/services/buyers/save-traditional-campaign.js` validation without writing campaigns yet; immediate sync queuing in `src/services/oauth/oauth-provider-handler.js`; safe domain fetching in `src/utils/domains/fetch-safe-public-url.js`.
- **Test scenarios:**
  1. GAM import includes only active units from the connected network and preserves exact unit path, supported sizes, fluid status, and provider identifier.
  2. AdSense import allowlists only renderer-supported attributes and rejects client/slot mismatches.
  3. Automatic, review-required, and unsupported reason codes match the compatibility matrix, including SRA, refresh, targeting, AMP, video, Auto Ads, and Prebid cases.
  4. Recommendations cannot create a placement without compatible imported sizes and never expose private scoring details.
  5. Every compatible display placement requires one explicit backup mapping before lock/preflight success.
  6. Provider revocation or a changed unit invalidates only affected readiness and directs the user to reconnect or remap.
  7. Repeated sync/preflight requests coalesce under limits and do not fan out provider calls.
  8. Audit artifact attachment accepts one valid matching-domain artifact and rejects forged, expired, replayed cross-account, and cross-domain identifiers.
  9. Google OAuth can return only to the fixed onboarding route and resumes the originating workspace after state validation.
  10. Ownership passes only when both current ads.txt and the inert head tag match the account/domain/locked revision; redirects, private IPs, stale proof, and partial evidence fail with remediation.
- **Verification:** Provider mocks prove bounded calls and normalized snapshots; classifier fixtures cover every first-release matrix row; preflight reason codes remain stable across clients.

### U4. Stable placement bridge and explicit serving modes

- **Goal:** Let installed stable containers serve authorized GAM or AdSense before approval, then switch to Sulvo live without another publisher deployment or duplicate request.
- **Requirements:** R9, R11-R18, R19, R23, R25, R27, R31-R33; F1-F3; AE1-AE4, AE6.
- **Dependencies:** U2, U3.
- **Target repos:** `surge-back`, `adserver_v2` from `origin/prototype`.
- **Files (`surge-back`):**
- `src/services/activation-workspaces/build-edge-placement-config.js` (new)
  - `src/services/activation-workspaces/publish-edge-placement-config.js` (new)
  - `src/gateways/cloudflare-kv.js` (new)
  - `src/config.js`
  - `specs/services/activation-workspaces/build-edge-placement-config.spec.js` (new)
  - `specs/services/activation-workspaces/publish-edge-placement-config.spec.js` (new)
  - `specs/gateways/cloudflare-kv.spec.js` (new)
- **Files (`adserver_v2`):**
  - `src/workers/loader-selector.js`
  - `src/client/main-loader.js`
  - `src/client/main-loader.bridge.js` (new)
  - `config/rollup.loader.google-bridge.config.js` (new)
  - `builder/build-only-frontend.js`
  - `src/common/specs/verify-frontend-implementation-assets.spec.js`
  - `src/client/Bridge/Bridge.js` (new)
  - `src/client/Bridge/NativeGamPlacement.js` (new)
  - `src/client/Bridge/NativeAdsensePlacement.js` (new)
  - `src/workers/helpers/validate-activation-config.js` (new)
  - `src/client/AdProvider/ExternalGam/ExternalGamAd.js`
  - `src/client/AdProvider/ExternalGam/ExternalAdsenseAd.js`
  - `src/client/specs/unit/bridge-loader.spec.js` (new)
  - `src/client/specs/unit/native-gam-placement.spec.js` (new)
  - `src/client/specs/unit/native-adsense-placement.spec.js` (new)
  - `src/client/specs/unit/external-gam-ad.spec.js`
  - `src/client/specs/unit/external-adsense-ad.spec.js`
  - `src/workers/specs/loader-selector/bundle-selection.spec.js`
  - `src/workers/specs/loader-selector/prepended-variables-to-bundle.spec.js`
  - `src/workers/specs/loader-selector/cache-control.spec.js`
  - `src/workers/specs/loader-selector/activation-config.spec.js` (new)
- **Approach:** Publish a signed, versioned domain config containing mode, revision hash, activation epoch, ownership declarations, and bounded safe placement attributes. Extend loader selection with `up.bridge.js`; its dependency graph must exclude the Sulvo implementation, prefetch, auction, bidders, and production ad fetchers. Build a native GAM coordinator around one `window.googletag` queue and one script load, define bridge-owned slots once, and explicitly handle already-enabled services. Reuse safe AdSense renderer primitives without importing waterfall selection. On live transition, dispose bridge ownership before normal Sulvo initialization; retain isolated GAM passback after activation.
- **Patterns to follow:** Domain KV lookup and config prepend in `src/workers/loader-selector.js`; current cache purge/deploy helpers; provider lifecycle tests in `src/client/specs/unit/external-gam-ad.spec.js` and `external-adsense-ad.spec.js`; element ownership in `src/client/AppState.js`; public tag discovery in `src/client/Surge.js`.
- **Test scenarios:**
  1. `backup_only` selects only the bridge bundle and makes zero requests to Sulvo ad, prefetch, bidder, MCM, or production-demand endpoints.
  2. A page with GPT already loading or loaded receives no second GPT script; slots are defined/displayed once in early and late ordering cases.
  3. Every combination of declared GPT/script/service ownership has one owner; unknown, contradictory, custom SRA/refresh/targeting, and late incompatible ownership remain unmodified and report review-required.
  4. Native AdSense loads one script per client, preserves allowlisted attributes and consent behavior, and handles fill/unfill/timeout without duplicate pushes.
  5. Missing, malformed, oversized, stale, or unknown-mode config fails closed to backup-only or no replacement, never Sulvo live.
  6. Cache purge makes a mode change observable; purge failure remains bounded by the two-minute onboarding cache.
  7. Live transition disposes native bridge slots before Sulvo starts and mapped GAM fallback still uses isolated passback iframe behavior.
  8. Rollback from `sulvo_live` to `backup_only` restores the publisher mapping without a site-code change.
  9. Invalid signature, unknown key ID, expired envelope, stale activation epoch, and replay after rollback all fail closed.
- **Verification:** Unit and worker tests pass; built bundle dependency inspection proves forbidden Sulvo modules are absent; browser network traces at desktop/mobile widths prove one provider request per placement and no layout overlap.

### U5. Authoritative Google readiness events

- **Goal:** Feed Surge current MCM/account/site readiness through retry-safe events while preserving legacy behavior for non-workspace accounts.
- **Requirements:** R20-R25, R29, R32, R33; F2, F3; AE3, AE5, AE6.
- **Dependencies:** U2.
- **Target repos:** `new-bruce` from `origin/master`, `surge-back`.
- **Files (`new-bruce`):**
  - `src/tasks/ad-manager/utils/check-am-application-status.js`
  - `src/tasks/ad-manager/utils/check-am-site-status.js`
  - `src/tasks/ad-manager/sync-mcm-accounts-pending-approval-with-db.js`
  - `src/tasks/ad-manager/sync-mcm-approved-accounts-with-db.js`
  - `src/tasks/ad-manager/sync-gam-domains-of-approved-accounts-with-db.js`
  - `src/gateways/surge.js`
  - `src/contracts/activation-readiness-event-v1.js` (new, generated from the canonical schema)
  - `specs/ad-manager/check-am-application-status.spec.js`
  - `specs/ad-manager/sync-accounts-and-domains-statuses.spec.js`
  - `specs/gateways/surge.spec.js`
  - `specs/contracts/activation-readiness-event-v1.spec.js` (new)
- **Files (`surge-back`):**
  - `src/endpoints/routes/internal-api.js`
  - `src/services/activation-workspaces/record-readiness-event.js` (new)
  - `src/services/activation-workspaces/evaluate-activation-readiness.js` (new)
  - `specs/endpoints/routes/internal-api.spec.js`
  - `specs/services/activation-workspaces/record-readiness-event.spec.js` (new)
- **Approach:** Add a shared-auth internal endpoint accepting contract version, event ID, account/domain identity, source object ID, source revision, observed state, source timestamp, and readiness dimensions. New Bruce derives deterministic event IDs from the Google object and observed transition, retries delivery, and stops invoking direct domain/ad creation when an active workspace exists. Surge applies freshness independently per readiness dimension, rejects stale transitions, upserts duplicates, records authoritative state, and queues evaluation. Keep the current direct provisioning behavior for accounts with no workspace until migration is complete.
- **Patterns to follow:** Shared `x-auth` gateway in `src/gateways/surge.js`; internal API middleware and routes; existing account/site synchronization tasks; agenda registration in `src/tasks/ad-manager/setup-agenda.js`.
- **Test scenarios:**
  1. Pending, approved, rejected, and revoked transitions produce complete, timestamped readiness events.
  2. Duplicate delivery is a no-op and an older observation cannot overwrite a newer state.
  3. A newer account observation cannot make an older site observation appear fresh; each readiness dimension advances independently.
  4. A workspace account queues activation evaluation but does not call legacy create-domain-and-ads.
  5. A non-workspace account retains current legacy behavior.
  6. Surge outage causes bounded retry without losing the next scheduled Google synchronization.
  7. Invalid shared auth, unknown contract version, unknown domain/account pairing, and malformed state are rejected and audited.
- **Verification:** New Bruce task/gateway tests and Surge internal-route/event tests pass with repeated and out-of-order fixtures.

### U6. Idempotent promotion, rollback, and smoke verification

- **Goal:** Revalidate and promote one locked workspace exactly once, publish live mode safely, and report a truthful live outcome.
- **Requirements:** R14, R18, R21-R27, R30-R33; F2, F3; AE2, AE3, AE5, AE6.
- **Dependencies:** U3, U4, U5.
- **Target repo:** `surge-back`.
- **Files:**
  - `src/services/activation-workspaces/evaluate-activation-readiness.js`
  - `src/services/activation-workspaces/promote-workspace.js` (new)
  - `src/services/activation-workspaces/promotion-checkpoints.js` (new)
  - `src/services/activation-workspaces/reconcile-production-domain.js` (new)
  - `src/services/activation-workspaces/reconcile-production-placement.js` (new)
  - `src/services/activation-workspaces/reconcile-traditional-campaign.js` (new)
  - `src/services/activation-workspaces/rollback-serving-mode.js` (new)
  - `src/services/activation-workspaces/run-activation-smoke.js` (new)
  - `src/services/inventory/create-ad.js`
  - `src/services/inventory/create-new-domain-request.js`
  - `src/services/buyers/save-traditional-campaign.js`
  - `src/endpoints/routes/activation-workspaces.js`
  - `specs/services/activation-workspaces/promote-workspace.spec.js` (new)
  - `specs/services/activation-workspaces/rollback-serving-mode.spec.js` (new)
  - `specs/services/activation-workspaces/run-activation-smoke.spec.js` (new)
  - `specs/services/inventory/create-ad.approval.spec.js`
- **Approach:** Acquire an expiring workspace lease, re-read all authoritative gates, verify the locked revision hash, and execute named checkpoints that reconcile before create. Store stable-placement-to-production-root mapping after each successful checkpoint. Publish `sulvo_live` only after production records and external work reconcile. Run active tag/config probes, then correlate a server-observed AdServer request with a revision/epoch-bound browser outcome; distinguish `verified_live`, `pending_traffic`, and `activation_failed`. Smoke evidence can report or roll back a bad activation but cannot grant approval or start promotion. Rollback publishes `backup_only` and purges cache before any destructive cleanup; production records may remain disabled for forensic recovery.
- **Patterns to follow:** Existing inventory creation validation, traditional campaign persistence, `withTransaction` for local atomic groups, admin `create-domains-and-ads` behavior as selective reference, and existing Cloudflare cache invalidation helpers.
- **Test scenarios:**
  1. Every approval and readiness gate is revalidated immediately before the first side effect and again before KV publication.
  2. Failure after each checkpoint resumes from recorded results and never duplicates domain, ad, campaign, or Google work.
  3. Concurrent events acquire one lease; an expired lease can be safely reclaimed.
  4. A revision/provider/ownership regression during provisioning stops publication and preserves backup-only serving.
  5. Successful publication followed by failed active probe automatically rolls back; absent traffic becomes `pending_traffic`, not success or failure.
  6. A matching server-observed request plus first-page outcome marks verified live; browser-only, stale, replayed, cross-domain, or mismatched revision/epoch telemetry does not.
  7. Manual rollback is idempotent, audited, and restores bridge mode without deleting evidence.
- **Verification:** Fault-injection tests cover every checkpoint; repeated-event tests prove exactly-once effects; smoke and rollback tests assert edge mode and cache purge ordering.

### U7. MCP and CLI onboarding clients

- **Goal:** Expose the complete backend-owned journey through MCP and CLI while preserving public access and the public/private package boundary.
- **Requirements:** R1-R5, R21-R22, R26, R28-R33; F1-F3; AE1-AE6.
- **Dependencies:** U1-U6.
- **Target repo:** `publisher-revenue-audit-mcp`.
- **Files:**
  - `src/client/onboardingClient.ts` (new)
  - `src/client/connectorAuth.ts` (new)
  - `src/contracts/onboardingV1.ts` (new, generated from the canonical schemas)
  - `src/mcp/http.ts`
  - `src/mcp/server.ts`
  - `src/mcp/publicServer.ts`
  - `src/mcp/sulvoOAuthProvider.ts`
  - `src/cli.ts`
  - `src/publicCli.ts`
  - `src/index.ts`
  - `package.json`
  - `scripts/prepare-public-package.mjs`
  - `scripts/check-public-package.mjs`
  - `src/client/onboardingClient.test.ts` (new)
  - `src/client/connectorAuth.test.ts` (new)
  - `src/contracts/onboardingV1.test.ts` (new)
  - `src/mcp/http.test.ts`
  - `src/mcp/server.test.ts`
  - `src/cli.test.ts`
  - `src/index.test.ts`
  - `scripts/smoke-cli.mjs`
  - `scripts/smoke-mcp.mjs`
- **Approach:** Add presentation-neutral onboarding API helpers and CLI commands for login/logout, start/resume/status/next, provider connection URL, audit attachment, import, recommendations, placement edits, mapping, install instructions, preflight, ownership, submission, rollback, and smoke status. Protect only account-specific tools with scope-aware step-up challenges. Replace API-key-paste OAuth for onboarding with Sulvo browser consent while retaining approved API-key compatibility for existing report/inventory tools. For hosted MCP, inspect `tools/call` before transport dispatch and return an HTTP scope challenge for protected tools while public calls remain anonymous; verify that an existing anonymous session can authorize and retry. CLI loopback login opens the browser; device flow is explicit for headless environments. MCP and CLI display backend `nextAction` and reason codes verbatim, with directional command/tool suggestions but no private scoring or sales policy.
- **Patterns to follow:** Existing signup helpers and timeout/body bounds in `src/signup/accountApplication.ts`; optional hosted auth in `src/mcp/http.ts`; request-level approval gates in `src/mcp/server.ts`; public package allowlist checks; nested CLI help and smoke tests.
- **Test scenarios:**
  1. Audit, checklist, benchmark, and signup commands/tools remain usable without any token.
  2. Calling a protected onboarding MCP tool without scope produces a standards-compatible step-up challenge; Codex, Claude, and other compliant clients can reconnect without server-specific credentials.
  3. CLI loopback and device flows persist no password, rotate refresh tokens, redact credentials, and recover from cancellation/expiry.
  4. Read-only scope cannot mutate; write scope cannot access reports or production inventory before approval.
  5. Repeated start/import/map/preflight commands are idempotent and return the same backend state and next action.
  6. CLI and MCP render identical stage, progress, reason codes, and remediation for the same fixture.
  7. Public package inspection finds no private audit engine, compatibility policy, recommendation thresholds, private tests, or Sulvo activation decision logic.
  8. Existing approved report and inventory CLI/MCP flows remain backward compatible.
- **Verification:** Typecheck, full unit tests, CLI/MCP smoke tests, package-content checks, packed-package install smoke, and multi-client hosted MCP discovery/auth smoke pass.

### U8. Guided Surge journey and controlled rollout

- **Goal:** Deliver one ergonomic web journey and release the cross-repo system through canaries with observable rollback.
- **Requirements:** R2-R5, R19-R21, R26-R30, R32-R33; F1-F3; AE1-AE6.
- **Dependencies:** U1-U7.
- **Target repos:** `surge-front`, plus rollout documentation in each affected repo.
- **Files (`surge-front`):**
  - `src/router/router.js`
  - `src/views/onboarding/RevenueOnboarding.vue` (new)
  - `src/views/onboarding/OnboardingProgress.vue` (new)
  - `src/views/onboarding/ProviderConnection.vue` (new)
  - `src/views/onboarding/PlacementPlanner.vue` (new)
  - `src/views/onboarding/InstallationPreflight.vue` (new)
  - `src/views/onboarding/ApprovalStatus.vue` (new)
  - `src/store/activation-workspace.js` (new)
  - `src/services/activation-workspaces.js` (new)
  - `src/views/dashboard/DashboardWelcome.vue`
  - `src/views/inventory/Inventory.vue`
  - `src/views/buyers/traditional/TraditionalList.vue`
  - `tests/unit/views/onboarding/RevenueOnboarding.spec.js` (new)
  - `tests/unit/store/activation-workspace.spec.js` (new)
- **Files (affected repos):**
  - `docs/runbooks/pre-approval-onboarding-rollout.md` (new per repo where operationally relevant)
- **Approach:** Add one route that resumes the current workspace, shows compact stage progress, presents only the backend-provided next action prominently, and allows review of completed steps without turning each capability into a separate disconnected workflow. Reuse existing provider OAuth UI and inventory/traditional components where their contracts fit, but keep production inventory screens distinct from staged placements. Roll out behind account and domain allowlists: internal test account, synthetic provider fixtures, one low-risk publisher in backup-only, approval/promotion canary, then bounded cohort expansion. Define dashboards/alerts for authorization failures, provider sync latency, preflight outcomes, bridge errors, duplicate-request detection, event lag, activation checkpoints, rollback, and smoke status.
- **Patterns to follow:** Provider connection in `src/views/buyers/traditional/TraditionalList.vue`; inventory forms and stores; limited-account messaging; existing router guards and service wrappers. Historical staged-inventory branches are copy/behavior references only.
- **Test scenarios:**
  1. A pending verified account enters and resumes the correct step without seeing an approval dead end.
  2. Provider OAuth return restores the same workspace and refreshes import status once.
  3. Automatic, review-required, and unsupported placements are visually distinct and unsupported replacements cannot be submitted.
  4. Refreshing, navigating away, or opening two tabs preserves backend-authoritative state and handles version conflicts.
  5. Installation and approval screens show precise evidence, freshness, and remediation without inventing Google status.
  6. Activation failed, pending traffic, verified live, and rollback states each expose the correct safe action.
  7. Mobile and desktop layouts contain no overlapping controls or clipped identifiers.
  8. Canary disable returns selected domains to backup-only and stops new workspace enrollment without breaking existing audit/signup.
- **Verification:** Unit, lint, and production build pass; browser tests cover the full journey at desktop/mobile sizes; staging executes AE1-AE6 with synthetic and one controlled real domain before cohort expansion.

---

## Verification Contract

### Automated Gates

| Repo | Commands | Applies to | Pass signal |
|---|---|---|---|
| `publisher-revenue-audit-mcp` | `npm run typecheck`; `npm test`; `npm run smoke:cli`; `npm run smoke:mcp`; `npm run check:public-package`; `npm audit --audit-level=moderate`; `git diff --check` | U7 and public integration changes | All commands exit 0; package contents and packed install expose only approved adapter files. |
| `surge-back` | `npx jest specs/endpoints/routes/connector-oauth.spec.js specs/services/connector-auth specs/services/activation-workspaces specs/endpoints/routes/activation-workspaces.spec.js specs/endpoints/routes/internal-api.spec.js --runInBand`; `npm run test:affected`; `git diff --check` | U1-U6 | Targeted and affected suites pass with no open handles; schemas/indexes load in test DB. |
| `surge-front` | `npm run test:unit`; `npm run lint`; `npm run build`; `git diff --check` | U8 | Unit suite, lint, and production build exit 0. |
| `new-bruce` | `npx jest specs/ad-manager/check-am-application-status.spec.js specs/ad-manager/sync-accounts-and-domains-statuses.spec.js specs/gateways/surge.spec.js --runInBand --forceExit`; `npm run test:affected`; `git diff --check` | U5 | Targeted and affected suites pass; duplicate/out-of-order event fixtures are green. |
| `adserver_v2` | `npm test`; `npm run build`; `git diff --check` | U4 | Client, worker, server, and build checks pass from an `origin/prototype` worktree. |

### Contract and Security Gates

- In target repo `surge-back`, keep canonical versioned JSON schemas and fixtures at `contracts/activation-onboarding/v1/`. Commit generated validators/types in consumer repos with the canonical source hash and fail CI when the pinned version/hash or fixture results drift; do not maintain handwritten parallel schemas.
- Verify MCP protected-resource metadata, authorization-server metadata, PKCE S256, exact redirect matching, audience validation, scope challenge, refresh rotation, revocation, and device polling behavior against the supported protocol revision.
- Run authorization matrix tests for anonymous, verified-pending read, verified-pending write, approved read, approved inventory write, suspended, cross-account, and service identities.
- Run secret scanning on logs, fixtures, package tarballs, edge config, MCP output, CLI output, and browser payloads. Provider tokens, auth codes, passwords, refresh tokens, internal service credentials, and private recommendation evidence must not appear.
- Run dependency and bundle inspection proving `up.bridge.js` cannot import the Sulvo auction, bidder, prefetch, production ad-fetch, or private recommendation modules.
- Fuzz or property-test workspace normalization, optimistic concurrency, idempotency keys, event ordering, mode parsing, and edge-config size limits.

### Staging Journey Gates

1. Run a public audit and create a prioritized checklist without authentication.
2. Create and verify a limited account, authorize connector scopes, and confirm report/inventory APIs remain blocked.
3. Connect GAM, import a synthetic compatible display/fluid unit, map it, install stable containers, and verify native page-level GPT backup-only serving with no Sulvo demand request.
4. Repeat with each supported AdSense native format and consent posture.
5. Exercise review-required and unsupported fixtures and confirm the original tag remains untouched.
6. Pass preflight and ownership checks, then replay pending, approved, duplicate, stale, revoked, and rejected Google events.
7. Fault each promotion checkpoint, retry, and prove one production record/external object per operation key.
8. Activate a canary domain, verify cache purge, one bridge-to-live transition, isolated GAM passback fallback, and matching first-page telemetry.
9. Roll the same domain back to backup-only and confirm no publisher deployment or duplicate request is required.
10. Repeat the status/next-action checks through Surge Front, CLI, hosted MCP in Codex, and at least one non-OpenAI MCP client such as Claude Desktop.

### Production Release Gates

- Deploy database schema/index support before exposing write routes.
- Deploy connector auth and read-only workspace status before mutation, provider sync, or bridge enrollment.
- Deploy AdServer bridge code before publishing any `backup_only` workspace configuration.
- Deploy New Bruce event delivery before enabling automatic activation; initially shadow events against legacy behavior and compare states.
- Require an internal account and one allowlisted low-risk domain to complete AE1-AE6 before cohort expansion.
- Keep new workspace enrollment, bridge selection, automatic activation, and per-domain serving mode under independent kill switches.
- Define an operator command or admin action that publishes `backup_only`, purges cache, and records the reason without waiting for the normal activation queue.

### Observability and SLOs

- Connector authorization success/failure by reason, without user credentials.
- Provider sync queue age, provider API calls, normalized unit count, and compatibility result counts.
- Workspace revision conflicts, quota rejection, preflight duration, and failed readiness dimensions.
- New Bruce event delivery lag, duplicate/stale counts, and Surge acceptance failures.
- Activation lease age, checkpoint duration/retry, edge publication/purge result, rollback count, and final smoke state.
- Bridge bundle errors, config validation failures, duplicate slot/request detections, provider fill outcome, and forbidden Sulvo-demand request sentinel.
- Target p95: workspace reads under 500 ms excluding queued work; provider/preflight request admission under 1 s; readiness event accepted under 2 s; mode publication plus successful purge observable under 2 minutes. Provider sync, Google review, and first-traffic verification are reported separately and are not hidden inside these SLOs.

---

## Definition of Done

- R1-R33 and AE1-AE6 have automated or named staging evidence, with no requirement left to client-specific interpretation.
- Anonymous audit, checklist, benchmark, account application, and signup remain usable without API key or OAuth.
- Verified pending users can save and resume onboarding through scoped authorization, but cannot access approval-gated reports, production inventory, or Sulvo demand generation.
- One backend workspace and locked immutable revision drive identical journey stage, progress, reason codes, and next action across Surge Front, CLI, and MCP.
- Compatible GAM backup-only placements use one normal page-level GPT context and the publisher's exact authorized path. Compatible AdSense placements use supported native attributes and one script load.
- Backup-only browser and network tests prove no Sulvo auction, MCM, bidder, premium, tagless, interstitial, prefetch, or production-demand request.
- Unsupported and review-required integrations remain on their original tags and cannot be silently submitted as automatic replacements.
- New Bruce readiness events are authenticated, idempotent, ordered, observable, and no longer directly provision workspace accounts.
- Repeated, concurrent, interrupted, and fault-injected activation attempts create no duplicate local or external records and can resume from durable checkpoints.
- `sulvo_live` is published only after all gates revalidate; rollback to `backup_only` is independently operable and requires no publisher code deployment.
- Smoke verification distinguishes active-check failure, pending traffic, and verified live using revision/epoch-bound evidence.
- Quotas, retention, rate limits, cache bounds, payload limits, optimistic concurrency, leases, and kill switches are enforced and documented operationally.
- OAuth/provider credentials and private audit, compatibility, recommendation, and commercial policy remain absent from public package contents, edge configuration, logs, MCP/CLI output, and browser bundles.
- All repository commands in the Verification Contract pass from clean isolated worktrees based on the specified branches.
- Production rollout completes the internal and allowlisted canaries, alerting is live, rollback is rehearsed, and cohort expansion is explicitly approved.
- Historical held-inventory experiments are either deleted or documented as superseded; no abandoned routes, flags, collections, jobs, or duplicate user journeys remain.
