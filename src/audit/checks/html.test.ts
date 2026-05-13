import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { analyzeHtml, extractSignals } from "./html.js";

function fixture(name: string): string {
  return readFileSync(path.join(process.cwd(), "test", "fixtures", name), "utf8");
}

test("extractSignals reads common ad stack and policy signals", () => {
  const signals = extractSignals(fixture("risky-homepage.html"));
  assert.equal(signals.gptCount, 2);
  assert.equal(signals.hasPrebid, true);
  assert.equal(signals.prebidTimeout, 2500);
  assert.equal(signals.adContainerCount >= 1, true);
  assert.deepEqual(signals.missingLegalLinks.sort(), ["contact", "terms"]);
});

test("analyzeHtml flags risky static HTML findings", () => {
  const result = analyzeHtml(fixture("risky-homepage.html"), "homepage", {}, "sports");
  const titles = result.findings.map((finding) => finding.title);

  assert.equal(findStatus(result, "GPT library duplication"), "fail");
  assert.equal(findStatus(result, "Prebid.js timeout"), "warn");
  assert.equal(findStatus(result, "Mixed-content ad/script risk"), "fail");
  assert.equal(findStatus(result, "Policy keyword screen"), "manual_review");
  assert.equal(titles.some((title) => title.includes("Legal and transparency links")), true);
});

test("analyzeHtml produces pass/info findings for cleaner HTML", () => {
  const result = analyzeHtml(
    fixture("clean-homepage.html"),
    "homepage",
    { fillRate: 91, dashboardViewabilityRate: 84 },
    "news",
  );

  assert.equal(findStatus(result, "GPT library (homepage)"), "pass");
  assert.equal(findStatus(result, "Consent signals"), "pass");
  assert.equal(findStatus(result, "Legal and transparency links"), "pass");
  assert.equal(findStatus(result, "Dashboard fill rate"), "pass");
});

function findStatus(result: ReturnType<typeof analyzeHtml>, titlePrefix: string): string | undefined {
  return result.findings.find((finding) => finding.title.startsWith(titlePrefix))?.status;
}
