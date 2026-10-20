import type { CheckRun, RevenueAuditFinding } from "../types.js";
import {
  ResponseBodyLimitError,
  createAbortError,
  isAbortError,
  linkAbortSignal,
  throwIfAborted,
} from "../../client/responseBody.js";

export interface PageSpeedOptions {
  strategy?: "mobile" | "desktop";
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface PageSpeedAttribution {
  lcpText: string;
  shiftText: string;
  thirdPartyText: string;
  performanceScore?: number;
  lcpScore?: number | null;
  clsScore?: number | null;
  inpScore?: number | null;
  tbtScore?: number | null;
}

export interface PageSpeedResult {
  findings: RevenueAuditFinding[];
  checks: CheckRun[];
  attribution?: PageSpeedAttribution;
}

interface PageSpeedApiResponse {
  lighthouseResult?: {
    categories?: {
      performance?: { score?: number };
    };
    audits?: Record<string, { score?: number | null; displayValue?: string; numericValue?: number; title?: string }>;
  };
  loadingExperience?: {
    metrics?: Record<string, { percentile?: number; category?: string }>;
  };
  error?: {
    message?: string;
  };
}

const DEFAULT_PAGESPEED_TIMEOUT_MS = Number(process.env.AUDIT_PAGESPEED_TIMEOUT_MS || 60000);
const DEFAULT_PAGESPEED_MAX_BYTES = Number(process.env.AUDIT_PAGESPEED_MAX_BYTES || 10_000_000);

export async function runPageSpeedDiagnostics(url: string, options: PageSpeedOptions = {}): Promise<PageSpeedResult> {
  const strategy = options.strategy || "mobile";
  const timeoutMs = options.timeoutMs ?? DEFAULT_PAGESPEED_TIMEOUT_MS;
  const requestUrl = new URL("https://www.googleapis.com/pagespeedonline/v5/runPagespeed");
  requestUrl.searchParams.set("url", url);
  requestUrl.searchParams.set("strategy", strategy);
  requestUrl.searchParams.set("category", "performance");
  if (process.env.PAGESPEED_API_KEY) requestUrl.searchParams.set("key", process.env.PAGESPEED_API_KEY);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const removeAbortListener = linkAbortSignal(options.signal, () => controller.abort());
  try {
    throwIfAborted(options.signal);
    const response = await fetch(requestUrl, { signal: controller.signal });
    const body = await readPageSpeedJson(response, options.signal, controller.signal);
    if (!response.ok || body.error) {
      const message = body.error?.message || `PageSpeed API returned HTTP ${response.status}.`;
      return unavailableResult(message);
    }
    return interpretPageSpeed(body, strategy);
  } catch (error) {
    if (options.signal?.aborted && isAbortError(error)) throw error;
    return unavailableResult(error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timeout);
    removeAbortListener?.();
  }
}

async function readPageSpeedJson(
  response: Response,
  parentSignal: AbortSignal | undefined,
  requestSignal: AbortSignal,
): Promise<PageSpeedApiResponse> {
  try {
    const text = await readResponseText(response, requestSignal, DEFAULT_PAGESPEED_MAX_BYTES);
    if (!text.trim()) return {};
    try {
      return JSON.parse(text) as PageSpeedApiResponse;
    } catch {
      return {};
    }
  } catch (error) {
    // Surface an oversized body as a diagnostics failure (handled upstream as
    // unavailableResult) rather than silently treating it as an empty response.
    if (error instanceof ResponseBodyLimitError) throw error;
    if (parentSignal?.aborted && isAbortError(error)) throw error;
    if (requestSignal.aborted && isAbortError(error)) throw error;
    return {};
  }
}

async function readResponseText(response: Response, signal: AbortSignal, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await readChunk(reader, signal);
    if (done) break;
    if (!value) continue;
    const buffer = Buffer.from(value);
    total += buffer.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ResponseBodyLimitError(`PageSpeed response exceeded ${maxBytes} bytes.`);
    }
    chunks.push(buffer);
  }

  return Buffer.concat(chunks, total).toString("utf8");
}

async function readChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal.aborted) {
    await reader.cancel().catch(() => undefined);
    throw createAbortError();
  }

  let removeAbortListener: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    const onAbort = () => {
      void reader.cancel().catch(() => undefined);
      reject(createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    removeAbortListener = () => signal.removeEventListener("abort", onAbort);
  });

  try {
    const result = await Promise.race([reader.read(), aborted]);
    if (signal.aborted) throw createAbortError();
    return result;
  } finally {
    removeAbortListener?.();
  }
}

