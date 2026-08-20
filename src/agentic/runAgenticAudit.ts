import { normalizeTarget, UnsafeTargetError, type NormalizedTarget } from "../audit/domain.js";
import { discoverLikelyArticleUrls } from "../audit/discovery.js";
import { fetchPublicText, type FetchedPage, type FetchOptions } from "../audit/http.js";
import { createAbortError, isAbortError } from "../client/responseBody.js";
import { buildAdAgentsDraft, validateAdAgentsJson } from "./adagents.js";
import {
  detectAgenticAdMarkers,
  detectFeedLicenseElements,
  extractFeedLinks,
  extractJsonLd,
  extractLicenseLinks,
} from "./htmlSignals.js";
import { buildAgenticMarkdownReport } from "./output.js";
import { parseRobotsTxt, type RobotsAnalysis } from "./robots.js";
import type {
  AgenticAreaResult,
  AgenticReadinessInput,
  AgenticReadinessReport,
} from "./types.js";

export interface RunAgenticReadinessOptions {
  signal?: AbortSignal;
}

export type AgenticFetchText = (url: string, options?: FetchOptions) => Promise<FetchedPage>;

/** Injection seam for tests; production uses the SSRF-guarded public fetch helper. */
export interface AgenticReadinessDeps {
  fetchText?: AgenticFetchText;
}

interface CollectedPage {
  page?: FetchedPage;
  error?: string;
}

