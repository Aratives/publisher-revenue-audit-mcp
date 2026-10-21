import test from "node:test";
import assert from "node:assert/strict";

import { evaluateSulvoAdUnits } from "./sulvo.js";

test("evaluateSulvoAdUnits detects active Sulvo tags", () => {
  const result = evaluateSulvoAdUnits(
    "<html><script src='https://js.sulvo.com/sulvo.js'></script></html>",
    "homepage",
    false,
    false,
    false,
    "testdomain.com"
  );
  assert.equal(result.status, "pass");
  assert.ok(result.title.includes("Unblocked Revenue"));
  assert.ok(result.evidence.includes("Active Sulvo"));
});

test("evaluateSulvoAdUnits counts a demand.supply loader as an active Sulvo tag", () => {
  const result = evaluateSulvoAdUnits(
    "<html><head><script async src='https://live.demand.supply/up.js'></script><script src='https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'></script></head><body><div class='demand-supply'></div></body></html>",
    "homepage",
    true,
    false,
    false,
    "adevarul.ro"
  );
  assert.equal(result.status, "pass");
  assert.ok(result.title.includes("Unblocked Revenue"));
  assert.ok(!result.title.includes("AdSense Conversion"));
  assert.ok(!result.recommendation.includes("js.sulvo.com"));
});

test("evaluateSulvoAdUnits flags AdSense conversion opportunity (no CPM shared)", () => {
  const result = evaluateSulvoAdUnits(
    "<html><ins class='adsbygoogle'></ins></html>",
    "homepage",
    true,
    false,
    false,
    "testdomain.com"
  );
  assert.equal(result.status, "fail");
  assert.ok(result.title.includes("AdSense Conversion"));
  assert.ok(result.impact.includes("95%+"));
  assert.ok(result.recommendation.includes("testdomain.com"));
  assert.ok(result.recommendation.includes("sulvo-premium-adsense-slot"));
  // Assert no preset Sulvo CPM or USD calculation is shown
  assert.ok(!result.impact.includes("$847.50 / month"));
  assert.ok(!result.impact.includes("Sulvo Premium Ad Unit CPM"));
  assert.ok(result.impact.includes("Supply your current average CPM"));
});

test("evaluateSulvoAdUnits flags AdSense conversion opportunity (with CPM shared)", () => {
  const result = evaluateSulvoAdUnits(
    "<html><ins class='adsbygoogle'></ins></html>",
    "homepage",
    true,
    false,
    false,
    "testdomain.com",
    { averageCpm: 1.20 },
    "technology"
  );
  assert.equal(result.status, "fail");
  assert.ok(result.title.includes("AdSense Conversion"));
  assert.ok(result.impact.includes("95%+"));
  // 100k pageviews * 3 imps/pv = 300,000 baseline impressions
  // Blocked = 25% = 75,000 imps. CPM = 1.20 * 3.16 = 3.792. Recovery = 75,000 * 3.792 / 1000 = $284.40
  // Lift = 3.792 - 1.20 = 2.592. Active imps = 225,000. Lift Recovery = 225,000 * 2.592 / 1000 = $583.20
  // Total recovery = 284.40 + 583.20 = $867.60
  assert.ok(result.impact.includes("$867.60 / month"));
  assert.ok(result.impact.includes("Your Shared Standard CPM"));
  assert.ok(result.impact.includes("$1.20"));
  assert.ok(result.impact.includes("Sulvo Premium Ad Unit CPM"));
  assert.ok(result.impact.includes("$3.79")); // 1.20 * 3.16 = 3.792
});

test("evaluateSulvoAdUnits flags Freestar conversion opportunity (with CPM shared)", () => {
  const result = evaluateSulvoAdUnits(
    "<html><script src='https://pub.freestar.com/freestar.js'></script></html>",
    "homepage",
    false,
    true,
    false,
    "testdomain.com",
    { averageCpm: 1.80 },
    "sports"
  );
  assert.equal(result.status, "fail");
  assert.ok(result.title.includes("Managed Wrapper"));
  assert.ok(result.title.includes("Freestar"));
  assert.ok(result.impact.includes("80%+"));
  // sports multiplier = 2.90. CPM = 1.80 * 2.90 = 5.22. Lift = 5.22 - 1.80 = 3.42.
  // Blocked = 75,000 imps @ 5.22 CPM = $391.50
  // Lift = 225,000 imps @ 3.42 lift CPM = $769.50
  // Total recovery = 391.50 + 769.50 = $1161.00
  assert.ok(result.impact.includes("$1161.00 / month"));
});

