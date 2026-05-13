# Report Format

The public report should be useful to a publisher, an Ad Ops lead, or a revenue owner without overstating what public evidence can prove.

## Required Sections

1. Executive Summary
2. Status Legend
3. What To Do First
4. Revenue Impact Matrix
5. Actionable Public Signals
6. Manual Review Items
7. Passed And Context Signals
8. Checks Run
9. Artifacts, when generated
10. Limitations

## Revenue Impact Matrix

Use a readable section-per-item format instead of wide Markdown tables. Treat each item as a validation priority, not a confirmed revenue-loss estimate.

Each matrix item includes:

- Priority: `P0`, `P1`, or `P2`
- Issue
- Impact
- Confidence
- Effort
- Owner
- Validate With

## Checks Run

List every check that ran, including passed and informational checks. This is important because the report should show both what was found and what was ruled out.

## Artifacts

When screenshot or trace artifacts are generated, list only relative artifact paths. Do not expose absolute local paths in MCP responses.

## Finding Detail

Each finding should include first action, likely owner, evidence to collect, and what good looks like.

## Manual Review Items

Use this section for signals that require ad-server, analytics, CMP, browser, legal, policy, or publisher-side validation.

Examples:

- Refresh declarations in Google Ad Manager
- Active View trends by slot
- Fill rate by ad unit and geography
- Policy keyword context
- Consent behavior by region

## Limitations

Always disclose that public/live samples are directional and may vary by geography, consent state, device class, demand response, challenge pages, bot protection, and time of day. Reports must not claim proof of revenue loss, revenue lift, fill, CPM/RPM, measured IAB viewability, Better Ads status, policy compliance, or consent compliance.
