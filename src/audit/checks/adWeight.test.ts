import test from "node:test";
import assert from "node:assert/strict";

import { analyzeAdWeight } from "./adWeight.js";
import type { PageSpeedAttribution } from "./pageSpeed.js";

const adHtml = [
  "<html><head>",
  "<script src=\"https://securepubads.g.doubleclick.net/tag/js/gpt.js\"></script>",
  "<script async src=\"https://live.demand.supply/up.js\"></script>",
  "</head><body>",
  "<div id=\"div-gpt-ad-1\"></div>",
  "<h1>Story</h1></body></html>",
].join("");

test("analyzeAdWeight flags an ad that is the weak LCP element and keeps the unit", () => {
  const result = analyzeAdWeight({
    pages: [{ url: "https://example.com/news/story", html: adHtml, label: "homepage", status: 200 }],
    attribution: attribution({ lcpScore: 0.2, lcpText: "<iframe src=\"https://googleads.g.doubleclick.net/pagead\">" }),
  });
  assert.equal(result.findings[0]?.status, "fail");
  assert.match(result.findings[0]?.evidence || "", /Keep the unit/);
  assert.match(result.findings[0]?.recommendation || "", /Keep the unit that is in view/);
});

test("analyzeAdWeight does not blame ads when the weak metric is not an ad", () => {
  const result = analyzeAdWeight({
    pages: [{ url: "https://example.com/", html: adHtml, label: "homepage", status: 200 }],
    attribution: attribution({ lcpScore: 0.2, lcpText: "<img src=\"https://example.com/hero.jpg\">", clsScore: 0.95, tbtScore: 0.95 }),
  });
  assert.equal(result.findings[0]?.status, "pass");
  assert.match(result.findings[0]?.evidence || "", /not the clear cause/);
});

test("analyzeAdWeight skips pages that do not serve Sulvo when required", () => {
  const result = analyzeAdWeight({
    pages: [{ url: "https://example.com/", html: "<script src=\"https://securepubads.g.doubleclick.net/tag/js/gpt.js\"></script>", label: "homepage", status: 200 }],
    requireSulvo: true,
  });
  assert.equal(result.findings[0]?.status, "info");
  assert.match(result.findings[0]?.evidence || "", /Sulvo tag/);
});

function attribution(overrides: Partial<PageSpeedAttribution>): PageSpeedAttribution {
  return {
    lcpText: "",
    shiftText: "",
    thirdPartyText: "",
    lcpScore: 0.95,
    clsScore: 0.95,
    inpScore: 0.95,
    tbtScore: 0.95,
    ...overrides,
  };
}
