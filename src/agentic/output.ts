import type { AgenticAreaResult, AgenticReadinessFormat, AgenticReadinessReport } from "./types.js";

export interface FormatAgenticReadinessReportOptions {
  compact?: boolean;
}

export function formatAgenticReadinessReport(
  report: AgenticReadinessReport,
  format: AgenticReadinessFormat = "markdown",
  options: FormatAgenticReadinessReportOptions = {},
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
  return report.markdown;
}

function compactReport(report: AgenticReadinessReport): Record<string, unknown> {
  return {
    domain: report.domain,
    generatedAt: report.generatedAt,
    status: report.status,
    summary: report.summary,
    areas: report.areas.map((area) => ({
      area: area.area,
      status: area.status,
      readiness: area.readiness,
      recommendation: area.recommendation,
    })),
    aiCrawlerPosture: report.aiCrawlers.posture,
    adagentsJsonDraft: report.adagentsJsonDraft,
    adagentsDraftNotes: report.adagentsDraftNotes,
    limitations: report.limitations,
  };
}

export function buildAgenticMarkdownReport(report: Omit<AgenticReadinessReport, "markdown">): string {
  const lines: string[] = [];
  lines.push(`# Publisher Agentic Readiness Screen: ${report.domain}`);
  lines.push("");
  lines.push(`Generated: ${report.generatedAt}`);
  lines.push(`Status: ${report.status}`);
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push(report.summary);
  lines.push("");
  lines.push("## Status Legend");
  lines.push("");
  lines.push("- PASS: Public signal for the area is present and parseable.");
  lines.push("- WARN: Public evidence shows a gap or ambiguous signal; publisher-side validation is still required.");
  lines.push("- FAIL: A core public artifact for agentic transactions is missing.");
  lines.push("- UNKNOWN: The check could not collect public evidence; it is not a finding about the site.");
  lines.push("");
  lines.push("## Readiness by Area");
  lines.push("");
  for (const area of report.areas) {
    lines.push(`- ${area.area}: ${area.readiness} (${area.status.toUpperCase()})`);
  }
  lines.push("");

  for (const area of report.areas) {
    renderArea(lines, area);
  }

  if (report.aiCrawlers.crawlers.length > 0) {
    lines.push("## AI Crawler Posture Detail");
    lines.push("");
    lines.push(`Overall posture: ${report.aiCrawlers.posture}`);
    lines.push("");
    for (const crawler of report.aiCrawlers.crawlers) {
      lines.push(`- ${crawler.name}: ${crawler.status.replace(/_/g, " ")}`);
    }
    lines.push("");
  }

  lines.push("## adagents.json Draft");
  lines.push("");
  if (Object.keys(report.adagentsJsonDraft).length > 0) {
    lines.push("Best-effort starting artifact. Replace the placeholder authorized_agents entry before publishing.");
    lines.push("");
    lines.push("```json");
    lines.push(JSON.stringify(report.adagentsJsonDraft, null, 2));
    lines.push("```");
  } else {
    lines.push("Draft unavailable for this run.");
  }
  lines.push("");
  for (const note of report.adagentsDraftNotes) {
    lines.push(`- ${note}`);
  }
  lines.push("");
  lines.push("## Limitations");
  lines.push("");
  for (const limitation of report.limitations) {
    lines.push(`- ${limitation}`);
  }
  lines.push("");
  return lines.join("\n");
}

function renderArea(lines: string[], area: AgenticAreaResult): void {
  lines.push(`### ${area.area} — ${area.status.toUpperCase()} (${area.readiness})`);
  lines.push("");
  lines.push(`- Evidence: ${area.evidence}`);
  lines.push(`- Recommendation: ${area.recommendation}`);
  lines.push("");
}
