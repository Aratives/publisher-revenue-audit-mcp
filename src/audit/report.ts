import type { RevenueAuditFinding, RevenueAuditReport } from "./types.js";

/**
 * Formats the comprehensive yield recovery report in Markdown.
 * If report.whiteLabel is true, automatically strips out dry status legends,
 * internal crawlers checklists, and technical limitations to produce a highly polished,
 * premium client presentation deck for ad-ops consultants and agencies.
 */
export function buildMarkdownReport(report: Omit<RevenueAuditReport, "markdown">): string {
  const lines: string[] = [];
  const isWhiteLabel = report.whiteLabel === true;
  const includeEvidence = report.includeEvidence !== false;

  if (isWhiteLabel) {
    lines.push(`# Publisher Monetization & Yield Audit: ${report.domain}`);
  } else {
    lines.push(`# Publisher Public Revenue Screen: ${report.domain}`);
  }
  lines.push("");
  lines.push(`Generated: ${report.generatedAt}`);
  if (!isWhiteLabel) {
    lines.push(`Status: ${report.status}`);
  }
  lines.push("");
  lines.push("## Executive Summary & Yield Recommendations");
  lines.push("");
  lines.push(report.summary);
  lines.push("");

  if (!isWhiteLabel) {
    lines.push("## Status Legend");
    lines.push("");
    lines.push("- FAIL: Public evidence suggests broken or inaccessible monetization plumbing that should be checked first.");
    lines.push("- WARN: Public evidence suggests a risk signal, but publisher-side validation is still required.");
    lines.push("- MANUAL_REVIEW: The public crawl found a question to validate; it is not a confirmed issue.");
    lines.push("- INFO/PASS: Contextual or reassuring public signal.");
    lines.push("");
  }

  lines.push("## Critical Next Steps");
  lines.push("");
  if (report.revenueImpactMatrix.length === 0) {
    lines.push("No urgent yield recovery items were generated. Validate standard slots with your publisher team.");
  } else {
    for (const item of report.revenueImpactMatrix.slice(0, 3)) {
      lines.push(`- ${item.priority}: ${item.issue} (Validate via: ${item.validateWith})`);
    }
  }
  lines.push("");
  lines.push("## Revenue Impact Matrix");
  lines.push("");

  if (report.revenueImpactMatrix.length === 0) {
    lines.push("No prioritized yield recovery items were generated.");
  } else {
    report.revenueImpactMatrix.forEach((item, index) => {
      lines.push(`### ${index + 1}. ${item.priority}: ${item.issue}`);
      lines.push("");
      lines.push(`- Impact: ${item.impact}`);
      lines.push(`- Confidence: ${item.confidence}`);
      lines.push(`- Effort: ${item.effort}`);
      lines.push(`- Owner: ${item.owner}`);
      lines.push(`- Validate with: ${item.validateWith}`);
      lines.push("");
    });
  }

  lines.push("## Actionable Yield & Monetization Signals");
  lines.push("");
  const actionable = visibleFindings(report.findings).filter((finding) => ["fail", "warn"].includes(finding.status));
  if (actionable.length === 0) {
    lines.push("No urgent yield issues detected.");
    lines.push("");
  } else {
    for (const finding of actionable) renderFinding(lines, finding, includeEvidence);
  }

  const manualReview = visibleFindings(report.findings).filter((finding) => finding.status === "manual_review");
  if (manualReview.length > 0) {
    lines.push("## Items Pending Manual Review");
    lines.push("");
    for (const finding of manualReview) renderFinding(lines, finding, includeEvidence);
  }

  const contextFindings = visibleFindings(report.findings).filter((finding) => ["info", "pass"].includes(finding.status));
  if (contextFindings.length > 0) {
    lines.push("## Verifiable Passed Metrics");
    lines.push("");
    for (const finding of contextFindings) renderFinding(lines, finding, includeEvidence);
  }

  if (!isWhiteLabel) {
    lines.push("## Checks Run");
    lines.push("");
    for (const check of report.checksRun) {
      lines.push(
        includeEvidence
          ? `- [${check.status.toUpperCase()}] ${check.name}: ${check.evidence}`
          : `- [${check.status.toUpperCase()}] ${check.name}`,
      );
    }
  }

  if (report.artifacts.length > 0) {
    lines.push("");
    lines.push("## Generated Artifacts");
    lines.push("");
    for (const artifact of report.artifacts) {
      lines.push(`- ${artifact.name}: ${artifact.relativePath} (${artifact.mimeType}) - ${artifact.description}`);
    }
  }

  if (!isWhiteLabel) {
    lines.push("");
    lines.push("## Limitations");
    lines.push("");
    for (const limitation of report.limitations) {
      lines.push(`- ${limitation}`);
    }
  }

  return lines.join("\n");
}

function visibleFindings(findings: RevenueAuditFinding[]): RevenueAuditFinding[] {
  const priority = new Map([
    ["fail", 0],
    ["warn", 1],
    ["manual_review", 2],
    ["info", 3],
    ["pass", 4],
  ]);
  return [...findings].sort((a, b) => (priority.get(a.status) ?? 9) - (priority.get(b.status) ?? 9));
}

