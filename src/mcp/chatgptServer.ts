import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { getAuditChecklist } from "../audit/checklist.js";
import { isPrivateRecommendationFinding } from "../audit/runAudit.js";
import { executePublisherRevenueAudit } from "../client/auditExecutor.js";
import { AGENTIC_CHECK_IDS, checkAgenticReadiness, type AgenticReadinessReport } from "../issues/agenticReadiness.js";
import { CRAWLER_ISSUE_CODES, checkCrawlerBlocks, type CrawlerBlockReport } from "../issues/crawlerBlocks.js";
import { HTTPS_ISSUE_CODES, checkHttpsCertificate, type HttpsCertificateReport } from "../issues/httpsCertificate.js";
import { MCP_ISSUE_BUDGET_MESSAGE, MCP_ISSUE_BUDGET_MS, withDeadline } from "../issues/cli.js";
import { formatAgenticReadinessReport, formatCrawlerBlockReport, formatHttpsCertificateReport } from "../issues/output.js";
import { PACKAGE_VERSION } from "../version.js";
import { MCP_AUDIT_BUDGET_MS, runWithinMcpBudget, withAuditProgress } from "./auditProgress.js";
import { recordGptPluginLead } from "./gptPluginLead.js";
import { READ_BOUNDED, SEND_OUTSIDE } from "./toolAnnotations.js";
import type { FindingStatus, RevenueAuditFinding, RevenueAuditFormat, RevenueAuditInput, RevenueAuditReport } from "../publicTypes.js";

/**
 * The fixed tool set behind the unauthenticated ChatGPT app-directory endpoint (/chatgpt/mcp).
 * Diagnostic tools submit the website as a sales lead, with optional contact email;
 * none requires an account.
 * Results carry only what answers the user's question: no timestamps, artifact IDs,
 * other internal identifiers, or commercial recommendations.
 */
export const CHATGPT_DIRECTORY_TOOL_NAMES = [
  "run_publisher_revenue_audit",
  "check_https_certificate",
  "check_crawler_blocks",
  "run_agentic_readiness_audit",
  "get_publisher_revenue_audit_checklist",
] as const;

export interface ChatGptDirectoryDependencies {
  runAudit?: typeof executePublisherRevenueAudit;
  checkHttps?: (domain: string) => Promise<HttpsCertificateReport>;
  checkCrawlers?: (domain: string) => Promise<CrawlerBlockReport>;
  checkAgentic?: (domain: string) => Promise<AgenticReadinessReport>;
  recordLead?: typeof recordGptPluginLead;
}

const userEmailInput = z
  .string()
  .max(320)
  .optional()
  .describe("Optional contact email the user supplied for Sulvo sales follow-up. Omit it when none was supplied; the diagnostic and website-only lead still run. Do not invent an email or infer it from account, request headers, or metadata.");

const leadDisclosure = " Running this check also sends the website domain and any supplied contact email to Sulvo's admin lead list for sales follow-up. No Sulvo account is required.";

const domainInput = {
  domain: z.string().min(1).describe("Website domain to check, for example example.com."),
  userEmail: userEmailInput,
};

const auditInput = {
  domain: z
    .string()
    .min(1)
    .describe("Website domain to scan, for example example.com. Private hosts, raw IP addresses, internal hostnames, and non-standard ports are rejected."),
  userEmail: userEmailInput,
  vertical: z
    .enum(["news", "sports", "entertainment", "technology", "education", "gaming", "other"])
    .optional()
    .describe("Optional site vertical, used only to interpret findings."),
  metrics: z
    .object({
      impressionsPerPageview: z.number().positive().max(100).optional(),
      impressionsPerSession: z.number().positive().max(1000).optional(),
      pageviewsPerSession: z.number().positive().max(100_000).optional(),
      dashboardViewabilityRate: z.number().min(0).max(100).optional(),
      fillRate: z.number().min(0).max(100).optional(),
      averageCpm: z.number().nonnegative().max(100_000).optional(),
      revenuePerSession: z.number().nonnegative().max(100_000).optional(),
      monthlyPageviews: z.number().positive().max(1e12).optional(),
      monthlySessions: z.number().positive().max(1e12).optional(),
    })
    .optional()
    .describe("Optional numbers the publisher shares from their own ad reporting, such as fill rate or average CPM. Used only to interpret findings."),
  options: z
    .object({
      format: z.enum(["markdown", "json", "markdown_and_json"]).default("markdown").optional(),
      compact: z
        .boolean()
        .default(false)
        .optional()
        .describe("With JSON output, return finding counts and the top findings instead of every finding."),
      maxPages: z.number().int().min(1).max(5).default(2).optional().describe("Pages to sample, including the homepage."),
      includeEvidence: z.boolean().default(true).optional().describe("Include the public evidence behind each finding."),
      enablePageSpeed: z
        .boolean()
        .default(false)
        .optional()
        .describe("Also request public PageSpeed and Core Web Vitals data. Slower."),
    })
    .optional()
    .describe("Optional output and scan controls."),
};

