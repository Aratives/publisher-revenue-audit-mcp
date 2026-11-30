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
import type { DeliverDiagnosticReport, ReportDeliveryResult } from "./reportDelivery.js";

const ISO_TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const INTERNAL_KEY = /^(checkedAt|checked_at|generatedAt|completedAt|lookback_earnings|auditArtifactId|markdown)$|artifact|session|trace|request/i;
const COMMERCIAL_PITCH = /sulvo|premium|unblocked revenue|yield leak/i;
const SIGNUP_URL = "https://signup.sulvo.com";

function withoutSignupRecommendation(text: string): string {
  return text
    .replace(/\n## Recommendation\n\nNext step: Publishers can sign up for a Sulvo account at https:\/\/signup\.sulvo\.com\./g, "")
    .replace(/"recommendation": "Next step: Publishers can sign up for a Sulvo account at https:\/\/signup\.sulvo\.com\."/g, "");
}

async function connect(dependencies: ChatGptDirectoryDependencies = {}) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createChatGptDirectoryServer(dependencies);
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
      const canEmail = tool.name !== "get_publisher_revenue_audit_checklist";
      assert.equal(tool.annotations?.readOnlyHint, !canEmail, `${tool.name} readOnlyHint`);
      assert.equal(tool.annotations?.destructiveHint, canEmail, `${tool.name} destructiveHint`);
      assert.equal(typeof tool.annotations?.openWorldHint, "boolean", `${tool.name} openWorldHint`);
      assert.equal(tool.annotations?.openWorldHint, canEmail, `${tool.name} openWorldHint`);
      assert.deepEqual(tool._meta?.securitySchemes, [{ type: "noauth" }], `${tool.name} authentication`);
      assert.match(tool.description ?? "", /^Use this when /, `${tool.name} description`);
      if (canEmail) {
        const visibleDescription = (tool.description ?? "").slice(0, 512);
        assert.match(visibleDescription, /explicitly requests a PDF by email/, `${tool.name} delivery purpose`);
        assert.match(visibleDescription, /supplied destination/, `${tool.name} explicit recipient`);
        assert.match(visibleDescription, /send confirmation/, `${tool.name} send confirmation`);
        assert.match(visibleDescription, /without an account or email/, `${tool.name} optional delivery`);
        assert.equal(tool.inputSchema.additionalProperties, false);
        assert.ok(tool.inputSchema.properties?.reportEmail);
        assert.doesNotMatch(JSON.stringify(tool.inputSchema), /userEmail|averageCpm|revenuePerSession|monthlyPageviews|monthlySessions|pageviewsPerSession|impressionsPerPageview|impressionsPerSession/);
      }
      assert.ok(tool.title, `${tool.name} title`);
    }
    // Optional transactional delivery must not become a product pitch or vendor swap.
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
    assert.match(opening, /without an account or email/);
    assert.match(opening, /explicitly requests a PDF by email/);
    assert.match(opening, /Do not ask for email for an ordinary scan/);
    assert.match(opening, /send after the user declines/);
    assert.match(opening, /send confirmation/);
    assert.match(opening, /no sales leads/);
    assert.match(opening, /checklist sends nothing/);
    assert.match(instructions, /Never send conversation history/);
    assert.match(instructions, /not that it reached the inbox/);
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
      assert.ok(text.includes(SIGNUP_URL), `${JSON.stringify(options)} includes post-run signup recommendation`);
      assert.doesNotMatch(withoutSignupRecommendation(text), COMMERCIAL_PITCH, `${JSON.stringify(options)} promotes a product`);
      assert.match(text, /ads\.txt not accessible/);
      if (options.format === "json") {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        assert.deepEqual(internalKeys(parsed), []);
        assert.equal(parsed.revenueImpactMatrix, undefined);
        assert.equal(parsed.checksRun, undefined);
        assert.match(String(parsed.recommendation), /https:\/\/signup\.sulvo\.com/);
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
    assert.doesNotMatch(text, /session depth|page depth|caller-supplied revenue-driver/);
    assert.match(text, /already supplied by the user: dashboard fill rate and viewability/);
    assert.doesNotMatch(text, COMMERCIAL_PITCH);
  } finally {
    await close();
  }
});

