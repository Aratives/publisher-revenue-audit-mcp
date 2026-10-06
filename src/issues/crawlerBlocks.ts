import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

import { assertPublicHostname, isUnsafeLiteralHost, normalizeTarget, publicOnlyLookup, rejectPrivateTarget } from "./target.js";

export const CRAWLER_ISSUE_CODES = [
  "ROBOTS_DISALLOW_AMAZONADBOT",
  "ROBOTS_CRAWLDELAY_AMAZONADBOT",
  "ROBOTS_DISALLOW_GOOGLEBOT",
  "ROBOTS_UNREADABLE",
  "WAF_BLOCK_AMAZONADBOT",
] as const;

export type CrawlerIssueCode = (typeof CRAWLER_ISSUE_CODES)[number];

export type CrawlerLayer = "robots" | "probe";

export const AMAZONADBOT_UA = "Mozilla/5.0 (compatible; AmazonAdBot/1.0; +https://adbot.amazon.com)";
export const GOOGLEBOT_UA = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

const WATCHED_CRAWLERS = ["amazonadbot", "googlebot", "adsbot-google", "mediapartners-google"] as const;
const GOOGLE_FAMILY = new Set(["googlebot", "adsbot-google", "mediapartners-google"]);
const DEFAULT_TIMEOUT_MS = 12_000;
/** Homepage probes stop here. A larger body is kept up to this size and marked truncated. */
export const CRAWLER_BODY_CAP_BYTES = 200_000;

export const CRAWLER_MEANING: Record<CrawlerIssueCode, string> = {
  ROBOTS_DISALLOW_AMAZONADBOT: "robots.txt Disallow: / blocks AmazonAdBot",
  ROBOTS_CRAWLDELAY_AMAZONADBOT: "robots.txt sets Crawl-delay for AmazonAdBot",
  ROBOTS_DISALLOW_GOOGLEBOT: "robots.txt Disallow: / blocks Googlebot or a Google ads crawler",
  ROBOTS_UNREADABLE: "robots.txt returned HTML or 401/403, so the policy is unreadable",
  WAF_BLOCK_AMAZONADBOT: "Live AmazonAdBot probe was challenged or forbidden; needs verification",
};

export const CRAWLER_FIX: Record<CrawlerIssueCode, string> = {
  ROBOTS_DISALLOW_AMAZONADBOT:
    "Remove Disallow: / for User-agent: AmazonAdBot. Add an explicit Allow: / group for AmazonAdBot.",
  ROBOTS_CRAWLDELAY_AMAZONADBOT:
    "Remove any Crawl-delay directive for User-agent: AmazonAdBot. Amazon rejects crawl-delay on that bot.",
  ROBOTS_DISALLOW_GOOGLEBOT:
    "Remove Disallow: / for Googlebot, AdsBot-Google, and Mediapartners-Google. A * Disallow only counts when the crawler has no group of its own.",
  ROBOTS_UNREADABLE:
    "Serve a plain-text robots.txt at /robots.txt (200 or 404). HTML, login walls, and 401/403 make the policy unreadable.",
  WAF_BLOCK_AMAZONADBOT:
    "Allowlist User-Agent Mozilla/5.0 (compatible; AmazonAdBot/1.0; +https://adbot.amazon.com) on Cloudflare/Akamai/WAF. Confirm with reverse DNS to amazonadbot.com. This row needs verification — our scanner IP is not Amazon's.",
};

export interface CrawlerIssueRow {
  domain: string;
  crawler: string;
  layer: CrawlerLayer;
  code: CrawlerIssueCode;
  robots_excerpt: string;
  http_status: number | "";
  meaning: string;
  fix: string;
  confidence: "high" | "medium";
  lookback_earnings: number | "";
}

export interface FetchedRobots {
  status: number;
  body: string;
  contentType: string;
  error?: string;
  /** True when the body was longer than the read cap. Rules past the cap were not parsed. */
  truncated?: boolean;
}

export interface ProbeResult {
  status: number;
  body: string;
  error?: string;
  truncated?: boolean;
}