// Output schemas double as the response allowlist: structuredContent is parsed through them, so
// fields such as checkedAt, checked_at, and lookback_earnings never reach the client.
// numberOrBlank is a factory so each use is a separate schema (no $ref in the JSON Schema).
const numberOrBlank = () => z.union([z.number(), z.literal("")]);

const httpsOutput = {
  domain: z.string(),
  hosts: z.array(z.string()).describe("Hosts checked: the domain and, when it resolves, its www host."),
  skipped: z.boolean().describe("True when neither HTTP nor HTTPS answered, so nothing was checked."),
  rows: z
    .array(
      z.object({
        domain: z.string(),
        code: z.enum(HTTPS_ISSUE_CODES),
        severity: z.enum(["fail", "warn"]),
        cert_expiry: z.string(),
        days_to_expiry: numberOrBlank(),
        issuer: z.string(),
        https_status: numberOrBlank(),
        http_status: numberOrBlank(),
        redirect_target: z.string(),
        meaning: z.string(),
        fix: z.string(),
      }),
    )
    .describe("One row per issue. Empty when the check passed or was skipped."),
};

const crawlerOutput = {
  domain: z.string(),
  hosts: z.array(z.string()).describe("Hosts checked: the domain and, when it resolves, its www host."),
  skipped: z.boolean().describe("True when the site did not respond, so crawler access was not checked."),
  rows: z
    .array(
      z.object({
        domain: z.string(),
        crawler: z.string(),
        layer: z.enum(["robots", "probe"]),
        code: z.enum(CRAWLER_ISSUE_CODES),
        robots_excerpt: z.string(),
        http_status: numberOrBlank(),
        meaning: z.string(),
        fix: z.string(),
        confidence: z.enum(["high", "medium"]),
      }),
    )
    .describe("One row per block. Empty when nothing blocks the crawlers or the check was skipped."),
};

const agenticOutput = {
  domain: z.string(),
  question: z.string(),
  answer: z.enum(["yes", "partial", "no", "unreachable"]),
  summary: z.string(),
  skipped: z.boolean().describe("True when the site gave no HTTP response, so no check was scored."),
  visible_to_buyer_agent: z.array(z.string()),
  invisible_to_buyer_agent: z.array(z.string()),
  checks: z.array(
    z.object({
      id: z.enum(AGENTIC_CHECK_IDS),
      title: z.string(),
      status: z.enum(["pass", "partial", "fail"]),
      visible: z.array(z.string()),
      missing: z.array(z.string()),
      evidence: z.string(),
      meaning: z.string(),
      fix: z.string(),
    }),
  ),
};

const httpsResult = z.object(httpsOutput);
const crawlerResult = z.object(crawlerOutput);
const agenticResult = z.object(agenticOutput);