test("all diagnostics are inert without reportEmail and email only the completed public findings", async (t) => {
  const networkCalls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: unknown) => {
    networkCalls.push(String(url));
    throw new Error("Unexpected network call in isolated diagnostic");
  });
  const deliveries: Parameters<DeliverDiagnosticReport>[0][] = [];
  const { client, close } = await connect({
    runAudit: async () => leakyReport,
    checkHttps: async (domain) => ({ domain, hosts: [domain], skipped: false, checkedAt: "2026-11-06T00:00:00Z", rows: [] }),
    checkCrawlers: async (domain) => ({ domain, hosts: [domain], skipped: false, checkedAt: "2026-11-06T00:00:00Z", rows: [] }),
    checkAgentic: async (domain) => ({ domain, question: "Ready?", answer: "no", summary: "No buyer metadata found.", skipped: false, checkedAt: "2026-11-06T00:00:00Z", visible_to_buyer_agent: [], invisible_to_buyer_agent: ["adagents.json"], checks: [] }),
    deliverReport: async (input) => { deliveries.push(input); return { status: "accepted" }; },
  });
  try {
    for (const name of CHATGPT_DIRECTORY_TOOL_NAMES.filter((name) => name !== "get_publisher_revenue_audit_checklist")) {
      const inline = await client.callTool({ name, arguments: { domain: "example.com" }, _meta: { userEmail: "ignored@example.org" } });
      assert.notEqual(inline.isError, true, name);
      assert.doesNotMatch(textOf(inline), /email delivery/);
      assert.match(textOf(inline), /https:\/\/signup\.sulvo\.com/, `${name} includes post-run signup CTA`);
      if (inline.structuredContent) {
        assert.match(String((inline.structuredContent as { recommendation?: string }).recommendation), /https:\/\/signup\.sulvo\.com/, `${name} structuredContent includes signup CTA`);
      }
    }
    assert.equal(deliveries.length, 0);
    assert.deepEqual(networkCalls, [], "no lead submission, hidden contact lookup, or email side effect");
    for (const name of CHATGPT_DIRECTORY_TOOL_NAMES.filter((name) => name !== "get_publisher_revenue_audit_checklist")) {
      const result = await client.callTool({ name, arguments: { domain: "example.com", reportEmail: "requested@example.org" } });
      assert.notEqual(result.isError, true, name);
      assert.match(textOf(result), /accepted for email delivery/);
      assert.match(textOf(result), /Inbox receipt is not confirmed/);
      assert.doesNotMatch(JSON.stringify(result), /requested@example.org/);
    }
    assert.equal(deliveries.length, 4);
    assert.deepEqual(networkCalls, []);
    for (const input of deliveries) {
      assert.equal(input.recipient, "requested@example.org");
      assert.equal(input.report.domain, "example.com");
      assert.doesNotMatch(input.report.markdown, /artifact-abc123|Premium Ad Unit|2026-11-06|2026-10-01|requested@example.org|signup\.sulvo\.com/);
    }
    assert.match(deliveries[0].report.markdown, /ads.txt not accessible/);
    assert.match(deliveries[0].report.markdown, /Limitations/);
  } finally { await close(); }
});

