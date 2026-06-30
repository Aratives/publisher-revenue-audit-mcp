import test from "node:test";
import assert from "node:assert/strict";

import { SulvoApiError } from "./sulvoSession.js";
import { assertSulvoAccountApproved, getSulvoAccountStatus } from "./approval.js";

const API = "https://surge.sulvo.test/api";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("getSulvoAccountStatus GETs /v2/account/status with the Bearer key and parses the status", async () => {
  let receivedUrl = "";
  let receivedAuth: unknown;
  const fetchImpl: typeof fetch = async (url, init) => {
    receivedUrl = String(url);
    receivedAuth = (init?.headers as Record<string, string>).authorization;
    return jsonResponse({ data: { status: "approved", approved: true } });
  };
  const result = await getSulvoAccountStatus("key-123", { apiUrl: API, fetchImpl });
  assert.equal(new URL(receivedUrl).pathname, "/api/v2/account/status");
  assert.equal(receivedAuth, "Bearer key-123");
  assert.deepEqual(result, { status: "approved", approved: true });
});

test("getSulvoAccountStatus maps an unrecognized status to 'unknown' (not approved)", async () => {
  const fetchImpl: typeof fetch = async () => jsonResponse({ data: { status: "weird" } });
  assert.deepEqual(await getSulvoAccountStatus("k", { apiUrl: API, fetchImpl }), { status: "unknown", approved: false });
});

test("assertSulvoAccountApproved passes only for a fully-approved account", async () => {
  const fetchImpl: typeof fetch = async () => jsonResponse({ data: { status: "approved", approved: true } });
  await assertSulvoAccountApproved("k", { apiUrl: API, fetchImpl }); // resolves, no throw
});

test("assertSulvoAccountApproved blocks limited/denied/suspended/unknown with a recognizable approval error", async () => {
  for (const status of ["limited", "denied", "suspended", "unknown"]) {
    const fetchImpl: typeof fetch = async () => jsonResponse({ data: { status } });
    await assert.rejects(
      () => assertSulvoAccountApproved("k", { apiUrl: API, fetchImpl }),
      (error: unknown) => {
        assert.ok(error instanceof SulvoApiError);
        assert.equal(error.code, "approval");
        assert.match(error.message, /approv/i); // isAccountNotApprovedError + CLI exit mapping recognize it
        return true;
      },
    );
  }
});

test("assertSulvoAccountApproved fails closed when the status check itself errors", async () => {
  const failures: Array<typeof fetch> = [
    (async () => jsonResponse({}, 401)) as typeof fetch, // bad key
    (async () => jsonResponse({}, 403)) as typeof fetch, // missing scope / forbidden
    (async () => jsonResponse({}, 500)) as typeof fetch, // upstream error
    (async () => {
      throw new Error("boom");
    }) as typeof fetch, // network failure
  ];
  for (const fetchImpl of failures) {
    await assert.rejects(
      () => assertSulvoAccountApproved("k", { apiUrl: API, fetchImpl }),
      (error: unknown) => {
        assert.ok(error instanceof SulvoApiError);
        assert.equal(error.code, "approval"); // denied, not allowed-through
        return true;
      },
    );
  }
});
