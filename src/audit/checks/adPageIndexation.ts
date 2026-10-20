import type { CheckRun, RevenueAuditFinding } from "../types.js";
import { pageCarriesAds, pageCarriesSulvo, type AdPageSample } from "./adWeight.js";

export interface AdPageIndexationInput {
  pages: AdPageSample[];
  robotsTxt?: string;
  robotsChecked?: boolean;
  /** Prompt 2 stays on pages that serve Sulvo. Prompt 3 and the public audit use any ad page. */
  requireSulvo?: boolean;
}

interface RobotsRule {
  allow: boolean;
  path: string;
}

export function analyzeAdPageIndexation(input: AdPageIndexationInput): { findings: RevenueAuditFinding[]; checks: CheckRun[] } {
  const eligible = input.pages.filter((page) => (input.requireSulvo ? pageCarriesSulvo(page.html) : pageCarriesAds(page.html)));
  if (eligible.length === 0) {
    const evidence = input.requireSulvo
      ? "No sampled page includes a Sulvo tag, so indexation was not checked for other URLs."
      : "No sampled page includes an ad tag, so indexation was not checked.";
    return result("info", evidence, "Only pages that carry ads are in scope.", "Re-run on a template that serves ads.");
  }

  const issues: Array<{ severity: "fail" | "warn"; text: string }> = [];
  for (const page of eligible) {
    if (hasNoindex(page.html)) {
      issues.push({ severity: "fail", text: `${page.label} carries ads and has a noindex robots tag. Google can drop this monetizable URL. Remove noindex from the page that serves ads.` });
    }
    if (input.robotsChecked && googlebotBlocksPath(input.robotsTxt || "", page.url)) {
      issues.push({ severity: "fail", text: `${page.label} carries ads and robots.txt disallows ${pathOf(page.url)} for Googlebot. Allow that content path. Keep admin and filter URLs blocked.` });
    }
    if (page.status >= 200 && page.status < 300 && looksLikeSoft404(page.html)) {
      issues.push({ severity: "warn", text: `${page.label} returns HTTP ${page.status} but the title or heading looks like a missing page. An ad on that URL is attached to a page Google may treat as gone.` });
    }
    const canonical = readCanonical(page.html);
    if (canonical) {
      const canonicalProblem = canonicalProblemFor(page.url, canonical);
      if (canonicalProblem) issues.push({ severity: "warn", text: `${page.label}: ${canonicalProblem}` });
    } else if (isDeepPath(page.url)) {
      issues.push({ severity: "warn", text: `${page.label} carries ads and has no canonical. Add a canonical to this same URL so Google indexes the page the ad is on.` });
    }
    if (hasTrackingParams(page.url)) {
      issues.push({ severity: "warn", text: `${page.label} URL includes a session or campaign parameter. Ads on that URL can split one article into many unindexed copies.` });
    }
    const sessionLinks = countSessionLinks(page.html);
    if (sessionLinks >= 8) {
      issues.push({ severity: "warn", text: `${page.label} has ${sessionLinks} links with a session id. Those links can trap Google on URLs that should not be indexed.` });
    }
    if (countTrapQueryKeys(page.url) >= 4) {
      issues.push({ severity: "warn", text: `${page.label} URL stacks several sort or filter parameters. That pattern creates crawl traps around an ad page.` });
    }
  }

  const labels = eligible.map((page) => page.label).join(", ");
  const robotsNote = input.robotsChecked ? "robots.txt was checked." : "robots.txt was not available, so crawl blocks were not checked.";
  const scope = `Checked ${eligible.length} ad page(s): ${labels}. ${robotsNote} Canonical, noindex, soft 404, and obvious crawl traps only. Not a 200-factor SEO audit.`;

  if (issues.length === 0) {
    return result("pass", scope, "The sampled ad pages do not show an indexation block.", "Keep noindex and parameter URLs off the templates that serve ads.");
  }

  const status = issues.some((issue) => issue.severity === "fail") ? "fail" : "warn";
  const evidence = `${scope} ${issues.map((issue) => issue.text).join(" ")}`.slice(0, 900);
  return result(
    status,
    evidence,
    "If Google does not index the URL that serves the ad, that inventory never gets search or Discover traffic.",
    "Fix the cited page only. Leave true error, admin, and filter URLs out of the index.",
  );
}

