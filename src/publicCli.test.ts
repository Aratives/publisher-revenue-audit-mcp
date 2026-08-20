import test from "node:test";
import assert from "node:assert/strict";

import { parsePublicCliArgs, publicUsageText } from "./publicCli.js";

test("parsePublicCliArgs treats a bare domain as a hosted audit command", () => {
  const command = parsePublicCliArgs(["example.com", "--json", "--max-pages", "1", "--no-evidence"]);

  assert.equal(command.kind, "audit");
  if (command.kind !== "audit") return;
  assert.equal(command.input.domain, "example.com");
  assert.equal(command.format, "json");
  assert.equal(command.input.options?.maxPages, 1);
  assert.equal(command.input.options?.includeEvidence, false);
});

test("parsePublicCliArgs separates hosted backend flags from audit input", () => {
  const command = parsePublicCliArgs([
    "audit",
    "example.com",
    "--api-url",
    "https://audit.sulvo.test/v1/publisher-revenue-audits",
    "--api-timeout-ms",
    "3000",
    "--compact",
  ]);

  assert.equal(command.kind, "audit");
  if (command.kind !== "audit") return;
  assert.deepEqual(command.execution, {
    apiUrl: "https://audit.sulvo.test/v1/publisher-revenue-audits",
    timeoutMs: 3000,
  });
  assert.equal(command.input.options?.compact, true);
});

test("parsePublicCliArgs supports ad fixer launch and plan commands", () => {
  const launch = parsePublicCliArgs(["ad-fixer", "launch", "example.com", "--viewport", "mobile", "--auto-render", "--json"]);
  assert.equal(launch.kind, "ad-fixer-launch");
  if (launch.kind !== "ad-fixer-launch") return;
  assert.equal(launch.domain, "example.com");
  assert.equal(launch.viewport, "mobile");
  assert.equal(launch.autoRender, true);
  assert.equal(launch.format, "json");

  const plan = parsePublicCliArgs([
    "ad-fixer",
    "plan",
    "example.com",
    "--selection-file",
    "proposal.json",
    "--ads-txt-file",
    "ads.txt",
    "--customer-id",
    "client-1",
    "--site-management-connected",
    "true",
  ]);
  assert.equal(plan.kind, "ad-fixer-plan");
  if (plan.kind !== "ad-fixer-plan") return;
  assert.equal(plan.selectionFile, "proposal.json");
  assert.equal(plan.adsTxtFile, "ads.txt");
  assert.equal(plan.customerId, "client-1");
  assert.equal(plan.siteManagementConnected, true);
});
test("parsePublicCliArgs rejects private package commands", () => {
  assert.throws(() => parsePublicCliArgs(["checklist"]), /not part of the public package/);
  assert.throws(() => parsePublicCliArgs(["benchmarks"]), /not part of the public package/);
  assert.throws(() => parsePublicCliArgs(["ad-unit", "create", "example.com"]), /not part of the public package/);
});

test("parsePublicCliArgs supports signup status and document upload commands", () => {
  const status = parsePublicCliArgs(["signup", "status", "--user-id", "abc123", "--json"]);
  assert.equal(status.kind, "signup-status");
  if (status.kind !== "signup-status") return;
  assert.equal(status.userId, "abc123");
  assert.equal(status.format, "json");

  const documents = parsePublicCliArgs([
    "signup",
    "documents",
    "--user-id",
    "abc123",
    "--adsense-file",
    "policy.png",
    "--earnings-file",
    "earnings.pdf",
    "--create-tagless-unit",
    "false",
  ]);
  assert.equal(documents.kind, "signup-documents");
  if (documents.kind !== "signup-documents") return;
  assert.deepEqual(documents.input, {
    userId: "abc123",
    adsenseFiles: ["policy.png"],
    earningsFiles: ["earnings.pdf"],
    createTaglessUnit: false,
  });
});

test("publicUsageText documents public commands only", () => {
  const text = publicUsageText();
  assert.match(text, /publisher-revenue-audit audit/);
  assert.match(text, /signup create-account/);
  assert.match(text, /ad-fixer launch/);
  assert.doesNotMatch(text, /ad-unit create/);
  assert.doesNotMatch(text, /benchmarks/);
});