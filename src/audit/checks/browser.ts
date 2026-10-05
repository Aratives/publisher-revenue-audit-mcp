import { writeArtifact } from "../artifacts.js";
import { fetchPublicResource } from "../http.js";
import { UnsafeTargetError, type PublicDnsRecord } from "../domain.js";
import { createAbortError, isAbortError, throwIfAborted } from "../../client/responseBody.js";
import type { CheckRun, RevenueAuditArtifact, RevenueAuditFinding } from "../types.js";
import {
  PREBID_PROBE_AUCTION_WAIT_MS,
  PREBID_PROBE_POLL_MS,
  PREBID_PROBE_WAIT_MS,
  emptyPrebidRuntimeSignals,
  prebidBidderLabel,
  prebidRuntimeCheck,
  prebidRuntimeFindings,
  readPrebidRuntimeInPage,
} from "./prebidRuntime.js";

export interface BrowserDiagnosticsOptions {
  domain: string;
  includeScreenshots?: boolean;
  artifactsDir?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface BrowserDiagnosticsResult {
  findings: RevenueAuditFinding[];
  checks: CheckRun[];
  artifacts: RevenueAuditArtifact[];
}

interface RenderedSignals {
  url: string;
  title: string;
  slotCount: number;
  visibleSlotCount: number;
  collapsedSlotCount: number;
  aboveFoldSlotCount: number;
  stickySlotCount: number;
  cmpApiDetected: boolean;
  gptSlotCount: number;
  unloadSignalCount: number;
}

interface BrowserAdSignal {
  provider: string;
  category: string;
}

interface ProviderReviewSignal {
  provider: string;
  reason: string;
  action: string;
}

const DEFAULT_BROWSER_TIMEOUT_MS = Number(process.env.AUDIT_BROWSER_TIMEOUT_MS || 30000);

export async function runBrowserDiagnostics(
  homepageUrl: string,
  options: BrowserDiagnosticsOptions,
): Promise<BrowserDiagnosticsResult> {
  const findings: RevenueAuditFinding[] = [];
  const checks: CheckRun[] = [];
  const artifacts: RevenueAuditArtifact[] = [];
  const timeoutMs = options.timeoutMs ?? DEFAULT_BROWSER_TIMEOUT_MS;

  let browser: Awaited<ReturnType<(typeof import("playwright"))["chromium"]["launch"]>> | undefined;
  const onAbort = () => {
    void browser?.close().catch(() => undefined);
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    throwIfAborted(options.signal);
    const { chromium } = await import("playwright");
    browser = await chromium.launch({ headless: true });
    throwIfAborted(options.signal);
    const context = await browser.newContext({
      viewport: { width: 1365, height: 768 },
      userAgent: "publisher-public-revenue-screen-mcp/0.1 live-browser-diagnostics",
      serviceWorkers: "block",
    });
    const unsafeBlockedHosts = new Set<string>();
    const disabledWebSocketHosts = new Set<string>();
    const resourceFetchFailures = new Set<string>();
    const blockedNonGetHosts = new Set<string>();
    const adRequests = new Set<string>();
    const observedRequestUrls = new Set<string>();
    const failedAdRequests: BrowserAdSignal[] = [];
    const failingAdResponses: BrowserAdSignal[] = [];
    const consoleErrors: BrowserAdSignal[] = [];
    const dnsCache = new Map<string, PublicDnsRecord[]>();
    // Aggregate proxy budget. The per-resource cap (maxBytes below) bounds any single
    // fetch, but nothing bounded the TOTAL number of proxied requests or cumulative
    // bytes, so a hostile/chatty page could drive many ~1.5MB fetches within the
    // navigation window. Cap both and abort further requests once either is hit.
    const MAX_PROXIED_REQUESTS = 400;
    const MAX_PROXIED_BYTES = 100_000_000;
    let proxiedRequestCount = 0;
    let proxiedByteTotal = 0;
    let proxyBudgetExceeded = false;

    await context.routeWebSocket(/.*/, async (webSocket) => {
      recordHost(disabledWebSocketHosts, webSocket.url());
      await webSocket
        .close({
          code: 1008,
          reason: "WebSocket connections are disabled during guarded browser diagnostics.",
        })
        .catch(() => undefined);
    });

    await context.route("**/*", async (route) => {
      const requestUrl = route.request().url();
      const method = route.request().method().toUpperCase();
      if (!["GET", "HEAD"].includes(method)) {
        recordHost(blockedNonGetHosts, requestUrl);
        await route.abort();
        return;
      }
      if (/^(data|blob|about|chrome|devtools):/i.test(requestUrl)) {
        await route.continue();
        return;
      }
      try {
        throwIfAborted(options.signal);
        if (proxiedRequestCount >= MAX_PROXIED_REQUESTS || proxiedByteTotal >= MAX_PROXIED_BYTES) {
          proxyBudgetExceeded = true;
          await route.abort();
          return;
        }
        proxiedRequestCount += 1;
        const resource = await fetchPublicResource(requestUrl, {
          timeoutMs,
          maxBytes: 1_500_000,
          maxRedirects: 3,
          userAgent: "publisher-public-revenue-screen-mcp/0.1 browser-safe-resource-fetch",
          dnsCache,
          signal: options.signal,
        });
        const body = Buffer.from(resource.body);
        proxiedByteTotal += body.byteLength;
        await route.fulfill({
          status: resource.status,
          headers: resource.headers,
          body,
        });
      } catch (error) {
        if (isAbortError(error) || options.signal?.aborted) throw createAbortError();
        recordHost(error instanceof UnsafeTargetError ? unsafeBlockedHosts : resourceFetchFailures, requestUrl);
        await route.abort();
      }
    });

    const page = await context.newPage();

    page.on("console", (message) => {
      if (message.type() === "error" && isAdRelatedConsoleMessage(message.text())) {
        consoleErrors.push({
          provider: identifyAdProvider(message.text()),
          category: classifyBrowserSignal(message.text()),
        });
      }
    });
    page.on("request", (request) => {
      observedRequestUrls.add(request.url());
      if (isAdLikeUrl(request.url())) adRequests.add(clipUrl(request.url()));
    });
    page.on("requestfailed", (request) => {
      if (isAdLikeUrl(request.url())) {
        failedAdRequests.push({
          provider: identifyAdProvider(request.url()),
          category: classifyBrowserSignal(request.failure()?.errorText || "failed request"),
        });
      }
    });
    page.on("response", (response) => {
      if (isAdLikeUrl(response.url()) && response.status() >= 400) {
        failingAdResponses.push({
          provider: identifyAdProvider(response.url()),
          category: `HTTP ${response.status()}`,
        });
      }
    });

    throwIfAborted(options.signal);
    const response = await page.goto(homepageUrl, {
      waitUntil: "networkidle",
      timeout: timeoutMs,
    });
    throwIfAborted(options.signal);
    const finalStatus = response?.status() ?? 0;
    checks.push({
      name: "live browser render",
      status: finalStatus >= 200 && finalStatus < 400 ? "pass" : "warn",
      evidence: `Rendered ${page.url()} with HTTP ${finalStatus || "unknown"}.`,
    });

    const rendered = await page.evaluate<RenderedSignals>(() => {
      const selectors = [
        '[id^="div-gpt-ad"]',
        '[id*="ad-"]',
        '[id*="_ad"]',
        '[class^="ad-"]',
        '[class*=" ad-"]',
        '[class*="_ad"]',
        "ins.adsbygoogle",
        "[data-ad-slot]",
        "[data-google-query-id]",
      ];
      const seen = new Set<Element>();
      for (const selector of selectors) {
        for (const node of Array.from(document.querySelectorAll(selector))) seen.add(node);
      }
      const nodes = Array.from(seen).slice(0, 100);
      const viewportHeight = window.innerHeight || 768;
      const slotSummaries = nodes.map((node) => {
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        const visible =
          rect.width >= 1 &&
          rect.height >= 1 &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          style.opacity !== "0";
        return {
          visible,
          collapsed: rect.width < 2 || rect.height < 2 || style.display === "none",
          aboveFold: rect.top < viewportHeight,
          sticky: style.position === "fixed" || style.position === "sticky",
        };
      });
      const w = window as unknown as {
        __tcfapi?: unknown;
        __uspapi?: unknown;
        __gpp?: unknown;
        googletag?: { pubads?: () => { getSlots?: () => unknown[] } };
      };
      let gptSlotCount = 0;
      try {
        gptSlotCount = w.googletag?.pubads?.().getSlots?.().length ?? 0;
      } catch {
        gptSlotCount = 0;
      }

      const unloadAttributeCount = document.querySelectorAll("[onunload], [onbeforeunload]").length;
      const unloadSignalCount =
        unloadAttributeCount +
        (typeof window.onunload === "function" ? 1 : 0) +
        (typeof window.onbeforeunload === "function" ? 1 : 0);

      return {
        url: window.location.href,
        title: document.title || "",
        slotCount: nodes.length,
        visibleSlotCount: slotSummaries.filter((slot) => slot.visible).length,
        collapsedSlotCount: slotSummaries.filter((slot) => slot.collapsed).length,
        aboveFoldSlotCount: slotSummaries.filter((slot) => slot.aboveFold).length,
        stickySlotCount: slotSummaries.filter((slot) => slot.sticky).length,
        cmpApiDetected: Boolean(w.__tcfapi || w.__uspapi || w.__gpp),
        gptSlotCount,
        unloadSignalCount,
      };
    });

    let prebidSignals = emptyPrebidRuntimeSignals();
    try {
      throwIfAborted(options.signal);
      prebidSignals = await page.evaluate(readPrebidRuntimeInPage, {
        waitMs: PREBID_PROBE_WAIT_MS,
        auctionWaitMs: PREBID_PROBE_AUCTION_WAIT_MS,
        pollMs: PREBID_PROBE_POLL_MS,
      });
    } catch (error) {
      if (isAbortError(error) || options.signal?.aborted) throw createAbortError();
      prebidSignals = emptyPrebidRuntimeSignals(error instanceof Error ? error.message : String(error));
    }
    findings.push(...prebidRuntimeFindings(prebidSignals, "homepage"));
    checks.push(prebidRuntimeCheck(prebidSignals));

    findings.push(renderedSlotFinding(rendered));
    findings.push(adRequestFinding(adRequests.size, failedAdRequests, failingAdResponses));
    findings.push(consoleFinding(consoleErrors));
    const providerReviewSignals = collectProviderReviewSignals([...observedRequestUrls]);
    findings.push(...providerReviewSignals.map(providerPrivacyReviewFinding));
    findings.push(cmpRuntimeFinding(rendered.cmpApiDetected));
    findings.push(bfcacheFinding(rendered.unloadSignalCount));

    checks.push({
      name: "rendered ad slot inventory",
      status: rendered.slotCount > 0 || rendered.gptSlotCount > 0 ? "info" : "manual_review",
      evidence: `${rendered.slotCount} ad-like DOM node(s), ${rendered.gptSlotCount} GPT runtime slot(s), ${rendered.visibleSlotCount} visible slot(s), ${rendered.collapsedSlotCount} collapsed slot(s).`,
    });
    checks.push({
      name:
        failedAdRequests.length + failingAdResponses.length > 0
          ? "live ad provider request errors"
          : "live ad request sample",
      status: adRequests.size > 0 ? "info" : "manual_review",
      evidence: `${adRequests.size} ad-like request URL(s), ${failedAdRequests.length} failed request(s), ${failingAdResponses.length} HTTP error response(s).${providerSummaryFromUrls([...adRequests])}`,
    });
    checks.push({
      name: "browser console sample",
      status: consoleErrors.length > 0 ? "warn" : "pass",
      evidence:
        consoleErrors.length > 0
          ? `${consoleErrors.length} ad-related console error signal(s).${providerSummaryFromSignals(consoleErrors)}`
          : "No console errors were observed during the browser sample.",
    });
    checks.push({
      name: "ad provider privacy review signals",
      status: providerReviewSignals.length > 0 ? "manual_review" : "pass",
      evidence:
        providerReviewSignals.length > 0
          ? providerReviewSignals.map((signal) => `${signal.provider}: ${signal.action}`).join(" ")
          : "No watched ad-provider privacy review signals were observed during the browser sample.",
    });
    checks.push({
      name: "browser SSRF guard",
      status: unsafeBlockedHosts.size > 0 ? "warn" : "pass",
      evidence:
        unsafeBlockedHosts.size > 0
          ? `Blocked private/local or unsafe browser request host(s): ${Array.from(unsafeBlockedHosts).slice(0, 8).join(", ")}.`
          : "No private/local browser request hosts were blocked.",
    });
    if (disabledWebSocketHosts.size > 0) {
      checks.push({
        name: "browser WebSocket policy",
        status: "info",
        evidence: `Closed WebSocket connection(s) during guarded diagnostics: ${Array.from(disabledWebSocketHosts).slice(0, 8).join(", ")}.`,
      });
    }
    if (blockedNonGetHosts.size > 0) {
      checks.push({
        name: "browser non-GET request policy",
        status: "info",
        evidence: `Blocked non-GET/HEAD browser request host(s) during guarded diagnostics: ${Array.from(blockedNonGetHosts).slice(0, 8).join(", ")}.`,
      });
    }
    if (resourceFetchFailures.size > 0) {
      checks.push({
        name: "browser guarded resource fetch failures",
        status: "manual_review",
        evidence: `Resource host(s) could not be fetched through the guarded browser proxy: ${Array.from(resourceFetchFailures).slice(0, 8).join(", ")}.`,
      });
    }
    if (proxyBudgetExceeded) {
      checks.push({
        name: "browser guarded resource budget",
        status: "info",
        evidence: `Stopped proxying further subresources after reaching the guard budget (${MAX_PROXIED_REQUESTS} requests or ${MAX_PROXIED_BYTES} bytes); the page is unusually resource-heavy.`,
      });
    }

    if (options.includeScreenshots) {
      try {
        const screenshot = await page.screenshot({ fullPage: true, type: "png" });
        artifacts.push(
          await writeArtifact({
            artifactsDir: options.artifactsDir,
            domain: options.domain,
            name: "homepage-browser-render",
            extension: "png",
            mimeType: "image/png",
            description: "Full-page homepage render captured during live browser diagnostics.",
            type: "screenshot",
            body: screenshot,
          }),
        );
      } catch (error) {
        if (isAbortError(error) || options.signal?.aborted) throw createAbortError();
        checks.push({
          name: "browser screenshot artifact",
          status: "manual_review",
          evidence: error instanceof Error ? error.message : String(error),
        });
      }
    }

    await context.close();
  } catch (error) {
    if (isAbortError(error) || options.signal?.aborted) throw createAbortError();
    const message = error instanceof Error ? error.message : String(error);
    findings.push({
      status: "manual_review",
      title: "Live browser diagnostics unavailable",
      evidence: safeBrowserError(message),
      impact: "Static HTML can miss dynamically injected ads, consent sequencing, lazy-loaded slots, and runtime request failures.",
      recommendation: "Install Chromium with `npx playwright install chromium` and rerun with enableBrowser=true.",
      confidence: "high",
    });
    checks.push({
      name: "live browser diagnostics",
      status: "manual_review",
      evidence: safeBrowserError(message),
    });
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    await browser?.close().catch(() => undefined);
  }

  return { findings, checks, artifacts };
}

function renderedSlotFinding(rendered: RenderedSignals): RevenueAuditFinding {
  if (rendered.slotCount === 0 && rendered.gptSlotCount === 0) {
    return {
      status: "manual_review",
      title: "Rendered ad slot inventory",
      evidence: "No ad-like DOM nodes or GPT runtime slots were observed in the live browser sample.",
      impact: "A page with no rendered inventory may be under-monetized, blocked by consent, or relying on late injection outside the sample window.",
      recommendation: "Validate article templates, consent state, lazy-load thresholds, and ad-server slot reporting.",
      confidence: "medium",
    };
  }

  const collapseRate = rendered.slotCount > 0 ? rendered.collapsedSlotCount / rendered.slotCount : 0;
  return {
    status: collapseRate > 0.35 ? "warn" : "info",
    title: "Rendered ad slot inventory",
    evidence: `${rendered.slotCount} ad-like DOM node(s), ${rendered.gptSlotCount} GPT runtime slot(s), ${rendered.visibleSlotCount} visible, ${rendered.aboveFoldSlotCount} above-fold, ${rendered.stickySlotCount} sticky/fixed, ${rendered.collapsedSlotCount} collapsed.`,
    impact:
      collapseRate > 0.35
        ? "A high collapsed-slot share can indicate fill, lazy-load, sizing, or wrapper timing problems that reduce monetizable opportunities."
        : "Rendered slot inventory was visible enough to support deeper slot-family validation.",
    recommendation: "Compare rendered slot counts and families with GAM impressions, fill, Active View, and revenue per session by template.",
    confidence: "medium",
  };
}

function adRequestFinding(
  adRequestCount: number,
  failedAdRequests: BrowserAdSignal[],
  failingAdResponses: BrowserAdSignal[],
): RevenueAuditFinding {
  if (adRequestCount === 0) {
    return {
      status: "manual_review",
      title: "Live ad request sample",
      evidence: "No common ad-network request URLs were observed during the live browser sample.",
      impact: "No visible demand calls can point to consent gating, script blocking, tag-manager delay, or a non-ad-supported template.",
      recommendation: "Run a first-party browser test by geography/device and compare request timing with ad-server reporting.",
      confidence: "medium",
    };
  }

  const failureCount = failedAdRequests.length + failingAdResponses.length;
  const providerSummary = providerSummaryFromSignals([...failedAdRequests, ...failingAdResponses]);
  return {
    status: failureCount > 0 ? "warn" : "info",
    title: failureCount > 0 ? "Live ad provider request errors" : "Live ad request sample",
    evidence:
      failureCount > 0
        ? `${adRequestCount} ad-like request URL(s) observed. ${failureCount} provider request failure or HTTP error signal(s).${providerSummary}`
        : `${adRequestCount} ad-like request URL(s) observed. No provider request failure or HTTP error signals were observed.${providerSummary}`,
    impact:
      failureCount > 0
        ? "Failed monetization requests can reduce fill, measurement quality, or bidder participation."
        : "The browser sample observed monetization calls without obvious request-level failures.",
    recommendation: "Inspect blocked/erroring requests by bidder, consent mode, and device before changing template layout.",
    confidence: "medium",
  };
}

function consoleFinding(consoleErrors: BrowserAdSignal[]): RevenueAuditFinding {
  if (consoleErrors.length === 0) {
    return {
      status: "pass",
      title: "Live browser console errors",
      evidence: "No console errors were observed during the browser sample.",
      impact: "No obvious runtime JavaScript failure signal was observed.",
      recommendation: "Continue monitoring console/network health on high-traffic templates after deploys.",
      confidence: "medium",
    };
  }
  return {
    status: "warn",
    title: "Live browser console errors",
    evidence: `${consoleErrors.length} ad-related console error signal(s).${providerSummaryFromSignals(consoleErrors)}`,
    impact: "Runtime JavaScript errors can interrupt consent, header bidding, ad rendering, analytics, or lazy loading.",
    recommendation: "Triage console errors that occur before consent and ad request sequencing completes.",
    confidence: "medium",
  };
}

function providerPrivacyReviewFinding(signal: ProviderReviewSignal): RevenueAuditFinding {
  return {
    status: "manual_review",
    title: `Ad provider privacy review: ${signal.provider}`,
    evidence: `${signal.provider} was observed in rendered browser network activity. ${signal.reason}`,
    impact:
      "A provider can be technically active while still requiring privacy, consent, or vendor-governance confirmation before a publisher treats it as approved.",
    recommendation: signal.action,
    confidence: "medium",
  };
}

function cmpRuntimeFinding(cmpApiDetected: boolean): RevenueAuditFinding {
  return {
    status: cmpApiDetected ? "pass" : "manual_review",
    title: "Runtime consent APIs",
    evidence: cmpApiDetected
      ? "A TCF, USP, or GPP API was present in the rendered browser context."
      : "No TCF, USP, or GPP API was present in the rendered browser context.",
    impact: cmpApiDetected
      ? "Runtime consent infrastructure was visible in the sampled browser state."
      : "Regulated traffic may lose addressability or create compliance risk if consent APIs are unavailable before auctions.",
    recommendation: "Validate true first-visit behavior in regulated geographies and confirm ad requests carry the expected privacy strings.",
    confidence: "medium",
  };
}

function bfcacheFinding(unloadSignalCount: number): RevenueAuditFinding {
  return {
    status: unloadSignalCount > 0 ? "warn" : "info",
    title: "bfcache eligibility signals",
    evidence:
      unloadSignalCount > 0
        ? `${unloadSignalCount} unload or beforeunload signal(s) were visible in the rendered page.`
        : "No unload or beforeunload handler signal was visible in the rendered page.",
    impact:
      unloadSignalCount > 0
        ? "Unload handlers can make pages ineligible for bfcache, slowing back/forward navigation and reducing session depth."
        : "No obvious bfcache-blocking unload signal was observed.",
    recommendation: "Use Chrome DevTools or PageSpeed bfcache diagnostics to confirm eligibility across article templates.",
    confidence: "low",
  };
}

function isAdLikeUrl(url: string): boolean {
  return (
    identifyAdProvider(url) !== "Unknown ad provider" ||
    /doubleclick|googlesyndication|googleadservices|adservice|adsystem|prebid|rubicon|openx|pubmatic|indexexchange|casalemedia|lijit|sovrn|adnxs|criteo|taboola|outbrain|amazon-adsystem|mediavine|monetizemore|pubguru/i.test(
      url,
    )
  );
}

function clipUrl(value: string): string {
  try {
    const url = new URL(value);
    return `${url.hostname}${url.pathname}`.slice(0, 180);
  } catch {
    return clip(value);
  }
}

function clip(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 220);
}