export function googlebotBlocksPath(robotsTxt: string, pageUrl: string): boolean {
  const path = pathOf(pageUrl);
  const groups = parseRobots(robotsTxt);
  const google = groups.filter((group) => group.agents.some((agent) => agent.toLowerCase() === "googlebot"));
  const star = groups.filter((group) => group.agents.some((agent) => agent === "*"));
  const rules = (google.length > 0 ? google : star).flatMap((group) => group.rules);
  let allowLength = -1;
  let disallowLength = -1;
  for (const rule of rules) {
    if (!rule.path || !path.startsWith(rule.path)) continue;
    if (rule.allow) {
      if (rule.path.length >= allowLength) allowLength = rule.path.length;
    } else if (rule.path.length > disallowLength) {
      disallowLength = rule.path.length;
    }
  }
  return disallowLength > allowLength;
}

function result(status: RevenueAuditFinding["status"], evidence: string, impact: string, recommendation: string) {
  const finding: RevenueAuditFinding = {
    status,
    title: "Ad page indexation",
    evidence,
    impact,
    recommendation,
    confidence: status === "info" ? "low" : "medium",
  };
  const check: CheckRun = { name: "Ad page indexation", status, evidence };
  return { findings: [finding], checks: [check] };
}

function parseRobots(robotsTxt: string): Array<{ agents: string[]; rules: RobotsRule[] }> {
  const groups: Array<{ agents: string[]; rules: RobotsRule[] }> = [];
  let current: { agents: string[]; rules: RobotsRule[] } | null = null;
  for (const rawLine of robotsTxt.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const match = line.match(/^([^:]+)\s*:\s*(.*)$/);
    if (!match) continue;
    const field = match[1].trim().toLowerCase();
    const value = match[2].trim();
    if (field === "user-agent") {
      if (!current || current.rules.length > 0) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
    } else if ((field === "allow" || field === "disallow") && current) {
      current.rules.push({ allow: field === "allow", path: value });
    }
  }
  return groups;
}

function hasNoindex(html: string): boolean {
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    if (!/\b(?:name|http-equiv)\s*=\s*["'](?:robots|googlebot)["']/i.test(tag)) continue;
    const content = tag.match(/\bcontent\s*=\s*["']([^"']+)["']/i)?.[1] || "";
    if (/noindex/i.test(content)) return true;
  }
  return false;
}

function readCanonical(html: string): string {
  for (const tag of html.match(/<link\b[^>]*>/gi) || []) {
    if (!/\brel\s*=\s*["']canonical["']/i.test(tag)) continue;
    return tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1] || "";
  }
  return "";
}

function looksLikeSoft404(html: string): boolean {
  const title = html.match(/<title[^>]*>([^<]{0,200})/i)?.[1] || "";
  const heading = html.match(/<h1[^>]*>([^<]{0,200})/i)?.[1] || "";
  const text = `${title} ${heading}`;
  if (/page not found/i.test(text)) return true;
  return /\b404\b/.test(text) && /not found|error/i.test(text);
}

function canonicalProblemFor(pageUrl: string, canonical: string): string {
  if (hasTrackingParams(canonical)) {
    return `canonical points at a session or campaign URL (${canonical}). Point it at the clean article URL.`;
  }
  let page: URL;
  let target: URL;
  try {
    page = new URL(pageUrl);
    target = new URL(canonical, page);
  } catch {
    return "";
  }
  if (hostKey(page.hostname) !== hostKey(target.hostname)) {
    return `canonical host is ${target.hostname}, not ${page.hostname}. The ads are on a URL Google is being told not to index.`;
  }
  if (isDeepPath(pageUrl) && (target.pathname === "/" || target.pathname === "")) {
    return "canonical points at the homepage, so this ad page may not be indexed as its own URL.";
  }
  return "";
}

function countSessionLinks(html: string): number {
  return (html.match(/\bhref\s*=\s*["'][^"']*(?:phpsessid|sessionid|jsessionid|\bsid=)[^"']*["']/gi) || []).length;
}

function countTrapQueryKeys(pageUrl: string): number {
  try {
    const keys = [...new URL(pageUrl).searchParams.keys()];
    return keys.filter((key) => /^(sort|filter|order|orderby|facet|page|p)$/i.test(key)).length;
  } catch {
    return 0;
  }
}

function hasTrackingParams(value: string): boolean {
  return /[?&](?:utm_[^=\s]+|gclid|fbclid|phpsessid|sessionid|jsessionid)=/i.test(value);
}

function isDeepPath(pageUrl: string): boolean {
  const path = pathOf(pageUrl);
  return path.split("/").filter(Boolean).length >= 2;
}

function pathOf(pageUrl: string): string {
  try {
    return new URL(pageUrl).pathname || "/";
  } catch {
    return "/";
  }
}

function hostKey(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, "");
}
