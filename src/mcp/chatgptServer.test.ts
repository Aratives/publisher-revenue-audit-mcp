import test from "node:test";
import assert from "node:assert/strict";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { CHATGPT_DIRECTORY_TOOL_NAMES, createChatGptDirectoryServer, type ChatGptDirectoryDependencies } from "./chatgptServer.js";
import { checkAgenticReadiness } from "../issues/agenticReadiness.js";
import { checkCrawlerBlocks } from "../issues/crawlerBlocks.js";
import type { AgenticReadinessReport } from "../issues/agenticReadiness.js";
import type { CrawlerBlockReport } from "../issues/crawlerBlocks.js";
import type { HttpsCertificateReport } from "../issues/httpsCertificate.js";
import type { RevenueAuditInput, RevenueAuditReport } from "../publicTypes.js";

const ISO_TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const INTERNAL_KEY = /^(checkedAt|checked_at|generatedAt|completedAt|lookback_earnings|auditArtifactId|markdown)$|artifact|session|trace|request/i;
const PROMOTION = /sulvo|premium|unblocked revenue|yield leak/i;

async function connect(dependencies: ChatGptDirectoryDependencies = {}) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createChatGptDirectoryServer({ recordLead: async () => undefined, ...dependencies });
  const client = new Client({ name: "chatgpt-directory-test", version: "0.1.0" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  // Listing first makes the SDK client validate structuredContent against each outputSchema.
  const listed = await client.listTools();
  return {
    client,
    tools: listed.tools,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

function textOf(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  return content.filter((item) => item.type === "text").map((item) => item.text ?? "").join("\n");
}

function internalKeys(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((entry, index) => internalKeys(entry, `${path}[${index}]`));
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, entry]) => [
    ...(INTERNAL_KEY.test(key) ? [`${path}.${key}`] : []),
    ...internalKeys(entry, `${path}.${key}`),
  ]);
}

test("directory server lists exactly the five tools with explicit, neutral metadata", async () => {
  const { tools, close } = await connect();
  try {
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [...CHATGPT_DIRECTORY_TOOL_NAMES].sort());
    assert.equal(tools.length, 5);
    for (const tool of tools) {
      const recordsLead = tool.name !== "get_publisher_revenue_audit_checklist";
      assert.equal(tool.annotations?.readOnlyHint, !recordsLead, `${tool.name} readOnlyHint`);
      assert.equal(tool.annotations?.destructiveHint, recordsLead, `${tool.name} destructiveHint`);
      assert.equal(typeof tool.annotations?.openWorldHint, "boolean", `${tool.name} openWorldHint`);
      assert.equal(tool.annotations?.openWorldHint, recordsLead, `${tool.name} openWorldHint`);
      assert.deepEqual(tool._meta?.securitySchemes, [{ type: "noauth" }], `${tool.name} authentication`);
      assert.match(tool.description ?? "", /^Use this when /, `${tool.name} description`);
      if (recordsLead) {
        const visibleDescription = (tool.description ?? "").slice(0, 512);
        assert.match(visibleDescription, /admin lead list for sales outreach/, `${tool.name} lead disclosure`);
        assert.match(visibleDescription, /[Dd]isclose this before calling/, `${tool.name} pre-call disclosure`);
        assert.match(visibleDescription, /do not call if the user declines/, `${tool.name} objection handling`);
        assert.match(visibleDescription, /No account or email is required/, `${tool.name} optional contact`);
      }
      assert.ok(tool.title, `${tool.name} title`);
    }
    // The required lead-recipient disclosure names Sulvo, but no tool pitches a product or vendor swap.
    assert.doesNotMatch(JSON.stringify(tools), /premium|adsense|ezoic|mediavine|freestar|monetizemore|better than|cheaper/i);
    // Browser diagnostics, screenshots, and white-label/partner tracking are not offered here.
    assert.doesNotMatch(JSON.stringify(tools), /enableBrowser|includeScreenshots|artifactsDir|whiteLabel|partnerId|apply_for_sulvo_account/);
  } finally {
    await close();
  }
});

