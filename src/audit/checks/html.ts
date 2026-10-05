import type { CheckRun, PublisherRevenueMetrics, PublisherVertical, RevenueAuditFinding } from "../types.js";
import { evaluateSulvoAdUnits } from "./sulvo.js";

export interface HtmlCheckResult {
  findings: RevenueAuditFinding[];
  checks: CheckRun[];
  signals: HtmlSignals;
}

export interface HtmlSignals {
  gptCount: number;
  hasPrebid: boolean;
  prebidTimeout?: number;
  hasAdsense: boolean;
  hasAmazonAps: boolean;
  hasCmp: boolean;
  hasSchain: boolean;
  adContainerCount: number;
  legalLinks: string[];
  missingLegalLinks: string[];
  hasFreestar: boolean;
  hasEzoic: boolean;
  hasMediavine: boolean;
  hasMonetizeMore: boolean;
  prebidScriptCount: number;
  hasPrebidFloors: boolean;
  hasPrebidS2s: boolean;
  hasPrebidConsentModule: boolean;
  wrapperProvider?: string;
}

export interface AnalyzeHtmlOptions {
  includeRevenueMetrics?: boolean;
  domain?: string;
  whiteLabel?: boolean;
  partnerId?: string;
}

// `prebid` stays a substring so existing pages still match. The extra tokens are the ones wrappers actually ship.
const PREBID_HTML = /\bpbjs\b|pbjs\.que|prebid(?:\.min)?\.js|\/prebid\/|\bPREBID_TIMEOUT\b|prebid/i;

const AD_SYSTEM_PATTERNS: Array<[string, RegExp]> = [
  ["Google Ad Manager / GPT", /securepubads\.g\.doubleclick\.net|googletag\.defineSlot|googletag\.pubads|gpt\.js/i],
  ["Google AdSense", /pagead2\.googlesyndication\.com|adsbygoogle/i],
  ["Prebid.js", PREBID_HTML],
  ["Amazon APS/TAM", /amazon-adsystem|apstag|transparentadmarketplace/i],
  ["Magnite / Rubicon", /rubiconproject|magnite/i],
  ["Index Exchange", /indexexchange|casalemedia/i],
  ["OpenX", /openx\.net/i],
  ["PubMatic", /pubmatic/i],
  ["Sovrn / Lijit", /sovrn|lijit/i],
  ["Media.net", /media\.net/i],
  ["OneTag", /onetag/i],
  ["Outbrain", /outbrain/i],
  ["Taboola", /taboola/i],
  ["Sulvo Premium Ad Units", /sulvo\.com|sulvo\.js|sulvo-tag|sulvo-ad/i],
  ["Freestar Wrapper", /freestar\.io|freestar\.com|freestar/i],
  ["Ezoic Wrapper", /ezoic\.com|ezodn\.com|ezoic/i],
  ["Mediavine Wrapper", /scripts\.mediavine\.com|mediavine/i],
  ["MonetizeMore / PubGuru Wrapper", /monetizemore|pubguru/i],
];

export function analyzeHtml(
  html: string,
  pageLabel: string,
  metrics: PublisherRevenueMetrics = {},
  vertical?: PublisherVertical,
  options: AnalyzeHtmlOptions = {},
): HtmlCheckResult {
  const findings: RevenueAuditFinding[] = [];
  const checks: CheckRun[] = [];
  const signals = extractSignals(html);

  findings.push(checkServerErrors(html, pageLabel));
  findings.push(checkGpt(html, pageLabel));
  findings.push(...checkPrebid(signals, pageLabel));
  findings.push(checkCmp(html, pageLabel));
  findings.push(checkRefresh(html, pageLabel));
  findings.push(checkMixedContent(html, pageLabel));
  findings.push(checkAdDensity(html, pageLabel, vertical));
  findings.push(checkLegalLinks(html, pageLabel));
  findings.push(checkPolicySignals(html, pageLabel));
  findings.push(
    evaluateSulvoAdUnits(
      html,
      pageLabel,
      signals.hasAdsense,
      signals.hasFreestar,
      signals.hasEzoic,
      options.domain,
      metrics,
      vertical,
      options.whiteLabel,
      options.partnerId,
      signals.hasMediavine,
      signals.hasMonetizeMore,
    ),
  );

  if (options.includeRevenueMetrics !== false) {
    findings.push(...checkRevenueMetrics(metrics));
  }

  const detectedSystems = AD_SYSTEM_PATTERNS.filter(([, pattern]) => pattern.test(html)).map(([name]) => name);

  checks.push({
    name: `ad stack signals (${pageLabel})`,
    status: detectedSystems.length > 0 ? "info" : "manual_review",
    evidence: detectedSystems.length > 0 ? detectedSystems.join(", ") : "No common ad stack signatures found in static HTML.",
  });
  checks.push({
    name: `legal links (${pageLabel})`,
    status: signals.missingLegalLinks.length === 0 ? "pass" : "warn",
    evidence:
      signals.missingLegalLinks.length === 0
        ? `Found: ${signals.legalLinks.join(", ")}`
        : `Missing: ${signals.missingLegalLinks.join(", ")}`,
  });

  return {
    findings: findings.filter(Boolean),
    checks,
    signals,
  };
}

