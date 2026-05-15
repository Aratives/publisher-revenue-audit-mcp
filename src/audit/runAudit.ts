import { evaluateAdsTxt } from "./checks/adsTxt.js";
import { runBrowserDiagnostics } from "./checks/browser.js";
import { analyzeHtml } from "./checks/html.js";
import { runPageSpeedDiagnostics } from "./checks/pageSpeed.js";
import { normalizeTarget, UnsafeTargetError } from "./domain.js";
import { fetchPublicText } from "./http.js";
import { createLimiter, normalizeConcurrency } from "./limit.js";
import { buildMarkdownReport } from "./report.js";
import type {
  CheckRun,
  RevenueAuditArtifact,
  RevenueAuditFinding,
  RevenueAuditInput,
  RevenueAuditReport,
  RevenueImpactMatrixItem,
} from "./types.js";

export async function runPublisherRevenueAudit(input: RevenueAuditInput): Promise<RevenueAuditReport> {
  const generatedAt = new Date().toISOString();
  const findings: RevenueAuditFinding[] = [];
  const checksRun: CheckRun[] = [];
  const artifacts: RevenueAuditArtifact[] = [];
  const concurrency = normalizeConcurrency(input.options?.concurrency);
  const maxPages = normalizeMaxPages(input.options?.maxPages);
  const limit = createLimiter(concurrency);
  const limitations = [
    `This public evidence screen sampled the homepage plus up to ${Math.max(0, maxPages - 1)} discovered same-domain content page(s). It does not crawl a full site.`,
    "Public samples are directional and can vary by geography, consent state, bot protection, challenge pages, time of day, device class, and demand response.",
    "The report does not prove revenue loss, revenue lift, fill rate, CPM/RPM, IAB viewability, Better Ads status, policy compliance, or consent compliance.",
    "Commercial impact should be validated against the publisher's ad server, analytics, consent tooling, and direct browser testing before decisions.",
  ];
  if (!input.options?.enableBrowser) {
    limitations.push(
      "Live browser diagnostics were not run. Set enableBrowser=true to sample rendered slots, ad requests, provider-aware console/request errors, selected provider privacy-review signals, and bfcache signals.",
    );
  }
  if (!input.options?.enablePageSpeed) {
    limitations.push("PageSpeed/Core Web Vitals diagnostics were not run. Set enablePageSpeed=true to request public PageSpeed data.");
  }

  let domain = input.domain;
  let status: RevenueAuditReport["status"] = "completed";

  try {
    const target = normalizeTarget(input.domain);
    domain = target.hostname;

    const homepage = await limit(() => fetchPublicText(target.homepageUrl));
    checksRun.push({
      name: "homepage fetch",
      status: homepage.status >= 200 && homepage.status < 300 ? "pass" : "warn",
      evidence: `${homepage.url} returned HTTP ${homepage.status}.`,
    });

    const htmlResult = analyzeHtml(homepage.body, "homepage", input.metrics, input.vertical);
    findings.push(...htmlResult.findings);
    checksRun.push(...htmlResult.checks);

    const articleUrls = maxPages > 1 ? discoverLikelyArticleUrls(homepage.body, target.origin).slice(0, maxPages - 1) : [];
    if (articleUrls.length > 0) {
      const articleResults = await Promise.all(
        articleUrls.map((articleUrl, index) =>
          limit(async () => {
            try {
              const article = await fetchPublicText(articleUrl);
              checksRun.push({
                name: `content page fetch ${index + 1}`,
                status: article.status >= 200 && article.status < 300 ? "pass" : "warn",
                evidence: `${article.url} returned HTTP ${article.status}.`,
              });
              return analyzeHtml(article.body, `content page ${index + 1}`, {}, input.vertical, {
                includeRevenueMetrics: false,
              });
            } catch (error) {
              status = "partial";
              checksRun.push({
                name: `content page fetch ${index + 1}`,
                status: "manual_review",
                evidence: error instanceof Error ? error.message : String(error),
              });
              return null;
            }
          }),
        ),
      );
      for (const articleResult of articleResults) {
        if (!articleResult) continue;
        findings.push(...articleResult.findings);
        checksRun.push(...articleResult.checks);
      }
    } else {
      checksRun.push({
        name: "content page discovery",
        status: "manual_review",
        evidence:
          maxPages > 1
            ? "No likely same-domain article/content link was found in the homepage HTML."
            : "Content page discovery was skipped because maxPages=1.",
      });
    }

    try {
      const adsTxt = await limit(() => fetchPublicText(target.adsTxtUrl, { maxBytes: 1_000_000 }));
      const adsResult = evaluateAdsTxt(adsTxt.status, adsTxt.body);
      findings.push(adsResult.finding);
      checksRun.push(...adsResult.checks);
    } catch (error) {
      status = "partial";
      findings.push({
        status: "fail",
        title: "ads.txt fetch failed",
        evidence: error instanceof Error ? error.message : String(error),
        impact: "If ads.txt is inaccessible to buyers, demand eligibility and supply-chain trust can be reduced.",
        recommendation: "Confirm ads.txt is reachable at the root of the publisher domain over HTTPS.",
        confidence: "medium",
      });
      checksRun.push({
        name: "ads.txt accessibility",
        status: "fail",
        evidence: error instanceof Error ? error.message : String(error),
      });
    }

    if (input.options?.enableBrowser) {
      const browserResult = await limit(() =>
        runBrowserDiagnostics(target.homepageUrl, {
          domain,
          includeScreenshots: input.options?.includeScreenshots,
          artifactsDir: input.options?.artifactsDir,
        }),
      );
      findings.push(...browserResult.findings);
      checksRun.push(...browserResult.checks);
      artifacts.push(...browserResult.artifacts);
      if (browserResult.checks.some((check) => check.status === "manual_review")) status = "partial";
    }

    if (input.options?.enablePageSpeed) {
      const pageSpeedResult = await limit(() =>
        runPageSpeedDiagnostics(target.homepageUrl, {
          strategy: input.options?.pageSpeedStrategy,
        }),
      );
      findings.push(...pageSpeedResult.findings);
      checksRun.push(...pageSpeedResult.checks);
      if (pageSpeedResult.checks.some((check) => check.status === "manual_review")) status = "partial";
    }
  } catch (error) {
    status = "failed";
    const message = error instanceof Error ? error.message : String(error);
    findings.push({
      status: error instanceof UnsafeTargetError ? "fail" : "manual_review",
      title: "Audit target failed validation or fetch",
      evidence: message,
      impact: "The screen could not safely collect public evidence for this target.",
      recommendation: "Use a public publisher domain and retry. Do not use localhost, private networks, raw IPs, or authenticated URLs.",
      confidence: "high",
    });
    checksRun.push({ name: "target validation", status: "fail", evidence: message });
  }

  const finalFindings = sortFindingsByMateriality(dedupeFindings(findings));
  const summary = summarize(domain, finalFindings, status);
  const revenueImpactMatrix = buildImpactMatrix(finalFindings);
  const reportWithoutMarkdown = {
    domain,
    generatedAt,
    status,
    summary,
    findings: finalFindings,
    revenueImpactMatrix,
    checksRun,
    artifacts,
    limitations,
  };
  const markdown = buildMarkdownReport(reportWithoutMarkdown);

  return {
    ...reportWithoutMarkdown,
    markdown,
  };
}

