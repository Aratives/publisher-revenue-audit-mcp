#!/usr/bin/env node
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: "node",
  args: ["dist/mcp/stdio.js"],
  cwd: process.cwd(),
  stderr: "pipe",
});

const client = new Client(
  { name: "publisher-revenue-audit-smoke", version: "0.1.0" },
  { capabilities: {} },
);

try {
  await client.connect(transport);
  const tools = await client.listTools();
  const names = tools.tools.map((tool) => tool.name).sort();
  assert(names.includes("apply_for_sulvo_account"), "Sulvo account application tool missing");
  assert(names.includes("create_sulvo_signup_account"), "Sulvo account creation tool missing");
  assert(names.includes("get_publisher_monetization_benchmarks"), "benchmark tool missing");
  assert(names.includes("get_publisher_revenue_audit_checklist"), "checklist tool missing");
  assert(names.includes("get_sulvo_signup_ads_txt"), "Sulvo ads.txt retrieval tool missing");
  assert(names.includes("get_sulvo_signup_status"), "Sulvo signup status tool missing");
  assert(names.includes("run_publisher_revenue_audit"), "screen tool missing");
  assert(names.includes("start_sulvo_signup"), "Sulvo signup start tool missing");
  assert(names.includes("submit_sulvo_signup_documents"), "Sulvo document upload tool missing");
  assert(names.includes("update_sulvo_signup_company"), "Sulvo company update tool missing");
  assert(names.includes("verify_sulvo_signup_ads_txt"), "Sulvo ads.txt verification tool missing");

  const checklist = await client.callTool({ name: "get_publisher_revenue_audit_checklist", arguments: {} });
  assertTextIncludes(checklist, "Publisher Public Revenue Screen Checklist");

  const jsonResult = await client.callTool({
    name: "run_publisher_revenue_audit",
    arguments: {
      domain: "localhost",
      options: { format: "json", maxPages: 1 },
    },
  });
  const jsonText = getText(jsonResult);
  const parsed = JSON.parse(jsonText);
  assert(parsed.status === "failed", "localhost safety screen should fail");
  assert(parsed.findings?.[0]?.title === "Audit target failed validation or fetch", "unexpected safety finding");

  const benchmarks = await client.callTool({
    name: "get_publisher_monetization_benchmarks",
    arguments: {},
  });
  assertTextIncludes(benchmarks, "Industry Monetization Benchmarks: OTHER");

  const markdownResult = await client.callTool({
    name: "run_publisher_revenue_audit",
    arguments: {
      domain: "example.com",
      options: { format: "markdown", maxPages: 1 },
    },
  });
  assertTextIncludes(markdownResult, "# Publisher Public Revenue Screen: example.com");

  console.log(`MCP smoke passed. Tools: ${names.join(", ")}`);
} finally {
  await client.close();
}

function getText(result) {
  return result.content
    .filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("\n");
}

function assertTextIncludes(result, expected) {
  const text = getText(result);
  assert(text.includes(expected), `expected MCP text to include: ${expected}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
