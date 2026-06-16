import test from "node:test";
import assert from "node:assert/strict";

import { runPageSpeedDiagnostics } from "./pageSpeed.js";

test("runPageSpeedDiagnostics propagates parent aborts", async () => {
  const controller = new AbortController();
  controller.abort();

  await assert.rejects(
    () => runPageSpeedDiagnostics("https://example.com", { signal: controller.signal }),
    (error) => error instanceof Error && error.name === "AbortError",
  );
});

test("runPageSpeedDiagnostics treats stalled response bodies as unavailable", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(neverClosingStream(), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;

  try {
    const result = await runPageSpeedDiagnostics("https://example.com", { timeoutMs: 20 });
    assert.equal(result.findings[0]?.title, "PageSpeed diagnostics unavailable");
    assert.equal(result.checks[0]?.name, "PageSpeed diagnostics");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function neverClosingStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("{"));
    },
    cancel() {
      return undefined;
    },
  });
}
