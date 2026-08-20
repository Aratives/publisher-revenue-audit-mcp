import type { AiCrawlerEntry, AiCrawlerPosture, AiCrawlerStatus } from "./types.js";

/** Well-known AI crawler user-agent tokens checked against robots.txt. */
export const AI_CRAWLERS = [
  "GPTBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-Web",
  "Google-Extended",
  "CCBot",
  "PerplexityBot",
  "Amazonbot",
  "Applebot-Extended",
  "Bytespider",
  "Meta-ExternalAgent",
  "OAI-SearchBot",
] as const;

interface RobotsGroup {
  agents: string[];
  rules: Array<{ directive: "allow" | "disallow"; path: string }>;
}

export interface RobotsAnalysis {
  crawlers: AiCrawlerEntry[];
  posture: AiCrawlerPosture;
  licenseDirectives: string[];
  sitemaps: string[];
}

/**
 * Parse robots.txt for AI-crawler posture, RSL `License:` directives, and
 * `Sitemap:` references. Per-crawler status is based on groups that explicitly
 * name the crawler; a wildcard-only group leaves the crawler "not_mentioned".
 */
export function parseRobotsTxt(body: string): RobotsAnalysis {
  const groups: RobotsGroup[] = [];
  const licenseDirectives: string[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | undefined;

  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.replace(/\s*#.*$/, "").trim();
    if (!line) continue;
    const match = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!match) continue;
    const directive = match[1]!.toLowerCase();
    const value = match[2]!.trim();

    if (directive === "user-agent") {
      if (!current || current.rules.length > 0) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      continue;
    }
    if (directive === "allow" || directive === "disallow") {
      current?.rules.push({ directive, path: value });
      continue;
    }
    if (directive === "license") {
      if (value) licenseDirectives.push(value);
      continue;
    }
    if (directive === "sitemap") {
      if (value) sitemaps.push(value);
    }
  }

  const crawlers = AI_CRAWLERS.map((name) => ({ name, status: crawlerStatus(groups, name) }));
  return { crawlers, posture: overallPosture(crawlers), licenseDirectives, sitemaps };
}

function crawlerStatus(groups: RobotsGroup[], crawler: string): AiCrawlerStatus {
  const token = crawler.toLowerCase();
  const matching = groups.filter((group) => group.agents.includes(token));
  if (matching.length === 0) return "not_mentioned";
  const fullyDisallowed = matching.some((group) =>
    group.rules.some((rule) => rule.directive === "disallow" && rule.path === "/"),
  );
  return fullyDisallowed ? "blocked" : "allowed";
}

function overallPosture(crawlers: AiCrawlerEntry[]): AiCrawlerPosture {
  const mentioned = crawlers.filter((crawler) => crawler.status !== "not_mentioned");
  if (mentioned.length === 0) return "undeclared";
  const blocked = mentioned.filter((crawler) => crawler.status === "blocked").length;
  if (blocked === 0) return "open";
  if (blocked === mentioned.length) return "closed";
  return "selective";
}
