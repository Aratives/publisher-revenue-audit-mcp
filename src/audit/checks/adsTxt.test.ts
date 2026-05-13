import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { evaluateAdsTxt, parseAdsTxt } from "./adsTxt.js";

function fixture(name: string): string {
  return readFileSync(path.join(process.cwd(), "test", "fixtures", name), "utf8");
}

test("parseAdsTxt extracts records, variables, duplicates, and counts", () => {
  const parsed = parseAdsTxt(fixture("ads-good.txt"));
  assert.equal(parsed.records.length, 3);
  assert.equal(parsed.variables.get("OWNERDOMAIN"), "example.com");
  assert.equal(parsed.variables.get("MANAGERDOMAIN"), "example.com");
  assert.equal(parsed.directCount, 1);
  assert.equal(parsed.resellerCount, 2);
  assert.equal(parsed.duplicateCount, 0);
});

test("evaluateAdsTxt passes clean files", () => {
  const result = evaluateAdsTxt(200, fixture("ads-good.txt"));
  assert.equal(result.finding.status, "pass");
  assert.equal(result.analysis?.records.length, 3);
  assert.equal(result.checks.some((check) => check.name === "ads.txt accessibility"), true);
});

test("evaluateAdsTxt warns on malformed or stale-looking files", () => {
  const result = evaluateAdsTxt(200, fixture("ads-problem.txt"));
  assert.equal(result.finding.status, "warn");
  assert.match(result.finding.evidence, /malformed/);
  assert.match(result.finding.evidence, /duplicate/);
  assert.equal(result.checks.find((check) => check.name === "ads.txt ownership context")?.status, "manual_review");
});

test("evaluateAdsTxt treats missing owner variables as contextual only", () => {
  const result = evaluateAdsTxt(200, "google.com, pub-123, DIRECT, f08c47fec0942fa0\n");
  assert.equal(result.finding.status, "pass");
  assert.match(result.finding.evidence, /Contextual transparency signal/);
  assert.equal(result.checks.find((check) => check.name === "ads.txt ownership context")?.status, "manual_review");
});

test("evaluateAdsTxt fails inaccessible files", () => {
  const result = evaluateAdsTxt(404, "");
  assert.equal(result.finding.status, "fail");
  assert.equal(result.checks[0]?.status, "fail");
});
