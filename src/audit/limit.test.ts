import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

import { createLimiter, normalizeConcurrency } from "./limit.js";

test("normalizeConcurrency clamps public audit concurrency", () => {
  assert.equal(normalizeConcurrency(undefined), 2);
  assert.equal(normalizeConcurrency(0), 1);
  assert.equal(normalizeConcurrency(3), 3);
  assert.equal(normalizeConcurrency(99), 5);
});

test("createLimiter limits concurrent work", async () => {
  const limit = createLimiter(2);
  let active = 0;
  let peak = 0;

  await Promise.all(
    Array.from({ length: 6 }, (_, index) =>
      limit(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await delay(5);
        active -= 1;
        return index;
      }),
    ),
  );

  assert.equal(peak, 2);
});