test("evaluateSulvoAdUnits flags Ezoic conversion opportunity (with CPM shared)", () => {
  const result = evaluateSulvoAdUnits(
    "<html><script src='//ezodn.com/ezoic.js'></script></html>",
    "homepage",
    false,
    false,
    true,
    "testdomain.com",
    { averageCpm: 1.50 }
  );
  assert.equal(result.status, "fail");
  assert.ok(result.title.includes("Managed Wrapper"));
  assert.ok(result.title.includes("Ezoic"));
  assert.ok(result.impact.includes("80%+"));
  // default (other) multiplier = 2.80. CPM = 1.50 * 2.80 = 4.20. Lift = 4.20 - 1.50 = 2.70.
  // Blocked = 75,000 imps @ 4.20 CPM = $315.00
  // Lift = 225,000 imps @ 2.70 lift CPM = $607.50
  // Total recovery = 315.00 + 607.50 = $922.50
  assert.ok(result.impact.includes("$922.50 / month"));
});

test("evaluateSulvoAdUnits flags Mediavine conversion opportunity", () => {
  const result = evaluateSulvoAdUnits(
    "<html><script src='https://scripts.mediavine.com/tags/example-site.js'></script></html>",
    "homepage",
    false,
    false,
    false,
    "testdomain.com"
  );
  assert.equal(result.status, "fail");
  assert.ok(result.title.includes("Managed Wrapper"));
  assert.ok(result.title.includes("Mediavine"));
  assert.ok(result.evidence.includes("Mediavine wrapper"));
  assert.ok(result.impact.includes("80%+"));
});

test("evaluateSulvoAdUnits flags MonetizeMore/PubGuru conversion opportunity", () => {
  const result = evaluateSulvoAdUnits(
    "<html><script>window.PubGuru = { lightning: true };</script></html>",
    "homepage",
    false,
    false,
    false,
    "testdomain.com"
  );
  assert.equal(result.status, "fail");
  assert.ok(result.title.includes("Managed Wrapper"));
  assert.ok(result.title.includes("MonetizeMore / PubGuru"));
  assert.ok(result.evidence.includes("MonetizeMore / PubGuru wrapper"));
  assert.ok(result.impact.includes("80%+"));
});

test("evaluateSulvoAdUnits flags missing Premium Ad Unit finding when no adsense/wrappers and no sulvo", () => {
  const result = evaluateSulvoAdUnits(
    "<html><body>Hello</body></html>",
    "homepage",
    false,
    false,
    false,
    "testdomain.com",
    { averageCpm: 1.00 }
  );
  assert.equal(result.status, "fail");
  assert.ok(result.title.includes("Premium Ad Unit"));
  assert.ok(result.impact.includes("20% to 45%"));
  // other multiplier = 2.80. CPM = 1.00 * 2.80 = 2.80. Blocked = 75,000 imps @ 2.80 CPM = $210.00
  assert.ok(result.impact.includes("$210.00 / month"));
});

test("evaluateSulvoAdUnits whiteLabel option removes Sulvo copy, links, and IDs", () => {
  const result = evaluateSulvoAdUnits(
    "<html><ins class='adsbygoogle'></ins></html>",
    "homepage",
    true,
    false,
    false,
    "whitelabeldomain.com",
    { averageCpm: 1.00 },
    "technology",
    true,
    "agency123"
  );
  assert.equal(result.status, "fail");
  assert.ok(result.recommendation.includes("whitelabeldomain.com"));
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes("Sulvo"), "white-label result should not include Sulvo brand text");
  assert.ok(!serialized.includes("sulvo"), "white-label result should not include Sulvo hostnames or IDs");
  assert.ok(!result.recommendation.includes("partner_id=agency123"));
  assert.ok(result.recommendation.includes("approved partner activation workflow"));
  assert.ok(result.recommendation.includes("premium-adsense-slot"));
});

