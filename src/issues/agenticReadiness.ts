import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

import { isUnsafeLiteralHost, normalizeTarget, publicOnlyLookup, rejectPrivateTarget } from "./target.js";

export const AGENTIC_CHECK_IDS = [
  "adagents",
  "taxonomy",
  "audience_segments",
  "product_catalog",
] as const;

export type AgenticCheckId = (typeof AGENTIC_CHECK_IDS)[number];
export type AgenticCheckStatus = "pass" | "partial" | "fail";
export type AgenticAnswer = "yes" | "partial" | "no" | "unreachable";

export interface FetchedText {
  url: string;
  status: number;
  contentType: string;
  body: string;
  error?: string;
}

export interface AgenticCheckResult {
  id: AgenticCheckId;
  title: string;
  status: AgenticCheckStatus;
  visible: string[];
  missing: string[];
  evidence: string;
  meaning: string;
  fix: string;
}

export interface AgenticReadinessReport {
  domain: string;
  question: string;
  answer: AgenticAnswer;
  summary: string;
  visible_to_buyer_agent: string[];
  invisible_to_buyer_agent: string[];
  checks: AgenticCheckResult[];
  /** True when the site gave no HTTP response, so no check was scored. */
  skipped: boolean;
  checkedAt: string;
}

export interface AgenticReadinessDependencies {
  now?: () => Date;
  timeoutMs?: number;
  fetchText?: (url: string) => Promise<FetchedText>;
}

const QUESTION = "Could a buyer agent find and buy you?";

export async function checkAgenticReadiness(
  input: string,
  dependencies: AgenticReadinessDependencies = {},
): Promise<AgenticReadinessReport> {
  const target = normalizeTarget(input);
  const domain = target.hostname.replace(/^www\./i, "");
  await rejectPrivateTarget(domain);
  const fetchText = dependencies.fetchText ?? defaultFetchText(dependencies.timeoutMs);
  const checkedAt = (dependencies.now ?? (() => new Date()))().toISOString();

  const [adagentsWellKnown, homepage, shopifyCatalog] = await Promise.all([
    fetchText(`https://${domain}/.well-known/adagents.json`),
    fetchText(`https://${domain}/`),
    fetchText(`https://${domain}/products.json`),
  ]);

  // Status 0 on every request means no HTTP response at all. Scoring that as four failed checks
  // would read as "the site has none of these", so report that the site could not be reached.
  if ([adagentsWellKnown, homepage, shopifyCatalog].every((file) => file.status === 0)) {
    return {
      domain,
      question: QUESTION,
      answer: "unreachable",
      summary: `Could not reach ${domain} over HTTPS (${describeFetchError(homepage.error ?? adagentsWellKnown.error)}), so no readiness checks were scored. Check that the domain is correct and the site is online, then retry.`,
      visible_to_buyer_agent: [],
      invisible_to_buyer_agent: [],
      checks: [],
      skipped: true,
      checkedAt,
    };
  }

  const adagents = evaluateAdagents(domain, adagentsWellKnown);
  const taxonomy = evaluateTaxonomy(homepage);
  const audience = evaluateAudience(homepage, adagentsWellKnown);
  const catalog = evaluateCatalog(homepage, shopifyCatalog, adagentsWellKnown);
  const checks = [adagents, taxonomy, audience, catalog];

  const visible = unique(checks.flatMap((check) => check.visible));
  const invisible = unique(checks.flatMap((check) => check.missing));
  const answer = answerFrom(checks);

  return {
    domain,
    question: QUESTION,
    answer,
    summary: summarize(answer, visible, invisible),
    visible_to_buyer_agent: visible,
    invisible_to_buyer_agent: invisible,
    checks,
    skipped: false,
    checkedAt,
  };
}