function discoverLikelyArticleUrls(html: string, origin: string): string[] {
  const matches = [...html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>/gi)]
    .map((match) => match[1])
    .filter(Boolean);

  const urls: string[] = [];
  const seen = new Set<string>();
  for (const href of matches) {
    let url: URL;
    try {
      url = new URL(href, origin);
    } catch {
      continue;
    }
    if (url.origin !== origin) continue;
    if (url.pathname === "/" || url.pathname.length < 8) continue;
    if (/\.(jpg|jpeg|png|gif|webp|svg|css|js|pdf|zip)$/i.test(url.pathname)) continue;
    if (/(privacy|terms|contact|login|signup|subscribe|advertise|tag|category|author)/i.test(url.pathname)) continue;
    if (/\/\d{4}\/\d{1,2}\/|\/news\/|\/article\/|\/story\/|\/posts?\//i.test(url.pathname)) {
      const normalized = url.href.replace(/#.*$/, "");
      if (!seen.has(normalized)) {
        seen.add(normalized);
        urls.push(normalized);
      }
    }
  }

  return urls;
}

function summarize(domain: string, findings: RevenueAuditFinding[], status: RevenueAuditReport["status"]): string {
  if (status === "failed") {
    return `The public evidence screen could not safely run for ${domain}. Review the target validation finding before retrying.`;
  }

  const failCount = findings.filter((finding) => finding.status === "fail").length;
  const warnCount = findings.filter((finding) => finding.status === "warn").length;
  const manualCount = findings.filter((finding) => finding.status === "manual_review").length;
  const passCount = findings.filter((finding) => finding.status === "pass").length;

  return [
    `Public evidence screen completed for ${domain}.`,
    `${failCount} fail, ${warnCount} warn, ${manualCount} manual-review, and ${passCount} pass finding(s) were generated.`,
    "The highest-value next step is to validate flagged public signals against ad-server, analytics, consent, and browser evidence.",
  ].join(" ");
}

