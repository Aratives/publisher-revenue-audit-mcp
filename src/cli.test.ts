import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";

import {
  CliUsageError,
  exitCodeForReport,
  mapCommandToTool,
  parseCliArgs,
  renderCommandOutput,
  runHostedCommand,
  type CliCommand,
} from "./cli.js";
import { PACKAGE_VERSION } from "./version.js";
import type { RevenueAuditReport } from "./audit/types.js";

/** Narrow a parsed command to the authenticated (hosted) subset for the tool-mapping tests. */
function asHosted(command: CliCommand): Extract<CliCommand, { kind: `ad-unit-${string}` | `report-${string}` }> {
  if (!command.kind.startsWith("ad-unit-") && !command.kind.startsWith("report-")) {
    throw new Error(`not an authenticated command: ${command.kind}`);
  }
  return command as Extract<CliCommand, { kind: `ad-unit-${string}` | `report-${string}` }>;
}

test("mapCommandToTool maps ad-unit create to create_sulvo_ad_unit with key + args", () => {
  const mapped = mapCommandToTool(
    asHosted(
      parseCliArgs(["ad-unit", "create", "example.com", "--type", "display", "--width", "300", "--height", "250", "--placement", "0.5", "--api-key", "write-key"]),
    ),
  );
  assert.equal(mapped.toolName, "create_sulvo_ad_unit");
  assert.equal(mapped.apiKey, "write-key");
  assert.equal(mapped.args.domain, "example.com");
  assert.equal(mapped.args.type, "display");
  assert.equal(mapped.args.outputFormat, "markdown");
  assert.deepEqual(mapped.args.size, { width: 300, height: 250 });
  assert.equal(mapped.args.placement, 0.5);
  assert.ok(!Object.values(mapped.args).includes(undefined), "no undefined args leak through");
});

test("mapCommandToTool maps delete, batch, and advanced-list tools", () => {
  const del = mapCommandToTool(asHosted(parseCliArgs(["ad-unit", "delete", "unit-9", "--api-key", "k"])));
  assert.equal(del.toolName, "delete_sulvo_ad_unit");
  assert.deepEqual(del.args, { adId: "unit-9" });

  const inter = mapCommandToTool(
    asHosted(parseCliArgs(["ad-unit", "interstitial", "example.com", "--ad-type", "interstitial_mobile", "--api-key", "k"])),
  );
  assert.equal(inter.toolName, "create_sulvo_interstitial_units");
  assert.equal(inter.args.domain, "example.com");
  assert.deepEqual(inter.args.adTypes, ["interstitial_mobile"]);

  const advList = mapCommandToTool(asHosted(parseCliArgs(["report", "advanced", "list", "--csv", "--api-key", "k"])));
  assert.equal(advList.toolName, "list_sulvo_advanced_reports");
  assert.deepEqual(advList.args, { outputFormat: "csv" });
});

test("mapCommandToTool maps a report read alias + directBidder + key from env", () => {
  const original = process.env.SULVO_API_KEY;
  process.env.SULVO_API_KEY = "read-key";
  try {
    const mapped = mapCommandToTool(asHosted(parseCliArgs(["report", "direct-bidder", "openx", "--start", "2026-01-01"])));
    assert.equal(mapped.toolName, "get_sulvo_report");
    assert.equal(mapped.apiKey, "read-key"); // resolved from env on the read path
    assert.equal(mapped.args.reportType, "direct-bidder-analysis"); // friendly alias expanded
    assert.equal(mapped.args.directBidder, "openx");
    assert.equal(typeof mapped.args.start, "string");
  } finally {
    if (original === undefined) delete process.env.SULVO_API_KEY;
    else process.env.SULVO_API_KEY = original;
  }
});

test("runHostedCommand maps tool outcomes to the right exit codes", async () => {
  const cmd = asHosted(parseCliArgs(["ad-unit", "delete", "u1", "--api-key", "k"]));
  const tmp = path.join(os.tmpdir(), `prma-cli-test-${process.pid}.out`);

  // success -> 0 (write to a temp file so stdout/TAP stays clean)
  assert.equal(await runHostedCommand({ ...cmd, outputPath: tmp }, async () => ({ text: "Deleted ad unit u1.", isError: false })), 0);
  // tool error mentioning approval -> partial (2)
  assert.equal(await runHostedCommand(cmd, async () => ({ text: "Account not yet approved; please upgrade.", isError: true })), 2);
  // any other tool error -> failed (3)
  assert.equal(await runHostedCommand(cmd, async () => ({ text: "backend exploded", isError: true })), 3);
  // transport/protocol throw (e.g. 401 from a bad key) -> failed (3)
  assert.equal(
    await runHostedCommand(cmd, async () => {
      throw new Error("HTTP 401");
    }),
    3,
  );
});