function interpretPageSpeed(body: PageSpeedApiResponse, strategy: "mobile" | "desktop"): PageSpeedResult {
  const audits = body.lighthouseResult?.audits || {};
  const performanceScore = body.lighthouseResult?.categories?.performance?.score;
  const lcp = audits["largest-contentful-paint"];
  const cls = audits["cumulative-layout-shift"];
  const tbt = audits["total-blocking-time"];
  const bfcache = audits["bf-cache"];
  const fieldMetrics = body.loadingExperience?.metrics || {};

  const findings: RevenueAuditFinding[] = [
    {
      status: performanceStatus(performanceScore),
      title: `PageSpeed performance (${strategy})`,
      evidence: [
        performanceScore === undefined ? "Performance score unavailable" : `Performance score ${Math.round(performanceScore * 100)}/100`,
        lcp?.displayValue ? `LCP ${lcp.displayValue}` : "",
        cls?.displayValue ? `CLS ${cls.displayValue}` : "",
        tbt?.displayValue ? `TBT ${tbt.displayValue}` : "",
      ]
        .filter(Boolean)
        .join("; "),
      impact:
        performanceScore !== undefined && performanceScore < 0.5
          ? "Slow pages can reduce scroll depth, viewability, auction time, and monetizable session opportunities."
          : "Performance should be interpreted with monetized depth and viewability, not as an isolated score.",
      recommendation: "Validate LCP, CLS, TBT, INP, ad lazy-load thresholds, and request timing by device/template.",
      confidence: "medium",
    },
    {
      status: bfcache?.score === 1 ? "pass" : bfcache ? "warn" : "manual_review",
      title: "PageSpeed bfcache diagnostic",
      evidence: bfcache?.displayValue || bfcache?.title || "PageSpeed did not return a bfcache audit result.",
      impact:
        bfcache?.score === 1
          ? "The sampled page did not show an obvious PageSpeed bfcache failure."
          : "bfcache failures can slow back/forward navigation and reduce pageviews per session.",
      recommendation: "Review PageSpeed bfcache diagnostics and remove unload handlers or cache blockers where practical.",
      confidence: "medium",
    },
  ];

  const fieldSummary = summarizeFieldMetrics(fieldMetrics);
  const checks: CheckRun[] = [
    {
      name: `PageSpeed performance (${strategy})`,
      status: performanceStatus(performanceScore),
      evidence:
        performanceScore === undefined
          ? "No Lighthouse performance score returned."
          : `Score ${Math.round(performanceScore * 100)}/100; ${fieldSummary || "field metrics unavailable"}.`,
    },
    {
      name: "Core Web Vitals sample",
      status: fieldSummary ? "info" : "manual_review",
      evidence: fieldSummary || "No CrUX field metrics were returned for this URL.",
    },
    {
      name: "PageSpeed bfcache",
      status: bfcache?.score === 1 ? "pass" : bfcache ? "warn" : "manual_review",
      evidence: bfcache?.displayValue || bfcache?.title || "No bfcache audit result returned.",
    },
  ];

  return { findings, checks, attribution: attributionFromLighthouse(body) };
}

export function attributionFromLighthouse(body: PageSpeedApiResponse): PageSpeedAttribution {
  const audits = (body.lighthouseResult?.audits ?? {}) as Record<string, { score?: number | null } | undefined>;
  const inp = audits["interaction-to-next-paint"];
  return {
    lcpText: auditText(audits["largest-contentful-paint-element"]),
    shiftText: auditText(audits["layout-shifts"]),
    thirdPartyText: [auditText(audits["third-party-summary"]), auditText(audits["bootup-time"]), auditText(audits["render-blocking-resources"])]
      .filter(Boolean)
      .join(" | ")
      .slice(0, 500),
    performanceScore: body.lighthouseResult?.categories?.performance?.score,
    lcpScore: audits["largest-contentful-paint"]?.score,
    clsScore: audits["cumulative-layout-shift"]?.score,
    inpScore: inp?.score,
    tbtScore: audits["total-blocking-time"]?.score,
  };
}

function auditText(audit: unknown): string {
  const parts = collectAuditStrings(audit).slice(0, 12);
  return parts.join(" | ").slice(0, 400);
}

function collectAuditStrings(value: unknown, depth = 0): string[] {
  if (depth > 7 || value == null) return [];
  if (Array.isArray(value)) return value.flatMap((item) => collectAuditStrings(item, depth + 1));
  if (typeof value !== "object") return [];
  const found: string[] = [];
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (["snippet", "url", "nodeLabel", "entity", "name"].includes(key) && typeof child === "string" && child.trim()) {
      found.push(child.replace(/\s+/g, " ").trim().slice(0, 180));
    } else if (child && typeof child === "object" && ["items", "node", "details", "subItems"].includes(key)) {
      found.push(...collectAuditStrings(child, depth + 1));
    }
  }
  return found;
}

function unavailableResult(message: string): PageSpeedResult {
  const safeMessage = message.replace(/[A-Z]:\\[^ ]+/gi, "[local path]").slice(0, 240);
  return {
    findings: [
      {
        status: "manual_review",
        title: "PageSpeed diagnostics unavailable",
        evidence: safeMessage,
        impact: "Without lab and field speed diagnostics, the audit cannot quantify rendering, CLS, INP, or bfcache risk from public data.",
        recommendation: "Rerun with PageSpeed access or validate Core Web Vitals in CrUX, Search Console, and browser lab tooling.",
        confidence: "medium",
      },
    ],
    checks: [
      {
        name: "PageSpeed diagnostics",
        status: "manual_review",
        evidence: safeMessage,
      },
    ],
  };
}

function performanceStatus(score: number | undefined): "pass" | "info" | "warn" | "manual_review" {
  if (score === undefined) return "manual_review";
  if (score < 0.5) return "warn";
  if (score < 0.8) return "info";
  return "pass";
}

function summarizeFieldMetrics(metrics: Record<string, { percentile?: number; category?: string }>): string {
  const parts = [
    metricPart(metrics.LARGEST_CONTENTFUL_PAINT_MS, "field LCP", "ms"),
    metricPart(metrics.INTERACTION_TO_NEXT_PAINT, "field INP", "ms"),
    metricPart(metrics.CUMULATIVE_LAYOUT_SHIFT_SCORE, "field CLS", ""),
  ].filter(Boolean);
  return parts.join("; ");
}

function metricPart(metric: { percentile?: number; category?: string } | undefined, label: string, suffix: string): string {
  if (!metric || metric.percentile === undefined) return "";
  const value = suffix ? `${metric.percentile}${suffix}` : String(metric.percentile / 100);
  return `${label} ${value}${metric.category ? ` (${metric.category.toLowerCase()})` : ""}`;
}