function buildImpactMatrix(findings: RevenueAuditFinding[]): RevenueImpactMatrixItem[] {
  const actionable = findings.filter((finding) => ["fail", "warn", "manual_review"].includes(finding.status));
  return actionable.slice(0, 8).map((finding) => impactRowForFinding(finding));
}

function normalizeMaxPages(value: number | undefined): number {
  if (!Number.isFinite(value)) return 2;
  return Math.max(1, Math.min(5, Math.trunc(value ?? 2)));
}

function dedupeFindings(findings: RevenueAuditFinding[]): RevenueAuditFinding[] {
  const deduped = new Map<string, RevenueAuditFinding>();
  for (const finding of findings) {
    const key = `${finding.status}|${baseFindingTitle(finding.title)}|${finding.recommendation}`;
    const existing = deduped.get(key);
    if (!existing) {
      deduped.set(key, finding);
      continue;
    }
    existing.evidence = mergeEvidence(existing.evidence, finding.evidence);
    existing.confidence = higherConfidence(existing.confidence, finding.confidence);
  }
  return [...deduped.values()];
}

function sortFindingsByMateriality(findings: RevenueAuditFinding[]): RevenueAuditFinding[] {
  return [...findings].sort((a, b) => findingRank(a) - findingRank(b));
}

function findingRank(finding: RevenueAuditFinding): number {
  const title = finding.title.toLowerCase();
  const statusRank: Record<RevenueAuditFinding["status"], number> = {
    fail: 0,
    warn: 10,
    manual_review: 20,
    info: 40,
    pass: 60,
  };
  let materiality = 30;
  if (/gpt|mixed-content|server-side|ads\.txt not accessible|ad request/.test(title)) materiality = 0;
  else if (/consent|privacy|vendor|policy|legal|transparency/.test(title)) materiality = 5;
  else if (/rendered ad slot|density|fill|viewability|revenue-driver/.test(title)) materiality = 10;
  else if (/pagespeed|core web vitals|bfcache|console|prebid|refresh/.test(title)) materiality = 15;
  const confidenceRank = { high: 0, medium: 1, low: 2 }[finding.confidence];
  return statusRank[finding.status] + materiality + confidenceRank;
}

