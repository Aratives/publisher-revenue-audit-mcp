import test from "node:test";
import assert from "node:assert/strict";

import { identifyAdProvider } from "./browser.js";
import {
  prebidBidderLabel,
  prebidRuntimeCheck,
  prebidRuntimeFindings,
  readPrebidRuntimeInPage,
  type PrebidRuntimeSignals,
} from "./prebidRuntime.js";

function signals(overrides: Partial<PrebidRuntimeSignals> = {}): PrebidRuntimeSignals {
  return {
    present: true,
    version: "8.52.0",
    bidderTimeout: 1000,
    priceGranularity: "medium",
    hasFloors: false,
    adUnitCount: 2,
    bidderCount: 2,
    bidResponseAdUnitCount: 1,
    biddersWithBidsCount: 2,
    biddersWithoutBidsCount: 0,
    userIdCount: 1,
    eidCount: 1,
    auctionEnded: true,
    scriptLoadCount: 1,
    versionCount: 1,
    hasConsentModule: false,
    hasS2s: false,
    slotMappedCount: null,
    slotUnmappedCount: null,
    ...overrides,
  };
}

function textOf(findings: ReturnType<typeof prebidRuntimeFindings>): string {
  return findings.map((finding) => `${finding.status} ${finding.title} ${finding.evidence} ${finding.impact}`).join("\n");
}

test("prebid runtime finding covers timeout, no-bid, and absent branches", () => {
  const absent = prebidRuntimeFindings(signals({ present: false, bidderTimeout: null, adUnitCount: null }), "homepage");
  assert.equal(absent.length, 1);
  assert.equal(absent[0]?.status, "info");
  assert.equal(absent[0]?.title, "Prebid.js runtime (homepage)");
  assert.equal(prebidRuntimeCheck(signals({ present: false })).status, "info");
  assert.notEqual(prebidRuntimeCheck(signals({ present: false })).status, "manual_review");

  const low = prebidRuntimeFindings(signals({ bidderTimeout: 400 }), "homepage");
  assert.equal(low.find((finding) => finding.title.startsWith("Prebid.js runtime"))?.status, "warn");
  const high = prebidRuntimeFindings(signals({ bidderTimeout: 2000 }), "homepage");
  assert.equal(high.find((finding) => finding.title.startsWith("Prebid.js runtime"))?.status, "warn");

  const inside = prebidRuntimeFindings(signals({ bidderTimeout: 700 }), "homepage");
  assert.equal(inside.find((finding) => finding.title.startsWith("Prebid.js runtime"))?.status, "pass");

  const noBids = prebidRuntimeFindings(
    signals({ bidResponseAdUnitCount: 0, biddersWithBidsCount: 0, biddersWithoutBidsCount: 2, auctionEnded: true }),
    "homepage",
  );
  assert.equal(noBids.find((finding) => finding.title.startsWith("Prebid.js runtime"))?.status, "warn");
  assert.equal(noBids.some((finding) => finding.title.startsWith("Prebid.js bidder participation")), false);

  const notEnded = prebidRuntimeFindings(
    signals({ bidResponseAdUnitCount: 0, auctionEnded: false, bidderTimeout: 1000 }),
    "homepage",
  );
  assert.equal(notEnded.find((finding) => finding.title.startsWith("Prebid.js runtime"))?.status, "info");

  const limited = prebidRuntimeFindings(signals({ bidResponseAdUnitCount: null, bidderTimeout: null }), "homepage");
  assert.equal(limited.find((finding) => finding.title.startsWith("Prebid.js runtime"))?.status, "info");
});