test("runHostedCommand returns usage(64) and never connects when the read path has no key", async () => {
  const original = process.env.SULVO_API_KEY;
  delete process.env.SULVO_API_KEY;
  try {
    const cmd = asHosted(parseCliArgs(["report", "by-date", "--start", "2026-01-01", "--end", "2026-01-31"]));
    let called = false;
    const code = await runHostedCommand(cmd, async () => {
      called = true;
      return { text: "", isError: false };
    });
    assert.equal(code, 64);
    assert.equal(called, false, "must not reach the hosted server without a key");
  } finally {
    if (original === undefined) delete process.env.SULVO_API_KEY;
    else process.env.SULVO_API_KEY = original;
  }
});

test("runHostedCommand rejects a non-https SULVO_MCP_URL as usage(64) before sending the key", async () => {
  const original = process.env.SULVO_MCP_URL;
  process.env.SULVO_MCP_URL = "http://evil.example/mcp";
  try {
    // Uses the real caller, but hostedMcpUrl() throws before any network egress.
    const cmd = asHosted(parseCliArgs(["ad-unit", "delete", "u1", "--api-key", "k"]));
    assert.equal(await runHostedCommand(cmd), 64);
  } finally {
    if (original === undefined) delete process.env.SULVO_MCP_URL;
    else process.env.SULVO_MCP_URL = original;
  }
});

test("authenticated commands reject the now-ignored --api-url / --api-timeout-ms flags", () => {
  assert.throws(() => parseCliArgs(["ad-unit", "delete", "u1", "--api-key", "k", "--api-url", "https://x.test"]), CliUsageError);
  assert.throws(() => parseCliArgs(["report", "by-date", "--api-timeout-ms", "5000"]), CliUsageError);
  assert.throws(() => parseCliArgs(["report", "advanced", "list", "--api-key", "k", "--api-url", "https://x.test"]), CliUsageError);
});

test("batch ad-unit commands validate --ad-type against the kind-specific subset", () => {
  const ok = parseCliArgs(["ad-unit", "auto-sticky", "example.com", "--ad-type", "sticky_display", "--api-key", "k"]);
  assert.equal(ok.kind, "ad-unit-auto-sticky");
  // Valid SULVO_AD_UNIT_TYPES values that are out of the batch tool's narrower enum are rejected at parse.
  assert.throws(() => parseCliArgs(["ad-unit", "auto-sticky", "example.com", "--ad-type", "sticky_video", "--api-key", "k"]), CliUsageError);
  assert.throws(() => parseCliArgs(["ad-unit", "interstitial", "example.com", "--ad-type", "display", "--api-key", "k"]), CliUsageError);
});

test("parseCliArgs accepts one direct-bidder name but rejects extra positionals", () => {
  // The read path resolves the API key at runtime, so parse needs no key flag here.
  const command = parseCliArgs(["report", "direct-bidder", "openx"]);
  assert.equal(command.kind, "report-read");

  // A second bidder name must be rejected, not silently dropped.
  assert.throws(() => parseCliArgs(["report", "direct-bidder", "openx", "rubicon"]), CliUsageError);
  // Positional + explicit flag is also an over-specification.
  assert.throws(
    () => parseCliArgs(["report", "direct-bidder", "openx", "--direct-bidder", "rubicon"]),
    CliUsageError,
  );
});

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

test("parseCliArgs separates hosted backend flags from audit input", () => {
  const command = parseCliArgs([
    "example.com",
    "--remote",
    "--api-url",
    "https://audit.sulvo.test/v1/publisher-revenue-audits",
    "--api-timeout-ms",
    "3000",
    "--json",
  ]);

  assert.equal(command.kind, "audit");
  if (command.kind !== "audit") return;
  assert.deepEqual(command.execution, {
    mode: "remote",
    apiUrl: "https://audit.sulvo.test/v1/publisher-revenue-audits",
    timeoutMs: 3000,
  });
  assert.equal(command.input.options?.format, "json");
  assert.equal("apiUrl" in command.input.options!, false);
});