export async function runAgenticReadinessAudit(
  input: AgenticReadinessInput,
  options: RunAgenticReadinessOptions = {},
  deps: AgenticReadinessDeps = {},
): Promise<AgenticReadinessReport> {
  const generatedAt = new Date().toISOString();
  const fetchText = deps.fetchText ?? fetchPublicText;
  const maxPages = normalizeMaxPages(input.options?.maxPages);
  const limitations = [
    `This public screen sampled the homepage plus up to ${Math.max(0, maxPages - 1)} discovered same-domain content page(s). It does not crawl a full site.`,
    "All signals are public and directional. This screen does not prove agentic revenue, does not verify buyer-agent access, and does not rate content licensing value.",
    "robots.txt directives are voluntary declarations, not enforcement; AI crawlers may not honor them and buyer agents may use other discovery paths.",
    "adagents.json (AdCP), llms.txt, and RSL are emerging conventions; absence is common and is a gap signal, not a violation.",
    "Prebid/first-party-data markers are presence-only hints; they do not confirm a working seller-defined-audience or taxonomy configuration.",
  ];

  try {
    if (options.signal?.aborted) throw createAbortError();
    const target = normalizeTarget(input.domain);

    const collect = (url: string, fetchOptions?: FetchOptions): Promise<CollectedPage> =>
      fetchText(url, { ...fetchOptions, signal: options.signal }).then(
        (page) => ({ page }),
        (error: unknown) => {
          if (isAbortError(error) || options.signal?.aborted) throw createAbortError();
          return { error: error instanceof Error ? error.message : String(error) };
        },
      );

    const [robots, adagents, llmsTxt, rslXml, adsTxt, homepage] = await Promise.all([
      collect(`${target.origin}/robots.txt`),
      collectAdAgents(target, collect),
      collect(`${target.origin}/llms.txt`, { maxBytes: 500_000 }),
      collect(`${target.origin}/rsl.xml`, { maxBytes: 500_000 }),
      collect(`${target.origin}/ads.txt`, { maxBytes: 1_000_000 }),
      collect(target.homepageUrl),
    ]);

    const homepageHtml = usableBody(homepage);
    const contentPages =
      homepageHtml && maxPages > 1
        ? await Promise.all(
            discoverLikelyArticleUrls(homepageHtml, target.origin)
              .slice(0, maxPages - 1)
              .map((url) => collect(url)),
          )
        : [];
    const pageSamples = [homepage, ...contentPages];

    const areas: AgenticAreaResult[] = [];
    const pushArea = (name: string, build: () => AgenticAreaResult): void => {
      try {
        areas.push(build());
      } catch (error) {
        if (isAbortError(error) || options.signal?.aborted) throw error;
        areas.push(unknownArea(name, error instanceof Error ? error.message : String(error)));
      }
    };

    let robotsAnalysis: RobotsAnalysis | undefined;
    pushArea("AI crawler posture", () => {
      const result = aiCrawlerArea(robots);
      robotsAnalysis = result.analysis;
      return result.area;
    });
    pushArea("adagents.json", () => adAgentsArea(adagents));
    pushArea("RSL / content licensing", () => rslArea(robotsAnalysis, robots, rslXml, homepage));
    pushArea("llms.txt", () => llmsTxtArea(llmsTxt));
    pushArea("Machine-readable content", () => machineReadableArea(pageSamples, robotsAnalysis, maxPages));
    pushArea("Agentic ad signals", () => agenticAdSignalsArea(pageSamples));

    // Stable area ordering regardless of build order.
    areas.sort((left, right) => AREA_ORDER.indexOf(left.area) - AREA_ORDER.indexOf(right.area));

    const aiCrawlers = robotsAnalysis
      ? { posture: robotsAnalysis.posture, crawlers: robotsAnalysis.crawlers }
      : { posture: "undeclared" as const, crawlers: [] };

    const adsTxtDetected = adsTxt.page ? usableBody(adsTxt) !== undefined : undefined;
    const { draft, notes } = buildAdAgentsDraft(target.hostname, adsTxtDetected);

    const status = areas.some((area) => area.status === "unknown") ? "partial" : "completed";
    const reportWithoutMarkdown = {
      domain: target.hostname,
      generatedAt,
      status: status as AgenticReadinessReport["status"],
      summary: summarize(target.hostname, areas, aiCrawlers.posture),
      areas,
      aiCrawlers,
      adagentsJsonDraft: draft,
      adagentsDraftNotes: notes,
      limitations,
    };
    return { ...reportWithoutMarkdown, markdown: buildAgenticMarkdownReport(reportWithoutMarkdown) };
  } catch (error) {
    if (isAbortError(error) || options.signal?.aborted) throw createAbortError();
    const message = error instanceof Error ? error.message : String(error);
    const reportWithoutMarkdown = {
      domain: input.domain,
      generatedAt,
      status: "failed" as const,
      summary: `The agentic readiness screen could not safely run for ${input.domain}. Review the target validation result before retrying.`,
      areas: [
        {
          area: "target validation",
          status: error instanceof UnsafeTargetError ? ("fail" as const) : ("unknown" as const),
          readiness: "unknown" as const,
          evidence: message,
          recommendation:
            "Use a public publisher domain and retry. Do not use localhost, private networks, raw IPs, or authenticated URLs.",
        },
      ],
      aiCrawlers: { posture: "undeclared" as const, crawlers: [] },
      adagentsJsonDraft: {},
      adagentsDraftNotes: ["Draft unavailable because the target failed validation."],
      limitations,
    };
    return { ...reportWithoutMarkdown, markdown: buildAgenticMarkdownReport(reportWithoutMarkdown) };
  }
}

const AREA_ORDER = [
  "adagents.json",
  "AI crawler posture",
  "RSL / content licensing",
  "llms.txt",
  "Machine-readable content",
  "Agentic ad signals",
];

async function collectAdAgents(
  target: NormalizedTarget,
  collect: (url: string, options?: FetchOptions) => Promise<CollectedPage>,
): Promise<CollectedPage> {
  const wellKnown = await collect(`${target.origin}/.well-known/adagents.json`, { maxBytes: 200_000 });
  if (wellKnown.page && wellKnown.page.status >= 200 && wellKnown.page.status < 300) return wellKnown;
  const root = await collect(`${target.origin}/adagents.json`, { maxBytes: 200_000 });
  // Prefer the root result only when it resolved; otherwise report the well-known attempt.
  if (root.page) return root;
  return wellKnown.page ? wellKnown : root;
}

function usableBody(collected: CollectedPage): string | undefined {
  if (!collected.page) return undefined;
  if (collected.page.status < 200 || collected.page.status >= 300) return undefined;
  const body = collected.page.body.trim();
  return body ? collected.page.body : undefined;
}

