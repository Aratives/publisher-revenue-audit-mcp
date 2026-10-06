import test from "node:test";
import assert from "node:assert/strict";

import { withDeadline } from "./cli.js";

test("withDeadline returns a settled result and rejects a hung promise", async () => {
  assert.equal(await withDeadline(Promise.resolve("ok"), 50, "stopped"), "ok");
  await assert.rejects(withDeadline(new Promise(() => undefined), 20, "stopped"), /stopped/);
});
