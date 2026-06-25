import test from "node:test";
import assert from "node:assert/strict";

import {
  SulvoApiError,
  authenticateAndCreateAdUnit,
  createSulvoAdUnit,
  createSulvoInterstitialUnits,
  formatSulvoAdUnitResult,
  isAccountNotApprovedError,
  type SulvoSession,
} from "./adUnits.js";

const API = "https://surge.sulvo.test/api";

function loginResponse(): Response {
  const headers = new Headers({ "content-type": "application/json" });
  headers.append("set-cookie", "ac_tk=access-1; Path=/; HttpOnly; Secure");
  headers.append("set-cookie", "rf_tk=refresh-1; Path=/; HttpOnly; Secure");
  return new Response(JSON.stringify({ data: { user: { id: "u1", email: "pub@example.com" } } }), { status: 200, headers });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("createSulvoAdUnit forwards the session cookie and returns the unit", async () => {
  let receivedCookie: unknown;
  let receivedMethod: unknown;
  let receivedBody: unknown;
  const fetchImpl: typeof fetch = async (url, init) => {
    receivedMethod = init?.method;
    receivedCookie = (init?.headers as Record<string, string>).cookie;
    receivedBody = JSON.parse(String(init?.body));
    assert.equal(String(url), "https://surge.sulvo.test/api/inventory/unit");
    return jsonResponse({ data: { _id: "unit-1", root: "example.com_1", description: "Display 300x250", type: "display", domain: "example.com", size: { width: 300, height: 250 } } });
  };

  const session: SulvoSession = { cookies: "ac_tk=access-1; rf_tk=refresh-1", user: {} };
  const result = await createSulvoAdUnit(
    { domain: "https://www.example.com/", type: "display", size: { width: 300, height: 250 } },
    session,
    { apiUrl: API, fetchImpl },
  );

  assert.equal(receivedMethod, "PUT");
  assert.equal(receivedCookie, "ac_tk=access-1; rf_tk=refresh-1");
  assert.deepEqual(receivedBody, { domain: "example.com", type: "display", size: { width: 300, height: 250 } });
  assert.equal(result.id, "unit-1");
  assert.equal(result.root, "example.com_1");
});

test("createSulvoAdUnit surfaces the approval gate as a recognizable error", async () => {
  const fetchImpl: typeof fetch = async () =>
    jsonResponse({ error: { message: "Account must be upgraded in order to create ads." } }, 500);
  const session: SulvoSession = { cookies: "ac_tk=x; rf_tk=y", user: {} };

  const error = await rejectsWithSulvoError(() =>
    createSulvoAdUnit({ domain: "example.com", type: "display", size: { responsive: "responsive_all" } }, session, { apiUrl: API, fetchImpl }),
  );
  assert.match(error.message, /must be upgraded/i);
  assert.equal(isAccountNotApprovedError(error), true);
});

test("createSulvoAdUnit rejects an invalid ad unit type before calling the API", async () => {
  let called = false;
  const fetchImpl: typeof fetch = async () => {
    called = true;
    return jsonResponse({ data: {} });
  };
  const session: SulvoSession = { cookies: "ac_tk=x; rf_tk=y", user: {} };
  await assert.rejects(
    () => createSulvoAdUnit({ domain: "example.com", type: "banner" as never }, session, { apiUrl: API, fetchImpl }),
    SulvoApiError,
  );
  assert.equal(called, false);
});

test("createSulvoInterstitialUnits returns the created units array", async () => {
  const fetchImpl: typeof fetch = async (url) => {
    assert.equal(String(url), "https://surge.sulvo.test/api/inventory/interstitial-units");
    return jsonResponse({ data: [{ _id: "i1", type: "interstitial_desktop", domain: "example.com" }, { _id: "i2", type: "interstitial_mobile", domain: "example.com" }] });
  };
  const session: SulvoSession = { cookies: "ac_tk=x; rf_tk=y", user: {} };
  const units = await createSulvoInterstitialUnits(
    { domain: "example.com", adTypes: ["interstitial_desktop", "interstitial_mobile"] },
    session,
    { apiUrl: API, fetchImpl },
  );
  assert.equal(units.length, 2);
  assert.deepEqual(units.map((u) => u.id), ["i1", "i2"]);
});

test("authenticateAndCreateAdUnit logs in then creates, threading the captured cookie", async () => {
  let createCookie: unknown;
  const fetchImpl: typeof fetch = async (url, init) => {
    const target = String(url);
    if (target.endsWith("/sessions")) return loginResponse();
    if (target.endsWith("/inventory/unit")) {
      createCookie = (init?.headers as Record<string, string>).cookie;
      return jsonResponse({ data: { _id: "unit-9", root: "example.com_9", type: "sticky_display" } });
    }
    throw new Error(`unexpected url ${target}`);
  };

  const result = await authenticateAndCreateAdUnit(
    { email: "pub@example.com", password: "secret1" },
    { domain: "example.com", type: "sticky_display", placement: 1 },
    { apiUrl: API, fetchImpl },
  );
  assert.equal(createCookie, "ac_tk=access-1; rf_tk=refresh-1");
  assert.equal(result.id, "unit-9");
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
