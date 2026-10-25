import test from "node:test";
import assert from "node:assert/strict";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createServer } from "./server.js";
import type { RevenueAuditInput } from "../audit/types.js";

test("audit wire schema retains bounds and omitted artifact paths retain the configured fallback", async () => {
  const received: RevenueAuditInput[] = [];
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createServer({
    runAudit: async (input) => {
      received.push(input);
      return { domain: input.domain, generatedAt: "2026-10-24T00:00:00.000Z", status: "failed", summary: "fixture",
        findings: [], revenueImpactMatrix: [], checksRun: [], artifacts: [], limitations: [], markdown: "fixture" };
    },
  });
  const client = new Client({ name: "schema-compatibility-test", version: "1" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const tool = (await client.listTools()).tools.find((item) => item.name === "run_publisher_revenue_audit")!;
    assert.deepEqual(tool.inputSchema.required, ["domain"]);
    const options = tool.inputSchema.properties?.options as { properties: Record<string, Record<string, unknown>>; required?: string[] };
    assert.equal(options.properties.maxPages.minimum, 1);
    assert.equal(options.properties.maxPages.maximum, 5);
    assert.equal(options.properties.artifactsDir.default, "audit-artifacts");
    assert.equal(options.properties.artifactsDir.minLength, 1);
    assert.ok(!options.required?.includes("artifactsDir"));
    for (const args of [{ options: {} }, { domain: "example.com", options: { maxPages: 6 } },
      { domain: "example.com", options: { artifactsDir: "" } }, { domain: "example.com", metrics: { fillRate: 101 } }]) {
      assert.equal((await client.callTool({ name: tool.name, arguments: args })).isError, true);
    }
    assert.equal(received.length, 0, "invalid arguments must never reach the audit engine");
    const result = await client.callTool({ name: tool.name, arguments: {
      domain: "example.com", unlisted: true, metrics: { fillRate: 75, injectedMetric: 1 },
      options: { format: "json", enableBrowser: true, includeScreenshots: true, injectedOption: true },
    } });
    assert.notEqual(result.isError, true);
    assert.equal(Object.hasOwn(received[0].options!, "artifactsDir"), false, "the schema must not mask AUDIT_ARTIFACTS_DIR");
    assert.equal(Object.hasOwn(received[0], "unlisted"), false);
    assert.equal(Object.hasOwn(received[0].options!, "injectedOption"), false);
    assert.equal(Object.hasOwn(received[0].metrics!, "injectedMetric"), false);
    await client.callTool({ name: tool.name, arguments: { domain: "example.com", options: { format: "json", artifactsDir: "custom-artifacts" } } });
    assert.equal(received[1].options?.artifactsDir, "custom-artifacts");
  } finally {
    await client.close();
    await server.close();
  }
});

test("MCP server exposes public audit tools and schemas", async () => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createServer({
    applyForAccount: async (input) => ({
      status: "submitted",
      email: input.email,
      domain: input.domain,
      completedAt: "2026-06-15T00:00:00.000Z",
      message: "Sulvo account application submitted for review.",
      nextSteps: ["Watch email.", "Wait for approval."],
    }),
  });
  const client = new Client({ name: "publisher-revenue-audit-test", version: "0.1.0" }, { capabilities: {} });

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  try {
    const tools = await client.listTools();
    const auditTool = tools.tools.find((tool) => tool.name === "run_publisher_revenue_audit");
    assert.ok(auditTool);
    assert.ok(tools.tools.some((tool) => tool.name === "get_publisher_revenue_audit_checklist"));
    assert.ok(tools.tools.some((tool) => tool.name === "get_publisher_monetization_benchmarks"));
    assert.ok(tools.tools.some((tool) => tool.name === "check_https_certificate"));
    assert.ok(tools.tools.some((tool) => tool.name === "check_crawler_blocks"));
    assert.ok(tools.tools.some((tool) => tool.name === "run_agentic_readiness_audit"));
    assert.ok(tools.tools.some((tool) => tool.name === "get_sulvo_boost_setup"));
    assert.ok(tools.tools.some((tool) => tool.name === "apply_for_sulvo_account"));
    assert.ok(tools.tools.some((tool) => tool.name === "start_sulvo_signup"));
    assert.ok(tools.tools.some((tool) => tool.name === "create_sulvo_signup_account"));
    assert.ok(tools.tools.some((tool) => tool.name === "update_sulvo_signup_company"));
    assert.ok(tools.tools.some((tool) => tool.name === "get_sulvo_signup_ads_txt"));
    assert.ok(tools.tools.some((tool) => tool.name === "get_sulvo_signup_status"));
    assert.ok(tools.tools.some((tool) => tool.name === "verify_sulvo_signup_ads_txt"));
    assert.ok(tools.tools.some((tool) => tool.name === "submit_sulvo_signup_documents"));
    const documentsTool = tools.tools.find((tool) => tool.name === "submit_sulvo_signup_documents");
    // Now a dashboard pointer — it no longer takes local-file params.
    assert.equal((documentsTool?.inputSchema.properties as Record<string, unknown> | undefined)?.confirmUpload, undefined);
    const startTool = tools.tools.find((tool) => tool.name === "start_sulvo_signup");
    assert.equal((startTool?.inputSchema.properties as Record<string, unknown> | undefined)?.signupApiUrl, undefined);

    const options = auditTool.inputSchema.properties?.options as
      | { properties?: Record<string, unknown> }
      | undefined;
    assert.ok(options?.properties?.enableBrowser);
    assert.ok(options?.properties?.enablePageSpeed);
    assert.ok(options?.properties?.concurrency);
    assert.ok(options?.properties?.compact);

    const result = await client.callTool({
      name: "run_publisher_revenue_audit",
      arguments: {
        domain: "localhost",
        options: { format: "json", maxPages: 1, concurrency: 1 },
      },
    });
    const parsed = JSON.parse(getText(result)) as { status: string; artifacts: unknown[] };
    assert.equal(parsed.status, "failed");
    assert.deepEqual(parsed.artifacts, []);

    const compactResult = await client.callTool({
      name: "run_publisher_revenue_audit",
      arguments: {
        domain: "localhost",
        options: { format: "json", compact: true, maxPages: 1, concurrency: 1 },
      },
    });
    const compactParsed = JSON.parse(getText(compactResult)) as { findingCounts?: { fail?: number }; markdown?: unknown };
    assert.equal(compactParsed.findingCounts?.fail, 1);
    assert.equal(compactParsed.markdown, undefined);

    // Invoke get_publisher_monetization_benchmarks tool
    const benchmarkResult = await client.callTool({
      name: "get_publisher_monetization_benchmarks",
      arguments: {
        vertical: "technology",
      },
    });
    const benchmarkText = getText(benchmarkResult);
    assert.ok(benchmarkText.includes("Industry Monetization Benchmarks"));
    assert.ok(benchmarkText.includes("+216%"));

    const defaultBenchmarkResult = await client.callTool({
      name: "get_publisher_monetization_benchmarks",
      arguments: {},
    });
    assert.equal(defaultBenchmarkResult.isError, undefined);
    assert.ok(getText(defaultBenchmarkResult).includes("Industry Monetization Benchmarks: OTHER"));

    const applicationResult = await client.callTool({
      name: "apply_for_sulvo_account",
      arguments: {
        domain: "example.com",
        email: "publisher@example.com",
        outputFormat: "json",
      },
    });
    const application = JSON.parse(getText(applicationResult)) as { status: string; email: string; domain: string };
    assert.equal(application.status, "submitted");
    assert.equal(application.email, "publisher@example.com");
    assert.equal(application.domain, "example.com");

    const statusResult = await client.callTool({
      name: "get_sulvo_signup_status",
      arguments: {
        userId: "abc123",
        outputFormat: "json",
      },
    });
    const status = JSON.parse(getText(statusResult)) as { status: string; userId: string };
    assert.equal(status.status, "status_unavailable");
    assert.equal(status.userId, "abc123");

    // Document upload was dropped from the MCP - the tool now points to onboarding.
    const documents = await client.callTool({ name: "submit_sulvo_signup_documents", arguments: {} });
    assert.notEqual(documents.isError, true);
    assert.match(getText(documents), /Sulvo onboarding/);
    assert.doesNotMatch(getText(documents), /dashboard[^.\n]*(earnings|CPM)/i);
  } finally {
    await client.close();
    await server.close();
  }
});

