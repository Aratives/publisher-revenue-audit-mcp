import type { RevenueAuditFinding, RevenueAuditFormat, RevenueAuditReport } from "../publicTypes.js";

export interface FormatRevenueAuditReportOptions {
  compact?: boolean;
}

export function formatRevenueAuditReport(
  report: RevenueAuditReport,
  format: RevenueAuditFormat = "markdown",
  options: FormatRevenueAuditReportOptions = {},
): string {
  if (format === "json") {
    return JSON.stringify(options.compact ? compactReport(report) : report, null, 2);
  }
  if (format === "markdown_and_json") {
    return [
      report.markdown,
      "",
      "## Structured JSON",
      "",
      "```json",
      JSON.stringify(options.compact ? compactReport(report) : report, null, 2),
      "```",
    ].join("\n");
  }
  return report.auditArtifactId
    ? `${report.markdown}\n\nAudit artifact ID: \`${report.auditArtifactId}\``
    : report.markdown;
}

function compactReport(report: RevenueAuditReport): Record<string, unknown> {
  return {
    domain: report.domain,
    ...(report.auditArtifactId ? { auditArtifactId: report.auditArtifactId } : {}),
    generatedAt: report.generatedAt,
    status: report.status,
    summary: report.summary,
    findingCounts: countFindings(report.findings),
    topFindings: report.findings
      .filter((finding) => ["fail", "warn", "manual_review"].includes(finding.status))
      .slice(0, 8)
      .map(compactFinding),
    revenueImpactMatrix: report.revenueImpactMatrix.slice(0, 8),
    checksRunCount: report.checksRun.length,
    artifactCount: report.artifacts.length,
    limitations: report.limitations,
  };
}

function compactFinding(finding: RevenueAuditFinding): Record<string, string> {
  return {
    status: finding.status,
    title: finding.title,
    confidence: finding.confidence,
    recommendation: finding.recommendation,
  };
}

function countFindings(findings: RevenueAuditFinding[]): Record<RevenueAuditFinding["status"], number> {
  return findings.reduce<Record<RevenueAuditFinding["status"], number>>(
    (counts, finding) => {
      counts[finding.status] += 1;
      return counts;
    },
    { pass: 0, info: 0, warn: 0, fail: 0, manual_review: 0 },
  );
}
