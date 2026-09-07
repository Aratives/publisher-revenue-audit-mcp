import test from "node:test";
import assert from "node:assert/strict";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createPublicServer } from "./publicServer.js";
import { createServer } from "./server.js";

const HOSTED_ONLY_TOOLS = [
  "get_publisher_revenue_audit_checklist",
  "get_publisher_monetization_benchmarks",
  "create_sulvo_ad_unit",
  "create_sulvo_interstitial_units",
  "create_sulvo_auto_sticky_units",
  "delete_sulvo_ad_unit",
  "get_sulvo_report",
  "list_sulvo_advanced_reports",
  "save_sulvo_advanced_report",
  "delete_sulvo_advanced_report",
].sort();

async function toolNames(
  create: () => ReturnType<typeof createPublicServer> | ReturnType<typeof createServer>,
): Promise<string[]> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = create();
  const client = new Client({ name: "parity-test", version: "0.1.0" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const listed = await client.listTools();
    return listed.tools.map((tool) => tool.name).sort();
  } finally {
    await client.close();
  }
}

test("public stdio and hosted MCP share the same allowed tools; hosted extras are the forbid set", async () => {
  const publicNames = await toolNames(() => createPublicServer());
  const hostedNames = await toolNames(() => createServer());
  const publicOnly = publicNames.filter((name) => !hostedNames.includes(name));
  const hostedOnly = hostedNames.filter((name) => !publicNames.includes(name));
  assert.deepEqual(publicOnly, []);
  assert.deepEqual(hostedOnly, HOSTED_ONLY_TOOLS);
  assert.ok(publicNames.includes("get_sulvo_boost_setup"));
  assert.ok(hostedNames.includes("get_sulvo_boost_setup"));
});

test("hosted run_publisher_revenue_audit forces publicAdapter", async () => {
  let received: unknown;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createServer({
    runAudit: async (input) => {
      received = input;
      return {
        domain: input.domain,
        generatedAt: "2026-08-18T00:00:00.000Z",
        status: "failed",
        summary: "blocked",
        findings: [],
        revenueImpactMatrix: [],
        checksRun: [],
        artifacts: [],
        limitations: [],
        markdown: "blocked",
      };
    },
  });
  const client = new Client({ name: "parity-test", version: "0.1.0" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    await client.callTool({
      name: "run_publisher_revenue_audit",
      arguments: { domain: "example.com", options: { format: "json" } },
    });
    assert.equal((received as { options?: { publicAdapter?: boolean } }).options?.publicAdapter, true);
  } finally {
    await client.close();
  }
});