export interface CrawlerBlockDependencies {
  timeoutMs?: number;
  lookbackEarnings?: number | "";
  resolveHost?: (hostname: string) => Promise<boolean>;
  fetchRobots?: (url: string) => Promise<FetchedRobots>;
  probe?: (url: string, userAgent: string) => Promise<ProbeResult>;
}

export interface CrawlerBlockReport {
  domain: string;
  hosts: string[];
  rows: CrawlerIssueRow[];
  /** True when no host answered at all, so "no rows" means "not checked", not "no blocks". */
  skipped: boolean;
  checkedAt: string;
}

export async function checkCrawlerBlocks(
  input: string,
  dependencies: CrawlerBlockDependencies = {},
): Promise<CrawlerBlockReport> {
  const target = normalizeTarget(input);
  const apex = stripWww(target.hostname);
  await rejectPrivateTarget(apex);
  const hosts = await hostsThatServe(apex, dependencies);
  const rows: CrawlerIssueRow[] = [];
  let reachable = 0;

  for (const host of hosts) {
    const result = await checkHost(host, dependencies);
    if (result.reachable) reachable += 1;
    rows.push(...result.rows);
  }

  return {
    domain: apex,
    hosts,
    rows: dedupeRows(rows),
    skipped: reachable === 0,
    checkedAt: new Date().toISOString(),
  };
}

export function parseRobotsGroups(robotsTxt: string): RobotsGroup[] {
  const lines = robotsTxt.split(/\r?\n/);
  const groups: RobotsGroup[] = [];
  let agents: string[] = [];
  let rules: RobotsRule[] = [];
  let previousWasAgent = false;
  let excerptLines: string[] = [];

  const flush = () => {
    if (!agents.length) return;
    groups.push({
      agents: [...agents],
      rules: [...rules],
      excerpt: excerptLines.join("\n").slice(0, 400),
    });
    agents = [];
    rules = [];
    excerptLines = [];
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (field === "user-agent") {
      if (!previousWasAgent) flush();
      agents.push(value.toLowerCase());
      excerptLines.push(line);
      previousWasAgent = true;
      continue;
    }
    previousWasAgent = false;
    if (!agents.length) continue;
    excerptLines.push(line);
    if (field === "disallow") rules.push({ kind: "disallow", value });
    if (field === "allow") rules.push({ kind: "allow", value });
    if (field === "crawl-delay") rules.push({ kind: "crawl-delay", value });
  }
  flush();
  return groups;
}

export function robotsFindings(host: string, robots: FetchedRobots, lookbackEarnings: number | "" = ""): CrawlerIssueRow[] {
  if (robots.status === 404 || (robots.status === 0 && !robots.body)) return [];
  if (robots.status === 401 || robots.status === 403 || isHtmlRobots(robots)) {
    return [
      row(host, "*", "robots", "ROBOTS_UNREADABLE", robots.body.slice(0, 400), robots.status, lookbackEarnings),
    ];
  }
  if (robots.status < 200 || robots.status >= 300 || !robots.body.trim()) return [];

  const groups = parseRobotsGroups(robots.body);
  const rows: CrawlerIssueRow[] = [];
  const ownGroups = new Set(groups.flatMap((group) => group.agents));

  for (const crawler of WATCHED_CRAWLERS) {
    const group = matchingGroup(groups, crawler, ownGroups);
    if (!group) continue;
    if (group.rules.some((rule) => rule.kind === "disallow" && rule.value === "/")) {
      const code = crawler === "amazonadbot" ? "ROBOTS_DISALLOW_AMAZONADBOT" : "ROBOTS_DISALLOW_GOOGLEBOT";
      rows.push(row(host, crawler, "robots", code, group.excerpt, robots.status, lookbackEarnings));
    }
    if (crawler === "amazonadbot" && group.rules.some((rule) => rule.kind === "crawl-delay")) {
      rows.push(
        row(host, crawler, "robots", "ROBOTS_CRAWLDELAY_AMAZONADBOT", group.excerpt, robots.status, lookbackEarnings),
      );
    }
  }
  return rows;
}

