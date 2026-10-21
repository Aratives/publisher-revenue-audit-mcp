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

test("analyzeHtml detects Mediavine and MonetizeMore managed wrapper signals", () => {
  const html = [
    "<html><head>",
    "<script src='https://scripts.mediavine.com/tags/example-site.js'></script>",
    "<script>window.PubGuru = { lightning: true };</script>",
    "</head><body>Article</body></html>",
  ].join("");
  const signals = extractSignals(html);
  assert.equal(signals.hasMediavine, true);
  assert.equal(signals.hasMonetizeMore, true);

  const result = analyzeHtml(html, "homepage", {}, "other", { includeRevenueMetrics: false });
  const stackCheck = result.checks.find((check) => check.name === "ad stack signals (homepage)");
  assert.ok(stackCheck?.evidence.includes("Mediavine Wrapper"));
  assert.ok(stackCheck?.evidence.includes("MonetizeMore / PubGuru Wrapper"));
  assert.ok(
    result.findings.some(
      (finding) =>
        finding.title.includes("Managed Wrapper Yield Leak") &&
        finding.title.includes("Mediavine") &&
        finding.title.includes("MonetizeMore / PubGuru"),
    ),
  );
});

test("analyzeHtml treats a demand.supply tag as Sulvo, including next to AdSense", () => {
  const html = [
    "<html><head>",
    "<script async src='https://live.demand.supply/up.js'></script>",
    "<script src='https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'></script>",
    "</head><body><div class='demand-supply'></div></body></html>",
  ].join("");
  const result = analyzeHtml(html, "homepage", {}, "news", { includeRevenueMetrics: false, domain: "adevarul.ro" });
  const stackCheck = result.checks.find((check) => check.name === "ad stack signals (homepage)");
  assert.ok(stackCheck?.evidence.includes("Sulvo Premium Ad Units"));
  assert.equal(findStatus(result, "Unblocked Revenue"), "pass");
  assert.equal(result.findings.some((finding) => finding.title.includes("AdSense Conversion")), false);
});

test("static prebid keeps the 800-1500ms band and reads PREBID_TIMEOUT", () => {
  const lowHtml = "<script>pbjs.que.push(function(){}); PREBID_TIMEOUT=700;</script>";
  assert.equal(extractSignals(lowHtml).hasPrebid, true);
  assert.equal(extractSignals(lowHtml).prebidTimeout, 700);
  const low = analyzeHtml(lowHtml, "homepage", {}, "news", { includeRevenueMetrics: false });
  assert.equal(findStatus(low, "Prebid.js timeout"), "warn");

  const signals = extractSignals("<script>window.PREBID_TIMEOUT = 900;</script>");
  assert.equal(signals.hasPrebid, true);
  assert.equal(signals.prebidTimeout, 900);
  const mid = analyzeHtml("<script>window.PREBID_TIMEOUT = 900;</script>", "homepage", {}, "news", {
    includeRevenueMetrics: false,
  });
  assert.equal(findStatus(mid, "Prebid.js timeout"), "pass");
});

test("static prebid names a wrapper when the HTML has no prebid token", () => {
  const html = "<html><head><script src='https://www.ezoic.com/ezoic.js'></script></head><body></body></html>";
  const signals = extractSignals(html);
  assert.equal(signals.hasPrebid, false);
  assert.equal(signals.wrapperProvider, "Ezoic");
  const finding = analyzeHtml(html, "homepage", {}, "news", { includeRevenueMetrics: false }).findings.find((item) =>
    item.title.startsWith("Prebid.js ("),
  );
  assert.equal(finding?.status, "info");
  assert.match(finding?.evidence ?? "", /Ezoic/);
  assert.match(finding?.evidence ?? "", /may be injected by that wrapper/);
  assert.doesNotMatch(finding?.evidence ?? "", /not detected/i);
});

test("static prebid warns on duplicate library scripts and keeps floor amounts out of the finding", () => {
  const html = [
    "<script src='https://cdn.example/prebid.js'></script>",
    "<script src='https://cdn.example/prebid.min.js'></script>",
    "<script>",
    "pbjs.que = [];",
    "pbjs.setConfig({ floors: { floorMin: 1.25, floorMax: 4 }, s2sConfig: { accountId: 'secret-account' }, consentManagement: { cmpApi: 'iab' } });",
    "</script>",
  ].join("");
  const signals = extractSignals(html);
  assert.equal(signals.prebidScriptCount, 2);
  assert.equal(signals.hasPrebidFloors, true);
  assert.equal(signals.hasPrebidS2s, true);
  assert.equal(signals.hasPrebidConsentModule, true);
  const result = analyzeHtml(html, "homepage", {}, "news", { includeRevenueMetrics: false });
  assert.equal(findStatus(result, "Prebid.js duplicate loads"), "warn");
  const text = result.findings.map((finding) => `${finding.title} ${finding.evidence}`).join("\n");
  assert.match(text, /floors module signal present/);
  assert.match(text, /server-side config signal present/);
  assert.match(text, /consent module signal present/);
  assert.doesNotMatch(text, /floorMin|floorMax|1\.25|secret-account/);
});

test("static prebid does not treat the words prebid server as s2s config", () => {
  const signals = extractSignals("<script>var note = 'prebid server is mentioned';</script>");
  assert.equal(signals.hasPrebid, true);
  assert.equal(signals.hasPrebidS2s, false);
});

function findStatus(result: ReturnType<typeof analyzeHtml>, titlePrefix: string): string | undefined {
  return result.findings.find((finding) => finding.title.startsWith(titlePrefix))?.status;
}
