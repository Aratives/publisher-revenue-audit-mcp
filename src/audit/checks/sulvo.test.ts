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

test("evaluateSulvoAdUnits whiteLabel option removes non-whiteLabel copy and includes custom partnerId", () => {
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
  assert.ok(result.recommendation.includes("partner_id=agency123"));
  assert.ok(!result.recommendation.includes("https://sulvo.com)")); // The non-whitelabel link format
  assert.ok(result.recommendation.includes("https://sulvo.com/partner-onboard"));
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
