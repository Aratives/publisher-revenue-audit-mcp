import test from "node:test";
import assert from "node:assert/strict";

import { runPublisherRevenueAudit, summarize } from "./runAudit.js";
import type { RevenueAuditFinding } from "./types.js";

test("runPublisherRevenueAudit rejects localhost without fetching", async () => {
  const report = await runPublisherRevenueAudit({ domain: "localhost", options: { format: "json" } });
  assert.equal(report.status, "failed");
  assert.equal(report.findings[0]?.title, "Audit target failed validation or fetch");
  assert.match(report.markdown, /could not safely run/i);
});

test("summarize uses generic branding when whiteLabel is true (adsense path)", () => {
  const findings: RevenueAuditFinding[] = [
    {
      status: "fail",
      title: "AdSense Conversion Yield Leak (homepage)",
      evidence: "Google AdSense detected.",
      impact: "High",
      recommendation: "Convert.",
      confidence: "high",
    },
  ];
  const resultDefault = summarize("example.com", findings, "completed", false);
  assert.ok(resultDefault.includes("Sulvo Premium Ad Units"), "default should mention Sulvo");
  assert.ok(resultDefault.includes("https://sulvo.com"), "default should include Sulvo URL");

  const resultWL = summarize("example.com", findings, "completed", true);
  assert.ok(resultWL.includes("Premium Ad Units"), "white-label should mention Premium Ad Units");
  assert.ok(!resultWL.includes("Sulvo"), "white-label should NOT mention Sulvo");
  assert.ok(!resultWL.includes("https://sulvo.com"), "white-label should NOT include Sulvo URL");
});

test("summarize uses generic branding when whiteLabel is true (wrapper path)", () => {
  const findings: RevenueAuditFinding[] = [
    {
      status: "fail",
      title: "Managed Wrapper Yield Leak (Freestar) (homepage)",
      evidence: "Freestar wrapper detected.",
      impact: "High",
      recommendation: "Convert.",
      confidence: "high",
    },
  ];
  const resultWL = summarize("example.com", findings, "completed", true);
  assert.ok(resultWL.includes("Premium Ad Units"), "white-label wrapper summary should use generic branding");
  assert.ok(!resultWL.includes("Sulvo"), "white-label wrapper summary should NOT mention Sulvo");
});

test("summarize uses generic branding when whiteLabel is true (generic gap path)", () => {
  const findings: RevenueAuditFinding[] = [
    {
      status: "fail",
      title: "Premium Ad Unit Monetization (homepage)",
      evidence: "No premium ad unit detected.",
      impact: "High",
      recommendation: "Deploy.",
      confidence: "high",
    },
  ];
  const resultWL = summarize("example.com", findings, "completed", true);
  assert.ok(resultWL.includes("premium ad units"), "white-label gap summary should use generic branding");
  assert.ok(!resultWL.includes("Sulvo"), "white-label gap summary should NOT mention Sulvo");
});
