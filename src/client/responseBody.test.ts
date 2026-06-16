import test from "node:test";
import assert from "node:assert/strict";

import {
  ResponseBodyLimitError,
  createAbortError,
  isAbortError,
  linkAbortSignal,
  readJsonResponseBody,
  throwIfAborted,
} from "./responseBody.js";

const encode = (value: string): Uint8Array => new TextEncoder().encode(value);

function streamResponse(chunks: Uint8Array[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "application/json" } });
}

function freshSignal(): AbortSignal {
  return new AbortController().signal;
}

test("readJsonResponseBody parses JSON spanning multiple chunks", async () => {
  const body = await readJsonResponseBody(streamResponse([encode('{"a":'), encode("1}")]), {
    emptyValue: null,
    label: "test",
    maxBytes: 100,
    signal: freshSignal(),
  });
  assert.deepEqual(body, { a: 1 });
});

test("readJsonResponseBody allows a body exactly at the byte cap", async () => {
  const body = await readJsonResponseBody(streamResponse([encode("aaaa")]), {
    emptyValue: "",
    label: "Body",
    maxBytes: 4,
    signal: freshSignal(),
  });
  assert.equal(body, "aaaa");
});

test("readJsonResponseBody rejects one byte over the cap", async () => {
  await assert.rejects(
    () =>
      readJsonResponseBody(streamResponse([encode("aaaaa")]), {
        emptyValue: "",
        label: "Body",
        maxBytes: 4,
        signal: freshSignal(),
      }),
    /Body exceeded 4 bytes/,
  );
});

test("readJsonResponseBody caps cumulative size across chunks, not just the first", async () => {
  await assert.rejects(
    () =>
      readJsonResponseBody(streamResponse([encode("aaa"), encode("bbb")]), {
        emptyValue: "",
        label: "Body",
        maxBytes: 4,
        signal: freshSignal(),
      }),
    ResponseBodyLimitError,
  );
});

test("readJsonResponseBody returns emptyValue for a blank body", async () => {
  const body = await readJsonResponseBody(streamResponse([encode("   ")]), {
    emptyValue: { empty: true },
    label: "test",
    maxBytes: 100,
    signal: freshSignal(),
  });
  assert.deepEqual(body, { empty: true });
});

test("readJsonResponseBody returns raw text when the body is not JSON", async () => {
  const body = await readJsonResponseBody(streamResponse([encode("not json")]), {
    emptyValue: "",
    label: "test",
    maxBytes: 100,
    signal: freshSignal(),
  });
  assert.equal(body, "not json");
});

test("readJsonResponseBody throws AbortError when the signal is already aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () =>
      readJsonResponseBody(streamResponse([encode('{"a":1}')]), {
        emptyValue: "",
        label: "test",
        maxBytes: 100,
        signal: controller.signal,
      }),
    (error) => error instanceof Error && error.name === "AbortError",
  );
});

test("throwIfAborted throws only when aborted; isAbortError/createAbortError agree", () => {
  throwIfAborted(undefined);
  const controller = new AbortController();
  throwIfAborted(controller.signal);
  controller.abort();
  assert.throws(() => throwIfAborted(controller.signal), (error) => isAbortError(error));
  assert.equal(isAbortError(createAbortError()), true);
  assert.equal(isAbortError(new Error("nope")), false);
});

test("linkAbortSignal forwards abort and detaches cleanly", () => {
  const controller = new AbortController();
  let fired = 0;
  const detach = linkAbortSignal(controller.signal, () => { fired += 1; });
  assert.equal(typeof detach, "function");
  detach?.();
  controller.abort();
  assert.equal(fired, 0);
  assert.equal(linkAbortSignal(undefined, () => undefined), undefined);
});
