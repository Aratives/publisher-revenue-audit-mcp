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

// Every tool on both servers sets all three hints explicitly. Expected values come from what each
// tool does: see src/mcp/toolAnnotations.ts for the rules.
const EXPECTED_ANNOTATIONS: Record<string, [readOnly: boolean, destructive: boolean, openWorld: boolean]> = {
  run_publisher_revenue_audit: [true, false, true],
  check_https_certificate: [true, false, true],
  check_crawler_blocks: [true, false, true],
  run_agentic_readiness_audit: [true, false, true],
  get_publisher_revenue_audit_checklist: [true, false, false],
  get_publisher_monetization_benchmarks: [true, false, false],
  get_sulvo_boost_setup: [true, false, false],
  submit_sulvo_signup_documents: [true, false, false],
  get_sulvo_signup_status: [true, false, false],
  get_sulvo_signup_ads_txt: [true, false, false],
  apply_for_sulvo_account: [false, true, true],
  start_sulvo_signup: [false, true, true],
  create_sulvo_signup_account: [false, true, true],
  update_sulvo_signup_company: [false, true, true],
  verify_sulvo_signup_ads_txt: [false, false, false],
  get_sulvo_report: [true, false, false],
  list_sulvo_advanced_reports: [true, false, false],
  save_sulvo_advanced_report: [false, true, true],
  delete_sulvo_advanced_report: [false, true, false],
  create_sulvo_ad_unit: [false, false, false],
  create_sulvo_interstitial_units: [false, false, false],
  create_sulvo_auto_sticky_units: [false, false, false],
  delete_sulvo_ad_unit: [false, true, false],
  start_sulvo_revenue_onboarding: [false, false, false],
  get_sulvo_revenue_onboarding_status: [true, false, false],
  attach_sulvo_revenue_audit: [false, true, false],
  connect_sulvo_backup_provider: [false, false, false],
  import_sulvo_backup_units: [false, true, false],
  review_sulvo_placement_recommendations: [false, true, false],
  save_sulvo_placement_plan: [false, false, false],
  map_sulvo_placement_backup: [false, true, false],
  get_sulvo_installation_instructions: [true, false, false],
  verify_sulvo_placement_installation: [false, false, false],
  lock_sulvo_placement_revision: [false, true, false],
  run_sulvo_activation_preflight: [false, false, false],
  verify_sulvo_site_ownership: [false, false, false],
  submit_sulvo_activation_workspace: [false, true, false],
  submit_sulvo_site_for_approval: [false, true, false],
  set_sulvo_onboarding_journey: [false, true, false],
  rollback_sulvo_activation: [false, true, false],
  get_sulvo_activation_smoke_status: [true, false, false],
};

async function listedAnnotations(
  create: () => ReturnType<typeof createPublicServer> | ReturnType<typeof createServer>,
): Promise<Map<string, Record<string, unknown> | undefined>> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = create();
  const client = new Client({ name: "annotation-test", version: "0.1.0" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const listed = await client.listTools();
    return new Map(listed.tools.map((tool) => [tool.name, tool.annotations as Record<string, unknown> | undefined]));
  } finally {
    await client.close();
  }
}

test("every hosted and public MCP tool sets readOnly, destructive, and openWorld hints explicitly", async () => {
  const hosted = await listedAnnotations(() => createServer());
  const publicTools = await listedAnnotations(() => createPublicServer());
  assert.equal(hosted.size, 41);
  assert.deepEqual([...hosted.keys()].sort(), Object.keys(EXPECTED_ANNOTATIONS).sort());
  for (const [label, tools] of [["hosted", hosted], ["public", publicTools]] as const) {
    for (const [name, annotations] of tools) {
      const expected = EXPECTED_ANNOTATIONS[name];
      assert.ok(expected, `${label} ${name} has no expected annotations`);
      assert.deepEqual(
        [annotations?.readOnlyHint, annotations?.destructiveHint, annotations?.openWorldHint],
        expected,
        `${label} ${name} [readOnlyHint, destructiveHint, openWorldHint]`,
      );
    }
  }
});