export function evaluateAdagents(domain: string, file: FetchedText): AgenticCheckResult {
  const title = "adagents.json";
  if (file.status === 404 || file.status === 0) {
    return {
      id: "adagents",
      title,
      status: "fail",
      visible: [],
      missing: [
        `https://${domain}/.well-known/adagents.json`,
        "authorized sales agents",
        "declared properties",
      ],
      evidence:
        file.status === 0
          ? `Could not fetch /.well-known/adagents.json (${file.error || "no response"}).`
          : `/.well-known/adagents.json returned HTTP ${file.status}.`,
      meaning: "A buyer agent has no publisher-hosted declaration of who may sell this inventory.",
      fix: "Publish a valid AdCP adagents.json at https://<domain>/.well-known/adagents.json with properties and authorized_agents (or an HTTPS authoritative_location).",
    };
  }

  if (isHtml(file) || !looksLikeJson(file.body)) {
    return {
      id: "adagents",
      title,
      status: "fail",
      visible: [],
      missing: ["machine-readable adagents.json"],
      evidence: `/.well-known/adagents.json returned HTTP ${file.status} as ${file.contentType || "unknown type"}, not parseable JSON.`,
      meaning: "The well-known path exists but a buyer agent cannot parse an authorization file from it.",
      fix: "Serve application/json UTF-8 JSON at /.well-known/adagents.json with a 200, not an HTML page or login wall.",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(file.body);
  } catch {
    return {
      id: "adagents",
      title,
      status: "fail",
      visible: [],
      missing: ["valid adagents.json"],
      evidence: `/.well-known/adagents.json returned HTTP ${file.status} but the body is not valid JSON.`,
      meaning: "A buyer agent that requires valid JSON will ignore this file.",
      fix: "Fix JSON syntax and serve Content-Type: application/json.",
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      id: "adagents",
      title,
      status: "fail",
      visible: [],
      missing: ["adagents object"],
      evidence: "adagents.json parsed but the root is not an object.",
      meaning: "The file is not an AdCP adagents document.",
      fix: "Use the AdCP object shape: properties, authorized_agents, optional signals, or authoritative_location.",
    };
  }

  const doc = parsed as Record<string, unknown>;
  const visible: string[] = [];
  const missing: string[] = [];
  const notes: string[] = [`/.well-known/adagents.json HTTP ${file.status}`];

  if (typeof doc.authoritative_location === "string") {
    visible.push(`authoritative_location: ${doc.authoritative_location}`);
    notes.push("File is a pointer (authoritative_location).");
  }

  const properties = asArray(doc.properties);
  const agents = asArray(doc.authorized_agents);
  const signals = asArray(doc.signals);
  const placements = asArray(doc.placements);
  const collections = asArray(doc.collections);

  if (properties.length) visible.push(`${properties.length} declared propert${properties.length === 1 ? "y" : "ies"}`);
  else missing.push("properties[]");

  if (agents.length) {
    visible.push(`${agents.length} authorized sales agent${agents.length === 1 ? "" : "s"}`);
    const scoped = agents.filter(isScopedAgent);
    const unscoped = agents.length - scoped.length;
    if (unscoped > 0) {
      missing.push("authorization_type + selector on every authorized_agents entry");
      notes.push(`${unscoped} authorized_agents entr${unscoped === 1 ? "y is" : "ies are"} missing authorization_type/selector.`);
    }
    for (const agent of scoped.slice(0, 3)) {
      const url = typeof agent.url === "string" ? agent.url : "";
      if (url) visible.push(`agent ${url}`);
    }
  } else if (properties.length || placements.length || signals.length) {
    notes.push("authorized_agents is empty — catalog-only; no sales authorization.");
    missing.push("authorized sales agents");
  } else if (!doc.authoritative_location) {
    missing.push("authorized_agents[] or catalog arrays");
  }

  if (signals.length) visible.push(`${signals.length} signal catalog entr${signals.length === 1 ? "y" : "ies"}`);
  if (placements.length) visible.push(`${placements.length} public placement${placements.length === 1 ? "" : "s"}`);
  if (collections.length) visible.push(`${collections.length} collection${collections.length === 1 ? "" : "s"}`);

  const status: AgenticCheckStatus =
    agents.some(isScopedAgent) || typeof doc.authoritative_location === "string"
      ? missing.includes("authorization_type + selector on every authorized_agents entry")
        ? "partial"
        : "pass"
      : properties.length || placements.length || signals.length
        ? "partial"
        : "fail";

  return {
    id: "adagents",
    title,
    status,
    visible,
    missing,
    evidence: notes.join(" "),
    meaning:
      status === "pass"
        ? "A buyer agent can discover who is authorized to sell this publisher."
        : status === "partial"
          ? "Something is published, but a buyer agent cannot complete a buy from this file alone."
          : "A buyer agent cannot tell who may sell this inventory.",
    fix: "Declare properties plus authorized_agents with authorization_type and the matching selector (property_ids, property_tags, inline properties, or publisher_properties).",
  };
}

export function evaluateTaxonomy(homepage: FetchedText): AgenticCheckResult {
  const html = homepage.body || "";
  const visible: string[] = [];
  const missing: string[] = [];

  if (IAB_CONTENT.test(html)) visible.push("IAB content taxonomy labels in HTML");
  if (IAB_META.test(html)) visible.push("IAB / content-category meta tags");
  if (PPS.test(html)) visible.push("Publisher Provided Signals / PPS hooks");
  if (SCHEMA_ABOUT.test(html)) visible.push("schema.org about/genre/keywords");
  if (JSON_LD_TYPE.test(html) && /NewsArticle|Article|WebPage|BlogPosting/i.test(html)) {
    visible.push("schema.org article/page type");
  }

  if (!visible.length) {
    missing.push("standardized IAB / content taxonomy tagging");
    missing.push("machine-readable page category");
  }

  const reachable = homepage.status >= 200 && homepage.status < 400;
  return {
    id: "taxonomy",
    title: "Standardized taxonomy tagging",
    status: !reachable ? "fail" : visible.length ? "pass" : "fail",
    visible,
    missing,
    evidence: reachable
      ? visible.length
        ? `Homepage HTTP ${homepage.status}: ${visible.join("; ")}.`
        : `Homepage HTTP ${homepage.status}: no IAB taxonomy, PPS, or schema.org category signals.`
      : `Homepage was not readable (HTTP ${homepage.status || 0}${homepage.error ? `, ${homepage.error}` : ""}).`,
    meaning: visible.length
      ? "A buyer agent can infer what the page is about from public markup."
      : "A buyer agent cannot classify the page from a standard taxonomy on the public HTML.",
    fix: "Expose IAB Content Taxonomy (or equivalent) in public markup or JSON-LD, and/or Publisher Provided Signals a buyer agent can read without a private bidstream.",
  };
}

export function evaluateAudience(homepage: FetchedText, adagents: FetchedText): AgenticCheckResult {
  const html = homepage.body || "";
  const visible: string[] = [];
  const missing: string[] = [];

  if (SCHEMA_AUDIENCE.test(html)) visible.push("schema.org Audience / PeopleAudience");
  if (DATA_LAYER_AUDIENCE.test(html)) visible.push("dataLayer / audience segment hooks");
  const signalHint = adagentsSignalsHint(adagents);
  if (signalHint) visible.push(signalHint);

  if (!visible.length) missing.push("audience segments in a readable schema");

  return {
    id: "audience_segments",
    title: "Audience segments",
    status: visible.length ? (signalHint ? "pass" : "partial") : "fail",
    visible,
    missing,
    evidence: visible.length
      ? visible.join("; ")
      : "No schema.org Audience, published adagents signals, or readable segment catalog on the homepage.",
    meaning: visible.length
      ? "A buyer agent can see that first-party audiences exist."
      : "A buyer agent cannot discover which audience segments this publisher will sell.",
    fix: "Publish audience segments as schema.org Audience JSON-LD and/or adagents.json signals[] with a catalog_url a buyer agent can fetch.",
  };
}

export function evaluateCatalog(
  homepage: FetchedText,
  shopifyCatalog: FetchedText,
  adagents: FetchedText,
): AgenticCheckResult {
  const html = homepage.body || "";
  const visible: string[] = [];
  const missing: string[] = [];

  if (SCHEMA_PRODUCT.test(html)) visible.push("schema.org Product / Offer");
  if (OG_PRODUCT.test(html)) visible.push("Open Graph product markup");
  if (shopifyCatalog.status >= 200 && shopifyCatalog.status < 400 && looksLikeJson(shopifyCatalog.body) && /"products"\s*:/i.test(shopifyCatalog.body)) {
    visible.push("Shopify /products.json catalog");
  }
  const adagentsCatalog = adagentsCatalogHint(adagents);
  if (adagentsCatalog.length) visible.push(...adagentsCatalog);

  if (!visible.length) {
    missing.push("product catalog or deals in a machine-readable schema");
    missing.push("adagents placements / formats / collections");
  }

  return {
    id: "product_catalog",
    title: "Product catalog / deals",
    status: visible.length ? "pass" : "fail",
    visible,
    missing,
    evidence: visible.length
      ? visible.join("; ")
      : "No schema.org Product/Offer, Shopify products.json, or adagents placement/format/collection catalog.",
    meaning: visible.length
      ? "A buyer agent can see something buyable or a public inventory catalog."
      : "A buyer agent cannot see a product, deal, or placement catalog to purchase against.",
    fix: "Declare products/offers in JSON-LD, expose a public catalog (for example /products.json), or list placements/formats/collections in adagents.json.",
  };
}

function isScopedAgent(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const agent = value as Record<string, unknown>;
  if (typeof agent.url !== "string" || !agent.url) return false;
  const type = agent.authorization_type;
  if (type === "property_ids") return asStringArray(agent.property_ids).length > 0;
  if (type === "property_tags") return asStringArray(agent.property_tags).length > 0;
  if (type === "inline_properties") return asArray(agent.properties).length > 0;
  if (type === "publisher_properties") return asArray(agent.publisher_properties).length > 0;
  if (type === "signal_ids") return asStringArray(agent.signal_ids).length > 0;
  if (type === "signal_tags") return asStringArray(agent.signal_tags).length > 0;
  return false;
}

function adagentsSignalsHint(file: FetchedText): string | undefined {
  const doc = parseObject(file.body);
  if (!doc) return undefined;
  const signals = asArray(doc.signals);
  if (!signals.length) return undefined;
  const withCatalog = signals.filter((signal) => typeof signal.catalog_url === "string" && signal.catalog_url);
  if (withCatalog.length) return `${signals.length} adagents signals (${withCatalog.length} with catalog_url)`;
  return `${signals.length} adagents signal declaration${signals.length === 1 ? "" : "s"}`;
}

function adagentsCatalogHint(file: FetchedText): string[] {
  const doc = parseObject(file.body);
  if (!doc) return [];
  const out: string[] = [];
  const placements = asArray(doc.placements);
  const formats = asArray(doc.formats);
  const collections = asArray(doc.collections);
  if (placements.length) out.push(`${placements.length} adagents placement${placements.length === 1 ? "" : "s"}`);
  if (formats.length) out.push(`${formats.length} adagents format${formats.length === 1 ? "" : "s"}`);
  if (collections.length) out.push(`${collections.length} adagents collection${collections.length === 1 ? "" : "s"}`);
  return out;
}

function answerFrom(checks: AgenticCheckResult[]): AgenticAnswer {
  const adagents = checks.find((check) => check.id === "adagents");
  const catalog = checks.find((check) => check.id === "product_catalog");
  if (adagents?.status === "pass" && catalog?.status === "pass") return "yes";
  if (checks.some((check) => check.status !== "fail")) return "partial";
  return "no";
}

function summarize(answer: AgenticAnswer, visible: string[], invisible: string[]): string {
  if (answer === "yes") {
    return `Yes — a buyer agent can find authorized sellers and something to buy. Visible: ${visible.join("; ") || "none"}.`;
  }
  if (answer === "partial") {
    return `Partially — a buyer agent can see some signals but cannot complete a buy. Missing: ${invisible.join("; ") || "none"}.`;
  }
  return `No — a buyer agent cannot find a way to buy this publisher. Missing: ${invisible.join("; ") || "all four agent-facing surfaces"}.`;
}

function describeFetchError(error: string | undefined): string {
  const text = error ?? "";
  if (/ENOTFOUND|EAI_AGAIN/i.test(text)) return "the domain name did not resolve";
  if (/timeout|ETIMEDOUT/i.test(text)) return "the request timed out";
  if (/ECONNREFUSED/i.test(text)) return "the connection was refused";
  if (/cert|ssl|tls/i.test(text)) return "the HTTPS certificate was rejected";
  return "no HTTP response";
}

function parseObject(body: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(body);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
  return undefined;
}

function asArray(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry) => entry && typeof entry === "object" && !Array.isArray(entry)) as Record<string, unknown>[];
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function isHtml(file: FetchedText): boolean {
  const type = file.contentType.toLowerCase();
  if (type.includes("text/html") || type.includes("application/xhtml")) return true;
  const start = file.body.trim().slice(0, 200).toLowerCase();
  return start.startsWith("<!doctype html") || start.startsWith("<html");
}

