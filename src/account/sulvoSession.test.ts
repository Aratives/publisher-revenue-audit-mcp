import test from "node:test";
import assert from "node:assert/strict";

import {
  SulvoApiError,
  resolveSulvoApiBaseUrl,
  resolveSulvoApiKey,
  resolveSulvoApiKeyFromEnv,
  sulvoResponseError,
} from "./sulvoSession.js";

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

test("resolveSulvoApiKeyFromEnv error is scope-neutral (covers write tools, not just read)", () => {
  const original = process.env.SULVO_API_KEY;
  delete process.env.SULVO_API_KEY;
  try {
    assert.throws(
      () => resolveSulvoApiKeyFromEnv(),
      (error: unknown) => {
        assert.ok(error instanceof SulvoApiError);
        assert.doesNotMatch(error.message, /Read-only/);
        assert.match(error.message, /inventory:write|reports:write/);
        return true;
      },
    );
  } finally {
    restore("SULVO_API_KEY", original);
  }
});

test("sulvoResponseError surfaces an actionable scope hint for 401 and 403", () => {
  const unauth = sulvoResponseError({}, 401);
  assert.ok(unauth instanceof SulvoApiError);
  assert.equal(unauth.status, 401);

  const forbidden = sulvoResponseError({}, 403);
  assert.ok(forbidden instanceof SulvoApiError);
  assert.equal(forbidden.status, 403);
  assert.match(forbidden.message, /403/);
  assert.match(forbidden.message, /scope/);
});

test("resolveSulvoApiKeyFromEnv requires SULVO_API_KEY to be set", () => {
  const original = process.env.SULVO_API_KEY;
  delete process.env.SULVO_API_KEY;
  try {
    assert.throws(() => resolveSulvoApiKeyFromEnv(), SulvoApiError);
    process.env.SULVO_API_KEY = "env-key";
    assert.equal(resolveSulvoApiKeyFromEnv(), "env-key");
  } finally {
    restore("SULVO_API_KEY", original);
  }
});
