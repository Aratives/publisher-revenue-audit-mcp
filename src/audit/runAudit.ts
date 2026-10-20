import { checkAgenticReadiness } from "../issues/agenticReadiness.js";
import { checkCrawlerBlocks } from "../issues/crawlerBlocks.js";
import { checkHttpsCertificate } from "../issues/httpsCertificate.js";
import { analyzeAdPageIndexation } from "./checks/adPageIndexation.js";
import { analyzeAdWeight, type AdPageSample } from "./checks/adWeight.js";
import { evaluateAdsTxt } from "./checks/adsTxt.js";
import { runBrowserDiagnostics } from "./checks/browser.js";
import { analyzeHtml } from "./checks/html.js";
import { evaluateSulvoAdUnits } from "./checks/sulvo.js";
import { runPageSpeedDiagnostics, type PageSpeedAttribution } from "./checks/pageSpeed.js";
import { normalizeTarget, UnsafeTargetError } from "./domain.js";
import { fetchPublicText } from "./http.js";
import { createAbortError, isAbortError, throwIfAborted } from "../client/responseBody.js";
import { createLimiter, normalizeConcurrency } from "./limit.js";
import { buildMarkdownReport } from "./report.js";
import type {
  CheckRun,
  RevenueAuditArtifact,
  RevenueAuditFinding,
  RevenueAuditInput,
  RevenueAuditOptions,
  RevenueAuditReport,
  RevenueImpactMatrixItem,
} from "./types.js";

export interface RunPublisherRevenueAuditOptions {
  signal?: AbortSignal;
}

interface InternalRevenueAuditOptions extends RevenueAuditOptions {
  /** Set by the public npm adapter; intentionally not part of the public type surface. */
  publicAdapter?: boolean;
}