function unknownArea(area: string, evidence: string): AgenticAreaResult {
  return {
    area,
    status: "unknown",
    readiness: "unknown",
    evidence,
    recommendation: "Retry the screen or check this area manually; the public evidence could not be collected.",
  };
}

function fetchFailedArea(area: string, collected: CollectedPage): AgenticAreaResult {
  return unknownArea(area, collected.error ?? `Fetch returned HTTP ${collected.page?.status ?? 0}.`);
}

function adAgentsArea(collected: CollectedPage): AgenticAreaResult {
  const area = "adagents.json";
  if (!collected.page) return fetchFailedArea(area, collected);
  const validation = validateAdAgentsJson(collected.page.status, collected.page.body, collected.page.url);
  if (!validation.present) {
    return {
      area,
      status: "fail",
      readiness: "absent",
      evidence: `No adagents.json found at /.well-known/adagents.json or /adagents.json (final response HTTP ${collected.page.status}).`,
      recommendation:
        "Publish an adagents.json file (the AdCP 'ads.txt for agents') declaring which buyer agents are authorized. A starting draft is included in this report.",
    };
  }
  if (!validation.validJson) {
    return {
      area,
      status: "warn",
      readiness: "partial",
      evidence: `adagents.json found at ${validation.url} but is not valid JSON. ${validation.issues.join(" ")}`.trim(),
      recommendation: "Fix the adagents.json syntax so buyer agents can parse it; validate the file against the AdCP schema.",
    };
  }
  if (validation.hasAuthorizedAgents && validation.hasProperties) {
    return {
      area,
      status: "pass",
      readiness: "declared",
      evidence: `adagents.json found at ${validation.url} with authorized_agents and properties entries.`,
      recommendation: "Keep authorized_agents aligned with the buyer agents you actually work with and review it alongside ads.txt.",
    };
  }
  return {
    area,
    status: "warn",
    readiness: "partial",
    evidence: `adagents.json found at ${validation.url} and is valid JSON, but ${validation.issues.join(" ") || "expected fields are incomplete."}`,
    recommendation: "Complete the authorized_agents and properties entries so buyer agents can evaluate authorization and inventory scope.",
  };
}

function aiCrawlerArea(collected: CollectedPage): { area: AgenticAreaResult; analysis?: RobotsAnalysis } {
  const area = "AI crawler posture";
  if (!collected.page) return { area: fetchFailedArea(area, collected) };
  const body = usableBody(collected);
  if (body === undefined) {
    return {
      area: {
        area,
        status: "warn",
        readiness: "absent",
        evidence: `robots.txt returned HTTP ${collected.page.status}; no AI crawler directives are declared.`,
        recommendation:
          "Declare an explicit posture toward AI crawlers in robots.txt so buyer and answer-engine agents are not left to guess. Blocking is a legitimate choice; leaving it undeclared is ambiguous.",
      },
    };
  }
  const analysis = parseRobotsTxt(body);
  const blocked = analysis.crawlers.filter((crawler) => crawler.status === "blocked").map((crawler) => crawler.name);
  const allowed = analysis.crawlers.filter((crawler) => crawler.status === "allowed").map((crawler) => crawler.name);
  const evidenceParts = [`Overall posture: ${analysis.posture}.`];
  if (blocked.length > 0) evidenceParts.push(`Blocked: ${blocked.join(", ")}.`);
  if (allowed.length > 0) evidenceParts.push(`Allowed: ${allowed.join(", ")}.`);
  if (blocked.length === 0 && allowed.length === 0) evidenceParts.push("No well-known AI crawler is mentioned.");

  const base = { area, evidence: evidenceParts.join(" ") };
  switch (analysis.posture) {
    case "open":
      return {
        area: {
          ...base,
          status: "pass",
          readiness: "declared",
          recommendation: "AI crawlers are explicitly permitted. Pair this with adagents.json and licensing signals so buyer agents can act on the access.",
        },
        analysis,
      };
    case "selective":
      return {
        area: {
          ...base,
          status: "warn",
          readiness: "partial",
          recommendation: "Some AI crawlers are blocked while others are allowed. Confirm the split is intentional and covers the agents your buyers actually use.",
        },
        analysis,
      };
    case "closed":
      return {
        area: {
          ...base,
          status: "warn",
          readiness: "absent",
          recommendation:
            "All observed AI crawlers are blocked. If intentional, document it; if not, unblock the agents you want to transact with. Blocking may reduce agent-driven discovery and demand.",
        },
        analysis,
      };
    default:
      return {
        area: {
          ...base,
          status: "warn",
          readiness: "absent",
          recommendation: "Declare an explicit AI crawler posture in robots.txt; undeclared posture leaves buyer and answer-engine agents to guess.",
        },
        analysis,
      };
  }
}

