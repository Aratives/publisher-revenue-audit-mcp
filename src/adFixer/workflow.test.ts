import test from "node:test";
import assert from "node:assert/strict";

import {
  buildAdFixerLaunch,
  planAdFixerDeployment,
  requiredAdsTxtLines,
  selectedUnitsFromJson,
  verifyAdFixerAdsTxt,
} from "./workflow.js";

test("buildAdFixerLaunch returns a prefilled visualizer URL", () => {
  const result = buildAdFixerLaunch({ domain: "https://www.example.com/news", viewport: "mobile", autoRender: true });
  const url = new URL(result.launchUrl);

  assert.equal(result.domain, "example.com");
  assert.equal(url.origin, "https://sulvo-website-visualizer.netlify.app");
  assert.equal(url.searchParams.get("url"), "https://example.com");
  assert.equal(url.searchParams.get("viewport"), "mobile");
  assert.equal(url.searchParams.get("render"), "1");
});

test("planAdFixerDeployment maps current visualizer unit IDs and gates site edits", () => {
  const plan = planAdFixerDeployment({
    domain: "example.com",
    customerId: "client-1",
    selectedUnits: [
      { id: "u1", type: "fluid-display", width: 300, height: 250, sourceSlotId: "slot-1" },
      { id: "u2", type: "focused-display", width: 300, height: 340 },
      { id: "u3", type: "below-article-large", width: 975, height: 490 },
      { id: "u4", type: "sticky-desktop", width: 728, height: 90 },
      { id: "u5", type: "mobile-anchor", width: 360, height: 100 },
      { id: "u6", type: "desktop-anchor-side", width: 160, height: 600 },
      { id: "u7", type: "video-sticky", width: 420, height: 236 },
      { id: "u8", type: "site-entry", width: 620, height: 360 },
      { id: "u9", type: "sticky-mobile", selected: false },
    ],
  });

  assert.deepEqual(plan.unitCreationPlan.map((unit) => unit.sulvoType), [
    "display",
    "display",
    "display",
    "sticky_display",
    "sticky_mobile",
    "sticky_display_custom",
    "sticky_video",
    "offerwall",
  ]);
  assert.equal(plan.unitCreationPlan[0]?.sourceSlotId, "slot-1");
  assert.equal(plan.unitCreationPlan[1]?.focusedAd, true);
  assert.equal(plan.siteManagement.status, "requires_site_management_connection");
  assert.equal(plan.siteManagement.actions.length, 0);
  assert.equal(plan.adsTxt.status, "not_checked");
});

test("planAdFixerDeployment keeps legacy visualizer IDs as aliases", () => {
  const plan = planAdFixerDeployment({
    domain: "example.com",
    selectedUnits: [
      { id: "u1", type: "responsive-ads-sulvo" },
      { id: "u2", type: "horizontal-desktop-sticky-sulvo" },
      { id: "u3", type: "in-feed-in-article-native" },
      { id: "u4", type: "unblocker-site-entry-sulvo" },
    ],
  });

  assert.deepEqual(plan.unitCreationPlan.map((unit) => unit.sulvoType), ["display", "sticky_display", "native_multi", "offerwall"]);
});

test("planAdFixerDeployment emits tag placement actions only when site management is connected", () => {
  const plan = planAdFixerDeployment({
    domain: "example.com",
    siteManagementConnected: true,
    selectedUnits: [{ id: "u1", type: "fluid-display", x: 10, y: 20, width: 300, height: 250, sourceSlotId: "slot-1" }],
  });

  assert.equal(plan.siteManagement.status, "ready_for_site_management_adapter");
  assert.equal(plan.siteManagement.actions.length, 1);
  assert.equal(plan.siteManagement.actions[0]?.target.sourceSlotId, "slot-1");
  assert.equal(plan.siteManagement.actions[0]?.requiresCreatedUnitId, true);
});

test("interstitial desktop and mobile actions keep the interstitial source target", () => {
  const plan = planAdFixerDeployment({
    domain: "example.com",
    siteManagementConnected: true,
    selectedUnits: [
      { id: "interstitial-1", type: "interstitial", x: 10, y: 20, width: 620, height: 360 },
      { id: "slot-1", type: "fluid-display", x: 500, y: 600, width: 300, height: 250, sourceSlotId: "slot-1" },
    ],
  });

  assert.deepEqual(plan.unitCreationPlan.map((unit) => unit.sulvoType), ["interstitial_desktop", "interstitial_mobile", "display"]);
  assert.deepEqual(
    plan.siteManagement.actions.map((action) => ({ planId: action.planId, target: action.target })),
    [
      { planId: "unit-1-desktop", target: { sourceSlotId: undefined, x: 10, y: 20, width: 620, height: 360 } },
      { planId: "unit-1-mobile", target: { sourceSlotId: undefined, x: 10, y: 20, width: 620, height: 360 } },
      { planId: "unit-2", target: { sourceSlotId: "slot-1", x: 500, y: 600, width: 300, height: 250 } },
    ],
  );
});

test("verifyAdFixerAdsTxt validates Prompt 1 and Prompt 2 required lines", () => {
  const content = requiredAdsTxtLines("client-1").join("\n");
  const result = verifyAdFixerAdsTxt({ adsTxtContent: content, customerId: "client-1" });

  assert.equal(result.status, "pass");
  assert.equal(result.missingLines.length, 0);
  assert.equal(result.detectedCustomerIds[0], "client-1");
});

test("verifyAdFixerAdsTxt fails when variable customer IDs differ", () => {
  const lines = requiredAdsTxtLines("client-1");
  lines[1] = lines[1]!.replace("client-1", "client-2");
  const result = verifyAdFixerAdsTxt({ adsTxtContent: lines.join("\n") });

  assert.equal(result.status, "fail");
  assert.match(result.notes.join(" "), /Multiple Sulvo customer IDs/);
});

test("selectedUnitsFromJson accepts visualizer proposal exports", () => {
  const units = selectedUnitsFromJson({
    units: [
      { id: "u1", type: "fluid-display", width: 300, height: 250, selected: true, sourceSlotId: "slot-1", sourceSlotConfidence: "high", sourceSlot: { id: "slot-1", confidence: "high", x: 10, y: 20, width: 300, height: 250 } },
      { id: "u2", type: "site-entry", selected: false },
    ],
  });

  assert.equal(units.length, 2);
  assert.equal(units[0]?.type, "fluid-display");
  assert.equal(units[0]?.id, "u1");
  assert.equal(units[0]?.sourceSlotId, "slot-1");
  assert.equal(units[0]?.sourceSlotConfidence, "high");
  assert.equal(units[0]?.sourceSlot?.width, 300);
  assert.equal(units[1]?.selected, false);
});

test("site-management actions can fall back to nested source slot geometry", () => {
  const units = selectedUnitsFromJson({
    units: [
      {
        id: "u1",
        type: "fluid-display",
        selected: true,
        sourceSlot: { id: "slot-1", confidence: "medium", x: 15, y: 25, width: 320, height: 50 },
      },
    ],
  });
  const plan = planAdFixerDeployment({ domain: "example.com", siteManagementConnected: true, selectedUnits: units });

  assert.equal(plan.unitCreationPlan[0]?.sourceSlotConfidence, "medium");
  assert.deepEqual(plan.siteManagement.actions[0]?.target, {
    sourceSlotId: "slot-1",
    sourceSlotConfidence: "medium",
    x: 15,
    y: 25,
    width: 320,
    height: 50,
  });
});