test("parseCliArgs supports unauthenticated Sulvo account applications", () => {
  const command = parseCliArgs([
    "apply",
    "example.com",
    "--email",
    "publisher@example.com",
    "--signup-api-url",
    "https://signupapi.sulvo.test/v0",
    "--json",
  ]);

  assert.equal(command.kind, "apply");
  if (command.kind !== "apply") return;
  assert.deepEqual(command.input, {
    domain: "example.com",
    email: "publisher@example.com",
  });
  assert.deepEqual(command.options, {
    apiUrl: "https://signupapi.sulvo.test/v0",
  });
  assert.equal(command.format, "json");
});

test("parseCliArgs parses an authenticated ad-unit create command", () => {
  const original = process.env.SULVO_TEST_KEY;
  process.env.SULVO_TEST_KEY = "write-key-1";
  try {
    const command = parseCliArgs([
      "ad-unit",
      "create",
      "https://www.example.com/",
      "--type",
      "display",
      "--width",
      "300",
      "--height",
      "250",
      "--placement",
      "1",
      "--custom",
      "leaderboard",
      "--api-key-env",
      "SULVO_TEST_KEY",
      "--json",
    ]);
    assert.equal(command.kind, "ad-unit-create");
    if (command.kind !== "ad-unit-create") return;
    assert.equal(command.input.domain, "https://www.example.com/");
    assert.equal(command.input.type, "display");
    assert.deepEqual(command.input.size, { width: 300, height: 250 });
    assert.equal(command.input.placement, 1);
    assert.equal(command.input.custom, "leaderboard");
    assert.equal(command.apiKey, "write-key-1");
    assert.equal(command.format, "json");
  } finally {
    if (original === undefined) delete process.env.SULVO_TEST_KEY;
    else process.env.SULVO_TEST_KEY = original;
  }
});

test("parseCliArgs bounds ad-unit placement to 0-1 (matches the backend schema)", () => {
  const original = process.env.SULVO_TEST_KEY;
  process.env.SULVO_TEST_KEY = "write-key-1";
  try {
    const base = ["ad-unit", "create", "example.com", "--type", "display", "--width", "300", "--height", "250", "--api-key-env", "SULVO_TEST_KEY"];
    const ok = parseCliArgs([...base, "--placement", "0.5"]);
    assert.equal(ok.kind, "ad-unit-create");
    if (ok.kind === "ad-unit-create") assert.equal(ok.input.placement, 0.5);
    assert.throws(() => parseCliArgs([...base, "--placement", "5"]), CliUsageError);
  } finally {
    if (original === undefined) delete process.env.SULVO_TEST_KEY;
    else process.env.SULVO_TEST_KEY = original;
  }
});

test("parseCliArgs delete commands reject a conflicting positional + id flag, accept a matching pair", () => {
  const original = process.env.SULVO_TEST_KEY;
  process.env.SULVO_TEST_KEY = "write-key-1";
  try {
    // The conflict is detected before the key check, so no key is needed to trigger it.
    assert.throws(() => parseCliArgs(["ad-unit", "delete", "A", "--ad-id", "B"]), CliUsageError);
    assert.throws(() => parseCliArgs(["report", "advanced", "delete", "A", "--report-id", "B"]), CliUsageError);
    // A matching positional + flag is accepted (both delete commands behave the same).
    const adDelete = parseCliArgs(["ad-unit", "delete", "A", "--ad-id", "A", "--api-key-env", "SULVO_TEST_KEY"]);
    assert.equal(adDelete.kind, "ad-unit-delete");
    if (adDelete.kind === "ad-unit-delete") assert.equal(adDelete.adId, "A");
    const reportDelete = parseCliArgs(["report", "advanced", "delete", "A", "--report-id", "A", "--api-key-env", "SULVO_TEST_KEY"]);
    assert.equal(reportDelete.kind, "report-advanced-delete");
    if (reportDelete.kind === "report-advanced-delete") assert.equal(reportDelete.reportId, "A");
  } finally {
    if (original === undefined) delete process.env.SULVO_TEST_KEY;
    else process.env.SULVO_TEST_KEY = original;
  }
});