function looksLikeJson(body: string): boolean {
  const trimmed = body.trim();
  return trimmed.startsWith("{") || trimmed.startsWith("[");
}

function defaultFetchText(timeoutMs = 12_000): (url: string) => Promise<FetchedText> {
  return (url) =>
    new Promise((resolve) => {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch (error) {
        resolve({
          url,
          status: 0,
          contentType: "",
          body: "",
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      if (isUnsafeLiteralHost(parsed.hostname)) {
        resolve({ url, status: 0, contentType: "", body: "", error: "Refusing to contact a private or reserved address." });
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
          timeout: timeoutMs,
          lookup: publicOnlyLookup,
          headers: {
            "user-agent": "Mozilla/5.0 (compatible; SulvoAgenticReadiness/1.0)",
            accept: "application/json,text/html,text/plain,*/*;q=0.8",
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            if (Buffer.concat(chunks).length > 400_000) res.destroy();
          });
          res.on("end", () => {
            resolve({
              url,
              status: res.statusCode || 0,
              contentType: String(res.headers["content-type"] || ""),
              body: Buffer.concat(chunks).toString("utf8"),
            });
          });
        },
      );
      req.on("timeout", () => {
        req.destroy();
        resolve({ url, status: 0, contentType: "", body: "", error: "timeout" });
      });
      req.on("error", (error) => resolve({ url, status: 0, contentType: "", body: "", error: error.message }));
      req.end();
    });
}

const IAB_CONTENT =
  /\bIAB(?:[1-9]\d?(?:-\d+){0,3}|[\s_-]?[Cc]at(?:egory)?)\b|content[-_ ]?taxonomy|iab[-_ ]?(?:content[-_ ]?)?(?:tax|cat)|data-iab|pagecat|contentcat/i;
const IAB_META = /<meta[^>]+(?:name|property)=["'][^"']*(?:iab|content-category|article:section)[^"']*["']/i;
const PPS = /publisher[_\s-]?provided[_\s-]?signals|\bpps\b|googletag\.pubads\(\)\.setPublisherProvidedId|setPublisherProvidedId/i;
const SCHEMA_ABOUT = /"@type"\s*:\s*"(?:DefinedTerm|Thing)"|"about"\s*:|"genre"\s*:|"keywords"\s*:/i;
const JSON_LD_TYPE = /"@type"\s*:/i;
const SCHEMA_AUDIENCE = /"@type"\s*:\s*"(?:Audience|PeopleAudience|BusinessAudience|EducationalAudience)"|itemtype=["'][^"']*schema\.org\/(?:Audience|PeopleAudience)/i;
const DATA_LAYER_AUDIENCE = /dataLayer[\s\S]{0,400}(?:audience|segment|cohort)|"audienceSegments?"\s*:/i;
const SCHEMA_PRODUCT = /"@type"\s*:\s*"(?:Product|Offer|AggregateOffer|ProductGroup)"|itemtype=["'][^"']*schema\.org\/(?:Product|Offer)/i;
const OG_PRODUCT = /property=["']og:type["'][^>]+content=["']product["']|content=["']product["'][^>]+property=["']og:type["']/i;
