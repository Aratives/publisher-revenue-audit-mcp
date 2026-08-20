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
  { name: "publisher-revenue-audit-smoke", version: "0.1.2" },
  { capabilities: {} },
);

try {
  await client.connect(transport);
  const tools = await client.listTools();
  const names = tools.tools.map((tool) => tool.name).sort();
  assertDeepEqual(names, [
    "apply_for_sulvo_account",
    "create_sulvo_signup_account",
    "get_sulvo_signup_ads_txt",
    "get_sulvo_signup_status",
    "launch_ad_fixer",
    "plan_ad_fixer_deployment",
    "run_publisher_revenue_audit",
    "start_sulvo_signup",
    "submit_sulvo_signup_documents",
    "update_sulvo_signup_company",
    "verify_ad_fixer_ads_txt",
    "verify_sulvo_signup_ads_txt",
  ]);

  const launch = await client.callTool({
    name: "launch_ad_fixer",
    arguments: { domain: "example.com", outputFormat: "json" },
  });
  const parsedLaunch = JSON.parse(getText(launch));
  assert(parsedLaunch.launchUrl.includes("sulvo-website-visualizer.netlify.app"), "launch_ad_fixer should return the visualizer URL");

  const status = await client.callTool({
    name: "get_sulvo_signup_status",
    arguments: { userId: "abc123", outputFormat: "json" },
  });
  const parsedStatus = JSON.parse(getText(status));
  assert(parsedStatus.status === "status_unavailable", "signup status should be the documented public limitation");

  const documents = await client.callTool({ name: "submit_sulvo_signup_documents", arguments: {} });
  assertTextIncludes(documents, "cannot read local files");

  console.log(`Public MCP smoke passed. Tools: ${names.join(", ")}`);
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

function assertDeepEqual(actual, expected) {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `expected ${JSON.stringify(expected)} but got ${JSON.stringify(actual)}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}