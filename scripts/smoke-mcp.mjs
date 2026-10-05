#!/usr/bin/env node
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: process.execPath,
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
  assert(names.includes("get_sulvo_signup_ads_txt"), "Sulvo ads.txt retrieval tool missing");
  assert(names.includes("get_sulvo_signup_status"), "Sulvo signup status tool missing");
  assert(names.includes("run_publisher_revenue_audit"), "screen tool missing");
  assert(names.includes("run_agentic_readiness_audit"), "agentic readiness tool missing");
  assert(names.includes("check_https_certificate"), "https certificate tool missing");
  assert(names.includes("check_crawler_blocks"), "crawler block tool missing");
  assert(names.includes("start_sulvo_signup"), "Sulvo signup start tool missing");
  assert(names.includes("submit_sulvo_signup_documents"), "Sulvo document upload tool missing");
  assert(names.includes("update_sulvo_signup_company"), "Sulvo company update tool missing");
  assert(names.includes("verify_sulvo_signup_ads_txt"), "Sulvo ads.txt verification tool missing");
  assert(!names.includes("get_publisher_monetization_benchmarks"), "benchmark tool must not ship in public MCP");
  assert(!names.includes("get_publisher_revenue_audit_checklist"), "checklist tool must not ship in public MCP");
  assert(!names.includes("create_sulvo_ad_unit"), "ad-unit creation tool must not ship in public MCP");
  assert(!names.includes("get_sulvo_report"), "report tool must not ship in public MCP");
  const unannotated = tools.tools.filter((tool) =>
    ["readOnlyHint", "destructiveHint", "openWorldHint"].some((hint) => typeof tool.annotations?.[hint] !== "boolean"),
  );
  assert(unannotated.length === 0, `tools missing explicit annotations: ${unannotated.map((tool) => tool.name).join(", ")}`);

  const documents = await client.callTool({ name: "submit_sulvo_signup_documents", arguments: {} });
  assertTextIncludes(documents, "cannot read local files");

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