export function probeFinding(
  host: string,
  probe: ProbeResult,
  lookbackEarnings: number | "" = "",
): CrawlerIssueRow | undefined {
  if (probe.status >= 200 && probe.status < 400) return undefined;
  if (probe.status >= 500 || probe.status === 0) return undefined;
  if (probe.status === 401 || probe.status === 403 || isChallengeBody(probe.body)) {
    return row(host, "amazonadbot", "probe", "WAF_BLOCK_AMAZONADBOT", "", probe.status, lookbackEarnings);
  }
  return undefined;
}

export interface RobotsRule {
  kind: "disallow" | "allow" | "crawl-delay";
  value: string;
}

export interface RobotsGroup {
  agents: string[];
  rules: RobotsRule[];
  excerpt: string;
}

async function checkHost(
  host: string,
  dependencies: CrawlerBlockDependencies,
): Promise<{ rows: CrawlerIssueRow[]; reachable: boolean }> {
  const fetchRobots = dependencies.fetchRobots ?? defaultFetchRobots(dependencies.timeoutMs);
  const probe = dependencies.probe ?? defaultProbe(dependencies.timeoutMs);
  const lookback = dependencies.lookbackEarnings ?? "";
  const rows: CrawlerIssueRow[] = [];

  const robots = await fetchRobots(`https://${host}/robots.txt`);
  rows.push(...robotsFindings(host, robots, lookback));

  const amazon = await probe(`https://${host}/`, AMAZONADBOT_UA);
  const amazonFinding = probeFinding(host, amazon, lookback);
  if (amazonFinding) rows.push(amazonFinding);

  const google = await probe(`https://${host}/`, GOOGLEBOT_UA);
  // Status 0 means no HTTP response at all (DNS failure, refused connection, TLS error, timeout).
  const reachable = robots.status > 0 || amazon.status > 0 || google.status > 0;
  return { rows, reachable };
}

function matchingGroup(groups: RobotsGroup[], crawler: string, ownGroups: Set<string>): RobotsGroup | undefined {
  const specific = groups.find((group) => group.agents.includes(crawler));
  if (specific) return specific;
  if (ownGroups.has(crawler)) return undefined;
  return groups.find((group) => group.agents.includes("*"));
}

function isHtmlRobots(robots: FetchedRobots): boolean {
  const type = robots.contentType.toLowerCase();
  if (type.includes("text/html") || type.includes("application/xhtml")) return true;
  const body = robots.body.trim().slice(0, 200).toLowerCase();
  return body.startsWith("<!doctype html") || body.startsWith("<html");
}

function isChallengeBody(body: string): boolean {
  const sample = body.slice(0, 4000).toLowerCase();
  return (
    sample.includes("cf-challenge") ||
    sample.includes("cf-mitigated") ||
    sample.includes("attention required") ||
    (sample.includes("akamai") && sample.includes("access denied")) ||
    sample.includes("captcha") ||
    sample.includes("hcaptcha") ||
    sample.includes("recaptcha") ||
    sample.includes("checking your browser")
  );
}

function row(
  domain: string,
  crawler: string,
  layer: CrawlerLayer,
  code: CrawlerIssueCode,
  excerpt: string,
  httpStatus: number | "",
  lookbackEarnings: number | "",
): CrawlerIssueRow {
  return {
    domain,
    crawler,
    layer,
    code,
    robots_excerpt: excerpt,
    http_status: httpStatus,
    meaning: CRAWLER_MEANING[code],
    fix: CRAWLER_FIX[code],
    confidence: layer === "robots" ? "high" : "medium",
    lookback_earnings: lookbackEarnings,
  };
}

