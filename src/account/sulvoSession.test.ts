import test from "node:test";
import assert from "node:assert/strict";

import {
  SulvoApiError,
  loginToSulvo,
  resolveSulvoApiBaseUrl,
  resolveSulvoApiKey,
  resolveSulvoCredentialsFromEnv,
} from "./sulvoSession.js";

const API = "https://surge.sulvo.test/api";

function loginResponse(): Response {
  const headers = new Headers({ "content-type": "application/json" });
  headers.append("set-cookie", "ac_tk=access-1; Path=/; HttpOnly; Secure");
  headers.append("set-cookie", "rf_tk=refresh-1; Path=/; HttpOnly; Secure");
  headers.append("set-cookie", "other=ignored; Path=/");
  return new Response(JSON.stringify({ data: { user: { id: "u1", email: "pub@example.com" } } }), { status: 200, headers });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test("resolveSulvoApiBaseUrl defaults to production, honors override, and enforces https", () => {
  const original = process.env.SULVO_API_URL;
  delete process.env.SULVO_API_URL;
  try {
    assert.equal(resolveSulvoApiBaseUrl().href, "https://surge.sulvo.com/api");
    assert.equal(resolveSulvoApiBaseUrl("https://staging.sulvo.com/api/").href, "https://staging.sulvo.com/api");
    assert.equal(resolveSulvoApiBaseUrl("http://localhost:3000/api").hostname, "localhost");
    assert.throws(() => resolveSulvoApiBaseUrl("http://surge.sulvo.com/api"), SulvoApiError);
  } finally {
    restore("SULVO_API_URL", original);
  }
});

test("resolveSulvoCredentialsFromEnv requires both env vars", () => {
  const originalEmail = process.env.SULVO_EMAIL;
  const originalPassword = process.env.SULVO_PASSWORD;
  delete process.env.SULVO_EMAIL;
  delete process.env.SULVO_PASSWORD;
  try {
    assert.throws(() => resolveSulvoCredentialsFromEnv(), SulvoApiError);
    process.env.SULVO_EMAIL = "pub@example.com";
    process.env.SULVO_PASSWORD = "secret1";
    assert.deepEqual(resolveSulvoCredentialsFromEnv(), { email: "pub@example.com", password: "secret1" });
  } finally {
    restore("SULVO_EMAIL", originalEmail);
    restore("SULVO_PASSWORD", originalPassword);
  }
});

test("resolveSulvoApiKey reads the explicit value then the env, treating blank as unset", () => {
  const original = process.env.SULVO_API_KEY;
  delete process.env.SULVO_API_KEY;
  try {
    assert.equal(resolveSulvoApiKey(), "");
    assert.equal(resolveSulvoApiKey("explicit-key"), "explicit-key");
    process.env.SULVO_API_KEY = "  ";
    assert.equal(resolveSulvoApiKey(), "");
    process.env.SULVO_API_KEY = "env-key";
    assert.equal(resolveSulvoApiKey(), "env-key");
  } finally {
    restore("SULVO_API_KEY", original);
  }
});

test("loginToSulvo posts credentials and captures only the session cookies", async () => {
  let receivedUrl = "";
  let receivedBody: unknown;
  const fetchImpl: typeof fetch = async (url, init) => {
    receivedUrl = String(url);
    receivedBody = JSON.parse(String(init?.body));
    return loginResponse();
  };

  const session = await loginToSulvo({ email: "Pub@Example.com", password: "secret1" }, { apiUrl: API, fetchImpl });

  assert.equal(receivedUrl, "https://surge.sulvo.test/api/sessions");
  assert.deepEqual(receivedBody, { email: "pub@example.com", password: "secret1" });
  assert.equal(session.cookies, "ac_tk=access-1; rf_tk=refresh-1");
  assert.equal((session.user as { id?: string }).id, "u1");
});

test("loginToSulvo surfaces invalid credentials as a clear error", async () => {
  const fetchImpl: typeof fetch = async () => jsonResponse({ error: { message: "nope" } }, 401);
  await assert.rejects(
    () => loginToSulvo({ email: "pub@example.com", password: "bad" }, { apiUrl: API, fetchImpl }),
    (error) => error instanceof SulvoApiError && /invalid email or password/i.test(error.message),
  );
});