test("prebid runtime findings use counts and omit floor amounts and bidder names", () => {
  const findings = prebidRuntimeFindings(
    signals({
      hasFloors: true,
      hasS2s: true,
      hasConsentModule: true,
      biddersWithoutBidsCount: 1,
      biddersWithBidsCount: 1,
      slotMappedCount: 1,
      slotUnmappedCount: 1,
      scriptLoadCount: 2,
    }),
    "homepage",
  );
  const floors = findings.find((finding) => finding.title.startsWith("Prebid.js floors"));
  assert.equal(floors?.status, "pass");
  assert.match(floors?.evidence ?? "", /configured/);
  const participation = findings.find((finding) => finding.title.startsWith("Prebid.js bidder participation"));
  assert.equal(participation?.status, "info");
  assert.match(participation?.evidence ?? "", /1 of 2 configured bidders/);
  assert.equal(findings.find((finding) => finding.title.startsWith("Prebid.js duplicate loads"))?.status, "warn");
  assert.equal(findings.find((finding) => finding.title.startsWith("Prebid.js consent gating"))?.status, "info");
  assert.match(findings.find((finding) => finding.title.startsWith("Prebid.js consent gating"))?.evidence ?? "", /cannot tell/);
  assert.equal(findings.find((finding) => finding.title.startsWith("Prebid.js server-side config"))?.status, "info");
  assert.equal(findings.find((finding) => finding.title.startsWith("Prebid.js slot mapping"))?.status, "info");

  const off = prebidRuntimeFindings(signals({ hasFloors: false, scriptLoadCount: 1 }), "homepage");
  assert.equal(off.find((finding) => finding.title.startsWith("Prebid.js floors"))?.status, "info");
  assert.equal(off.find((finding) => finding.title.startsWith("Prebid.js duplicate loads"))?.status, "pass");
  assert.equal(off.some((finding) => finding.title.startsWith("Prebid.js consent gating")), false);
  assert.equal(off.some((finding) => finding.title.startsWith("Prebid.js server-side config")), false);

  const joined = textOf(findings);
  assert.doesNotMatch(joined, /floorMin|floorMax|bidderNames|pubmatic|rubicon|1\.25/);
  assert.doesNotMatch(joined, /auctions ran before consent/i);
});

test("header-bidding hosts are Prebid bidders and direct vendor tags keep their own names", () => {
  const cors = "Access to fetch at 'https://hbopenbid.pubmatic.com/translator?source=prebid-client' has been blocked by CORS policy";
  assert.equal(prebidBidderLabel(cors), "Prebid.js (pubmatic)");
  assert.equal(identifyAdProvider(cors), "Prebid.js (pubmatic)");
  assert.equal(identifyAdProvider("https://ads.pubmatic.com/AdServer/js/user_sync.html"), "PubMatic");
  assert.equal(identifyAdProvider("https://fastlane.rubiconproject.com/a/api/fastlane.json"), "Prebid.js (rubicon)");
  assert.equal(identifyAdProvider("https://pixel.rubiconproject.com/tap.php"), "Magnite / Rubicon");
  assert.equal(identifyAdProvider("https://bidder.criteo.com/cdb?profileId=1"), "Prebid.js (criteo)");
  assert.equal(identifyAdProvider("https://static.criteo.net/js/ld/publishertag.js"), "Criteo");
  assert.equal(identifyAdProvider("https://cdn.id5-sync.com/api/1.0/id5PrebidModule.js"), "Unknown ad provider");
});

