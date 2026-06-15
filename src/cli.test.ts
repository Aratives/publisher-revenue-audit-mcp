import test from "node:test";
import assert from "node:assert/strict";

import { CliUsageError, exitCodeForReport, parseCliArgs, renderCommandOutput } from "./cli.js";
import { PACKAGE_VERSION } from "./version.js";
import type { RevenueAuditReport } from "./audit/types.js";

test("parseCliArgs treats a bare domain as an audit command", () => {
  const command = parseCliArgs([
    "example.com",
    "--json",
    "--vertical",
    "technology",
    "--average-cpm",
    "1.25",
    "--monthly-pageviews=500000",
    "--no-evidence",
  ]);

  assert.equal(command.kind, "audit");
  if (command.kind !== "audit") return;
  assert.equal(command.input.domain, "example.com");
  assert.equal(command.input.vertical, "technology");
  assert.equal(command.input.options?.format, "json");
  assert.equal(command.input.options?.includeEvidence, false);
  assert.equal(command.input.metrics?.averageCpm, 1.25);
  assert.equal(command.input.metrics?.monthlyPageviews, 500000);
});

test("parseCliArgs supports compact agent JSON as an audit shorthand", () => {
  const command = parseCliArgs(["audit", "example.com", "--compact", "--max-pages", "1"]);

  assert.equal(command.kind, "audit");
  if (command.kind !== "audit") return;
  assert.equal(command.format, "json");
  assert.equal(command.compact, true);
  assert.equal(command.input.options?.maxPages, 1);
});

test("parseCliArgs supports equals-style boolean assignments", () => {
  const command = parseCliArgs([
    "example.com",
    "--format=json",
    "--include-evidence=false",
    "--white-label=false",
    "--browser=false",
    "--compact=false",
  ]);

  assert.equal(command.kind, "audit");
  if (command.kind !== "audit") return;
  assert.equal(command.format, "json");
  assert.equal(command.compact, false);
  assert.equal(command.input.options?.includeEvidence, false);
  assert.equal(command.input.options?.whiteLabel, false);
  assert.equal(command.input.options?.enableBrowser, false);
});

test("parseCliArgs treats checklist help like global help", () => {
  assert.deepEqual(parseCliArgs(["checklist", "--help"]), { kind: "help" });
});

test("CLI version is sourced from package metadata", () => {
  assert.match(PACKAGE_VERSION, /^\d+\.\d+\.\d+/);
});

test("parseCliArgs rejects invalid flags and values", () => {
  assert.throws(() => parseCliArgs(["example.com", "--vertical", "finance"]), CliUsageError);
  assert.throws(() => parseCliArgs(["example.com", "--max-pages", "9"]), CliUsageError);
  assert.throws(() => parseCliArgs(["example.com", "--compact", "--markdown"]), CliUsageError);
  assert.throws(() => parseCliArgs(["example.com", "--surprise"]), CliUsageError);
});

test("renderCommandOutput supports benchmarks JSON", () => {
  const command = parseCliArgs(["benchmarks", "--vertical", "technology", "--json"]);

  assert.equal(command.kind, "benchmarks");
  if (command.kind !== "benchmarks") return;
  const parsed = JSON.parse(renderCommandOutput(command));
  assert.equal(parsed.vertical, "technology");
  assert.equal(parsed.benchmark.lift, "+216%");
});

test("renderCommandOutput emits compact audit JSON", () => {
  const command = parseCliArgs(["example.com", "--compact"]);
  assert.equal(command.kind, "audit");
  if (command.kind !== "audit") return;

  const parsed = JSON.parse(renderCommandOutput(command, sampleReport));
  assert.equal(parsed.domain, "example.com");
  assert.equal(parsed.findingCounts.warn, 1);
  assert.equal(parsed.markdown, undefined);
  assert.equal(parsed.topFindings[0].title, "Consent signals");
});

test("exitCodeForReport maps audit process status to typed exits", () => {
  assert.equal(exitCodeForReport({ ...sampleReport, status: "completed" }), 0);
  assert.equal(exitCodeForReport({ ...sampleReport, status: "partial" }), 2);
  assert.equal(exitCodeForReport({ ...sampleReport, status: "failed" }), 3);
});

const sampleReport: RevenueAuditReport = {
  domain: "example.com",
  generatedAt: "2026-06-15T00:00:00.000Z",
  status: "completed",
  summary: "Sample summary.",
  findings: [
    {
      status: "warn",
      title: "Consent signals",
      evidence: "No CMP signal.",
      impact: "Regulated traffic may lose addressability.",
      recommendation: "Validate first-visit consent behavior.",
      confidence: "medium",
    },
  ],
  revenueImpactMatrix: [
    {
      priority: "P1",
      issue: "Consent and auction sequencing",
      impact: "Regulated traffic may lose addressability.",
      confidence: "medium",
      effort: "medium",
      owner: "Ad Ops + Privacy",
      validateWith: "EU/UK first-visit test.",
    },
  ],
  checksRun: [{ name: "homepage fetch", status: "pass", evidence: "HTTP 200" }],
  artifacts: [],
  limitations: ["Sample limitation."],
  markdown: "# Publisher Public Revenue Screen: example.com",
};
