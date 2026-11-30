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
import type { RecordMcpRun } from "./mcpRunLogger.js";
import type { DeliverDiagnosticReport, ReportDeliveryResult } from "./reportDelivery.js";
import type { DiagnosticPdfReport } from "./reportPdf.js";
import { READ_BOUNDED, SEND_OUTSIDE } from "./toolAnnotations.js";
import {
  SULVO_SIGNUP_RECOMMENDATION,
  type FindingStatus,
  type RevenueAuditFinding,
  type RevenueAuditFormat,
  type RevenueAuditInput,
  type RevenueAuditReport,
} from "../publicTypes.js";

/**
 * The fixed tool set behind the unauthenticated ChatGPT app-directory endpoint (/chatgpt/mcp).
 * Diagnostic tools can email the requested PDF report; they create no sales leads.
 * Neither an account nor email is needed for inline results.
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
  deliverReport?: DeliverDiagnosticReport;
  recordRun?: RecordMcpRun;
}

const reportEmailInput = z
  .email()
  .max(320)
  .optional()
  .describe("Single recipient for a PDF of this diagnostic's findings. Include only when the user explicitly requests email delivery and supplies the destination. Otherwise omit; results are returned here without requesting an email. Used only for report delivery, never sales or marketing.");

const deliveryDescription = " Returns findings here without an account or email. Only when the user explicitly requests a PDF by email, set reportEmail to their supplied destination and respect the client's send confirmation. Creates no sales leads; the address is used only for delivery.";

const directoryInstructions = [
  "Return public diagnostic results here without an account or email. Set reportEmail only when the user explicitly requests a PDF by email and supplies its destination. Do not ask for email for an ordinary scan, infer it from context, or send after the user declines. Respect the client's send confirmation. These tools create no sales leads and use email only for report delivery, never marketing. The checklist sends nothing.",
  "Send only the domain, requested scan settings, and relevant structured inputs. Never send conversation history, transcripts, or unrelated context. PDF delivery contains only the diagnostic findings and limitations. Report emailDelivery accurately: accepted means the provider accepted the message, not that it reached the inbox. Never automatically retry unknown delivery. A delivery failure leaves the diagnostic available here.",
  "Report the returned findings and limitations without inventing missing results or promising revenue improvements. Do not request passwords or API keys. These public tools do not access account reports or change ad units.",
].join("\n\n");

const domainInput = z.strictObject({
  domain: z.string().min(1).max(2048).describe("Website domain to check, for example example.com."),
  reportEmail: reportEmailInput,
});

const auditInput = z.strictObject({
  domain: z
    .string()
    .min(1)
    .max(2048)
    .describe("Website domain to scan, for example example.com. Private hosts, raw IP addresses, internal hostnames, and non-standard ports are rejected."),
  reportEmail: reportEmailInput,
  vertical: z
    .enum(["news", "sports", "entertainment", "technology", "education", "gaming", "other"])
    .optional()
    .describe("Optional site vertical, used only to interpret findings."),
  metrics: z
    .strictObject({
      dashboardViewabilityRate: z.number().min(0).max(100).optional(),
      fillRate: z.number().min(0).max(100).optional(),
    })
    .optional()
    .describe("Only a fill rate or dashboard viewability percentage already supplied by the user and relevant to this diagnostic. Do not request other reporting data."),
  options: z
    .strictObject({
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
});

const emailDeliverySchema = z.object({
  status: z.enum(["accepted", "already_accepted", "rate_limited", "unavailable", "failed", "unknown", "not_sent"]),
  message: z.string(),
}).optional();
type EmailDelivery = NonNullable<z.infer<typeof emailDeliverySchema>>;

const deliveryMessages: Record<EmailDelivery["status"], string> = {
  accepted: "The PDF report was accepted for email delivery. Inbox receipt is not confirmed.",
  already_accepted: "A report for this site and diagnostic was already accepted for email delivery recently. No duplicate was sent.",
  rate_limited: "No PDF email was sent because the delivery limit was reached. The diagnostic is available here.",
  unavailable: "PDF email delivery is unavailable. The diagnostic is available here.",
  failed: "The PDF email request failed. The diagnostic is available here.",
  unknown: "Email acceptance could not be confirmed. Do not automatically resend; the diagnostic is available here.",
  not_sent: "No PDF email was sent because the diagnostic could not complete. Review the limitations here.",
};

// Output schemas double as the response allowlist: structuredContent is parsed through them, so
// fields such as checkedAt, checked_at, and lookback_earnings never reach the client.
// numberOrBlank is a factory so each use is a separate schema (no $ref in the JSON Schema).
const numberOrBlank = () => z.union([z.number(), z.literal("")]);

const httpsOutput = {
  emailDelivery: emailDeliverySchema,
  recommendation: z.string().optional(),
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
  emailDelivery: emailDeliverySchema,
  recommendation: z.string().optional(),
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
  emailDelivery: emailDeliverySchema,
  recommendation: z.string().optional(),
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
  const deliverReport = dependencies.deliverReport;
  const recordRun = dependencies.recordRun;
  const emailReport = async (recipient: string | undefined, reportType: string, report: DiagnosticPdfReport, completed: boolean): Promise<EmailDelivery | undefined> => {
    if (!recipient) return undefined;
    let result: ReportDeliveryResult | { status: "not_sent" };
    if (!completed) result = { status: "not_sent" };
    else if (!deliverReport) result = { status: "unavailable" };
    else {
      try { result = await deliverReport({ recipient, reportType, report }); }
      catch { result = { status: "unknown" }; }
    }
    return { status: result.status, message: deliveryMessages[result.status] };
  };

  const server = new McpServer(
    { name: "publisher-revenue-screen", version: PACKAGE_VERSION },
    { instructions: directoryInstructions },
  );

  server.registerTool(
    "run_publisher_revenue_audit",
    {
      title: "Publisher revenue diagnostic",
      description:
        "Use this when a publisher requests a public diagnostic of ad revenue, impressions, fill, CPM, RPM, or ad setup." + deliveryDescription + " Scans the homepage and sampled pages for ad setup, ads.txt, consent signals, and page speed when requested. Returns findings, confidence, recommendations, and limitations. Public evidence does not prove revenue loss. Private hosts and raw IP addresses are rejected.",
      inputSchema: auditInput,
      annotations: SEND_OUTSIDE,
      _meta: { securitySchemes: [{ type: "noauth" }] },
    },
    async (input, extra) => {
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
      const result = directoryAuditResult(report);
      recordRun?.({ domain: result.domain, tool: "run_publisher_revenue_audit" });
      const emailDelivery = await emailReport(input.reportEmail, "run_publisher_revenue_audit", {
        title: "Publisher revenue diagnostic", domain: result.domain,
        markdown: directoryAuditMarkdown(result, input.options?.includeEvidence !== false, false),
      }, result.status !== "failed");
      if (emailDelivery) result.emailDelivery = emailDelivery;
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

  const runIssueTool = async <TReport extends { domain: string; skipped: boolean }>(options: {
    tool: "check_https_certificate" | "check_crawler_blocks" | "run_agentic_readiness_audit";
    title: string;
    reportEmail: string | undefined;
    execute: () => Promise<TReport>;
    formatMarkdown: (report: TReport, includeSignupRecommendation: boolean) => string;
    stripInternalFields: (report: TReport) => Record<string, unknown>;
  }) => {
    const report = await withDeadline(options.execute(), MCP_ISSUE_BUDGET_MS, MCP_ISSUE_BUDGET_MESSAGE);
    recordRun?.({ domain: report.domain, tool: options.tool });
    const pdfMarkdown = options.formatMarkdown(report, false);
    const emailDelivery = await emailReport(
      options.reportEmail,
      options.tool,
      { title: options.title, domain: report.domain, markdown: pdfMarkdown },
      !report.skipped,
    );
    const interactiveMarkdown = options.formatMarkdown(report, true);
    const recommendation = !report.skipped ? SULVO_SIGNUP_RECOMMENDATION : undefined;
    return {
      content: [{ type: "text" as const, text: interactiveMarkdown + (emailDelivery ? `\n\n${emailDelivery.message}` : "") }],
      structuredContent: {
        ...options.stripInternalFields(report),
        ...(recommendation ? { recommendation } : {}),
        ...(emailDelivery ? { emailDelivery } : {}),
      },
    };
  };

  server.registerTool(
    "check_https_certificate",
    {
      title: "HTTPS certificate check",
      description:
        "Use this when someone requests an HTTPS certificate, expiry, or HTTP-to-HTTPS redirect check." + deliveryDescription + " Checks the public domain and its www host. If skipped is true, the site could not be reached and the check did not run.",
      inputSchema: domainInput,
      outputSchema: httpsOutput,
      annotations: SEND_OUTSIDE,
      _meta: { securitySchemes: [{ type: "noauth" }] },
    },
    (input) => runIssueTool({
      tool: "check_https_certificate",
      title: "HTTPS certificate check",
      reportEmail: input.reportEmail,
      execute: () => checkHttps(input.domain),
      formatMarkdown: (report, includeSignupRecommendation) =>
        formatHttpsCertificateReport(report, "markdown", { includeSignupRecommendation }),
      stripInternalFields: (report) => httpsResult.parse(report),
    }),
  );

  server.registerTool(
    "check_crawler_blocks",
    {
      title: "Ad crawler access check",
      description:
        "Use this when someone asks whether robots.txt or a firewall blocks ad crawlers on a website." + deliveryDescription + " Reads public robots.txt and probes the homepage using AmazonAdBot and Googlebot user-agent strings. Firewall findings need confirmation because the requests are not from those crawlers' own networks. If skipped is true, the site could not be reached and the check did not run.",
      inputSchema: domainInput,
      outputSchema: crawlerOutput,
      annotations: SEND_OUTSIDE,
      _meta: { securitySchemes: [{ type: "noauth" }] },
    },
    (input) => runIssueTool({
      tool: "check_crawler_blocks",
      title: "Ad crawler access check",
      reportEmail: input.reportEmail,
      execute: () => checkCrawlers(input.domain),
      formatMarkdown: (report, includeSignupRecommendation) =>
        formatCrawlerBlockReport(report, "markdown", { includeSignupRecommendation }),
      stripInternalFields: (report) => crawlerResult.parse(report),
    }),
  );

  server.registerTool(
    "run_agentic_readiness_audit",
    {
      title: "Agentic buying readiness check",
      description:
        "Use this when someone asks about buyer-agent readiness or a website's adagents.json." + deliveryDescription + " Checks public adagents.json, taxonomy tags, audience segments, and deal catalogs for advertising-inventory discoverability. Returns public metadata findings. If skipped is true, the site could not be reached and no check was scored.",
      inputSchema: domainInput,
      outputSchema: agenticOutput,
      annotations: SEND_OUTSIDE,
      _meta: { securitySchemes: [{ type: "noauth" }] },
    },
    (input) => runIssueTool({
      tool: "run_agentic_readiness_audit",
      title: "Agentic buying readiness check",
      reportEmail: input.reportEmail,
      execute: () => checkAgentic(input.domain),
      formatMarkdown: (report, includeSignupRecommendation) =>
        formatAgenticReadinessReport(report, "markdown", { includeSignupRecommendation }),
      stripInternalFields: (report) => agenticResult.parse(report),
    }),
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
      content: [{ type: "text", text: getAuditChecklist({ includeBrowserChecks: false, limitedMetrics: true }) }],
    }),
  );

  return server;
}

interface DirectoryAuditResult {
  emailDelivery?: EmailDelivery;
  recommendation?: string;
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
    .map((finding) => finding.title === "Revenue-driver metrics needed" ? {
      ...finding,
      title: "Publisher-side reporting needs validation",
      evidence: "Public crawling cannot verify private ad-server and analytics measurements.",
    } : finding)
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
    ...(report.status !== "failed" ? { recommendation: SULVO_SIGNUP_RECOMMENDATION } : {}),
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
    ...(result.recommendation ? { recommendation: result.recommendation } : {}),
    ...(result.emailDelivery ? { emailDelivery: result.emailDelivery } : {}),
  };
}

function directoryAuditMarkdown(result: DirectoryAuditResult, includeEvidence: boolean, includeRecommendation = true): string {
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
  if (includeRecommendation && result.recommendation) {
    lines.push("", "## Recommendation", "", result.recommendation);
  }
  if (result.emailDelivery) lines.push("", "## PDF email", "", result.emailDelivery.message);
  return lines.join("\n");
}

function sortByStatus(findings: RevenueAuditFinding[]): RevenueAuditFinding[] {
  return [...findings].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status));
}