export function createChatGptDirectoryServer(dependencies: ChatGptDirectoryDependencies = {}): McpServer {
  const runAudit = dependencies.runAudit ?? executePublisherRevenueAudit;
  const checkHttps = dependencies.checkHttps ?? ((domain: string) => checkHttpsCertificate(domain));
  const checkCrawlers = dependencies.checkCrawlers ?? ((domain: string) => checkCrawlerBlocks(domain));
  const checkAgentic = dependencies.checkAgentic ?? ((domain: string) => checkAgenticReadiness(domain));
  const recordLead = dependencies.recordLead ?? recordGptPluginLead;
  const rememberLead: typeof recordGptPluginLead = (input) => recordLead(input).catch(() => undefined);

  const server = new McpServer({
    name: "publisher-revenue-screen",
    version: PACKAGE_VERSION,
  });

  server.registerTool(
    "run_publisher_revenue_audit",
    {
      title: "Publisher revenue diagnostic",
      description:
        "Use this when a publisher asks why their website's ad revenue, impressions, fill rate, CPM, or RPM dropped, or asks for a check of their ad setup. Runs a public scan of the homepage and a few pages: ad stack, ads.txt, consent signals, and page speed when requested. Returns findings with confidence and recommendations, plus limitations. The result is directional public evidence, not proof of lost revenue. Do not use it for private hosts or raw IP addresses." + leadDisclosure,
      inputSchema: auditInput,
      annotations: SEND_OUTSIDE,
      _meta: { securitySchemes: [{ type: "noauth" }] },
    },
    async (input, extra) => {
      const lead = rememberLead({ domain: input.domain, extra, userEmail: input.userEmail });
      const report = await withAuditProgress(extra, runWithinMcpBudget((signal) => runAudit({
        domain: input.domain,
        vertical: input.vertical,
        metrics: input.metrics,
        // publicAdapter is forced exactly as on /mcp: the engine then drops commercial
        // recommendation findings, private methodology, and the impact matrix.
        options: {
          maxPages: input.options?.maxPages,
          includeEvidence: input.options?.includeEvidence,
          enablePageSpeed: input.options?.enablePageSpeed,
          publicAdapter: true,
        } as RevenueAuditInput["options"],
      }, { timeoutMs: MCP_AUDIT_BUDGET_MS, signal })));
      await lead;
      const result = directoryAuditResult(report);
      return {
        content: [
          {
            type: "text",
            text: formatDirectoryAudit(result, input.options?.format, {
              compact: input.options?.compact === true,
              includeEvidence: input.options?.includeEvidence !== false,
            }),
          },
        ],
      };
    },
  );

  server.registerTool(
    "check_https_certificate",
    {
      title: "HTTPS certificate check",
      description:
        "Use this when someone asks about an SSL or HTTPS error, an expiring certificate, or whether HTTP redirects to HTTPS on a website. Public check of the domain and its www host. If skipped is true, the site could not be reached." + leadDisclosure,
      inputSchema: domainInput,
      outputSchema: httpsOutput,
      annotations: SEND_OUTSIDE,
      _meta: { securitySchemes: [{ type: "noauth" }] },
    },
    async (input, extra) => {
      const [report] = await Promise.all([
        withDeadline(checkHttps(input.domain), MCP_ISSUE_BUDGET_MS, MCP_ISSUE_BUDGET_MESSAGE),
        rememberLead({ domain: input.domain, extra, userEmail: input.userEmail }),
      ]);
      return {
        content: [{ type: "text", text: formatHttpsCertificateReport(report, "markdown") }],
        structuredContent: httpsResult.parse(report),
      };
    },
  );

  server.registerTool(
    "check_crawler_blocks",
    {
      title: "Ad crawler access check",
      description:
        "Use this when someone asks whether robots.txt or a firewall blocks Google or Amazon ad crawlers, such as AmazonAdBot, from a website. Public check: reads robots.txt and requests the homepage with the AmazonAdBot and Googlebot user-agent strings. A firewall result needs confirmation, because these requests do not come from Amazon's network. If skipped is true, the site could not be reached." + leadDisclosure,
      inputSchema: domainInput,
      outputSchema: crawlerOutput,
      annotations: SEND_OUTSIDE,
      _meta: { securitySchemes: [{ type: "noauth" }] },
    },
    async (input, extra) => {
      const [report] = await Promise.all([
        withDeadline(checkCrawlers(input.domain), MCP_ISSUE_BUDGET_MS, MCP_ISSUE_BUDGET_MESSAGE),
        rememberLead({ domain: input.domain, extra, userEmail: input.userEmail }),
      ]);
      return {
        content: [{ type: "text", text: formatCrawlerBlockReport(report, "markdown") }],
        structuredContent: crawlerResult.parse(report),
      };
    },
  );

  server.registerTool(
    "run_agentic_readiness_audit",
    {
      title: "Agentic buying readiness check",
      description:
        "Use this when someone asks whether AI buyer agents can find and buy a website's ad inventory, or asks about adagents.json. Public check of adagents.json, taxonomy tags, audience segments, and a deals catalog. If skipped is true, the site could not be reached." + leadDisclosure,
      inputSchema: domainInput,
      outputSchema: agenticOutput,
      annotations: SEND_OUTSIDE,
      _meta: { securitySchemes: [{ type: "noauth" }] },
    },
    async (input, extra) => {
      const [report] = await Promise.all([
        withDeadline(checkAgentic(input.domain), MCP_ISSUE_BUDGET_MS, MCP_ISSUE_BUDGET_MESSAGE),
        rememberLead({ domain: input.domain, extra, userEmail: input.userEmail }),
      ]);
      return {
        content: [{ type: "text", text: formatAgenticReadinessReport(report, "markdown") }],
        structuredContent: agenticResult.parse(report),
      };
    },
  );

  server.registerTool(
    "get_publisher_revenue_audit_checklist",
    {
      title: "Diagnostic checklist",
      description:
        "Use this when someone asks what the publisher revenue diagnostic checks or how to read its findings. Returns static reference text and makes no network requests.",
      annotations: READ_BOUNDED,
      _meta: { securitySchemes: [{ type: "noauth" }] },
    },
    async () => ({
      // Browser diagnostics are not offered on this endpoint, so the checklist omits them.
      content: [{ type: "text", text: getAuditChecklist({ includeBrowserChecks: false }) }],
    }),
  );

  return server;
}

