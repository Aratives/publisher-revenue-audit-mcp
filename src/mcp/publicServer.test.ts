import test from "node:test";
import assert from "node:assert/strict";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createPublicServer } from "./publicServer.js";
import type { AuditExecutionOptions } from "../client/auditExecutor.js";
import type { RevenueAuditInput, RevenueAuditReport } from "../audit/types.js";

const SAMPLE_REPORT: RevenueAuditReport = {
  domain: "example.com",
  generatedAt: "2026-06-30T00:00:00.000Z",
  status: "completed",
  summary: "Sample.",
  findings: [],
  revenueImpactMatrix: [],
  checksRun: [],
  artifacts: [],
  limitations: [],
  markdown: "# Publisher Public Revenue Screen: example.com",
};

test("public MCP server exposes hosted audit and signup tools only", async () => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let auditInput: RevenueAuditInput | undefined;
  let auditOptions: AuditExecutionOptions | undefined;
  const server = createPublicServer({
    runAudit: async (input, options) => {
      auditInput = input;
      auditOptions = options;
      return { ...SAMPLE_REPORT, domain: input.domain };
    },
  });
  const client = new Client({ name: "publisher-revenue-audit-public-test", version: "0.1.2" }, { capabilities: {} });

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  try {
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, [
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

    const auditResult = await client.callTool({
      name: "run_publisher_revenue_audit",
      arguments: { domain: "example.com", options: { format: "json", compact: true, maxPages: 1 } },
    });
    const parsed = JSON.parse(getText(auditResult)) as { domain: string; status: string };
    assert.equal(parsed.domain, "example.com");
    assert.equal(parsed.status, "completed");
    assert.equal(auditOptions?.mode, "remote");
    assert.equal((auditInput?.options as { publicAdapter?: boolean } | undefined)?.publicAdapter, true);

    const launch = await client.callTool({
      name: "launch_ad_fixer",
      arguments: { domain: "example.com", outputFormat: "json" },
    });
    assert.equal(JSON.parse(getText(launch)).domain, "example.com");

    const adsTxt = await client.callTool({
      name: "verify_ad_fixer_ads_txt",
      arguments: {
        customerId: "client-1",
        adsTxtContent: [
          "demand.supply, client-1, DIRECT",
          "relabe.com, client-1, DIRECT",
          "sulvo.com, client-1, DIRECT",
          "surgeprice.com, client-1, DIRECT",
          "google.com, pub-3831894559014614, RESELLER, f08c47fec0942fa0",
          "aps.amazon.com, 66ef05f7-ad53-48f6-873a-ac7543370392, DIRECT",
          "rubiconproject.com, 19818, DIRECT, 0bfd66d529a55807",
          "sovrn.com, 326635, DIRECT, fafdf38b16bf6b2b",
          "lijit.com, 326635, DIRECT, fafdf38b16bf6b2b",
          "lijit.com, 326635-eb, DIRECT, fafdf38b16bf6b2b",
          "adingo.jp, 24359, DIRECT",
          "yahoo.com, 55774, DIRECT",
          "onetag.com, 769b9ae3d197a06, DIRECT",
          "onetag.com, 769b9ae3d197a06-OB, DIRECT",
          "rubiconproject.com, 23372, DIRECT, 0bfd66d529a55807",
          "rubiconproject.com, 19820, DIRECT, 0bfd66d529a55807",
          "themediagrid.com, JTQKMP, RESELLER, 35d5010d7789b49d",
          "media.net, 8CUZ1MK22, RESELLER",
          "risecodes.com, 63832beef8189a00015cb6d3, RESELLER",
        ].join("\n"),
        outputFormat: "json",
      },
    });
    assert.equal(JSON.parse(getText(adsTxt)).status, "pass");
    const documentsTool = tools.tools.find((tool) => tool.name === "submit_sulvo_signup_documents");
    assert.deepEqual(Object.keys((documentsTool?.inputSchema.properties ?? {}) as Record<string, unknown>), []);
    const documents = await client.callTool({ name: "submit_sulvo_signup_documents", arguments: {} });
    assert.match(getText(documents), /cannot read local files/);
  } finally {
    await client.close();
    await server.close();
  }
});

function getText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = result.content as Array<{ type: string; text?: string }>;
  return content
    .filter((item) => item.type === "text")
    .map((item) => item.text ?? "")
    .join("\n");
}