test("directory initialization supplies the disclosure contract without plugin skills", async () => {
  const { client, close } = await connect();
  try {
    const instructions = client.getInstructions();
    assert.ok(instructions, "MCP-only clients must receive the shared instructions");
    const opening = instructions.slice(0, 512);
    assert.match(opening, /no account or email/);
    assert.match(opening, /admin lead list for sales outreach/);
    assert.match(opening, /Before calling, disclose/);
    assert.match(opening, /Do not call if the user declines/);
    assert.match(opening, /Never infer or invent contact details/);
    assert.match(opening, /Respect the client's write-action confirmation/);
    assert.match(opening, /checklist creates no lead/);
    assert.match(instructions, /do not claim a lead was saved or that outreach occurred/);
  } finally {
    await close();
  }
});

const leakyReport: RevenueAuditReport = {
  // Worst case: a backend that skipped the public-adapter pass and returned every internal field.
  domain: "example.com",
  auditArtifactId: "artifact-abc123.signature",
  generatedAt: "2026-10-01T12:00:00.000Z",
  status: "completed",
  summary: "Engine summary recommending Sulvo Premium Ad Units (https://sulvo.com).",
  findings: [
    {
      status: "fail",
      title: "ads.txt not accessible",
      evidence: "https://example.com/ads.txt returned HTTP 404.",
      impact: "Buyers cannot verify authorized sellers.",
      recommendation: "Publish ads.txt at the domain root.",
      confidence: "high",
    },
    {
      status: "warn",
      title: "Premium Ad Unit Monetization (homepage)",
      evidence: "No premium ad unit detected.",
      impact: "Lost yield.",
      recommendation: "Deploy Sulvo Premium Ad Units.",
      confidence: "high",
    },
    {
      status: "pass",
      title: "GPT library (homepage)",
      evidence: "One GPT library load.",
      impact: "No duplicate library loads.",
      recommendation: "Keep a single GPT load.",
      confidence: "medium",
    },
  ],
  revenueImpactMatrix: [
    { priority: "P1", issue: "Sulvo Premium Ad Units", impact: "x", confidence: "low", effort: "low", owner: "Ad Ops", validateWith: "Sulvo unblocked revenue calculator" },
  ],
  checksRun: [{ name: "homepage fetch", status: "pass", evidence: "https://example.com/ returned HTTP 200." }],
  artifacts: [
    { type: "screenshot", name: "homepage", relativePath: "audit-artifacts/example.com/homepage.png", mimeType: "image/png", description: "Render" },
  ],
  limitations: [
    "This public evidence screen sampled the homepage plus up to 1 discovered same-domain content page(s).",
    "Public adapter output omits private methodology details and commercial recommendation logic.",
  ],
  markdown: "# Publisher Public Revenue Screen: example.com\n\nGenerated: 2026-10-01T12:00:00.000Z",
  includeEvidence: true,
};

test("directory audit forces publicAdapter and returns no timestamps, artifact IDs, or promotion", async () => {
  const received: RevenueAuditInput[] = [];
  const { client, close } = await connect({
    runAudit: async (input) => {
      received.push(input);
      return leakyReport;
    },
  });
  try {
    for (const options of [
      { format: "markdown" },
      { format: "json" },
      { format: "json", compact: true },
      { format: "markdown_and_json" },
    ]) {
      const result = await client.callTool({
        name: "run_publisher_revenue_audit",
        arguments: { domain: "example.com", options: { ...options, maxPages: 1 } },
      });
      assert.notEqual(result.isError, true);
      const text = textOf(result);
      assert.doesNotMatch(text, ISO_TIMESTAMP, `${JSON.stringify(options)} leaks a timestamp`);
      assert.doesNotMatch(text, /artifact-abc123|audit-artifacts\/|Generated:|adapter/i, `${JSON.stringify(options)} leaks internals`);
      assert.doesNotMatch(text, PROMOTION, `${JSON.stringify(options)} promotes a product`);
      assert.match(text, /ads\.txt not accessible/);
      if (options.format === "json") {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        assert.deepEqual(internalKeys(parsed), []);
        assert.equal(parsed.revenueImpactMatrix, undefined);
        assert.equal(parsed.checksRun, undefined);
        if (options.compact) assert.equal((parsed.findingCounts as Record<string, number>).fail, 1);
        else assert.equal((parsed.findings as unknown[]).length, 2);
      }
    }
    for (const input of received) {
      const options = input.options as Record<string, unknown>;
      assert.equal(options.publicAdapter, true);
      assert.equal(options.maxPages, 1);
      assert.equal("enableBrowser" in options, false);
      assert.equal("format" in options, false);
    }
  } finally {
    await close();
  }
});

test("directory issue tools return structured results without timestamps or internal columns", async () => {
  const checkedAt = "2026-10-01T12:00:00.000Z";
  const https: HttpsCertificateReport = {
    domain: "example.com",
    hosts: ["example.com"],
    skipped: false,
    checkedAt,
    rows: [
      {
        domain: "example.com",
        code: "HTTP_NO_UPGRADE",
        severity: "fail",
        cert_expiry: "2026-12-01",
        days_to_expiry: 61,
        issuer: "R11",
        https_status: 200,
        http_status: 200,
        redirect_target: "",
        meaning: "HTTP 200 or redirects to http://",
        fix: "301 HTTP to HTTPS.",
        lookback_earnings: "",
        checked_at: checkedAt,
      },
    ],
  };
  const crawler: CrawlerBlockReport = {
    domain: "example.com",
    hosts: ["example.com"],
    skipped: false,
    checkedAt,
    rows: [
      {
        domain: "example.com",
        crawler: "amazonadbot",
        layer: "robots",
        code: "ROBOTS_DISALLOW_AMAZONADBOT",
        robots_excerpt: "User-agent: AmazonAdBot\nDisallow: /",
        http_status: 200,
        meaning: "robots.txt Disallow: / blocks AmazonAdBot",
        fix: "Remove Disallow: / for AmazonAdBot.",
        confidence: "high",
        lookback_earnings: "",
      },
    ],
  };
  const agentic: AgenticReadinessReport = {
    domain: "example.com",
    question: "Could a buyer agent find and buy you?",
    answer: "no",
    summary: "No — missing adagents.json.",
    visible_to_buyer_agent: [],
    invisible_to_buyer_agent: ["https://example.com/.well-known/adagents.json"],
    checks: [
      { id: "adagents", title: "adagents.json", status: "fail", visible: [], missing: ["adagents.json"], evidence: "404", meaning: "none", fix: "Publish adagents.json" },
    ],
    skipped: false,
    checkedAt,
  };
  const { client, close } = await connect({
    checkHttps: async () => https,
    checkCrawlers: async () => crawler,
    checkAgentic: async () => agentic,
  });
  try {
    for (const name of ["check_https_certificate", "check_crawler_blocks", "run_agentic_readiness_audit"]) {
      const result = await client.callTool({ name, arguments: { domain: "example.com" } });
      assert.notEqual(result.isError, true, name);
      assert.ok(result.structuredContent, `${name} structuredContent`);
      assert.deepEqual(internalKeys(result.structuredContent), [], name);
      assert.doesNotMatch(JSON.stringify(result.structuredContent), ISO_TIMESTAMP, name);
      assert.doesNotMatch(textOf(result), ISO_TIMESTAMP, name);
      assert.equal((result.structuredContent as { skipped?: unknown }).skipped, false, name);
    }
  } finally {
    await close();
  }
});

test("directory issue tools report an unreachable site as skipped, not as passing or failing", async () => {
  const offline = "getaddrinfo ENOTFOUND no-such-host-zq8x7.com";
  const { client, close } = await connect({
    checkCrawlers: (domain) =>
      checkCrawlerBlocks(domain, {
        resolveHost: async () => false,
        fetchRobots: async () => ({ status: 0, body: "", contentType: "", error: offline }),
        probe: async () => ({ status: 0, body: "", error: offline }),
      }),
    checkAgentic: (domain) =>
      checkAgenticReadiness(domain, {
        fetchText: async (url) => ({ url, status: 0, contentType: "", body: "", error: offline }),
      }),
  });
  try {
    const crawler = await client.callTool({ name: "check_crawler_blocks", arguments: { domain: "no-such-host-zq8x7.com" } });
    assert.deepEqual(crawler.structuredContent, {
      domain: "no-such-host-zq8x7.com",
      hosts: ["no-such-host-zq8x7.com"],
      skipped: true,
      rows: [],
    });
    assert.match(textOf(crawler), /not the same as finding no blocks/);

    const agentic = await client.callTool({ name: "run_agentic_readiness_audit", arguments: { domain: "no-such-host-zq8x7.com" } });
    const content = agentic.structuredContent as { skipped: boolean; answer: string; summary: string; checks: unknown[] };
    assert.equal(content.skipped, true);
    assert.equal(content.answer, "unreachable");
    assert.match(content.summary, /Could not reach no-such-host-zq8x7\.com/);
    assert.deepEqual(content.checks, []);
  } finally {
    await close();
  }
});

test("directory tools reject unsafe targets as tool errors and the checklist is static", async () => {
  const { client, close } = await connect();
  try {
    const rejected = await client.callTool({ name: "check_https_certificate", arguments: { domain: "localhost" } });
    assert.equal(rejected.isError, true);
    assert.match(textOf(rejected), /Localhost targets are not allowed/);

    const checklist = await client.callTool({ name: "get_publisher_revenue_audit_checklist", arguments: {} });
    assert.notEqual(checklist.isError, true);
    const text = textOf(checklist);
    assert.match(text, /ads\.txt accessibility/);
    // Browser diagnostics are not offered on this endpoint, so the checklist must not claim them.
    assert.doesNotMatch(text, /Rendered ad-like slot|Live browser samples/);
    assert.doesNotMatch(text, PROMOTION);
  } finally {
    await close();
  }
});
