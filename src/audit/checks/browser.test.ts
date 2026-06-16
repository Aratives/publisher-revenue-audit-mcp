import test from "node:test";
import assert from "node:assert/strict";

import { runBrowserDiagnostics } from "./browser.js";

test("runBrowserDiagnostics propagates parent aborts instead of downgrading them", async () => {
  const controller = new AbortController();
  controller.abort();

  await assert.rejects(
    () =>
      runBrowserDiagnostics("https://example.com", {
        domain: "example.com",
        signal: controller.signal,
      }),
    (error) => error instanceof Error && error.name === "AbortError",
  );
});
