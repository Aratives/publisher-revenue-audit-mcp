import { SULVO_SIGNUP_RECOMMENDATION } from "../publicTypes.js";
import type { AgenticCheckResult, AgenticReadinessReport } from "./agenticReadiness.js";
import type { CrawlerBlockReport, CrawlerIssueRow } from "./crawlerBlocks.js";
import type { HttpsCertificateReport, HttpsIssueRow } from "./httpsCertificate.js";

export type IssueOutputFormat = "json" | "csv" | "markdown";

export interface FormatIssueReportOptions {
  includeSignupRecommendation?: boolean;
}

function appendSignupMarkdown(lines: string[], finished: boolean, options: FormatIssueReportOptions): string {
  if (!finished || options.includeSignupRecommendation === false) {
    return lines.join("\n");
  }
  return [...lines, "", "## Recommendation", "", SULVO_SIGNUP_RECOMMENDATION].join("\n");
}

function formatIssueJson(report: { skipped: boolean }, options: FormatIssueReportOptions): string {
  const payload =
    !report.skipped && options.includeSignupRecommendation !== false
      ? { ...report, recommendation: SULVO_SIGNUP_RECOMMENDATION }
      : report;
  return JSON.stringify(payload, null, 2);
}

export function formatHttpsCertificateReport(
  report: HttpsCertificateReport,
  format: IssueOutputFormat = "markdown",
  options: FormatIssueReportOptions = {},
): string {
  if (format === "json") return formatIssueJson(report, options);
  if (format === "csv") return toCsv(HTTPS_COLUMNS, report.rows);
  if (report.skipped) {
    return [
      `# HTTPS / certificate — ${report.domain}`,
      "",
      "Both HTTP and HTTPS were unreachable. That is a site-down condition, not an HTTPS config issue, so no row was written.",
    ].join("\n");
  }
  if (report.rows.length === 0) {
    return appendSignupMarkdown(
      [`# HTTPS / certificate — ${report.domain}`, "", "No HTTPS or certificate issues found."],
      true,
      options,
    );
  }
  return appendSignupMarkdown(
    [
      `# HTTPS / certificate — ${report.domain}`,
      "",
      ...report.rows.map((row) => `- **${row.code}** (${row.severity}) on ${row.domain}: ${row.meaning}. ${row.fix}`),
    ],
    true,
    options,
  );
}

export function formatAgenticReadinessReport(
  report: AgenticReadinessReport,
  format: IssueOutputFormat = "markdown",
  options: FormatIssueReportOptions = {},
): string {
  if (format === "json") return formatIssueJson(report, options);
  if (format === "csv") return toCsv(AGENTIC_COLUMNS, report.checks);
  if (report.skipped) {
    return [`# Agentic readiness — ${report.domain}`, "", report.question, "", `**Answer: ${report.answer}.** ${report.summary}`].join("\n");
  }
  return appendSignupMarkdown(
    [
      `# Agentic readiness — ${report.domain}`,
      "",
      report.question,
      "",
      `**Answer: ${report.answer}.** ${report.summary}`,
      "",
      "## What a buyer agent would see",
      report.visible_to_buyer_agent.length
        ? report.visible_to_buyer_agent.map((item) => `- ${item}`).join("\n")
        : "- Nothing machine-readable for an advertising buyer agent.",
      "",
      "## What it cannot see",
      report.invisible_to_buyer_agent.length
        ? report.invisible_to_buyer_agent.map((item) => `- ${item}`).join("\n")
        : "- No gaps on the four public surfaces this screen checks.",
      "",
      "## Checks",
      ...report.checks.map(
        (check) => `- **${check.title}** (${check.status}): ${check.evidence} — ${check.fix}`,
      ),
    ],
    true,
    options,
  );
}

export function formatCrawlerBlockReport(
  report: CrawlerBlockReport,
  format: IssueOutputFormat = "markdown",
  options: FormatIssueReportOptions = {},
): string {
  if (format === "json") return formatIssueJson(report, options);
  if (format === "csv") return toCsv(CRAWLER_COLUMNS, report.rows);
  if (report.skipped) {
    return [
      `# Crawler blocks — ${report.domain}`,
      "",
      "The site did not respond to the robots.txt request or the homepage probes, so crawler access was not checked. This is not the same as finding no blocks.",
    ].join("\n");
  }
  if (report.rows.length === 0) {
    return appendSignupMarkdown(
      [`# Crawler blocks — ${report.domain}`, "", "No crawler-block issues found."],
      true,
      options,
    );
  }
  return appendSignupMarkdown(
    [
      `# Crawler blocks — ${report.domain}`,
      "",
      ...report.rows.map(
        (row) =>
          `- **${row.code}** (${row.layer}, ${row.confidence}) on ${row.domain}/${row.crawler}: ${row.meaning}. ${row.fix}`,
      ),
    ],
    true,
    options,
  );
}

const HTTPS_COLUMNS: Array<keyof HttpsIssueRow> = [
  "domain",
  "code",
  "severity",
  "cert_expiry",
  "days_to_expiry",
  "issuer",
  "https_status",
  "http_status",
  "redirect_target",
  "meaning",
  "fix",
  "lookback_earnings",
  "checked_at",
];

const AGENTIC_COLUMNS: Array<keyof AgenticCheckResult> = [
  "id",
  "title",
  "status",
  "evidence",
  "meaning",
  "fix",
];

const CRAWLER_COLUMNS: Array<keyof CrawlerIssueRow> = [
  "domain",
  "crawler",
  "layer",
  "code",
  "robots_excerpt",
  "http_status",
  "meaning",
  "fix",
  "confidence",
  "lookback_earnings",
];

function toCsv<T extends object>(columns: Array<keyof T>, rows: T[]): string {
  const header = columns.join(",");
  if (rows.length === 0) return header;
  const body = rows.map((row) => columns.map((column) => csvCell(row[column])).join(","));
  return [header, ...body].join("\n");
}

function csvCell(value: unknown): string {
  const text = value === undefined || value === null ? "" : String(value);
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}
