import test from "node:test";
import assert from "node:assert/strict";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { formatWorkspace, registerOnboardingTools } from "./onboardingTools.js";
import { formatBoostSetup } from "./publicServer.js";

test("onboarding markdown renders the prioritized public audit checklist", () => {
  const markdown = formatWorkspace({
    workspaceId: "workspace-1",
    domain: "example.com",
    stage: "draft",
    readiness: {},
    reasonCodes: [],
    progress: { completed: 1, total: 8 },
    nextAction: { code: "connect_provider", href: null, blockingReasonCodes: [] },
    version: 2,
    setupChecklist: [
      { id: "finding-1", priority: "P0", label: "Repair ads.txt", state: "pending" },
    ],
  });
  assert.match(markdown, /Audit Setup Checklist/);
  assert.match(markdown, /P0: Repair ads\.txt/);
});

test("onboarding markdown renders the activation_blocked direction with its blocking reason codes", () => {
  const markdown = formatWorkspace({
    workspaceId: "workspace-1",
    domain: "example.com",
    stage: "awaiting_activation",
    readiness: {},
    reasonCodes: ["missing_placement_container"],
    progress: { completed: 8, total: 8 },
    nextAction: { code: "activation_blocked", href: null, blockingReasonCodes: ["missing_placement_container", "preflight_failed"] },
    version: 3,
  });
  assert.match(markdown, /Approvals are through, but an activation check still blocks serving/);
  assert.match(markdown, /Blocked by: missing_placement_container, preflight_failed/);
});

test("live serving suppresses the activation_blocked direction like the other wait states", () => {
  const markdown = formatWorkspace({
    workspaceId: "workspace-1",
    domain: "example.com",
    stage: "activated",
    readiness: {},
    reasonCodes: ["missing_placement_container"],
    progress: { completed: 8, total: 8 },
    nextAction: { code: "activation_blocked", href: null, blockingReasonCodes: ["missing_placement_container"] },
    version: 3,
    servingMode: "sulvo_live",
  });
  assert.match(markdown, /Serving is live — automatic verification is in progress/);
  assert.doesNotMatch(markdown, /activation check still blocks serving/);
});

// Rollback sets servingMode backup_only but leaves stage "activated" and the verified_live
// smoke untouched. Gating the live branch on stage therefore told an agent its site was
// "Setup complete — serving is live" about a site that is NOT serving — including in the
// reply to the agent's own rollback_sulvo_activation call.
test("a rolled-back site is reported as paused, never as serving live", () => {
  const markdown = formatWorkspace({
    workspaceId: "workspace-1",
    domain: "example.com",
    stage: "activated",
    readiness: {},
    reasonCodes: [],
    progress: { completed: 9, total: 9 },
    nextAction: { code: "activation_ready", href: null, blockingReasonCodes: [] },
    version: 4,
    servingMode: "backup_only",
    smoke: { state: "verified_live", reasonCodes: [], checkedAt: "2026-07-24T00:00:00.000Z" },
  });
  assert.doesNotMatch(markdown, /Setup complete/);
  assert.doesNotMatch(markdown, /serving is live/i);
  assert.match(markdown, /PAUSED/);
  assert.match(markdown, /Evaluate activation/);
});

test("a genuinely live site still reports completion", () => {
  const markdown = formatWorkspace({
    workspaceId: "workspace-1",
    domain: "example.com",
    stage: "activated",
    readiness: {},
    reasonCodes: [],
    progress: { completed: 9, total: 9 },
    nextAction: { code: "activation_ready", href: null, blockingReasonCodes: [] },
    version: 4,
    servingMode: "sulvo_live",
    smoke: { state: "verified_live", reasonCodes: [], checkedAt: "2026-07-24T00:00:00.000Z" },
  });
  assert.match(markdown, /Setup complete/);
});

