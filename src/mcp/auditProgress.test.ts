import test from "node:test";
import assert from "node:assert/strict";

import { MCP_AUDIT_BUDGET_MESSAGE, runWithinMcpBudget, withAuditProgress, type AuditProgressNotification } from "./auditProgress.js";

test("withAuditProgress pulses while the audit runs and stops when it finishes", async () => {
  const notes: AuditProgressNotification[] = [];
  let release!: (value: string) => void;
  const work = new Promise<string>((resolve) => {
    release = resolve;
  });
  const pending = withAuditProgress(
    {
      _meta: { progressToken: "audit-1" },
      sendNotification: async (notification: AuditProgressNotification) => {
        notes.push(notification);
      },
    },
    work,
    15,
  );

  await delay(50);
  assert.ok(notes.length >= 2);
  assert.equal(notes[0]?.params.progressToken, "audit-1");
  assert.equal(notes[0]?.params.message, "Hosted audit is still running.");

  release("done");
  assert.equal(await pending, "done");
  const stoppedAt = notes.length;
  await delay(40);
  assert.equal(notes.length, stoppedAt);
});

test("withAuditProgress stays quiet when the client sent no progress token", async () => {
  let calls = 0;
  const result = await withAuditProgress(
    {
      sendNotification: async () => {
        calls += 1;
      },
    },
    Promise.resolve("ok"),
    5,
  );
  assert.equal(result, "ok");
  await delay(20);
  assert.equal(calls, 0);
});

test("runWithinMcpBudget turns an abort into the MCP timeout message", async () => {
  await assert.rejects(
    () =>
      runWithinMcpBudget(
        (signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => {
              const error = new Error("The operation was aborted.");
              error.name = "AbortError";
              reject(error);
            });
          }),
        15,
      ),
    /50 second MCP time budget/,
  );
});

test("runWithinMcpBudget leaves a normal failure alone", async () => {
  await assert.rejects(
    () => runWithinMcpBudget(() => Promise.reject(new Error("backend exploded")), 50),
    /backend exploded/,
  );
  assert.doesNotMatch(MCP_AUDIT_BUDGET_MESSAGE, /backend exploded/);
});

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