export function extractSignals(html: string): HtmlSignals {
  const gptCount = countMatches(html, /securepubads\.g\.doubleclick\.net\/tag\/js\/gpt\.js|gpt\.js/gi);
  const bidderTimeout = html.match(/bidderTimeout\s*[:=]\s*(\d{2,5})/i);
  const prebidConstant = html.match(/\bPREBID_TIMEOUT\s*[:=]\s*(\d{2,6})/i);
  const timeoutMatch = bidderTimeout ?? prebidConstant;
  const hasFreestar = /freestar\.io|freestar\.com|freestar/i.test(html);
  const hasEzoic = /ezoic\.com|ezodn\.com|ezoic/i.test(html);
  const hasMediavine = /scripts\.mediavine\.com|mediavine/i.test(html);
  const hasMonetizeMore = /monetizemore|pubguru/i.test(html);
  const legalLinks = [
    /privacy/i.test(html) ? "privacy" : "",
    /terms|conditions/i.test(html) ? "terms" : "",
    /contact/i.test(html) ? "contact" : "",
  ].filter(Boolean);

  return {
    gptCount,
    hasPrebid: PREBID_HTML.test(html),
    prebidTimeout: timeoutMatch ? Number(timeoutMatch[1]) : undefined,
    hasAdsense: /pagead2\.googlesyndication\.com|adsbygoogle/i.test(html),
    hasAmazonAps: /amazon-adsystem|apstag|transparentadmarketplace/i.test(html),
    hasCmp: /__tcfapi|__uspapi|__gpp|onetrust|cookiepro|quantcast|didomi|cookiebot|trustarc|usercentrics|consentmanager/i.test(html),
    hasSchain: /schain|supplychain/i.test(html),
    adContainerCount: countMatches(html, /div-gpt-ad|adsbygoogle|data-ad-slot|ad-unit|ad-container|dfp|gpt_unit/gi),
    legalLinks,
    missingLegalLinks: ["privacy", "terms", "contact"].filter((name) => !legalLinks.includes(name)),
    hasFreestar,
    hasEzoic,
    hasMediavine,
    hasMonetizeMore,
    prebidScriptCount: countPrebidScriptSrcs(html),
    hasPrebidFloors: /\bpriceFloors\b|\bgetFloor\b|\bfloors\s*[:=]/i.test(html),
    hasPrebidS2s: /\bs2sConfig\b/.test(html),
    hasPrebidConsentModule: /\bconsentManagement(?:Tcf|Gpp|Usp)?\b/.test(html),
    wrapperProvider: wrapperProviderName(html, hasEzoic, hasFreestar, hasMediavine, hasMonetizeMore),
  };
}

function checkServerErrors(html: string, pageLabel: string): RevenueAuditFinding {
  const fatal = html.match(/fatal error|parse error|uncaught exception|stack trace|traceback|\/var\/www|wp-content\/debug/i);
  const warning = html.match(/php warning|php notice|deprecated|wordpress database error/i);
  if (fatal) {
    return {
      status: "fail",
      title: `Server-side error output (${pageLabel})`,
      evidence: clip(fatal[0]),
      impact: "Public fatal errors or stack traces reduce buyer trust and can indicate broken page templates.",
      recommendation: "Fix the server-side error and confirm production error display is disabled.",
      confidence: "high",
    };
  }
  if (warning) {
    return {
      status: "warn",
      title: `Server-side warning output (${pageLabel})`,
      evidence: clip(warning[0]),
      impact: "Public warnings can expose implementation details and signal page quality issues.",
      recommendation: "Suppress production warnings and resolve the underlying plugin/theme issue.",
      confidence: "medium",
    };
  }
  return {
    status: "pass",
    title: `Server-side error output (${pageLabel})`,
    evidence: "No common public PHP/WordPress warnings, fatal errors, or stack traces detected.",
    impact: "No public server error output was observed in static HTML.",
    recommendation: "Continue monitoring production pages for visible warnings after deploys.",
    confidence: "medium",
  };
}