test("onboarding MCP tools expose the guided journey and forward backend-owned actions", async () => {
  const calls: Array<{ kind: string; action?: string; input?: unknown; token?: string }> = [];
  const workspace = {
    workspaceId: "workspace-1",
    domain: "example.com",
    stage: "draft",
    readiness: {},
    reasonCodes: ["provider_not_connected"],
    progress: { completed: 0, total: 8 },
    nextAction: { code: "connect_provider", href: null, blockingReasonCodes: ["provider_not_connected"] },
    version: 1,
  };
  const server = new McpServer({ name: "onboarding-test", version: "1" });
  registerOnboardingTools(server, {
    accessTokenForRequest: () => "connector-token",
    createWorkspace: async (input, options) => {
      calls.push({ kind: "create", input, token: options?.accessToken });
      return workspace;
    },
    getWorkspace: async () => workspace,
    invokeAction: async (_workspaceId, action, input, options) => {
      calls.push({ kind: "action", action, input, token: options?.accessToken });
      return { ...workspace, stage: action };
    },
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "onboarding-test-client", version: "1" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  try {
    const tools = await client.listTools();
    assert.ok(tools.tools.some((tool) => tool.name === "start_sulvo_revenue_onboarding"));
    assert.ok(tools.tools.some((tool) => tool.name === "map_sulvo_placement_backup"));
    assert.ok(tools.tools.some((tool) => tool.name === "review_sulvo_placement_recommendations"));
    assert.ok(tools.tools.some((tool) => tool.name === "verify_sulvo_placement_installation"));
    assert.ok(tools.tools.some((tool) => tool.name === "lock_sulvo_placement_revision"));
    assert.ok(tools.tools.some((tool) => tool.name === "run_sulvo_activation_preflight"));
    assert.ok(tools.tools.some((tool) => tool.name === "rollback_sulvo_activation"));

    const started = await client.callTool({
      name: "start_sulvo_revenue_onboarding",
      arguments: { domain: "example.com", auditArtifactId: "audit-1", outputFormat: "json" },
    });
    assert.equal(JSON.parse(textOf(started)).workspaceId, "workspace-1");

    const mapped = await client.callTool({
      name: "map_sulvo_placement_backup",
      arguments: {
        workspaceId: "workspace-1",
        input: { placementId: "placement-1", providerUnitId: "unit-1" },
        outputFormat: "json",
      },
    });
    assert.equal(JSON.parse(textOf(mapped)).stage, "map_placement_backup");
    assert.deepEqual(calls.map((call) => ({ kind: call.kind, action: call.action, token: call.token })), [
      { kind: "create", action: undefined, token: "connector-token" },
      { kind: "action", action: "map_placement_backup", token: "connector-token" },
    ]);
    assert.deepEqual(calls[1].input, { placementId: "placement-1", providerUnitId: "unit-1" }, "record fields must survive schema parsing");

    const planTool = tools.tools.find((tool) => tool.name === "save_sulvo_placement_plan")!;
    const planSchema = planTool.inputSchema.properties?.input as { required: string[]; properties: { payload: { properties: { placements: { minItems: number; maxItems: number } } } } };
    assert.ok(planSchema.required.includes("expectedVersion"));
    assert.equal(planSchema.properties.payload.properties.placements.minItems, 1);
    assert.equal(planSchema.properties.payload.properties.placements.maxItems, 50);
    for (const placements of [[], Array.from({ length: 51 }, () => ({ stablePlacementId: "placement" }))]) {
      const rejected = await client.callTool({ name: planTool.name, arguments: {
        workspaceId: "workspace-1", input: { expectedVersion: 1, payload: { placements } },
      } });
      assert.equal(rejected.isError, true);
    }
    assert.equal(calls.length, 2, "invalid placement counts must not dispatch a mutation");
    const validPlan = { expectedVersion: 1, payload: { placements: [{ stablePlacementId: "placement-1", customFlag: true }], consentDeclaration: true } };
    const saved = await client.callTool({ name: planTool.name, arguments: { workspaceId: "workspace-1", input: validPlan } });
    assert.notEqual(saved.isError, true);
    assert.deepEqual(calls[2].input, validPlan);
  } finally {
    await client.close();
    await server.close();
  }
});

function textOf(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  const block = content.find((entry): entry is { type: "text"; text: string } => {
    return typeof entry === "object" && entry !== null && (entry as { type?: unknown }).type === "text";
  });
  return typeof block?.text === "string" ? block.text : "";
}

test("formatBoostSetup covers all CDNs or a single one", () => {
  const all = formatBoostSetup();
  for (const cdn of ["cloudflare", "aws", "fastly"]) {
    assert.ok(all.includes(`boost --cdn ${cdn}`));
  }
  const single = formatBoostSetup("fastly");
  assert.ok(single.includes("boost --cdn fastly"));
  assert.ok(!single.includes("boost --cdn cloudflare"));
  assert.ok(single.includes("Recover > Boost"));
});

test("formatBoostSetup documents the advanced settings as dashboard-only", () => {
  // An agent that reads "the CLI takes --contribution" and stops there will run the command
  // and report the mural as configured. Nothing would have been written, so the limitation
  // has to travel in the same block as the flags.
  for (const text of [formatBoostSetup(), formatBoostSetup("aws")]) {
    assert.ok(text.includes("--contribution"), "the contribution flag must be discoverable");
    assert.ok(text.includes("--publisher-redirect-url"), "the redirect flag must be discoverable");
    assert.ok(/does NOT apply them/.test(text), "the dashboard-only limitation must be stated");
    assert.ok(text.includes("Advanced settings"), "the dashboard location must be named");
  }
});

test("formatBoostSetup offers WordPress without implying x402 parity", () => {
  // An agent asked "how do I install this on WordPress" used to get no answer at all. It now
  // gets one — but the capability caveat has to travel with it, or the agent will present the
  // plugin as an equivalent path and the publisher will believe agents are being charged when
  // the plugin never routes their pages through the worker.
  for (const text of [formatBoostSetup(), formatBoostSetup("cloudflare")]) {
    assert.ok(text.includes("wordpress.zip"), "WordPress plugin must be discoverable");
    assert.ok(/does NOT enable x402/.test(text), "the agent-gate limitation must be stated");
  }
});

test("formatBoostSetup keeps CDN credentials with the publisher, not the assistant", () => {
  // The installer prompts for CDN API tokens. An assistant must not collect or relay those, so
  // the guidance sends the publisher to their own terminal instead of offering to relay prompts.
  for (const text of [formatBoostSetup(), formatBoostSetup("fastly")]) {
    assert.doesNotMatch(text, /relay its prompts|agent with shell access/);
    assert.match(text, /run the command in their own terminal/);
    assert.match(text, /An assistant should not collect or relay those credentials\./);
    // The x402 disclosure stays.
    assert.match(text, /x402 agent payments are on by default/);
  }
});