function rslArea(
  robotsAnalysis: RobotsAnalysis | undefined,
  robots: CollectedPage,
  rslXml: CollectedPage,
  homepage: CollectedPage,
): AgenticAreaResult {
  const area = "RSL / content licensing";
  const homepageHtml = usableBody(homepage);
  if (!robots.page && !rslXml.page && homepageHtml === undefined) {
    return fetchFailedArea(area, robots.error ? robots : rslXml.error ? rslXml : homepage);
  }

  const signals: string[] = [];
  if (robotsAnalysis && robotsAnalysis.licenseDirectives.length > 0) {
    signals.push(`robots.txt License directive(s): ${robotsAnalysis.licenseDirectives.join(", ")}`);
  }
  if (usableBody(rslXml) !== undefined) signals.push("/rsl.xml present");
  if (homepageHtml) signals.push(...extractLicenseLinks(homepageHtml, homepage.page!.url).map((link) => `<link rel="license"> -> ${link}`));

  if (signals.length === 0) {
    return {
      area,
      status: "warn",
      readiness: "absent",
      evidence: "No RSL or licensing signals found (no robots.txt License directive, no /rsl.xml, no <link rel=\"license\">).",
      recommendation:
        "If you intend to license content to AI buyers, publish a machine-readable licensing signal such as an RSL License directive in robots.txt, /rsl.xml, or a <link rel=\"license\"> element.",
    };
  }
  return {
    area,
    status: "pass",
    readiness: "declared",
    evidence: `Licensing signal(s) detected: ${signals.join("; ")}.`,
    recommendation: "Keep licensing declarations consistent across robots.txt, RSL files, and HTML so buyer agents read one clear policy.",
  };
}

function llmsTxtArea(collected: CollectedPage): AgenticAreaResult {
  const area = "llms.txt";
  if (!collected.page) return fetchFailedArea(area, collected);
  if (usableBody(collected) !== undefined) {
    return {
      area,
      status: "pass",
      readiness: "declared",
      evidence: `llms.txt found at ${collected.page.url}.`,
      recommendation: "Keep llms.txt current so language-model agents can orient to your site structure and key content.",
    };
  }
  return {
    area,
    status: "warn",
    readiness: "absent",
    evidence: `llms.txt returned HTTP ${collected.page.status}${collected.page.body.trim() ? "" : " or was empty"}.`,
    recommendation: "Consider publishing /llms.txt to give AI agents a curated map of your content; absence is common but is a missed discovery signal.",
  };
}

