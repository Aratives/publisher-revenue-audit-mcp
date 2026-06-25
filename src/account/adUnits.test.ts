import test from "node:test";
import assert from "node:assert/strict";

import {
  SulvoApiError,
  createSulvoAdUnit,
  createSulvoInterstitialUnits,
  deleteSulvoAdUnit,
  formatSulvoAdUnitResult,
  isAccountNotApprovedError,
} from "./adUnits.js";

const API = "https://surge.sulvo.test/api";
const KEY = "key-123";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("createSulvoAdUnit sends the API key as a Bearer token to /api/v2 and returns the unit", async () => {
  let receivedAuth: unknown;
  let receivedCookie: unknown;
  let receivedMethod: unknown;
  let receivedBody: unknown;
  const fetchImpl: typeof fetch = async (url, init) => {
    receivedMethod = init?.method;
    receivedAuth = (init?.headers as Record<string, string>).authorization;
    receivedCookie = (init?.headers as Record<string, string>).cookie;
    receivedBody = JSON.parse(String(init?.body));
    assert.equal(String(url), "https://surge.sulvo.test/api/v2/inventory/unit");
    return jsonResponse({ data: { _id: "unit-1", root: "example.com_1", description: "Display 300x250", type: "display", domain: "example.com", size: { width: 300, height: 250 } } });
  };

  const result = await createSulvoAdUnit(
    { domain: "https://www.example.com/", type: "display", size: { width: 300, height: 250 } },
    KEY,
    { apiUrl: API, fetchImpl },
  );

  assert.equal(receivedMethod, "PUT");
  assert.equal(receivedAuth, "Bearer key-123");
  assert.equal(receivedCookie, undefined); // writes use the key, not a session cookie
  assert.deepEqual(receivedBody, { domain: "example.com", type: "display", size: { width: 300, height: 250 } });
  assert.equal(result.id, "unit-1");
  assert.equal(result.root, "example.com_1");
});

test("createSulvoAdUnit surfaces the approval gate as a recognizable error", async () => {
  const fetchImpl: typeof fetch = async () =>
    jsonResponse({ error: { message: "Account must be upgraded in order to create ads." } }, 500);

  const error = await rejectsWithSulvoError(() =>
    createSulvoAdUnit({ domain: "example.com", type: "display", size: { responsive: "responsive_all" } }, KEY, { apiUrl: API, fetchImpl }),
  );
  assert.match(error.message, /must be upgraded/i);
  assert.equal(isAccountNotApprovedError(error), true);
});

test("createSulvoAdUnit maps 403 to a scope/ownership hint", async () => {
  const fetchImpl: typeof fetch = async () => jsonResponse({ error: { message: "forbidden" } }, 403);
  const error = await rejectsWithSulvoError(() =>
    createSulvoAdUnit({ domain: "example.com", type: "display", size: { responsive: "responsive_all" } }, KEY, { apiUrl: API, fetchImpl }),
  );
  assert.match(error.message, /inventory:write/i);
  assert.equal(error.status, 403);
});

test("createSulvoAdUnit rejects an invalid ad unit type before calling the API", async () => {
  let called = false;
  const fetchImpl: typeof fetch = async () => {
    called = true;
    return jsonResponse({ data: {} });
  };
  await assert.rejects(
    () => createSulvoAdUnit({ domain: "example.com", type: "banner" as never }, KEY, { apiUrl: API, fetchImpl }),
    SulvoApiError,
  );
  assert.equal(called, false);
});

test("createSulvoInterstitialUnits posts to /api/v2 with the Bearer key and returns the units", async () => {
  let receivedAuth: unknown;
  const fetchImpl: typeof fetch = async (url, init) => {
    receivedAuth = (init?.headers as Record<string, string>).authorization;
    assert.equal(String(url), "https://surge.sulvo.test/api/v2/inventory/interstitial-units");
    return jsonResponse({ data: [{ _id: "i1", type: "interstitial_desktop", domain: "example.com" }, { _id: "i2", type: "interstitial_mobile", domain: "example.com" }] });
  };
  const units = await createSulvoInterstitialUnits(
    { domain: "example.com", adTypes: ["interstitial_desktop", "interstitial_mobile"] },
    KEY,
    { apiUrl: API, fetchImpl },
  );
  assert.equal(receivedAuth, "Bearer key-123");
  assert.equal(units.length, 2);
  assert.deepEqual(units.map((u) => u.id), ["i1", "i2"]);
});

test("deleteSulvoAdUnit sends DELETE with the Bearer key to /api/v2/inventory/unit/:id", async () => {
  let receivedMethod: unknown;
  let receivedAuth: unknown;
  let receivedUrl = "";
  const fetchImpl: typeof fetch = async (url, init) => {
    receivedUrl = String(url);
    receivedMethod = init?.method;
    receivedAuth = (init?.headers as Record<string, string>).authorization;
    return jsonResponse({ data: { deleted: true } });
  };
  await deleteSulvoAdUnit("unit-9", KEY, { apiUrl: API, fetchImpl });
  assert.equal(receivedMethod, "DELETE");
  assert.equal(receivedAuth, "Bearer key-123");
  assert.equal(new URL(receivedUrl).pathname, "/api/v2/inventory/unit/unit-9");
});

test("deleteSulvoAdUnit requires an ad unit id", async () => {
  let called = false;
  const fetchImpl: typeof fetch = async () => {
    called = true;
    return jsonResponse({ data: {} });
  };
  await assert.rejects(() => deleteSulvoAdUnit("  ", KEY, { apiUrl: API, fetchImpl }), SulvoApiError);
  assert.equal(called, false);
});

test("formatSulvoAdUnitResult renders markdown and json", () => {
  const unit = { id: "unit-1", root: "example.com_1", description: "Display", type: "display", domain: "example.com", size: { width: 300, height: 250 }, raw: {} };
  const markdown = formatSulvoAdUnitResult(unit, "markdown");
  assert.match(markdown, /Sulvo Ad Unit Created/);
  assert.match(markdown, /unit-1/);
  assert.match(markdown, /example\.com_1/);
  assert.equal(JSON.parse(formatSulvoAdUnitResult(unit, "json")).id, "unit-1");
});

async function rejectsWithSulvoError(action: () => Promise<unknown>): Promise<SulvoApiError> {
  try {
    await action();
  } catch (error) {
    assert.ok(error instanceof SulvoApiError, `expected SulvoApiError, got ${String(error)}`);
    return error;
  }
  assert.fail("Expected SulvoApiError.");
}