function checkGpt(html: string, pageLabel: string): RevenueAuditFinding {
  const gptCount = countMatches(html, /securepubads\.g\.doubleclick\.net\/tag\/js\/gpt\.js|gpt\.js/gi);
  if (gptCount > 1) {
    return {
      status: "fail",
      title: `GPT library duplication (${pageLabel})`,
      evidence: `GPT library appears ${gptCount} times in static HTML.`,
      impact: "Duplicate ad-tag library loads can create race conditions, duplicate requests, or unexpected slot behavior.",
      recommendation: "Load GPT once and sequence slot definition, targeting, SRA, and display calls intentionally.",
      confidence: "high",
    };
  }
  if (gptCount === 1) {
    return {
      status: "pass",
      title: `GPT library (${pageLabel})`,
      evidence: "GPT library appears once.",
      impact: "A single GPT load is a clean baseline for GAM-based monetization.",
      recommendation: "Validate runtime slot setup and request sequencing in the browser sample.",
      confidence: "medium",
    };
  }
  return {
    status: "info",
    title: `GPT library (${pageLabel})`,
    evidence: "GPT library not detected in static HTML.",
    impact: "The site may use AdSense, a managed wrapper, or inject GAM after consent/tag-manager execution.",
    recommendation: "Use live browser diagnostics to confirm whether ad requests are injected dynamically.",
    confidence: "low",
  };
}

function checkPrebid(signals: HtmlSignals, pageLabel: string): RevenueAuditFinding[] {
  if (!signals.hasPrebid) {
    if (signals.wrapperProvider) {
      return [
        {
          status: "info",
          title: `Prebid.js (${pageLabel})`,
          evidence: `A ${signals.wrapperProvider} wrapper is present. Prebid may be injected by that wrapper after the page loads, so static HTML cannot confirm it.`,
          impact: "A managed wrapper can start header bidding after the first HTML response.",
          recommendation: "Use a rendered sample to confirm whether the wrapper starts Prebid, and then check timeout, floors, and bidder participation.",
          confidence: "low",
        },
      ];
    }
    return [
      {
        status: "info",
        title: `Prebid.js (${pageLabel})`,
        evidence: "Prebid was not detected in static HTML.",
        impact: "No static client-side header bidding signal was observed.",
        recommendation: "Confirm in a rendered sample because some setups inject Prebid dynamically.",
        confidence: "low",
      },
    ];
  }

  const findings: RevenueAuditFinding[] = [];
  if (signals.prebidScriptCount > 1) {
    findings.push({
      status: "warn",
      title: `Prebid.js duplicate loads (${pageLabel})`,
      evidence: `${signals.prebidScriptCount} Prebid script URLs were found in static HTML.`,
      impact: "Loading Prebid more than once can mix versions and run two auctions for the same slots.",
      recommendation: "Keep a single Prebid script and let the wrapper configure it.",
      confidence: "high",
    });
  }

  const note = staticPrebidSignalNote(signals);
  if (signals.prebidTimeout === undefined) {
    findings.push({
      status: "info",
      title: `Prebid.js (${pageLabel})`,
      evidence: `Prebid detected; bidder timeout was not visible in static HTML.${note}`,
      impact: "Wrapper timeout can affect page speed, fill, and bid density.",
      recommendation: "Validate bidder timeout, bidder participation, price granularity, and floors in a rendered sample.",
      confidence: "medium",
    });
    return findings;
  }

  // Static HTML keeps 800-1500ms. The rendered sample uses 500-1500ms.
  const value = signals.prebidTimeout;
  const status = value < 800 || value > 1500 ? "warn" : "pass";
  findings.push({
    status,
    title: `Prebid.js timeout (${pageLabel})`,
    evidence: `bidderTimeout=${value}ms.${note}`,
    impact:
      status === "warn"
        ? "Timeouts outside the 800-1500ms directional range can lose bids or delay rendering."
        : "The visible Prebid timeout is in a reasonable directional range.",
    recommendation: "Validate timeout against fill, latency, and viewability by device/geography.",
    confidence: "medium",
  });
  return findings;
}

function staticPrebidSignalNote(signals: HtmlSignals): string {
  const notes: string[] = [];
  if (signals.hasPrebidFloors) notes.push("floors module signal present");
  if (signals.hasPrebidS2s) notes.push("server-side config signal present");
  if (signals.hasPrebidConsentModule) notes.push("consent module signal present");
  return notes.length > 0 ? ` ${notes.join("; ")}.` : "";
}

