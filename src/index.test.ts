import test from "node:test";
import assert from "node:assert/strict";

import { getSulvoSignupStatus } from "./index.js";
import type { SulvoSignupStatusResult } from "./index.js";

test("public root export includes signup status helper", async () => {
  const result: SulvoSignupStatusResult = await getSulvoSignupStatus("abc123");

  assert.equal(result.status, "status_unavailable");
  assert.equal(result.userId, "abc123");
});