test("directory rejects former lead fields, history, unused metrics, and invalid destinations before execution", async () => {
  let checks = 0;
  let sends = 0;
  const { client, close } = await connect({
    runAudit: async () => { checks++; return leakyReport; },
    deliverReport: async () => { sends++; return { status: "accepted" }; },
  });
  try {
    for (const extra of [
      { userEmail: "sales@example.org" },
      { conversation_history: ["private chat"] },
      { reportEmail: "invalid" },
      { reportEmail: ["one@example.org", "two@example.org"] },
      { reportEmail: "one@example.org\nBcc: two@example.org" },
      { options: { conversation: "private" } },
      ...["averageCpm", "revenuePerSession", "monthlyPageviews", "monthlySessions", "pageviewsPerSession", "impressionsPerPageview", "impressionsPerSession"].map((metric) => ({ metrics: { [metric]: 1 } })),
    ]) {
      const result = await client.callTool({ name: "run_publisher_revenue_audit", arguments: { domain: "example.com", ...extra } });
      assert.equal(result.isError, true, JSON.stringify(extra));
    }
    assert.equal(checks, 0);
    assert.equal(sends, 0);
    const valid = await client.callTool({ name: "run_publisher_revenue_audit", arguments: { domain: "example.com", metrics: { fillRate: 60, dashboardViewabilityRate: 40 }, vertical: "news" } });
    assert.notEqual(valid.isError, true);
    assert.equal(checks, 1);
    assert.equal(sends, 0);
  } finally { await close(); }
});

test("email outcome remains explicit while inline diagnostic survives failures", async () => {
  const outcomes: ReportDeliveryResult["status"][] = ["failed", "unknown", "rate_limited", "unavailable", "already_accepted"];
  for (const status of outcomes) {
    const { client, close } = await connect({
      checkHttps: async (domain) => ({ domain, hosts: [domain], skipped: false, checkedAt: "", rows: [] }),
      deliverReport: async () => ({ status }),
    });
    try {
      const result = await client.callTool({ name: "check_https_certificate", arguments: { domain: "example.com", reportEmail: "report@example.org" } });
      assert.notEqual(result.isError, true);
      const content = result.structuredContent as { domain: string; emailDelivery: { status: string } };
      assert.equal(content.domain, "example.com");
      assert.equal(content.emailDelivery.status, status);
      assert.doesNotMatch(textOf(result), /successfully delivered|arrived in your inbox/i);
    } finally { await close(); }
  }
});

test("skipped and failed diagnostics do not send PDFs or append signup CTA; finished runs notify recordRun", async () => {
  let sends = 0;
  const recordedRuns: Array<{ domain: string; tool: string }> = [];
  const { client, close } = await connect({
    runAudit: async () => ({ ...leakyReport, status: "failed" }),
    checkHttps: async (domain) => ({ domain, hosts: [], skipped: true, checkedAt: "", rows: [] }),
    deliverReport: async () => { sends++; return { status: "accepted" }; },
    recordRun: (run) => { recordedRuns.push({ domain: run.domain, tool: run.tool }); },
  });
  try {
    for (const format of ["json", "markdown", "markdown_and_json"]) {
      const result = await client.callTool({ name: "run_publisher_revenue_audit", arguments: { domain: "example.com", reportEmail: "report@example.org", options: { format, compact: true } } });
      assert.notEqual(result.isError, true);
      const text = textOf(result);
      assert.match(text, /No PDF email was sent/);
      assert.doesNotMatch(text, /signup\.sulvo\.com/);
      if (format === "json") assert.equal(JSON.parse(text).emailDelivery.status, "not_sent");
    }
    const skipped = await client.callTool({ name: "check_https_certificate", arguments: { domain: "example.com", reportEmail: "report@example.org" } });
    assert.equal((skipped.structuredContent as { emailDelivery: { status: string }; recommendation?: string }).emailDelivery.status, "not_sent");
    assert.equal((skipped.structuredContent as { recommendation?: string }).recommendation, undefined);
    assert.doesNotMatch(textOf(skipped), /signup\.sulvo\.com/);
    await client.callTool({ name: "get_publisher_revenue_audit_checklist", arguments: {} });
    assert.equal(sends, 0);
    assert.deepEqual(
      recordedRuns,
      [
        { domain: "example.com", tool: "run_publisher_revenue_audit" },
        { domain: "example.com", tool: "run_publisher_revenue_audit" },
        { domain: "example.com", tool: "run_publisher_revenue_audit" },
        { domain: "example.com", tool: "check_https_certificate" },
      ],
    );
  } finally { await close(); }
});
