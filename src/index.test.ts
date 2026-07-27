import test from "node:test";
import assert from "node:assert/strict";

import { getSulvoSignupStatus, resolveOnboardingApiUrl } from "./index.js";
import type { OnboardingNextAction, SulvoSignupStatusResult } from "./index.js";

test("public root export includes signup status helper", async () => {
  const result: SulvoSignupStatusResult = await getSulvoSignupStatus("abc123");

  assert.equal(result.status, "status_unavailable");
  assert.equal(result.userId, "abc123");
});

test("public root export includes onboarding adapter types and URL resolver", () => {
  const nextAction: OnboardingNextAction = {
    code: "connect_provider",
    href: null,
    blockingReasonCodes: ["provider_not_connected"],
  };
  assert.equal(nextAction.code, "connect_provider");
  assert.equal(resolveOnboardingApiUrl().href, "https://surge.sulvo.com/api/onboarding/v1/");
});