function countPrebidScriptSrcs(html: string): number {
  const tags = html.match(/<script\b[^>]*\bsrc\s*=\s*["'][^"']+["'][^>]*>/gi) ?? [];
  return tags.filter((tag) => /\/prebid(?:\.min|[-\d.]*)\.js|\/prebid\/[^"'?#\s]+\.js/i.test(tag)).length;
}

function wrapperProviderName(
  html: string,
  hasEzoic: boolean,
  hasFreestar: boolean,
  hasMediavine: boolean,
  hasMonetizeMore: boolean,
): string | undefined {
  const names: string[] = [];
  if (hasEzoic) names.push("Ezoic");
  if (hasFreestar) names.push("Freestar");
  if (hasMediavine) names.push("Mediavine");
  if (hasMonetizeMore) names.push("MonetizeMore");
  if (/\braptive\b|\badthrive\b/i.test(html)) names.push("Raptive");
  if (/\bsnigel\b/i.test(html)) names.push("Snigel");
  if (/\bsetupad\b/i.test(html)) names.push("Setupad");
  if (/\bplaywire\b/i.test(html)) names.push("Playwire");
  return names.length > 0 ? names.join(" and ") : undefined;
}

function checkCmp(html: string, pageLabel: string): RevenueAuditFinding {
  if (/__tcfapi|__uspapi|__gpp|onetrust|cookiepro|quantcast|didomi|cookiebot|trustarc|usercentrics|consentmanager/i.test(html)) {
    return {
      status: "pass",
      title: `Consent signals (${pageLabel})`,
      evidence: "CMP vendor or consent API signal detected in static HTML.",
      impact: "Visible consent infrastructure supports regulated traffic readiness.",
      recommendation: "Validate first-visit behavior with EU/UK geography and confirm TCF/GPP values before auctions.",
      confidence: "medium",
    };
  }
  return {
    status: "warn",
    title: `Consent signals (${pageLabel})`,
    evidence: "No common CMP vendor or consent API signal detected in static HTML.",
    impact: "Regulated traffic can lose addressability or create compliance risk without correct consent sequencing.",
    recommendation: "Run a true EU/UK first-visit test and verify CMP event timing, TCF/GPP values, and ad request mode.",
    confidence: "low",
  };
}

function checkRefresh(html: string, pageLabel: string): RevenueAuditFinding {
  if (/setInterval\s*\([^)]*(refresh|googletag|pubads)|googletag\.pubads\(\)\.refresh/i.test(html)) {
    return {
      status: "manual_review",
      title: `Ad refresh review (${pageLabel})`,
      evidence: "Refresh-like code was detected near ad tag patterns.",
      impact: "Undeclared or overly broad refresh can reduce buyer trust and create policy/commercial risk.",
      recommendation: "Validate refresh declarations, trigger type, minimum interval, slot list, and viewability conditions in GAM.",
      confidence: "medium",
    };
  }
  return {
    status: "pass",
    title: `Ad refresh review (${pageLabel})`,
    evidence: "No simple aggressive refresh pattern detected in static HTML.",
    impact: "No obvious static refresh risk was observed.",
    recommendation: "Confirm runtime refresh behavior in browser diagnostics and GAM settings.",
    confidence: "low",
  };
}

function checkMixedContent(html: string, pageLabel: string): RevenueAuditFinding {
  const count = countMatches(html, /<(script|iframe)[^>]+src=["']http:\/\//gi);
  if (count > 0) {
    return {
      status: "fail",
      title: `Mixed-content ad/script risk (${pageLabel})`,
      evidence: `${count} script or iframe URL(s) use http://.`,
      impact: "Modern browsers can block insecure resources, which may break ads, consent, or measurement.",
      recommendation: "Move third-party script and iframe URLs to HTTPS.",
      confidence: "high",
    };
  }
  return {
    status: "pass",
    title: `Mixed-content ad/script risk (${pageLabel})`,
    evidence: "No http:// script or iframe sources detected.",
    impact: "No obvious mixed-content script risk was observed.",
    recommendation: "Continue enforcing HTTPS for monetization and consent resources.",
    confidence: "medium",
  };
}

function checkAdDensity(html: string, pageLabel: string, vertical?: PublisherVertical): RevenueAuditFinding {
  const count = countMatches(html, /div-gpt-ad|adsbygoogle|data-ad-slot|ad-unit|ad-container|dfp|gpt_unit/gi);
  const inventoryVertical = vertical && ["gaming", "entertainment", "sports"].includes(vertical);
  const target = inventoryVertical ? 4 : 2;
  if (count >= target) {
    return {
      status: "info",
      title: `Static ad container density (${pageLabel})`,
      evidence: `${count} standard ad-container marker(s) found in static HTML.`,
      impact: "Static HTML exposes monetization opportunities, though dynamic slots may still change the true count.",
      recommendation: "Validate actual slot count, fill, and viewability with rendered browser and ad-server reporting.",
      confidence: "medium",
    };
  }
  return {
    status: "manual_review",
    title: `Static ad container density (${pageLabel})`,
    evidence: `${count} standard ad-container marker(s) found in static HTML.`,
    impact: "Low static density can mean under-monetized templates or dynamic slot injection after consent/scroll.",
    recommendation: "Check article templates, rendered DOM, and ad-server slot reporting before changing layout.",
    confidence: "low",
  };
}

function checkLegalLinks(html: string, pageLabel: string): RevenueAuditFinding {
  const missing = [
    [/privacy/i, "privacy"],
    [/terms|conditions/i, "terms"],
    [/contact/i, "contact"],
  ].filter(([pattern]) => !(pattern as RegExp).test(html)).map(([, label]) => label as string);

  if (missing.length > 0) {
    return {
      status: "warn",
      title: `Legal and transparency links (${pageLabel})`,
      evidence: `Missing common link text: ${missing.join(", ")}.`,
      impact: "Clear legal navigation supports policy review, buyer confidence, and user trust.",
      recommendation: "Add crawlable privacy, terms, and contact links in the footer or legal navigation.",
      confidence: "medium",
    };
  }
  return {
    status: "pass",
    title: `Legal and transparency links (${pageLabel})`,
    evidence: "Privacy, terms, and contact signals were found.",
    impact: "Basic transparency signals are visible to reviewers and users.",
    recommendation: "Confirm these pages are crawlable and present on article templates too.",
    confidence: "medium",
  };
}

function checkPolicySignals(html: string, pageLabel: string): RevenueAuditFinding {
  const risky = html.match(/\b(casino|slots|sportsbook|porn|xxx|weapon|firearm|cbd|marijuana)\b/i);
  if (risky) {
    return {
      status: "manual_review",
      title: `Policy keyword screen (${pageLabel})`,
      evidence: `Keyword matched: ${risky[0]}`,
      impact: "Keyword-only scans can produce false positives but may indicate restricted-content review risk.",
      recommendation: "Review the page context manually before treating this as a confirmed policy issue.",
      confidence: "low",
    };
  }
  return {
    status: "pass",
    title: `Policy keyword screen (${pageLabel})`,
    evidence: "No common restricted-content keywords detected in static HTML.",
    impact: "No obvious keyword-level policy risk was observed.",
    recommendation: "Run deeper content review for large sites, UGC, and sensitive verticals.",
    confidence: "low",
  };
}

function checkRevenueMetrics(metrics: PublisherRevenueMetrics): RevenueAuditFinding[] {
  const findings: RevenueAuditFinding[] = [];
  if (metrics.impressionsPerPageview === undefined && metrics.impressionsPerSession === undefined) {
    findings.push({
      status: "manual_review",
      title: "Revenue-driver metrics needed",
      evidence: "No impressions/pageview or impressions/session value was supplied.",
      impact: "Public crawling cannot measure true monetizable depth or session inventory.",
      recommendation: "Validate impressions per pageview, impressions per session, pageviews per session, fill, CPM, and RPS in the ad server and analytics.",
      confidence: "high",
    });
  }
  if (metrics.fillRate !== undefined) {
    findings.push({
      status: metrics.fillRate < 75 ? "warn" : "pass",
      title: "Dashboard fill rate",
      evidence: `Supplied fill rate: ${metrics.fillRate}%.`,
      impact:
        metrics.fillRate < 75
          ? "Low fill can limit revenue per session even when CPMs look healthy."
          : "Healthy fill supports monetized session depth.",
      recommendation: "Interpret fill alongside floors, CPM, impressions per pageview, geography, and demand eligibility.",
      confidence: "medium",
    });
  }
  if (metrics.dashboardViewabilityRate !== undefined) {
    findings.push({
      status: metrics.dashboardViewabilityRate < 70 ? "warn" : "info",
      title: "Dashboard viewability",
      evidence: `Supplied viewability: ${metrics.dashboardViewabilityRate}%.`,
      impact:
        metrics.dashboardViewabilityRate < 70
          ? "Low viewability can reduce buyer confidence and bid density."
          : "Viewability should be optimized with fill and impressions per session, not as an isolated trophy metric.",
      recommendation: "Validate viewability by slot family and avoid changes that improve viewability by sacrificing filled impressions.",
      confidence: "medium",
    });
  }
  return findings;
}

function countMatches(value: string, pattern: RegExp): number {
  return value.match(pattern)?.length || 0;
}

function clip(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 220);
}
