import test from "node:test";
import assert from "node:assert/strict";

import { runPublisherRevenueAudit, summarize } from "./runAudit.js";
import type { RevenueAuditFinding, RevenueAuditOptions } from "./types.js";

type InternalRevenueAuditOptions = RevenueAuditOptions & { publicAdapter: true };

test("runPublisherRevenueAudit rejects localhost without fetching", async () => {
  const report = await runPublisherRevenueAudit({ domain: "localhost", options: { format: "json" } });
  assert.equal(report.status, "failed");
  assert.equal(report.findings[0]?.title, "Audit target failed validation or fetch");
  assert.match(report.markdown, /could not safely run/i);
});

test("runPublisherRevenueAudit propagates parent aborts", async () => {
  const controller = new AbortController();
  controller.abort();

  await assert.rejects(
    () => runPublisherRevenueAudit({ domain: "example.com", options: { format: "json" } }, { signal: controller.signal }),
    (error) => error instanceof Error && error.name === "AbortError",
  );
});

test("runPublisherRevenueAudit redacts public evidence when includeEvidence is false", async () => {
  const report = await runPublisherRevenueAudit({
    domain: "localhost",
    options: { format: "json", includeEvidence: false },
  });

  assert.equal(report.includeEvidence, false);
  assert.equal(report.findings[0]?.evidence, "Evidence omitted because includeEvidence=false.");
  assert.equal(report.checksRun[0]?.evidence, "Evidence omitted because includeEvidence=false.");
  assert.doesNotMatch(report.markdown, /Evidence: Localhost targets are not allowed/i);
  assert.doesNotMatch(report.markdown, /\[FAIL\] target validation: Localhost targets are not allowed/i);
});

test("runPublisherRevenueAudit publicAdapter output omits private audit fields and methodology details", async () => {
  const report = await runPublisherRevenueAudit({
    domain: "localhost",
    options: { format: "json", publicAdapter: true } as InternalRevenueAuditOptions,
  });
  const serialized = JSON.stringify(report);

  assert.equal(report.status, "failed");
  assert.equal(report.checksRun.length, 0);
  assert.equal(report.revenueImpactMatrix.length, 0);
  assert.equal(Object.prototype.hasOwnProperty.call(report, "whiteLabel"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(report, "partnerId"), false);
  assert.doesNotMatch(serialized, /enableBrowser|enablePageSpeed|PageSpeed|browser diagnostics/i);
  assert.doesNotMatch(serialized, /Sulvo Premium|Premium Ad Unit|partner-onboard|js\.sulvo\.com/i);
});

test("public adapter keeps the prebid runtime limitation when the rendered sample is off", async () => {
  const report = await runPublisherRevenueAudit({
    domain: "localhost",
    options: { format: "json", publicAdapter: true } as InternalRevenueAuditOptions,
  });
  assert.equal(report.findings.some((finding) => finding.title.startsWith("Prebid.js runtime")), false);
  assert.match(report.markdown, /Prebid runtime auction signals were not collected/);
  assert.doesNotMatch(report.markdown, /floorMin|floorMax/);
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

test("summarize preserves non-Freestar/Ezoic wrapper provider names", () => {
  const findings: RevenueAuditFinding[] = [
    {
      status: "fail",
      title: "Managed Wrapper Yield Leak (Mediavine and MonetizeMore / PubGuru) (homepage)",
      evidence: "Mediavine and MonetizeMore / PubGuru wrapper detected.",
      impact: "High",
      recommendation: "Convert.",
      confidence: "high",
    },
  ];
  const result = summarize("example.com", findings, "completed", false);
  assert.ok(result.includes("Mediavine and MonetizeMore / PubGuru"));
  assert.ok(result.includes("these legacy, high-fee managed wrappers"));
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
  assert.ok(resultWL.includes("premium ad units were visible"), "white-label gap summary should use plural grammar");
});

test("summarize uses singular Sulvo grammar for default generic gap path", () => {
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
  const result = summarize("example.com", findings, "completed", false);
  assert.ok(result.includes("Sulvo premium ad unit was visible"), "default gap summary should use singular grammar");
});

test("summarize does not invent premium-unit gap when homepage was not auditable", () => {
  const findings: RevenueAuditFinding[] = [
    {
      status: "fail",
      title: "Homepage fetch not auditable",
      evidence: "https://example.com/ returned HTTP 500.",
      impact: "Homepage could not be audited.",
      recommendation: "Confirm homepage availability.",
      confidence: "high",
    },
  ];

  const result = summarize("example.com", findings, "partial", false);
  assert.ok(!result.includes("major monetization gap"), "summary should not infer a monetization gap without page evidence");
  assert.ok(!result.includes("20% to 45%"), "summary should not include recovery estimates without page evidence");
});