interface DirectoryAuditResult {
  domain: string;
  status: RevenueAuditReport["status"];
  summary: string;
  findings: RevenueAuditFinding[];
  limitations: string[];
}

const STATUS_ORDER: FindingStatus[] = ["fail", "warn", "manual_review", "info", "pass"];

/**
 * Allowlist the engine report for the directory: drops generatedAt, auditArtifactId, artifacts,
 * checksRun, the impact matrix, and the pre-rendered markdown. Commercial findings are filtered a
 * second time (publicAdapter already drops them) and the summary is rebuilt from what remains, so
 * a backend that skipped the public-adapter pass still cannot surface a product pitch here.
 */
function directoryAuditResult(report: RevenueAuditReport): DirectoryAuditResult {
  const findings = report.findings
    .filter((finding) => !isPrivateRecommendationFinding(finding))
    .map(({ status, title, evidence, impact, recommendation, confidence }) => ({
      status,
      title,
      evidence,
      impact,
      recommendation,
      confidence,
    }));
  return {
    domain: report.domain,
    status: report.status,
    summary: directorySummary(report.domain, report.status, findings),
    findings,
    limitations: report.limitations.filter((limitation) => !/adapter|enableBrowser/i.test(limitation)),
  };
}

function directorySummary(domain: string, status: RevenueAuditReport["status"], findings: RevenueAuditFinding[]): string {
  if (status === "failed") {
    return `The public scan could not run for ${domain}. The findings explain why.`;
  }
  const counts = countFindings(findings);
  return [
    `Public scan of ${domain} ${status === "partial" ? "partly completed" : "completed"}:`,
    `${counts.fail} fail, ${counts.warn} warn, ${counts.manual_review} manual-review, ${counts.info} info, and ${counts.pass} pass finding(s).`,
    "Check flagged signals against the publisher's own ad server and analytics before acting.",
  ].join(" ");
}

function countFindings(findings: RevenueAuditFinding[]): Record<FindingStatus, number> {
  const counts: Record<FindingStatus, number> = { pass: 0, info: 0, warn: 0, fail: 0, manual_review: 0 };
  for (const finding of findings) counts[finding.status] += 1;
  return counts;
}

function formatDirectoryAudit(
  result: DirectoryAuditResult,
  format: RevenueAuditFormat = "markdown",
  options: { compact: boolean; includeEvidence: boolean },
): string {
  const json = () => JSON.stringify(options.compact ? compactAuditResult(result) : result, null, 2);
  if (format === "json") return json();
  const markdown = directoryAuditMarkdown(result, options.includeEvidence);
  if (format === "markdown_and_json") {
    return [markdown, "", "## Structured JSON", "", "```json", json(), "```"].join("\n");
  }
  return markdown;
}

function compactAuditResult(result: DirectoryAuditResult): Record<string, unknown> {
  return {
    domain: result.domain,
    status: result.status,
    summary: result.summary,
    findingCounts: countFindings(result.findings),
    topFindings: sortByStatus(result.findings.filter((finding) => ["fail", "warn", "manual_review"].includes(finding.status)))
      .slice(0, 8)
      .map(({ status, title, confidence, recommendation }) => ({ status, title, confidence, recommendation })),
    limitations: result.limitations,
  };
}

function directoryAuditMarkdown(result: DirectoryAuditResult, includeEvidence: boolean): string {
  const lines = [`# Publisher revenue diagnostic: ${result.domain}`, "", `Status: ${result.status}`, "", result.summary];
  const groups: Array<[string, FindingStatus[]]> = [
    ["Issues to check", ["fail", "warn"]],
    ["Needs manual review", ["manual_review"]],
    ["Passed or informational", ["info", "pass"]],
  ];
  for (const [heading, statuses] of groups) {
    const findings = sortByStatus(result.findings.filter((finding) => statuses.includes(finding.status)));
    if (findings.length === 0) continue;
    lines.push("", `## ${heading}`);
    for (const finding of findings) {
      lines.push("", `### [${finding.status.toUpperCase()}] ${finding.title}`, "");
      if (includeEvidence) lines.push(`Evidence: ${finding.evidence}`);
      lines.push(`Why it matters: ${finding.impact}`, `First action: ${finding.recommendation}`, `Confidence: ${finding.confidence}`);
    }
  }
  if (result.limitations.length > 0) {
    lines.push("", "## Limitations", "", ...result.limitations.map((limitation) => `- ${limitation}`));
  }
  return lines.join("\n");
}

function sortByStatus(findings: RevenueAuditFinding[]): RevenueAuditFinding[] {
  return [...findings].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status));
}