function baseFindingTitle(title: string): string {
  return title.replace(/\s*\([^)]*\)\s*$/, "").trim().toLowerCase();
}

function mergeEvidence(left: string, right: string): string {
  if (left.includes(right)) return left;
  return `${left} Also observed: ${right}`.slice(0, 700);
}

function higherConfidence(
  left: RevenueAuditFinding["confidence"],
  right: RevenueAuditFinding["confidence"],
): RevenueAuditFinding["confidence"] {
  const rank = { low: 0, medium: 1, high: 2 };
  return rank[right] > rank[left] ? right : left;
}

function impactRowForFinding(finding: RevenueAuditFinding): RevenueImpactMatrixItem {
  const title = finding.title.toLowerCase();
  if (title.includes("ads.txt")) {
    return {
      priority: finding.status === "fail" ? "P1" : "P2",
      issue: "Supply-chain authorization and ads.txt hygiene",
      impact: finding.impact,
      confidence: finding.confidence,
      effort: "low",
      owner: "Ad Ops",
      validateWith: "Active seller IDs from GAM/wrapper/SSPs, ads.txt, sellers.json, schain, and deal eligibility.",
    };
  }
  if (title.includes("consent") || title.includes("privacy") || title.includes("vendor")) {
    return {
      priority: "P1",
      issue: title.includes("provider") ? finding.title : "Consent and auction sequencing",
      impact: finding.impact,
      confidence: finding.confidence,
      effort: "medium",
      owner: "Ad Ops + Privacy",
      validateWith: title.includes("provider")
        ? "CMP/vendor list, ad-stack partner configuration, consent gating, contract/vendor review status, and recent public risk context."
        : "EU/UK first-visit test, CMP event timing, TCF/GPP values, and personalized/non-personalized ad requests.",
    };
  }
  if (title.includes("gpt") || title.includes("mixed-content") || title.includes("server-side")) {
    return {
      priority: finding.status === "fail" ? "P0" : "P1",
      issue: finding.title,
      impact: finding.impact,
      confidence: finding.confidence,
      effort: "medium",
      owner: "Engineering + Ad Ops",
      validateWith: "Rendered browser diagnostics, console/network logs, GAM requests, and page-template review.",
    };
  }
  if (title.includes("revenue-driver") || title.includes("fill") || title.includes("viewability") || title.includes("density")) {
    return {
      priority: "P1",
      issue: finding.title,
      impact: finding.impact,
      confidence: finding.confidence,
      effort: "medium",
      owner: "Revenue + Ad Ops",
      validateWith: "GAM fill, Active View, CPM, RPS, impressions per pageview, and pageviews per session by template.",
    };
  }
  if (title.includes("pagespeed") || title.includes("core web vitals") || title.includes("bfcache") || title.includes("console")) {
    return {
      priority: finding.status === "warn" ? "P1" : "P2",
      issue: finding.title,
      impact: finding.impact,
      confidence: finding.confidence,
      effort: "medium",
      owner: "Engineering + Revenue Ops",
      validateWith: "Lighthouse/PageSpeed, CrUX, browser trace, CLS/LCP/TBT/INP, ad lazy-load thresholds, and session-depth analytics.",
    };
  }
  if (title.includes("rendered ad slot") || title.includes("live ad request")) {
    return {
      priority: finding.status === "warn" || finding.status === "manual_review" ? "P1" : "P2",
      issue: finding.title,
      impact: finding.impact,
      confidence: finding.confidence,
      effort: "medium",
      owner: "Engineering + Ad Ops",
      validateWith: "Browser network logs, GAM requests, rendered slot map, bidder logs, fill, Active View, and template-level RPS.",
    };
  }
  return {
    priority: finding.status === "fail" ? "P1" : "P2",
    issue: finding.title,
    impact: finding.impact,
    confidence: finding.confidence,
    effort: "medium",
    owner: "Publisher team",
    validateWith: finding.recommendation,
  };
}