function dedupeRows(rows: CrawlerIssueRow[]): CrawlerIssueRow[] {
  const seen = new Set<string>();
  return rows.filter((entry) => {
    const key = `${entry.domain}|${entry.code}|${entry.crawler}|${entry.layer}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function hostsThatServe(apex: string, dependencies: CrawlerBlockDependencies): Promise<string[]> {
  const resolve = dependencies.resolveHost ?? defaultResolveHost;
  const hosts = [apex];
  if (await resolve(`www.${apex}`)) hosts.push(`www.${apex}`);
  return hosts;
}

async function defaultResolveHost(hostname: string): Promise<boolean> {
  if (isIP(hostname)) return false;
  try {
    await assertPublicHostname(hostname);
    return true;
  } catch {
    return false;
  }
}

function defaultFetchRobots(timeoutMs = DEFAULT_TIMEOUT_MS): (url: string) => Promise<FetchedRobots> {
  return (url) =>
    requestText(url, "Mozilla/5.0 (compatible; SulvoCrawlerCheck/1.0)", timeoutMs).then((result) => ({
      status: result.status,
      body: result.body,
      contentType: result.contentType,
      error: result.error,
      truncated: result.truncated,
    }));
}

function defaultProbe(timeoutMs = DEFAULT_TIMEOUT_MS): (url: string, userAgent: string) => Promise<ProbeResult> {
  return (url, userAgent) => requestText(url, userAgent, timeoutMs);
}

function requestText(url: string, userAgent: string, timeoutMs: number): Promise<ProbeResult & { contentType: string }> {
  return fetchBoundedText(url, {
    userAgent,
    timeoutMs,
    maxBytes: CRAWLER_BODY_CAP_BYTES,
    accept: "text/plain,text/html,*/*;q=0.8",
  });
}

export interface BoundedFetchResult {
  status: number;
  body: string;
  contentType: string;
  error?: string;
  truncated: boolean;
}

/**
 * Read a response body up to maxBytes. Destroying the stream at the cap does not emit
 * "end", so the read resolves from the cap itself and again from "close" with a one-shot guard.
 */
export function readBoundedBody(
  response: IncomingMessage,
  maxBytes: number,
): Promise<{ body: string; truncated: boolean }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    const finish = (truncated: boolean) => {
      if (settled) return;
      settled = true;
      resolve({ body: Buffer.concat(chunks).toString("utf8"), truncated });
    };
    response.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const room = maxBytes - bytes;
      if (buf.length > room) {
        if (room > 0) chunks.push(buf.subarray(0, room));
        bytes = maxBytes;
        response.destroy();
        finish(true);
        return;
      }
      chunks.push(buf);
      bytes += buf.length;
    });
    response.on("end", () => finish(false));
    response.on("aborted", () => finish(bytes >= maxBytes));
    response.on("error", () => finish(bytes >= maxBytes));
    response.on("close", () => finish(bytes >= maxBytes));
  });
}

export function fetchBoundedText(
  url: string,
  options: { userAgent: string; timeoutMs: number; maxBytes: number; accept: string },
): Promise<BoundedFetchResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: BoundedFetchResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch (error) {
      finish({
        status: 0,
        body: "",
        contentType: "",
        truncated: false,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (isUnsafeLiteralHost(parsed.hostname)) {
      finish({
        status: 0,
        body: "",
        contentType: "",
        truncated: false,
        error: "Refusing to contact a private or reserved address.",
      });
      return;
    }
    const requestFn = parsed.protocol === "https:" ? httpsRequest : httpRequest;
    const req = requestFn(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || undefined,
        path: `${parsed.pathname}${parsed.search}`,
        method: "GET",
        timeout: options.timeoutMs,
        lookup: publicOnlyLookup,
        headers: {
          "user-agent": options.userAgent,
          accept: options.accept,
        },
      },
      (res) => {
        const contentType = String(res.headers["content-type"] || "");
        const status = res.statusCode || 0;
        void readBoundedBody(res, options.maxBytes).then((read) => {
          finish({
            status,
            body: read.body,
            contentType,
            truncated: read.truncated,
          });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      finish({ status: 0, body: "", contentType: "", truncated: false, error: "timeout" });
    });
    req.on("error", (error) => {
      finish({ status: 0, body: "", contentType: "", truncated: false, error: error.message });
    });
    req.end();
  });
}

function stripWww(hostname: string): string {
  return hostname.replace(/^www\./i, "");
}