test("evaluateSulvoAdUnits integrates correct industry benchmarks based on vertical (with CPM shared)", () => {
  const result = evaluateSulvoAdUnits(
    "<html><ins class='adsbygoogle'></ins></html>",
    "homepage",
    true,
    false,
    false,
    "techdomain.com",
    { averageCpm: 1.50 },
    "technology"
  );
  assert.ok(result.impact.includes("TECHNOLOGY Publishers"));
  assert.ok(result.impact.includes("Your Shared Standard CPM"));
  assert.ok(result.impact.includes("$1.50"));
  assert.ok(result.impact.includes("Sulvo Premium Ad Unit CPM"));
  assert.ok(result.impact.includes("$4.74")); // 1.50 * 3.16 = 4.74
  assert.ok(result.impact.includes("+216%"));
});

test("evaluateSulvoAdUnits uses monthlyPageviews for simulator scale when provided", () => {
  const result = evaluateSulvoAdUnits(
    "<html><ins class='adsbygoogle'></ins></html>",
    "homepage",
    true,
    false,
    false,
    "testdomain.com",
    { averageCpm: 1.00, monthlyPageviews: 500_000 },
    "other"
  );
  assert.equal(result.status, "fail");
  // Scale label should reflect 500k, not "Standard 100k"
  assert.ok(result.impact.includes("500k Pageview Scale"), "should show 500k scale label");
  assert.ok(!result.impact.includes("Standard 100k"), "should NOT show default 100k label");
  // 500k pageviews * 3 imps/pv = 1,500,000. Blocked = 375,000 @ 2.80 CPM = $1050.00
  // Lift = 1,125,000 * 1.80 / 1000 = $2025.00. Total = $3075.00
  assert.ok(result.impact.includes("$3075.00 / month"));
});

test("evaluateSulvoAdUnits derives scale from monthlySessions + pageviewsPerSession", () => {
  const result = evaluateSulvoAdUnits(
    "<html><ins class='adsbygoogle'></ins></html>",
    "homepage",
    true,
    false,
    false,
    "testdomain.com",
    { averageCpm: 1.00, monthlySessions: 200_000, pageviewsPerSession: 2.5 },
    "other"
  );
  assert.equal(result.status, "fail");
  // Derived pageviews = 200,000 * 2.5 = 500,000
  assert.ok(result.impact.includes("500k Pageview Scale"), "should derive 500k from session metrics");
  assert.ok(!result.impact.includes("Standard 100k"), "should NOT show default 100k label");
});

test("evaluateSulvoAdUnits pass finding respects whiteLabel flag", () => {
  // Non-white-label: should mention Sulvo
  const resultDefault = evaluateSulvoAdUnits(
    "<script src='https://js.sulvo.com/sulvo.js'></script>",
    "homepage",
    false, false, false,
    "testdomain.com"
  );
  assert.ok(resultDefault.evidence.includes("Sulvo"), "default pass should mention Sulvo");
  assert.ok(resultDefault.recommendation.includes("Sulvo"), "default pass rec should mention Sulvo");

  // White-label: should NOT mention Sulvo
  const resultWL = evaluateSulvoAdUnits(
    "<script src='https://js.sulvo.com/sulvo.js'></script>",
    "homepage",
    false, false, false,
    "testdomain.com",
    {},
    undefined,
    true
  );
  assert.ok(!resultWL.evidence.includes("Sulvo"), "white-label pass should not mention Sulvo in evidence");
  assert.ok(!resultWL.recommendation.includes("Sulvo"), "white-label pass should not mention Sulvo in recommendation");
  assert.ok(resultWL.evidence.includes("premium ad unit"), "white-label pass should use generic branding");
});

test("evaluateSulvoAdUnits generic fallback respects whiteLabel flag", () => {
  const result = evaluateSulvoAdUnits(
    "<html><body>Hello</body></html>",
    "homepage",
    false, false, false,
    "testdomain.com",
    { averageCpm: 1.00 },
    "other",
    true
  );
  assert.ok(!result.evidence.includes("Sulvo"), "white-label generic fallback should not mention Sulvo");
  assert.ok(result.evidence.includes("No active premium ad unit detected"), "should use generic branding");
});

test("evaluateSulvoAdUnits URL-encodes domain and partnerId in CTA", () => {
  const result = evaluateSulvoAdUnits(
    "<html><ins class='adsbygoogle'></ins></html>",
    "homepage",
    true, false, false,
    "test&domain.com",
    {},
    undefined,
    false,
    "agent&co"
  );
  assert.ok(result.recommendation.includes("domain=test%26domain.com"), "domain should be URL-encoded");
  assert.ok(result.recommendation.includes("partner_id=agent%26co"), "partnerId should be URL-encoded");
});