test("create_sulvo_ad_unit uses the env API key and the injected client", async () => {
  const originalKey = process.env.SULVO_API_KEY;
  process.env.SULVO_API_KEY = "write-key-1";

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let received: { apiKey?: unknown; input?: unknown } = {};
  const server = createServer({
    assertApproved: async () => {},
    createAdUnit: async (input, apiKey) => {
      received = { apiKey, input };
      return { id: "unit-1", root: "example.com_1", type: "display", domain: "example.com", size: { width: 300, height: 250 }, raw: {} };
    },
  });
  const client = new Client({ name: "publisher-revenue-audit-test", version: "0.1.0" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  try {
    const result = await client.callTool({
      name: "create_sulvo_ad_unit",
      arguments: { domain: "example.com", type: "display", size: { width: 300, height: 250 }, outputFormat: "json" },
    });
    assert.equal(result.isError, undefined);
    assert.equal(received.apiKey, "write-key-1");
    assert.equal((received.input as { type?: string }).type, "display");
    assert.equal(JSON.parse(getText(result)).id, "unit-1");
  } finally {
    if (originalKey === undefined) delete process.env.SULVO_API_KEY;
    else process.env.SULVO_API_KEY = originalKey;
    await client.close();
    await server.close();
  }
});

test("create_sulvo_ad_unit errors clearly when the env API key is missing", async () => {
  const originalKey = process.env.SULVO_API_KEY;
  delete process.env.SULVO_API_KEY;

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let called = false;
  const server = createServer({
    createAdUnit: async () => {
      called = true;
      return { id: "x", raw: {} };
    },
  });
  const client = new Client({ name: "publisher-revenue-audit-test", version: "0.1.0" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  try {
    const result = await client.callTool({
      name: "create_sulvo_ad_unit",
      arguments: { domain: "example.com", type: "display", size: { width: 300, height: 250 } },
    });
    assert.equal(result.isError, true);
    assert.match(getText(result), /SULVO_API_KEY/);
    assert.equal(called, false);
  } finally {
    if (originalKey === undefined) delete process.env.SULVO_API_KEY;
    else process.env.SULVO_API_KEY = originalKey;
    await client.close();
    await server.close();
  }
});

test("get_sulvo_report uses the env API key and the injected read client", async () => {
  const originalKey = process.env.SULVO_API_KEY;
  process.env.SULVO_API_KEY = "key-xyz";
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let received: { type?: unknown; apiKey?: unknown; directBidder?: unknown } = {};
  const server = createServer({
    assertApproved: async () => {},
    getReadReport: async (type, _query, options, extra) => {
      received = { type, apiKey: options?.apiKey, directBidder: extra?.directBidder };
      return [
        {
          date: "2026-06-01",
          grossEarnings: 99,
          rows: 10,
          Pageviews: 0,
          adrequest: 999,
          adrequests: 999,
          adRequests: 1000,
          RequestRpm: 4.2,
          requestRPM: 4.2,
          dashboardEarnings: 2,
          dashboardCPM: 1.5,
        },
      ];
    },
  });
  const client = new Client({ name: "publisher-revenue-audit-test", version: "0.1.0" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const result = await client.callTool({
      name: "get_sulvo_report",
      arguments: { reportType: "by-date", start: "2026-06-01", end: "2026-06-07", outputFormat: "json" },
    });
    assert.equal(result.isError, undefined);
    assert.equal(received.type, "by-date");
    assert.equal(received.apiKey, "key-xyz");
    const text = getText(result);
    assert.doesNotMatch(text, /grossEarnings|grossearnings|rows|pageviews|adrequest|adrequests|adRequests|ad requests|requestRPM|RequestRpm|dashboardEarnings|dashboardCPM/i);
    assert.deepEqual(JSON.parse(text), [{ date: "2026-06-01", earnings: 2, cpm: 1.5 }]);
  } finally {
    if (originalKey === undefined) delete process.env.SULVO_API_KEY;
    else process.env.SULVO_API_KEY = originalKey;
    await client.close();
    await server.close();
  }
});

test("hosted server (requireAuthInfoKey) blocks authenticated tools without a per-request key but keeps public tools open", async () => {
  const originalKey = process.env.SULVO_API_KEY;
  // A server-wide env key must NOT be used for an unauthenticated caller on a multi-tenant host.
  process.env.SULVO_API_KEY = "server-env-key-must-not-be-used";
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let reportCalled = false;
  const server = createServer({
    requireAuthInfoKey: true,
    assertApproved: async () => {},
    getReadReport: async () => {
      reportCalled = true;
      return [];
    },
  });
  const client = new Client({ name: "publisher-revenue-audit-test", version: "0.1.0" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    // Authenticated tool, no auth context (in-memory transport carries none): blocked, env key unused.
    const report = await client.callTool({ name: "get_sulvo_report", arguments: { reportType: "by-date" } });
    assert.equal(report.isError, true);
    assert.match(getText(report), /requires a connected Sulvo account|authenticate/i);
    assert.equal(reportCalled, false, "must not fall back to the server env key for an unauthenticated call");
    // Public tool still works with no authentication.
    const checklist = await client.callTool({ name: "get_publisher_revenue_audit_checklist", arguments: {} });
    assert.notEqual(checklist.isError, true);
  } finally {
    if (originalKey === undefined) delete process.env.SULVO_API_KEY;
    else process.env.SULVO_API_KEY = originalKey;
    await client.close();
    await server.close();
  }
});

test("authenticated tools are blocked for an unapproved account and never reach the Sulvo API", async () => {
  const originalKey = process.env.SULVO_API_KEY;
  process.env.SULVO_API_KEY = "key-unapproved";
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let reportCalled = false;
  const server = createServer({
    // The real assertApproved hits /v2/account/status; here it denies (fail-closed) like a
    // non-approved account. The gate must run BEFORE the report fetch.
    assertApproved: async () => {
      throw new Error("This Sulvo account is not approved (status: limited). Complete account approval in the Sulvo dashboard.");
    },
    getReadReport: async () => {
      reportCalled = true;
      return [];
    },
  });
  const client = new Client({ name: "publisher-revenue-audit-test", version: "0.1.0" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const result = await client.callTool({
      name: "get_sulvo_report",
      arguments: { reportType: "by-date", start: "2026-06-01", end: "2026-06-07" },
    });
    assert.equal(result.isError, true);
    assert.match(getText(result), /not approved/i);
    assert.equal(reportCalled, false, "the report must not be fetched for an unapproved account");
  } finally {
    if (originalKey === undefined) delete process.env.SULVO_API_KEY;
    else process.env.SULVO_API_KEY = originalKey;
    await client.close();
    await server.close();
  }
});

test("report output is capped for agent connectors but uncapped for the CLI client", async () => {
  const originalKey = process.env.SULVO_API_KEY;
  process.env.SULVO_API_KEY = "key-xyz";
  // Large enough that the JSON serialization exceeds MAX_MCP_REPORT_CHARS (50000).
  const bigData = Array.from({ length: 1500 }, (_, i) => ({ date: "2026-06-01", domain: "example.com", adUnit: `unit-${i}`, earnings: i }));

  async function callAs(clientName: string): Promise<string> {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createServer({ assertApproved: async () => {}, getReadReport: async () => bigData });
    const client = new Client({ name: clientName, version: "0.1.0" }, { capabilities: {} });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const result = await client.callTool({ name: "get_sulvo_report", arguments: { reportType: "by-date", outputFormat: "json" } });
      return getText(result);
    } finally {
      await client.close();
      await server.close();
    }
  }

  try {
    const cliText = await callAs("publisher-revenue-audit-cli");
    const agentText = await callAs("some-agent-connector");
    // Agent connector: capped with a truncation notice, shorter than the full export.
    assert.ok(agentText.includes("truncated"), "agent connector output should be capped");
    assert.ok(agentText.length < cliText.length, "agent output should be shorter than the full export");
    // CLI: the full, parseable export with every row.
    assert.ok(!cliText.includes("truncated"), "CLI output must not be truncated");
    assert.equal(JSON.parse(cliText).length, bigData.length);
  } finally {
    if (originalKey === undefined) delete process.env.SULVO_API_KEY;
    else process.env.SULVO_API_KEY = originalKey;
  }
});

test("get_sulvo_report errors clearly when SULVO_API_KEY is missing", async () => {
  const originalKey = process.env.SULVO_API_KEY;
  delete process.env.SULVO_API_KEY;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let called = false;
  const server = createServer({ getReadReport: async () => { called = true; return []; } });
  const client = new Client({ name: "publisher-revenue-audit-test", version: "0.1.0" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const result = await client.callTool({ name: "get_sulvo_report", arguments: { reportType: "by-date" } });
    assert.equal(result.isError, true);
    assert.match(getText(result), /SULVO_API_KEY/);
    assert.equal(called, false);
  } finally {
    if (originalKey === undefined) delete process.env.SULVO_API_KEY;
    else process.env.SULVO_API_KEY = originalKey;
    await client.close();
    await server.close();
  }
});

test("save_sulvo_advanced_report uses the env API key and the injected client", async () => {
  const originalKey = process.env.SULVO_API_KEY;
  process.env.SULVO_API_KEY = "write-key-1";
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let received: { apiKey?: unknown; input?: { reportType?: string } } = {};
  const server = createServer({
    assertApproved: async () => {},
    saveAdvancedReport: async (input, apiKey) => {
      received = { apiKey, input };
      return { _id: "rep-1", reportType: input.reportType };
    },
  });
  const client = new Client({ name: "publisher-revenue-audit-test", version: "0.1.0" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const result = await client.callTool({
      name: "save_sulvo_advanced_report",
      arguments: { reportType: "adUnit", toAddress: "me@example.com", immediateRun: true, domains: ["example.com"], outputFormat: "json" },
    });
    assert.equal(result.isError, undefined);
    assert.equal(received.apiKey, "write-key-1");
    assert.equal(received.input?.reportType, "adUnit");
    assert.equal(JSON.parse(getText(result))._id, "rep-1");
  } finally {
    if (originalKey === undefined) delete process.env.SULVO_API_KEY;
    else process.env.SULVO_API_KEY = originalKey;
    await client.close();
    await server.close();
  }
});

function getText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  if (!("content" in result)) return "";
  const content = result.content as Array<{ type: string; text?: string }>;
  return content
    .filter((item) => item.type === "text")
    .map((item) => item.text || "")
    .join("\n");
}