function renderFinding(lines: string[], finding: RevenueAuditFinding, includeEvidence: boolean): void {
  lines.push(`### [${finding.status.toUpperCase()}] ${finding.title}`);
  lines.push("");
  if (includeEvidence) {
    lines.push(`Evidence: ${finding.evidence}`);
    lines.push("");
  }
  lines.push(`Why it matters: ${finding.impact}`);
  lines.push("");
  lines.push(`First action: ${finding.recommendation}`);
  lines.push("");
  lines.push(`Likely owner: ${ownerForFinding(finding)}`);
  lines.push("");
  lines.push(`Evidence to collect: ${evidenceToCollect(finding)}`);
  lines.push("");
  lines.push(`What good looks like: ${goodStateForFinding(finding)}`);
  lines.push("");
  lines.push(`Confidence: ${finding.confidence}`);
  lines.push("");
}

function ownerForFinding(finding: RevenueAuditFinding): string {
  const title = finding.title.toLowerCase();
  if (/premium ad unit|adsense conversion|unblocked revenue|wrapper yield leak/.test(title)) return "Revenue Operations + Ad Ops";
  if (/consent|privacy/.test(title)) return "Privacy + Ad Ops";
  if (/indexation/.test(title)) return "Engineering";
  if (/server|gpt|prebid|mixed-content|console|pagespeed|core web vitals|bfcache|rendered|request|ad weight/.test(title)) {
    return "Engineering + Ad Ops";
  }
  if (/ads\.txt|supply-chain/.test(title)) return "Ad Ops";
  if (/policy|legal|transparency/.test(title)) return "Publisher operations or legal";
  if (/fill|viewability|revenue|density/.test(title)) return "Revenue operations + Ad Ops";
  return "Publisher team";
}

function evidenceToCollect(finding: RevenueAuditFinding): string {
  const title = finding.title.toLowerCase();
  if (/ads\.txt/.test(title)) return "Active seller IDs, SSP/wrapper configuration, ads.txt, sellers.json, schain, and deal eligibility.";
  if (/consent|privacy/.test(title)) return "First-visit browser tests by geography, CMP event timing, TCF/GPP/USP strings, and ad request privacy parameters.";
  if (/prebid/.test(title)) {
    return "Browser network logs, the rendered Prebid sample (version, timeout, granularity, whether floors are configured, ad-unit and bidder counts, and how many bidders returned bids), and GAM requests.";
  }
  if (/rendered|request|gpt/.test(title)) return "Browser network logs, rendered slot map, GAM requests, wrapper logs, bidder participation, fill, and Active View.";
  if (/ad weight/.test(title)) return "The LCP element, layout-shift snippets, third-party script text, reserved slot heights, and which scripts sit in the document head.";
  if (/indexation/.test(title)) return "The sampled ad URL, its canonical, robots meta tag, robots.txt rule, and a URL Inspection result.";
  if (/pagespeed|core web vitals|bfcache/.test(title)) return "PageSpeed/Lighthouse output, CrUX or Search Console field data, browser trace, LCP/CLS/INP/TBT, and session-depth analytics.";
  if (/policy|legal|transparency/.test(title)) return "Publisher page context, legal navigation, policy review notes, contact pages, and content classification.";
  return "Ad-server, analytics, browser, and template-level evidence before treating this as confirmed.";
}

function goodStateForFinding(finding: RevenueAuditFinding): string {
  const title = finding.title.toLowerCase();
  if (/ads\.txt/.test(title)) return "The file is reachable, parseable, aligned to active demand paths, and contextual ownership signals are understood.";
  if (/consent|privacy/.test(title)) return "Consent APIs and privacy strings are available before relevant auctions in tested regulated geographies.";
  if (/rendered/.test(title)) return "Rendered slot families match the intended template map and publisher-side reporting without unexpected collapsed inventory.";
  if (/prebid/.test(title)) {
    return "One Prebid load, a rendered timeout inside 500-1500ms when it is visible, bid responses on configured ad units, and no duplicate library loads.";
  }
  if (/request|gpt/.test(title)) return "Ad requests sequence predictably after consent/wrapper setup and avoid obvious runtime errors or duplicate library loads.";
  if (/ad weight/.test(title)) return "The paying unit stays, slot height is reserved, extra bidder scripts are deferred, and speed is not blamed on an unrelated hero.";
  if (/indexation/.test(title)) return "Pages that carry ads are indexable and canonical to themselves. Error, admin, and filter URLs stay out of the index.";
  if (/pagespeed|core web vitals|bfcache/.test(title)) return "Core Web Vitals and navigation diagnostics are acceptable for the publisher's real devices and traffic mix.";
  if (/policy|legal|transparency/.test(title)) return "Public pages provide clear legal/contact context and any sensitive keywords are understood in context.";
  return "Publisher-side systems confirm the public signal is expected or resolved.";
}