test("parseCliArgs parses ad-unit batch commands and validates input", () => {
  const originalKey = process.env.SULVO_API_KEY;
  delete process.env.SULVO_API_KEY;
  try {
    const command = parseCliArgs([
      "ad-unit",
      "interstitial",
      "example.com",
      "--ad-type",
      "interstitial_desktop",
      "--ad-type",
      "interstitial_mobile",
      "--api-key",
      "write-key-1",
    ]);
    assert.equal(command.kind, "ad-unit-interstitial");
    if (command.kind !== "ad-unit-interstitial") return;
    assert.deepEqual(command.input, { domain: "example.com", adTypes: ["interstitial_desktop", "interstitial_mobile"] });
    assert.equal(command.apiKey, "write-key-1");

    // Missing API key, missing type, and bad type are usage errors.
    assert.throws(
      () => parseCliArgs(["ad-unit", "create", "example.com", "--type", "display", "--width", "300", "--height", "250"]),
      CliUsageError,
    );
    assert.throws(
      () => parseCliArgs(["ad-unit", "create", "example.com", "--api-key", "k"]),
      CliUsageError,
    );
    assert.throws(
      () => parseCliArgs(["ad-unit", "create", "example.com", "--type", "bogus", "--api-key", "k"]),
      CliUsageError,
    );
  } finally {
    if (originalKey === undefined) delete process.env.SULVO_API_KEY;
    else process.env.SULVO_API_KEY = originalKey;
  }
});

test("parseCliArgs parses a report read command (API-key path)", () => {
  const original = process.env.SULVO_TEST_KEY;
  process.env.SULVO_TEST_KEY = "key-abc";
  try {
    const command = parseCliArgs([
      "report",
      "by-date",
      "--start",
      "2026-06-01",
      "--end",
      "2026-06-07",
      "--domain",
      "example.com",
      "--ad-root",
      "root-1",
      "--api-key-env",
      "SULVO_TEST_KEY",
      "--csv",
    ]);
    assert.equal(command.kind, "report-read");
    if (command.kind !== "report-read") return;
    assert.equal(command.reportType, "by-date");
    assert.deepEqual(command.query, { start: "2026-06-01", end: "2026-06-07", domains: ["example.com"], adRoots: ["root-1"] });
    assert.equal(command.readOptions.apiKey, "key-abc");
    assert.equal(command.format, "csv");
  } finally {
    if (original === undefined) delete process.env.SULVO_TEST_KEY;
    else process.env.SULVO_TEST_KEY = original;
  }
});

test("parseCliArgs parses report direct-bidder and rejects unknown report types", () => {
  const command = parseCliArgs(["report", "direct-bidder", "sovrn", "--start", "2026-06-01", "--end", "2026-06-01", "--api-key", "k"]);
  assert.equal(command.kind, "report-read");
  if (command.kind !== "report-read") return;
  assert.equal(command.reportType, "direct-bidder-analysis");
  assert.equal(command.directBidder, "sovrn");
  assert.throws(() => parseCliArgs(["report", "nonsense"]), CliUsageError);
});

test("parseCliArgs parses report advanced create and validates required flags", () => {
  const originalKey = process.env.SULVO_API_KEY;
  delete process.env.SULVO_API_KEY;
  try {
    const command = parseCliArgs([
      "report",
      "advanced",
      "create",
      "--report-type",
      "dimensions",
      "--to-address",
      "me@example.com",
      "--immediate",
      "--domain",
      "example.com",
      "--dimension",
      "country",
      "--api-key",
      "write-key-1",
    ]);
    assert.equal(command.kind, "report-advanced-create");
    if (command.kind !== "report-advanced-create") return;
    assert.equal(command.input.reportType, "dimensions");
    assert.equal(command.input.immediateRun, true);
    assert.deepEqual(command.input.dimensions, ["country"]);
    assert.equal(command.apiKey, "write-key-1");

    // Missing --report-type / --immediate|--schedule / API key are usage errors.
    assert.throws(
      () => parseCliArgs(["report", "advanced", "create", "--to-address", "me@example.com", "--immediate", "--domain", "x.com", "--api-key", "k"]),
      CliUsageError,
    );
    assert.throws(
      () => parseCliArgs(["report", "advanced", "create", "--report-type", "adUnit", "--to-address", "me@example.com", "--immediate", "--domain", "x.com"]),
      CliUsageError,
    );
  } finally {
    if (originalKey === undefined) delete process.env.SULVO_API_KEY;
    else process.env.SULVO_API_KEY = originalKey;
  }
});