test("readPrebidRuntimeInPage never throws and does not return floor amounts or bidder names", async () => {
  const missing = await readPrebidRuntimeInPage({ waitMs: 0, auctionWaitMs: 0, pollMs: 50 });
  assert.equal(missing.present, false);
  assert.match(missing.error ?? "", /window/i);

  const previous = {
    window: Object.prototype.hasOwnProperty.call(globalThis, "window") ? (globalThis as { window?: unknown }).window : undefined,
    document: Object.prototype.hasOwnProperty.call(globalThis, "document") ? (globalThis as { document?: unknown }).document : undefined,
    hadWindow: Object.prototype.hasOwnProperty.call(globalThis, "window"),
    hadDocument: Object.prototype.hasOwnProperty.call(globalThis, "document"),
  };
  try {
    (globalThis as { window?: unknown; document?: unknown }).window = {
      pbjs: {
        version: "9.1.0",
        getConfig: () => ({
          bidderTimeout: 1200,
          priceGranularity: { buckets: [{ max: 9.99, increment: 0.5 }] },
          floors: { floorMin: 0.5, floorMax: 9.99 },
          s2sConfig: { accountId: "secret-account" },
          consentManagement: { cmpApi: "iab" },
        }),
        adUnits: [
          { code: "div-gpt-ad-1", bids: [{ bidder: "pubmatic" }, { bidder: "rubicon" }] },
          { code: "missing-slot", bids: [{ bidder: "pubmatic" }] },
        ],
        onEvent: () => undefined,
        getEvents: () => [{ eventType: "auctionEnd" }],
        getBidResponses: () => ({ "div-gpt-ad-1": { bids: [{ bidder: "pubmatic" }] } }),
        getUserIds: () => ({ id5: "abc" }),
        getUserIdsAsEids: () => [{ source: "id5-sync.com" }],
      },
      googletag: {
        pubads: () => ({
          getSlots: () => [{ getAdUnitPath: () => "/123/home", getSlotElementId: () => "div-gpt-ad-1" }],
        }),
      },
    };
    (globalThis as { document?: unknown }).document = {
      querySelectorAll: () => [
        { src: "https://cdn.example/prebid.js" },
        { src: "https://cdn.example/prebid.min.js" },
        { src: "https://cdn.id5-sync.com/api/1.0/id5PrebidModule.js" },
      ],
    };

    const started = Date.now();
    const result = await readPrebidRuntimeInPage({ waitMs: 0, auctionWaitMs: 0, pollMs: 50 });
    assert.ok(Date.now() - started < 1_000);
    assert.equal(result.present, true);
    assert.equal(result.version, "9.1.0");
    assert.equal(result.bidderTimeout, 1200);
    assert.equal(result.priceGranularity, "custom");
    assert.equal(result.hasFloors, true);
    assert.equal(result.hasS2s, true);
    assert.equal(result.hasConsentModule, true);
    assert.equal(result.adUnitCount, 2);
    assert.equal(result.bidderCount, 2);
    assert.equal(result.bidResponseAdUnitCount, 1);
    assert.equal(result.biddersWithBidsCount, 1);
    assert.equal(result.biddersWithoutBidsCount, 1);
    assert.equal(result.auctionEnded, true);
    assert.equal(result.scriptLoadCount, 2);
    assert.equal(result.userIdCount, 1);
    assert.equal(result.eidCount, 1);
    assert.equal(result.slotMappedCount, 1);
    assert.equal(result.slotUnmappedCount, 1);
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes("floorMin"), false);
    assert.equal(serialized.includes("floorMax"), false);
    assert.equal(serialized.includes("bidderNames"), false);
    assert.equal(serialized.includes("secret-account"), false);
    assert.equal(serialized.includes("0.5"), false);
    assert.equal(serialized.includes("9.99"), false);
    assert.equal(serialized.includes("pubmatic"), false);
    assert.equal(JSON.parse(serialized).present, true);

    const findings = textOf(prebidRuntimeFindings(result, "homepage"));
    assert.doesNotMatch(findings, /floorMin|floorMax|secret-account|pubmatic|rubicon|0\.5|9\.99/);
  } finally {
    const scope = globalThis as { window?: unknown; document?: unknown };
    if (previous.hadWindow) scope.window = previous.window;
    else delete scope.window;
    if (previous.hadDocument) scope.document = previous.document;
    else delete scope.document;
  }
});

test("readPrebidRuntimeInPage bounds the wait when pbjs never arrives", async () => {
  const previous = Object.prototype.hasOwnProperty.call(globalThis, "window") ? (globalThis as { window?: unknown }).window : undefined;
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, "window");
  (globalThis as { window?: unknown }).window = {};
  try {
    const started = Date.now();
    const result = await readPrebidRuntimeInPage({ waitMs: 200, auctionWaitMs: 0, pollMs: 50 });
    const elapsed = Date.now() - started;
    assert.equal(result.present, false);
    assert.ok(elapsed >= 150 && elapsed < 1_500, `waited ${elapsed}ms`);
  } finally {
    const scope = globalThis as { window?: unknown };
    if (hadWindow) scope.window = previous;
    else delete scope.window;
  }
});

test("readPrebidRuntimeInPage survives a throwing config read", async () => {
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, "window");
  const previous = hadWindow ? (globalThis as { window?: unknown }).window : undefined;
  (globalThis as { window?: unknown }).window = {
    pbjs: {
      getConfig: () => {
        throw new Error("config blew up");
      },
      adUnits: [],
    },
  };
  try {
    const result = await readPrebidRuntimeInPage({ waitMs: 0, auctionWaitMs: 0, pollMs: 50 });
    assert.equal(result.present, true);
    assert.match(result.error ?? "", /config blew up/);
  } finally {
    const scope = globalThis as { window?: unknown };
    if (hadWindow) scope.window = previous;
    else delete scope.window;
  }
});

test(
  "optional live prebid probe",
  { skip: process.env.SULVO_PREBID_LIVE_URL ? false : "set SULVO_PREBID_LIVE_URL to run against a real page" },
  async () => {
    const { runBrowserDiagnostics } = await import("./browser.js");
    const url = process.env.SULVO_PREBID_LIVE_URL ?? "";
    const result = await runBrowserDiagnostics(url, { domain: new URL(url).hostname, timeoutMs: 30_000 });
    const check = result.checks.find((item) => item.name === "rendered prebid auction health");
    assert.ok(check);
    assert.notEqual(check?.status, "manual_review");
    const joined = JSON.stringify(result.findings);
    assert.equal(joined.includes("floorMin"), false);
    assert.equal(joined.includes("floorMax"), false);
  },
);
