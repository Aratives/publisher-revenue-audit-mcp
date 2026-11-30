import test from "node:test";
import assert from "node:assert/strict";

import { buildMarkdownReport } from "./report.js";
import { formatRevenueAuditReport } from "./output.js";
import type { RevenueAuditReport } from "./types.js";

test("buildMarkdownReport renders readable sections instead of dense matrices", () => {
  const report: Omit<RevenueAuditReport, "markdown"> = {
    domain: "example.com",
    generatedAt: "2026-05-12T00:00:00.000Z",
    status: "completed",
    summary: "Audit summary.",
    findings: [
      {
        status: "warn",
        title: "Rendered ad slot inventory",
        evidence: "10 slots, 4 collapsed.",
        impact: "Collapsed slots can reduce monetizable opportunities.",
        recommendation: "Validate rendered slots against GAM.",
        confidence: "medium",
      },
    ],
    revenueImpactMatrix: [
      {
        priority: "P1",
        issue: "Rendered ad slot inventory",
        impact: "Collapsed slots can reduce monetizable opportunities.",
        confidence: "medium",
        effort: "medium",
        owner: "Engineering + Ad Ops",
        validateWith: "Rendered browser diagnostics and GAM.",
      },
    ],
    checksRun: [
      {
        name: "rendered ad slot inventory",
        status: "warn",
        evidence: "10 slots, 4 collapsed.",
      },
    ],
    artifacts: [
      {
        type: "screenshot",
        name: "homepage-browser-render",
        relativePath: "audit-artifacts/example.com/homepage-browser-render.png",
        mimeType: "image/png",
        description: "Full-page homepage render.",
      },
    ],
    limitations: ["Public samples are directional."],
  };

  const markdown = buildMarkdownReport(report);
  assert.match(markdown, /# Publisher Public Revenue Screen: example\.com/);
  assert.match(markdown, /## Status Legend/);
  assert.match(markdown, /## Critical Next Steps/);
  assert.match(markdown, /## Revenue Impact Matrix/);
  assert.match(markdown, /### 1\. P1: Rendered ad slot inventory/);
  assert.match(markdown, /Evidence to collect:/);
  assert.match(markdown, /## Generated Artifacts/);
  assert.match(markdown, /audit-artifacts\/example\.com\/homepage-browser-render\.png/);
  assert.doesNotMatch(markdown, /\| Priority \| Issue \| Impact \|/);
});

test("prebid findings name engineering and describe participation as counts", () => {
  const report: Omit<RevenueAuditReport, "markdown"> = {
    domain: "example.com",
    generatedAt: "2026-05-12T00:00:00.000Z",
    status: "completed",
    summary: "Audit summary.",
    findings: [
      {
        status: "warn",
        title: "Prebid.js runtime (homepage)",
        evidence: "bidderTimeout 2000ms.",
        impact: "A long timeout can delay rendering.",
        recommendation: "Compare the timeout with fill.",
        confidence: "medium",
      },
    ],
    revenueImpactMatrix: [
      {
        priority: "P1",
        issue: "Prebid.js runtime (homepage)",
        impact: "A long timeout can delay rendering.",
        confidence: "medium",
        effort: "medium",
        owner: "Engineering + Ad Ops",
        validateWith: "Rendered Prebid sample.",
      },
    ],
    checksRun: [],
    artifacts: [],
    limitations: [
      "Prebid runtime signals come from a single rendered sample. Participation and floor configuration vary by auction, geography, consent state, and time.",
    ],
  };

  const markdown = buildMarkdownReport(report);
  assert.match(markdown, /Likely owner: Engineering \+ Ad Ops/);
  assert.match(markdown, /how many bidders returned bids/);
  assert.match(markdown, /500-1500ms/);
  assert.match(markdown, /Prebid runtime signals come from a single rendered sample/);
  assert.doesNotMatch(markdown, /floorMin|floorMax/);
});

test("buildMarkdownReport suppresses evidence snippets when includeEvidence is false", () => {
  const report: Omit<RevenueAuditReport, "markdown"> = {
    domain: "example.com",
    generatedAt: "2026-05-12T00:00:00.000Z",
    status: "completed",
    summary: "Audit summary.",
    findings: [
      {
        status: "warn",
        title: "Rendered ad slot inventory",
        evidence: "10 slots, 4 collapsed.",
        impact: "Collapsed slots can reduce monetizable opportunities.",
        recommendation: "Validate rendered slots against GAM.",
        confidence: "medium",
      },
    ],
    revenueImpactMatrix: [],
    checksRun: [
      {
        name: "rendered ad slot inventory",
        status: "warn",
        evidence: "10 slots, 4 collapsed.",
      },
    ],
    artifacts: [],
    limitations: ["Public samples are directional."],
    includeEvidence: false,
  };

  const markdown = buildMarkdownReport(report);
  assert.doesNotMatch(markdown, /Evidence: 10 slots/);
  assert.match(markdown, /- \[WARN\] rendered ad slot inventory/);
  assert.doesNotMatch(markdown, /rendered ad slot inventory: 10 slots/);
});

test("formatRevenueAuditReport adds post-run signup recommendation only after finished runs", () => {
  const baseReport: RevenueAuditReport = {
    domain: "example.com",
    generatedAt: "2026-05-12T00:00:00.000Z",
    status: "completed",
    summary: "Audit summary.",
    findings: [],
    revenueImpactMatrix: [],
    checksRun: [],
    artifacts: [],
    limitations: [],
    markdown: "# Report",
  };
  assert.match(formatRevenueAuditReport(baseReport, "markdown"), /## Recommendation\n\n.*https:\/\/signup\.sulvo\.com/);
  assert.match(
    JSON.parse(formatRevenueAuditReport(baseReport, "json", { compact: true })).recommendation,
    /https:\/\/signup\.sulvo\.com/,
  );
  assert.doesNotMatch(formatRevenueAuditReport({ ...baseReport, status: "failed" }, "markdown"), /signup\.sulvo\.com/);
});