function safeBrowserError(value: string): string {
  return clip(value).replace(/[A-Z]:\\[^ ]+/gi, "[local path]");
}

function recordHost(hosts: Set<string>, requestUrl: string): void {
  try {
    hosts.add(new URL(requestUrl).hostname);
  } catch {
    hosts.add("invalid-url");
  }
}

const AD_PROVIDER_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  { name: "Eskimi", pattern: /(?:^|\/\/|[.-])eskimi\.com|ttr-[a-z0-9-]+\.eskimi\.com/i },
  { name: "Google Ad Manager", pattern: /securepubads\.g\.doubleclick\.net|googletag|gampad/i },
  { name: "Google Ads / AdSense", pattern: /pagead2\.googlesyndication\.com|googleads\.g\.doubleclick\.net|adsbygoogle/i },
  { name: "Prebid.js", pattern: /\/prebidjs(?:[/?#]|$)|\bprebid\b|pbjs/i },
  { name: "Amazon Ads", pattern: /amazon-adsystem\.com|aps\.amazon|apstag/i },
  { name: "Magnite / Rubicon", pattern: /rubiconproject\.com|magnite/i },
  { name: "Index Exchange", pattern: /indexexchange\.com|casalemedia\.com/i },
  { name: "OpenX", pattern: /openx\.net|openx/i },
  { name: "PubMatic", pattern: /pubmatic\.com|pubmatic/i },
  { name: "Criteo", pattern: /criteo\.com|criteo\.net|criteo/i },
  { name: "Xandr / AppNexus", pattern: /adnxs\.com|appnexus/i },
  { name: "OneTag", pattern: /onetag-sys\.com|onetag/i },
  { name: "Sovrn", pattern: /sovrn\.com|lijit\.com|sovrn|lijit/i },
  { name: "Taboola", pattern: /taboola\.com|taboola/i },
  { name: "Outbrain", pattern: /outbrain\.com|outbrain/i },
  { name: "Media.net", pattern: /media\.net|medianet/i },
  { name: "Ezoic", pattern: /ezoic|ezojs\.com|ez-ad-unit/i },
  { name: "Mediavine", pattern: /scripts\.mediavine\.com|mediavine/i },
  { name: "MonetizeMore / PubGuru", pattern: /monetizemore|pubguru/i },
  { name: "Raptive / AdThrive", pattern: /raptive|adthrive|cafemedia/i },
  { name: "Playwire", pattern: /playwire|cdn\.playwire\.com|pw-ampad/i },
  { name: "Freestar", pattern: /freestar|a\.pub\.network/i },
  { name: "Snigel", pattern: /snigel|cdn\.snigelweb\.com/i },
  { name: "Setupad", pattern: /setupad|stpd\.cloud/i },
];

const PROVIDER_REVIEW_SIGNALS: ProviderReviewSignal[] = [
  {
    provider: "Eskimi",
    reason: "Recent public reporting has caused publishers to review whether this provider remains intentionally enabled.",
    action: "Confirm Eskimi is intentionally enabled, consent-gated, and approved by the publisher privacy/vendor review process.",
  },
];

export function identifyAdProvider(...values: string[]): string {
  const combined = values.filter(Boolean).join(" ");
  const prebidBidder = prebidBidderLabel(combined);
  if (prebidBidder) return prebidBidder;
  for (const provider of AD_PROVIDER_PATTERNS) {
    if (provider.pattern.test(combined)) return provider.name;
  }
  return "Unknown ad provider";
}

function isAdRelatedConsoleMessage(value: string): boolean {
  return /googletag|gpt\.|\bgpt\b|prebid|pbjs|adsbygoogle|securepubads|gampad|googleads|mediavine|monetizemore|pubguru|freestar|ezoic|ad.?slot|ad.?request|CORS|blocked|refused|net::ERR_|Failed to load resource/i.test(
    value,
  );
}

function classifyBrowserSignal(value: string): string {
  if (/CORS|blocked|refused|net::ERR_|Failed to load resource|ORB/i.test(value)) return "blocked or failed ad resource";
  if (/HTTP\s*5\d\d|\b5\d\d\b|timeout|ERR_TIMED_OUT/i.test(value)) return "provider HTTP or timeout error";
  if (/TypeError|ReferenceError|Cannot read|undefined|is not a function|Uncaught/i.test(value)) return "ad-related JavaScript exception";
  return "ad-serving browser signal";
}

function providerSummaryFromSignals(signals: BrowserAdSignal[]): string {
  if (signals.length === 0) return "";
  const counts = new Map<string, number>();
  for (const signal of signals) {
    const key = signal.provider === "Unknown ad provider" ? signal.category : `${signal.provider} ${signal.category}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const summary = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([label, count]) => `${label} (${count})`)
    .join("; ");
  return summary ? ` Provider/signals: ${summary}.` : "";
}

function providerSummaryFromUrls(urls: string[]): string {
  const signals = urls
    .map((url) => identifyAdProvider(url))
    .filter((provider) => provider !== "Unknown ad provider")
    .map((provider) => ({ provider, category: "request observed" }));
  return providerSummaryFromSignals(signals);
}

function collectProviderReviewSignals(urls: string[]): ProviderReviewSignal[] {
  return PROVIDER_REVIEW_SIGNALS.filter((signal) => {
    const pattern = AD_PROVIDER_PATTERNS.find((provider) => provider.name === signal.provider)?.pattern;
    return pattern ? urls.some((url) => pattern.test(url)) : false;
  });
}
