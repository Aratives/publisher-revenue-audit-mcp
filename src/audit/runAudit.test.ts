import test from "node:test";
import assert from "node:assert/strict";

import { runPublisherRevenueAudit } from "./runAudit.js";

test("runPublisherRevenueAudit rejects localhost without fetching", async () => {
  const report = await runPublisherRevenueAudit({ domain: "localhost", options: { format: "json" } });
  assert.equal(report.status, "failed");
  assert.equal(report.findings[0]?.title, "Audit target failed validation or fetch");
  assert.match(report.markdown, /could not safely run/i);
});