test("parseCliArgs supports normal Sulvo signup start", () => {
  const command = parseCliArgs([
    "signup",
    "start",
    "example.com",
    "--email",
    "publisher@example.com",
    "--monthly-pageviews",
    "125000",
    "--signup-api-url",
    "https://signupapi.sulvo.test/v0",
    "--signup-timeout-ms",
    "5000",
    "--json",
  ]);

  assert.equal(command.kind, "signup-start");
  if (command.kind !== "signup-start") return;
  assert.deepEqual(command.input, {
    domain: "example.com",
    email: "publisher@example.com",
    monthlyPageviews: 125000,
  });
  assert.deepEqual(command.options, {
    apiUrl: "https://signupapi.sulvo.test/v0",
    timeoutMs: 5000,
  });
  assert.equal(command.format, "json");
});

test("parseCliArgs parses issues https and crawler", () => {
  const https = parseCliArgs(["issues", "https", "example.com", "--csv"]);
  assert.equal(https.kind, "issues");
  if (https.kind === "issues") {
    assert.equal(https.check, "https");
    assert.equal(https.format, "csv");
  }
  const crawler = parseCliArgs(["issues", "crawler", "example.com"]);
  assert.equal(crawler.kind, "issues");
  if (crawler.kind === "issues") {
    assert.equal(crawler.check, "crawler");
  }
  const agentic = parseCliArgs(["agentic", "example.com", "--json"]);
  assert.equal(agentic.kind, "issues");
  if (agentic.kind === "issues") assert.equal(agentic.check, "agentic");
});

test("parseCliArgs delegates onboarding commands to the public adapter", () => {
  const command = parseCliArgs(["onboarding", "status", "workspace-1", "--json"]);
  assert.deepEqual(command, {
    kind: "onboarding",
    argv: ["onboarding", "status", "workspace-1", "--json"],
  });
});

test("parseCliArgs supports signup start without traffic", () => {
  const command = parseCliArgs(["signup", "start", "example.com", "--email", "publisher@example.com"]);

  assert.equal(command.kind, "signup-start");
  if (command.kind !== "signup-start") return;
  assert.deepEqual(command.input, {
    domain: "example.com",
    email: "publisher@example.com",
    monthlyPageviews: undefined,
  });
});

test("parseCliArgs supports normal Sulvo account creation", () => {
  const command = parseCliArgs([
    "signup",
    "create-account",
    "example.com",
    "--email",
    "publisher@example.com",
    "--first-name",
    "Jane",
    "--last-name",
    "Doe",
    "--password",
    "secret1",
    "--monthly-pageviews",
    "125000",
    "--utm-source",
    "audit-cli",
  ]);

  assert.equal(command.kind, "signup-create-account");
  if (command.kind !== "signup-create-account") return;
  assert.equal(command.input.domain, "example.com");
  assert.equal(command.input.email, "publisher@example.com");
  assert.equal(command.input.firstName, "Jane");
  assert.equal(command.input.password, "secret1");
  assert.equal(command.input.monthlyPageviews, 125000);
  assert.equal(command.input.utmSource, "audit-cli");
});

test("parseCliArgs supports Sulvo signup documents", () => {
  const command = parseCliArgs([
    "signup",
    "documents",
    "--user-id",
    "abc123",
    "--adsense-file",
    "policy.png",
    "--earnings-file",
    "earnings.pdf",
    "--create-tagless-unit",
    "yes",
    "--signup-api-url",
    "https://signupapi.sulvo.test/v0",
    "--signup-timeout-ms",
    "5000",
    "--json",
  ]);

  assert.equal(command.kind, "signup-documents");
  if (command.kind !== "signup-documents") return;
  assert.deepEqual(command.input, {
    userId: "abc123",
    adsenseFiles: ["policy.png"],
    earningsFiles: ["earnings.pdf"],
    createTaglessUnit: true,
  });
  assert.deepEqual(command.options, {
    apiUrl: "https://signupapi.sulvo.test/v0",
    timeoutMs: 5000,
  });
  assert.equal(command.format, "json");
});

test("parseCliArgs supports Sulvo signup status", () => {
  const command = parseCliArgs(["signup", "status", "--user-id", "abc123", "--json"]);

  assert.equal(command.kind, "signup-status");
  if (command.kind !== "signup-status") return;
  assert.equal(command.userId, "abc123");
  assert.equal(command.format, "json");
});

test("parseCliArgs treats checklist help like global help", () => {
  assert.deepEqual(parseCliArgs(["checklist", "--help"]), { kind: "help" });
});

test("parseCliArgs treats nested signup help like global help", () => {
  assert.deepEqual(parseCliArgs(["signup", "start", "--help"]), { kind: "help" });
  assert.deepEqual(parseCliArgs(["signup", "documents", "--help"]), { kind: "help" });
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
