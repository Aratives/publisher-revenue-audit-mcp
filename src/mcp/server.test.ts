import test from "node:test";
import assert from "node:assert/strict";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createServer } from "./server.js";

test("MCP server exposes public audit tools and schemas", async () => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createServer();
  const client = new Client({ name: "publisher-revenue-audit-test", version: "0.1.0" }, { capabilities: {} });

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  try {
    const tools = await client.listTools();
    const auditTool = tools.tools.find((tool) => tool.name === "run_publisher_revenue_audit");
    assert.ok(auditTool);
    assert.ok(tools.tools.some((tool) => tool.name === "get_publisher_revenue_audit_checklist"));
    assert.ok(tools.tools.some((tool) => tool.name === "get_publisher_monetization_benchmarks"));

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
  } finally {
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