function machineReadableArea(
  pageSamples: CollectedPage[],
  robotsAnalysis: RobotsAnalysis | undefined,
  maxPages: number,
): AgenticAreaResult {
  const area = "Machine-readable content";
  const homepage = pageSamples[0]!;
  const homepageHtml = usableBody(homepage);
  if (homepageHtml === undefined) return fetchFailedArea(area, homepage);

  const jsonLdTypes = new Set<string>();
  let jsonLdBlocks = 0;
  const feedLinks = new Set<string>();
  let sampledPages = 0;
  let failedPages = 0;
  for (const sample of pageSamples) {
    const body = usableBody(sample);
    if (body === undefined) {
      failedPages += 1;
      continue;
    }
    sampledPages += 1;
    const jsonLd = extractJsonLd(body);
    jsonLdBlocks += jsonLd.blockCount;
    for (const type of jsonLd.types) jsonLdTypes.add(type);
    for (const link of extractFeedLinks(body, sample.page!.url)) feedLinks.add(link);
  }

  const sitemaps = robotsAnalysis?.sitemaps ?? [];
  const evidenceParts = [
    `Sampled ${sampledPages} page(s) (homepage plus discovered content pages, maxPages=${maxPages})${failedPages > 0 ? `; ${failedPages} page fetch(es) failed` : ""}.`,
    `JSON-LD: ${jsonLdBlocks} block(s)${jsonLdTypes.size > 0 ? ` with @type(s): ${[...jsonLdTypes].join(", ")}` : ""}.`,
    `Feeds: ${feedLinks.size > 0 ? [...feedLinks].join(", ") : "none discovered"}.`,
    `Sitemap reference(s) in robots.txt: ${sitemaps.length > 0 ? sitemaps.join(", ") : "none"}.`,
  ];

  if (jsonLdBlocks > 0) {
    return {
      area,
      status: "pass",
      readiness: "declared",
      evidence: evidenceParts.join(" "),
      recommendation: "Structured data is present. Keep JSON-LD valid and aligned with visible content so agents can parse articles reliably.",
    };
  }
  if (feedLinks.size > 0 || sitemaps.length > 0) {
    return {
      area,
      status: "warn",
      readiness: "partial",
      evidence: evidenceParts.join(" "),
      recommendation: "Feeds or sitemaps exist but no JSON-LD structured data was found in the sample. Add schema.org markup (Article/NewsArticle) so agents can classify content.",
    };
  }
  return {
    area,
    status: "warn",
    readiness: "absent",
    evidence: evidenceParts.join(" "),
    recommendation: "Add machine-readable signals: schema.org JSON-LD on content pages, an RSS/Atom feed, and a Sitemap reference in robots.txt.",
  };
}

function agenticAdSignalsArea(pageSamples: CollectedPage[]): AgenticAreaResult {
  const area = "Agentic ad signals";
  const homepage = pageSamples[0]!;
  if (usableBody(homepage) === undefined) return fetchFailedArea(area, homepage);

  const markers = new Set<string>();
  for (const sample of pageSamples) {
    const body = usableBody(sample);
    if (body === undefined) continue;
    for (const marker of detectAgenticAdMarkers(body)) markers.add(marker);
  }

  if (markers.size > 0) {
    return {
      area,
      status: "pass",
      readiness: "declared",
      evidence: `First-party-data / taxonomy marker(s) detected in static HTML: ${[...markers].join(", ")}.`,
      recommendation:
        "Presence-only signal: validate that seller defined audiences and content taxonomy actually reach bid requests (ortb2 site.data/pagecat/segtax) in your ad stack before treating this as readiness.",
    };
  }
  return {
    area,
    status: "warn",
    readiness: "partial",
    evidence: "No ortb2, site.data, site.cat, pagecat, segtax, or seller-defined-audience markers were found in the sampled static HTML.",
    recommendation:
      "Static HTML may not reflect runtime bid requests. Confirm in your wrapper/ad server whether first-party data and taxonomy signals are exposed to buyers; agentic buyers increasingly rely on them.",
  };
}

function summarize(
  domain: string,
  areas: AgenticAreaResult[],
  posture: string,
): string {
  const by = (readiness: AgenticAreaResult["readiness"]) =>
    areas.filter((area) => area.readiness === readiness).map((area) => area.area);
  const declared = by("declared");
  const partial = by("partial");
  const absent = by("absent");
  const unknown = by("unknown");
  const parts = [`Agentic readiness public screen completed for ${domain} (AI crawler posture: ${posture}).`];
  if (declared.length > 0) parts.push(`Declared: ${declared.join(", ")}.`);
  if (partial.length > 0) parts.push(`Partial: ${partial.join(", ")}.`);
  if (absent.length > 0) parts.push(`Absent: ${absent.join(", ")}.`);
  if (unknown.length > 0) parts.push(`Unknown (check could not run): ${unknown.join(", ")}.`);
  parts.push(
    "This is a directional public-evidence screen only: it does not prove agentic revenue, verify buyer-agent access, or rate content licensing value.",
  );
  return parts.join(" ");
}

function normalizeMaxPages(value: number | undefined): number {
  if (!Number.isFinite(value)) return 2;
  return Math.max(1, Math.min(5, Math.trunc(value ?? 2)));
}
