/** Machine-readable content and agentic-ad signals extracted from static HTML. */

export interface JsonLdExtraction {
  blockCount: number;
  types: string[];
}

const JSON_LD_BLOCK_PATTERN = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;

/** Extract schema.org @types from JSON-LD script blocks. Invalid blocks are skipped. */
export function extractJsonLd(html: string): JsonLdExtraction {
  const types = new Set<string>();
  let blockCount = 0;
  for (const match of html.matchAll(JSON_LD_BLOCK_PATTERN)) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    blockCount += 1;
    collectJsonLdTypes(parsed, types);
  }
  return { blockCount, types: [...types].sort() };
}

function collectJsonLdTypes(node: unknown, types: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) collectJsonLdTypes(item, types);
    return;
  }
  if (typeof node !== "object" || node === null) return;
  const record = node as Record<string, unknown>;
  const type = record["@type"];
  if (typeof type === "string" && type.trim()) types.add(type.trim());
  else if (Array.isArray(type)) {
    for (const entry of type) if (typeof entry === "string" && entry.trim()) types.add(entry.trim());
  }
  if (Array.isArray(record["@graph"])) collectJsonLdTypes(record["@graph"], types);
}

/** Discover RSS/Atom feed URLs from <link> tags in the HTML head. */
export function extractFeedLinks(html: string, baseUrl: string): string[] {
  const links = new Set<string>();
  const pattern = /<link\b[^>]*type=["']application\/(?:rss|atom)\+xml["'][^>]*>/gi;
  for (const match of html.matchAll(pattern)) {
    const href = match[0].match(/href=["']([^"']+)["']/i)?.[1];
    const resolved = resolveSameWebUrl(href, baseUrl);
    if (resolved) links.add(resolved);
  }
  return [...links];
}

/** Discover <link rel="license"> URLs (RSL-style HTML license signal). */
export function extractLicenseLinks(html: string, baseUrl: string): string[] {
  const links = new Set<string>();
  const pattern = /<link\b[^>]*rel=["'][^"']*\blicense\b[^"']*["'][^>]*>/gi;
  for (const match of html.matchAll(pattern)) {
    const href = match[0].match(/href=["']([^"']+)["']/i)?.[1];
    const resolved = resolveSameWebUrl(href, baseUrl);
    if (resolved) links.add(resolved);
  }
  return [...links];
}

function resolveSameWebUrl(href: string | undefined, baseUrl: string): string | undefined {
  if (!href) return undefined;
  try {
    const url = new URL(href, baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

/** RSS/Atom feed-level license elements (RSL-style licensing in feeds). */
export function detectFeedLicenseElements(feedBody: string): string[] {
  const found = new Set<string>();
  const patterns: Array<[string, RegExp]> = [
    ["<license>", /<(?:[a-z0-9]+:)?license[\s>]/i],
    ["creativeCommons license", /<creativecommons:license[\s>]/i],
    ["dc:rights", /<dc:rights[\s>]/i],
    ["<rights>", /<(?:[a-z0-9]+:)?rights[\s>]/i],
  ];
  for (const [label, pattern] of patterns) {
    if (pattern.test(feedBody)) found.add(label);
  }
  return [...found];
}

/**
 * Prebid / first-party-data markers that indicate seller-defined-audience and
 * taxonomy readiness. Presence only; detection does not confirm a working SDA
 * configuration.
 */
const AGENTIC_AD_MARKERS: Array<[string, RegExp]> = [
  ["ortb2", /\bortb2\b/i],
  ["site.data", /\bsite\s*\.\s*data\b/i],
  ["site.cat", /\bsite\s*\.\s*cat\b/i],
  ["pagecat", /\bpagecat\b/i],
  ["segtax", /\bsegtax\b/i],
  ["seller defined audiences", /seller defined audiences/i],
];

export function detectAgenticAdMarkers(html: string): string[] {
  const found: string[] = [];
  for (const [label, pattern] of AGENTIC_AD_MARKERS) {
    if (pattern.test(html)) found.push(label);
  }
  return found;
}