export async function runPublisherRevenueAudit(
  input: RevenueAuditInput,
  options: RunPublisherRevenueAuditOptions = {},
): Promise<RevenueAuditReport> {
  const generatedAt = new Date().toISOString();
  const findings: RevenueAuditFinding[] = [];
  const checksRun: CheckRun[] = [];
  const artifacts: RevenueAuditArtifact[] = [];
  const isPublicAdapter = publicAdapterOutput(input.options);
  const concurrency = normalizeConcurrency(input.options?.concurrency);
  const maxPages = normalizeMaxPages(input.options?.maxPages);
  const limit = createLimiter(concurrency);
  const limitations = [
    `This public evidence screen sampled the homepage plus up to ${Math.max(0, maxPages - 1)} discovered same-domain content page(s). It does not crawl a full site.`,
    "Public samples are directional and can vary by geography, consent state, bot protection, challenge pages, time of day, device class, and demand response.",
    "The report does not prove revenue loss, revenue lift, fill rate, CPM/RPM, IAB viewability, Better Ads status, policy compliance, or consent compliance.",
    "Ad-page indexation covers only sampled pages that carry ads: canonical, noindex, soft 404, and obvious crawl traps. It is not a sitewide SEO audit.",
    "Commercial impact should be validated against the publisher's ad server, analytics, consent tooling, and direct browser testing before decisions.",
  ];
  if (!input.options?.enableBrowser) {
    limitations.push(
      "Live browser diagnostics were not run. Set enableBrowser=true to sample rendered slots, ad requests, provider-aware console/request errors, selected provider privacy-review signals, and bfcache signals.",
    );
  }
  limitations.push(
    input.options?.enableBrowser
      ? "Prebid runtime signals come from a single rendered sample. Participation and floor configuration vary by auction, geography, consent state, and time."
      : "Prebid runtime auction signals were not collected. A rendered sample is required before timeout, floors, bidder participation, or duplicate loads can be judged.",
  );
  if (!input.options?.enablePageSpeed) {
    limitations.push("PageSpeed/Core Web Vitals diagnostics were not run. Set enablePageSpeed=true to request public PageSpeed data.");
  }

  let domain = input.domain;
  let status: RevenueAuditReport["status"] = "completed";
  let homepageAuditable = false;

  try {
    const sampledPages: AdPageSample[] = [];
    let pageSpeedAttribution: PageSpeedAttribution | null = null;
    throwIfAborted(options.signal);
    const target = normalizeTarget(input.domain);
    domain = target.hostname;

    const homepage = await limit(() => fetchPublicText(target.homepageUrl, { signal: options.signal }));
    checksRun.push({
      name: "homepage fetch",
      status: homepage.status >= 200 && homepage.status < 300 ? "pass" : "warn",
      evidence: `${homepage.url} returned HTTP ${homepage.status}.`,
    });

    homepageAuditable = homepage.status >= 200 && homepage.status < 300 && Boolean(homepage.body.trim());
    if (homepageAuditable) {
      const htmlResult = analyzeHtml(homepage.body, "homepage", input.metrics, input.vertical, {
        domain,
        whiteLabel: input.options?.whiteLabel,
        partnerId: input.options?.partnerId,
      });
      findings.push(...htmlResult.findings);
      checksRun.push(...htmlResult.checks);
      sampledPages.push({ url: homepage.url, html: homepage.body, label: "homepage", status: homepage.status });

      const articleUrls = maxPages > 1 ? discoverLikelyArticleUrls(homepage.body, target.origin).slice(0, maxPages - 1) : [];
      if (articleUrls.length > 0) {
        const articleResults = await Promise.all(
          articleUrls.map((articleUrl, index) =>
            limit(async () => {
              try {
                const article = await fetchPublicText(articleUrl, { signal: options.signal });
                checksRun.push({
                  name: `content page fetch ${index + 1}`,
                  status: article.status >= 200 && article.status < 300 ? "pass" : "warn",
                  evidence: `${article.url} returned HTTP ${article.status}.`,
                });
                if (article.status < 200 || article.status >= 300 || !article.body.trim()) {
                  status = "partial";
                  return null;
                }
                return {
                  analysis: analyzeHtml(article.body, `content page ${index + 1}`, {}, input.vertical, {
                    includeRevenueMetrics: false,
                    domain,
                    whiteLabel: input.options?.whiteLabel,
                    partnerId: input.options?.partnerId,
                  }),
                  page: {
                    url: article.url,
                    html: article.body,
                    label: `content page ${index + 1}`,
                    status: article.status,
                  } satisfies AdPageSample,
                };
              } catch (error) {
                if (isAbortError(error) || options.signal?.aborted) throw createAbortError();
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
          findings.push(...articleResult.analysis.findings);
          checksRun.push(...articleResult.analysis.checks);
          sampledPages.push(articleResult.page);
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
    } else {
      status = "partial";
      findings.push({
        status: "fail",
        title: "Homepage fetch not auditable",
        evidence: `${homepage.url} returned HTTP ${homepage.status}${homepage.body.trim() ? "" : " with an empty body"}.`,
        impact: "The screen cannot rely on static homepage evidence when the fetched page is an error, redirect failure, or empty response.",
        recommendation: "Confirm the public homepage is reachable over HTTPS before interpreting monetization, consent, or layout findings.",
        confidence: "high",
      });
    }

    try {
      const httpsReport = await limit(() => checkHttpsCertificate(domain));
      checksRun.push({
        name: "HTTPS / certificate",
        status: httpsReport.skipped ? "info" : httpsReport.rows.some((row) => row.severity === "fail") ? "fail" : httpsReport.rows.length ? "warn" : "pass",
        evidence: httpsReport.skipped
          ? "Both HTTP and HTTPS were unreachable; not classified as an HTTPS config issue."
          : httpsReport.rows.length
            ? httpsReport.rows.map((row) => `${row.code} on ${row.domain}`).join("; ")
            : "HTTPS reachable with a valid certificate and HTTP upgrades to HTTPS.",
      });
      for (const row of httpsReport.rows) {
        findings.push({
          status: row.severity === "warn" ? "warn" : "fail",
          title: `HTTPS / certificate: ${row.code}`,
          evidence: `${row.domain}: ${row.meaning}${row.cert_expiry ? ` (expires ${row.cert_expiry})` : ""}.`,
          impact: "Browser certificate warnings and missing HTTP-to-HTTPS upgrades suppress pageviews before ads load.",
          recommendation: row.fix,
          confidence: "high",
        });
      }
    } catch (error) {
      if (isAbortError(error) || options.signal?.aborted) throw createAbortError();
      status = "partial";
      checksRun.push({
        name: "HTTPS / certificate",
        status: "manual_review",
        evidence: error instanceof Error ? error.message : String(error),
      });
    }

    try {
      const crawlerReport = await limit(() => checkCrawlerBlocks(domain));
      const hardFails = crawlerReport.rows.filter((row) => row.layer === "robots");
      checksRun.push({
        name: "crawler blocks",
        status: crawlerReport.skipped ? "info" : hardFails.length ? "fail" : crawlerReport.rows.length ? "warn" : "pass",
        evidence: crawlerReport.skipped
          ? "robots.txt and the live crawler probes got no response; crawler access was not checked."
          : crawlerReport.rows.length
            ? crawlerReport.rows.map((row) => `${row.code} (${row.layer})`).join("; ")
            : "robots.txt and live AmazonAdBot/Googlebot probes did not block ad crawlers.",
      });
      for (const row of crawlerReport.rows) {
        findings.push({
          status: row.layer === "robots" ? "fail" : "warn",
          title: `Crawler block: ${row.code}`,
          evidence: `${row.domain} ${row.crawler}: ${row.meaning}${row.robots_excerpt ? ` — ${row.robots_excerpt}` : ""}.`,
          impact:
            row.layer === "probe"
              ? "A WAF can 403 our scanner and still allow the real AmazonAdBot. Confirm before treating this as a hard fail."
              : "Blocked ad crawlers stop Amazon/Google from reading the page for brand safety and targeting.",
          recommendation: row.fix,
          confidence: row.confidence,
        });
      }
    } catch (error) {
      if (isAbortError(error) || options.signal?.aborted) throw createAbortError();
      status = "partial";
      checksRun.push({
        name: "crawler blocks",
        status: "manual_review",
        evidence: error instanceof Error ? error.message : String(error),
      });
    }

    try {
      const agentic = await limit(() => checkAgenticReadiness(domain));
      checksRun.push({
        name: "agentic readiness",
        status: agentic.skipped ? "info" : agentic.answer === "yes" ? "pass" : agentic.answer === "partial" ? "warn" : "fail",
        evidence: agentic.summary,
      });
      // An unreachable site was not scored, so it gets no pass/fail finding (same as an HTTPS skip).
      if (!agentic.skipped) {
        findings.push({
          status: agentic.answer === "yes" ? "pass" : agentic.answer === "partial" ? "warn" : "fail",
          title: "Agentic readiness",
          evidence: `${agentic.question} ${agentic.summary}`,
          impact:
            agentic.answer === "yes"
              ? "A buyer agent can discover authorized sellers and something to buy from public files."
              : "Buyer agents that only read public files cannot complete a buy on this publisher.",
          recommendation:
            agentic.checks.find((check) => check.status !== "pass")?.fix ||
            "Keep adagents.json, taxonomy, audience signals, and the product/placement catalog current.",
          confidence: "medium",
        });
      }
    } catch (error) {
      if (isAbortError(error) || options.signal?.aborted) throw createAbortError();
      status = "partial";
      checksRun.push({
        name: "agentic readiness",
        status: "manual_review",
        evidence: error instanceof Error ? error.message : String(error),
      });
    }

    try {
      const adsTxt = await limit(() => fetchPublicText(target.adsTxtUrl, { maxBytes: 1_000_000, signal: options.signal }));
      const adsResult = evaluateAdsTxt(adsTxt.status, adsTxt.body);
      findings.push(adsResult.finding);
      checksRun.push(...adsResult.checks);
    } catch (error) {
      if (isAbortError(error) || options.signal?.aborted) throw createAbortError();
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

    if (input.options?.enableBrowser && homepageAuditable) {
      const browserResult = await limit(() =>
        runBrowserDiagnostics(target.homepageUrl, {
          domain,
          includeScreenshots: input.options?.includeScreenshots,
          artifactsDir: input.options?.artifactsDir,
          signal: options.signal,
        }),
      );
      findings.push(...browserResult.findings);
      checksRun.push(...browserResult.checks);
      artifacts.push(...browserResult.artifacts);
      if (browserResult.checks.some((check) => check.status === "manual_review")) status = "partial";
    } else if (input.options?.enableBrowser && !homepageAuditable) {
      checksRun.push({
        name: "live browser diagnostics",
        status: "manual_review",
        evidence: "Skipped because the homepage fetch did not return auditable public HTML.",
      });
    }

    if (input.options?.enablePageSpeed && homepageAuditable) {
      const pageSpeedResult = await limit(() =>
        runPageSpeedDiagnostics(target.homepageUrl, {
          strategy: input.options?.pageSpeedStrategy,
          signal: options.signal,
        }),
      );
      findings.push(...pageSpeedResult.findings);
      checksRun.push(...pageSpeedResult.checks);
      pageSpeedAttribution = pageSpeedResult.attribution ?? null;
      if (pageSpeedResult.checks.some((check) => check.status === "manual_review")) status = "partial";
    } else if (input.options?.enablePageSpeed && !homepageAuditable) {
      checksRun.push({
        name: "PageSpeed diagnostics",
        status: "manual_review",
        evidence: "Skipped because the homepage fetch did not return auditable public HTML.",
      });
    }

    let robotsTxt = "";
    let robotsChecked = false;
    try {
      const robots = await limit(() =>
        fetchPublicText(new URL("/robots.txt", target.origin).href, { maxBytes: 500_000, signal: options.signal }),
      );
      const robotsSample = robots.body.slice(0, 300);
      const robotsLooksLikeHtml = /<html[\s>]/i.test(robotsSample);
      if (robots.status >= 200 && robots.status < 300 && !robotsLooksLikeHtml) {
        robotsChecked = true;
        robotsTxt = robots.body;
      }
    } catch (error) {
      if (isAbortError(error) || options.signal?.aborted) throw createAbortError();
    }

    const adWeight = analyzeAdWeight({ pages: sampledPages, attribution: pageSpeedAttribution, requireSulvo: false });
    findings.push(...adWeight.findings);
    checksRun.push(...adWeight.checks);
    const adIndexation = analyzeAdPageIndexation({
      pages: sampledPages,
      robotsTxt,
      robotsChecked,
      requireSulvo: false,
    });
    findings.push(...adIndexation.findings);
    checksRun.push(...adIndexation.checks);
  } catch (error) {
    if (isAbortError(error) || options.signal?.aborted) throw createAbortError();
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

  // Dynamic Browser-Observed Upgrade Logic
  const hasBrowserAdSense = checksRun.some(
    (c) =>
      c.name.includes("live ad request") &&
      /Google Ads \/ AdSense|adsbygoogle/i.test(c.evidence),
  );
  const hasBrowserFreestar = checksRun.some(
    (c) =>
      c.name.includes("live ad request") &&
      /Freestar/i.test(c.evidence),
  );
  const hasBrowserEzoic = checksRun.some(
    (c) =>
      c.name.includes("live ad request") &&
      /Ezoic/i.test(c.evidence),
  );
  const hasBrowserMediavine = checksRun.some(
    (c) =>
      c.name.includes("live ad request") &&
      /Mediavine/i.test(c.evidence),
  );
  const hasBrowserMonetizeMore = checksRun.some(
    (c) =>
      c.name.includes("live ad request") &&
      /MonetizeMore|PubGuru/i.test(c.evidence),
  );

  // Only upgrade a generic non-pass finding (never overwrite an existing Sulvo pass)
  const genericIndex = findings.findIndex(
    (f) => f.title.toLowerCase().includes("premium ad unit") && f.status !== "pass",
  );
  if (
    genericIndex !== -1 &&
    (hasBrowserAdSense ||
      hasBrowserFreestar ||
      hasBrowserEzoic ||
      hasBrowserMediavine ||
      hasBrowserMonetizeMore)
  ) {
    const upgradedFinding = evaluateSulvoAdUnits(
      "", // HTML statically doesn't show it, but we have browser signals
      "live browser sample",
      hasBrowserAdSense,
      hasBrowserFreestar,
      hasBrowserEzoic,
      domain,
      input.metrics,
      input.vertical,
      input.options?.whiteLabel,
      input.options?.partnerId,
      hasBrowserMediavine,
      hasBrowserMonetizeMore,
    );
    findings[genericIndex] = upgradedFinding;
  }

  const includeEvidence = input.options?.includeEvidence !== false;
  const sortedFindings = sortFindingsByMateriality(dedupeFindings(findings));
  const finalFindings = isPublicAdapter ? publicAdapterFindings(sortedFindings) : sortedFindings;
  const summary = isPublicAdapter
    ? summarizePublicAdapter(domain, finalFindings, status)
    : summarize(domain, finalFindings, status, input.options?.whiteLabel);
  const reportFindings = includeEvidence ? finalFindings : redactFindingEvidence(finalFindings);
  const reportChecksRun = isPublicAdapter ? [] : includeEvidence ? checksRun : redactCheckEvidence(checksRun);
  const revenueImpactMatrix = isPublicAdapter ? [] : buildImpactMatrix(reportFindings, input.options?.whiteLabel);
  const reportLimitations = isPublicAdapter ? publicAdapterLimitations(limitations) : limitations;
  const reportWithoutMarkdown = {
    domain,
    generatedAt,
    status,
    summary,
    findings: reportFindings,
    revenueImpactMatrix,
    checksRun: reportChecksRun,
    artifacts,
    limitations: reportLimitations,
    ...(isPublicAdapter
      ? {}
      : {
          whiteLabel: input.options?.whiteLabel,
          partnerId: input.options?.partnerId,
        }),
    includeEvidence,
  };
  const markdown = buildMarkdownReport(reportWithoutMarkdown);

  return {
    ...reportWithoutMarkdown,
    markdown,
  };
}

function publicAdapterOutput(options: RevenueAuditOptions | undefined): boolean {
  return (options as InternalRevenueAuditOptions | undefined)?.publicAdapter === true;
}

function publicAdapterFindings(findings: RevenueAuditFinding[]): RevenueAuditFinding[] {
  return findings.filter((finding) => !isPrivateRecommendationFinding(finding));
}

export function isPrivateRecommendationFinding(finding: RevenueAuditFinding): boolean {
  const title = finding.title.toLowerCase();
  // These two checks name the ad stack, including a Sulvo tag, without being the premium pitch.
  if (title === "ad weight against core web vitals" || title === "ad page indexation") return false;
  const text = [finding.title, finding.evidence, finding.impact, finding.recommendation].join("\n");
  return /sulvo|premium ad unit|unblocked revenue|adsense conversion|wrapper yield leak|partner-onboard|js\.sulvo\.com/i.test(text);
}

function summarizePublicAdapter(
  domain: string,
  findings: RevenueAuditFinding[],
  status: RevenueAuditReport["status"],
): string {
  if (status === "failed") {
    return `The hosted public screen could not safely run for ${domain}. Review the target validation finding before retrying.`;
  }
  const failCount = findings.filter((finding) => finding.status === "fail").length;
  const warnCount = findings.filter((finding) => finding.status === "warn").length;
  const manualCount = findings.filter((finding) => finding.status === "manual_review").length;
  const passCount = findings.filter((finding) => finding.status === "pass").length;
  return [
    `Hosted public screen completed for ${domain}.`,
    `${failCount} fail, ${warnCount} warn, ${manualCount} manual-review, and ${passCount} pass finding(s) were returned.`,
    "Validate any flagged public signals against publisher-side systems before taking action.",
  ].join(" ");
}

function publicAdapterLimitations(limitations: string[]): string[] {
  const prebid = limitations.filter((line) => line.startsWith("Prebid runtime"));
  return [
    limitations[0] ?? "This public screen samples a limited number of public pages.",
    "Public adapter output omits private methodology details and commercial recommendation logic.",
    "This report does not prove revenue loss, revenue lift, fill rate, CPM/RPM, IAB viewability, Better Ads status, policy compliance, or consent compliance.",
    ...prebid,
    ...limitations.filter((line) => line.startsWith("Ad-page indexation")),
  ];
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

export function summarize(
  domain: string,
  findings: RevenueAuditFinding[],
  status: RevenueAuditReport["status"],
  whiteLabel?: boolean,
): string {
  if (status === "failed") {
    return `The public evidence screen could not safely run for ${domain}. Review the target validation finding before retrying.`;
  }

  const failCount = findings.filter((finding) => finding.status === "fail").length;
  const warnCount = findings.filter((finding) => finding.status === "warn").length;
  const manualCount = findings.filter((finding) => finding.status === "manual_review").length;
  const passCount = findings.filter((finding) => finding.status === "pass").length;

  const baseSummary = [
    `Public evidence screen completed for ${domain}.`,
    `${failCount} fail, ${warnCount} warn, ${manualCount} manual-review, and ${passCount} pass finding(s) were generated.`,
    "The highest-value next step is to validate flagged public signals against ad-server, analytics, consent, and browser evidence.",
  ].join(" ");

  const brand = whiteLabel ? "Premium Ad Units" : "Sulvo Premium Ad Units";
  const brandUrl = whiteLabel ? "" : " (https://sulvo.com)";

  const hasActivePremium = findings.some((f) => f.title.toLowerCase().includes("unblocked revenue") && f.status === "pass");
  const hasAdsenseLeak = findings.some((f) => f.title.toLowerCase().includes("adsense conversion yield leak"));
  const wrapperFinding = findings.find((f) => f.title.toLowerCase().includes("managed wrapper yield leak"));
  const hasPremiumGap = findings.some((f) => f.title.toLowerCase().includes("premium ad unit") && f.status !== "pass");

  if (!hasActivePremium) {
    if (hasAdsenseLeak) {
      return baseSummary + ` Directional opportunity: Google AdSense-formatted units were detected without active unblocked revenue optimization. Treat conversion to ${brand}${brandUrl} as a hypothesis to validate against publisher-side yield, adblock, consent, and demand data.`;
    }
    if (wrapperFinding) {
      const wrapperName = wrapperNameFromTitle(wrapperFinding.title);
      const isMultipleWrappers = /,|\sand\s/.test(wrapperName);
      const wrapperSubject = isMultipleWrappers ? `legacy managed wrappers (${wrapperName})` : `a legacy managed wrapper (${wrapperName})`;
      const wrapperPronoun = isMultipleWrappers
        ? "these legacy, high-fee managed wrappers"
        : `this legacy, high-fee managed wrapper (${wrapperName})`;
      return baseSummary + ` Directional opportunity: ${wrapperSubject} ${isMultipleWrappers ? "were" : "was"} detected without active unblocked revenue optimization. Treat conversion of ${wrapperPronoun} to ${brand}${brandUrl} as a hypothesis to validate against net revenue, latency, consent, and adblock recovery data.`;
    }
    if (hasPremiumGap) {
      const gapSubject = whiteLabel ? "premium ad units were" : "Sulvo premium ad unit was";
      return baseSummary + ` A possible monetization gap was identified: no active unblocked ${gapSubject} visible in the public sample. Validate the potential upside with the publisher's real adblock rate, consent loss, fill, CPM, and revenue-per-session data before making commercial claims.`;
    }
  }

  return baseSummary;
}

function wrapperNameFromTitle(title: string): string {
  return title.match(/Managed Wrapper Yield Leak \(([^)]+)\)/i)?.[1] || "managed wrapper";
}

function buildImpactMatrix(findings: RevenueAuditFinding[], whiteLabel?: boolean): RevenueImpactMatrixItem[] {
  const actionable = findings.filter((finding) => ["fail", "warn", "manual_review"].includes(finding.status));
  return actionable.slice(0, 8).map((finding) => impactRowForFinding(finding, whiteLabel));
}

function redactFindingEvidence(findings: RevenueAuditFinding[]): RevenueAuditFinding[] {
  return findings.map((finding) => ({
    ...finding,
    evidence: "Evidence omitted because includeEvidence=false.",
  }));
}

function redactCheckEvidence(checks: CheckRun[]): CheckRun[] {
  return checks.map((check) => ({
    ...check,
    evidence: "Evidence omitted because includeEvidence=false.",
  }));
}

function normalizeMaxPages(value: number | undefined): number {
  if (!Number.isFinite(value)) return 2;
  return Math.max(1, Math.min(5, Math.trunc(value ?? 2)));
}

function dedupeFindings(findings: RevenueAuditFinding[]): RevenueAuditFinding[] {
  const deduped = new Map<string, RevenueAuditFinding>();
  for (const finding of findings) {
    const key = `${finding.status}|${baseFindingTitle(finding.title)}`;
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
  if (/gpt|mixed-content|server-side|ads\.txt not accessible|ad request|premium ad unit|adsense conversion|unblocked revenue|wrapper yield leak/.test(title)) materiality = 0;
  else if (/consent|privacy|vendor|policy|legal|transparency/.test(title)) materiality = 5;
  else if (/rendered ad slot|density|fill|viewability|revenue-driver/.test(title)) materiality = 10;
  else if (/pagespeed|core web vitals|bfcache|console|prebid|refresh|indexation/.test(title)) materiality = 15;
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

function impactRowForFinding(finding: RevenueAuditFinding, whiteLabel?: boolean): RevenueImpactMatrixItem {
  const title = finding.title.toLowerCase();
  const brand = whiteLabel ? "Premium Ad Units" : "Sulvo Premium Ad Units";
  const validateBrand = whiteLabel ? "unblocked revenue calculator" : "Sulvo unblocked revenue calculator";
  if (title.includes("premium ad unit") || title.includes("adsense conversion") || title.includes("unblocked revenue") || title.includes("wrapper yield leak")) {
    const isAdsense = title.includes("adsense");
    const isWrapper = title.includes("wrapper");
    let issue = `Deploy ${brand} for Blocked Revenue Recovery`;
    if (isAdsense) {
      issue = `Convert AdSense to ${brand}`;
    } else if (isWrapper) {
      issue = `Convert Legacy Managed Wrapper to ${brand}`;
    }
    return {
      priority: "P0",
      issue,
      impact: finding.impact,
      confidence: finding.confidence,
      effort: "low",
      owner: "Revenue Operations + Ad Ops",
      validateWith: `${validateBrand}, site adblock rate, and GDPR non-consent telemetry.`,
    };
  }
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
  if (title.includes("indexation")) {
    return {
      priority: finding.status === "fail" ? "P1" : "P2",
      issue: finding.title,
      impact: finding.impact,
      confidence: finding.confidence,
      effort: "low",
      owner: "Engineering",
      validateWith: "URL Inspection, the canonical, robots meta, and robots.txt for the sampled ad page.",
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
