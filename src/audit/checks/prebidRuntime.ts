import type { CheckRun, RevenueAuditFinding } from "../types.js";

/**
 * Read-only Prebid sample. Counts only: no floor amounts and no bidder names.
 * Static HTML still warns outside 800-1500ms. This rendered sample uses 500-1500ms.
 */
export interface PrebidRuntimeSignals {
  present: boolean;
  version: string | null;
  bidderTimeout: number | null;
  priceGranularity: string | null;
  hasFloors: boolean;
  adUnitCount: number | null;
  bidderCount: number | null;
  bidResponseAdUnitCount: number | null;
  biddersWithBidsCount: number | null;
  biddersWithoutBidsCount: number | null;
  userIdCount: number | null;
  eidCount: number | null;
  auctionEnded: boolean;
  scriptLoadCount: number;
  versionCount: number;
  hasConsentModule: boolean;
  hasS2s: boolean;
  slotMappedCount: number | null;
  slotUnmappedCount: number | null;
  error?: string;
}

export interface PrebidProbeOptions {
  waitMs?: number;
  auctionWaitMs?: number;
  pollMs?: number;
}

export const PREBID_PROBE_WAIT_MS = 8_000;
export const PREBID_PROBE_AUCTION_WAIT_MS = 6_000;
export const PREBID_PROBE_POLL_MS = 250;

const RUNTIME_TIMEOUT_MIN_MS = 500;
const RUNTIME_TIMEOUT_MAX_MS = 1_500;

const PREBID_BIDDER_HOSTS: Array<{ bidder: string; pattern: RegExp }> = [
  { bidder: "pubmatic", pattern: /^(?:[a-z0-9-]+\.)?hbopenbid\.pubmatic\.com$/i },
  { bidder: "rubicon", pattern: /^(?:[a-z0-9-]+\.)?(?:fastlane(?:-adv)?|prebid-server)\.rubiconproject\.com$/i },
  { bidder: "criteo", pattern: /^(?:[a-z0-9-]+\.)?bidder\.criteo\.com$/i },
  { bidder: "openx", pattern: /^(?:[a-z0-9-]+\.)?rtb\.openx\.net$/i },
  { bidder: "medianet", pattern: /^(?:[a-z0-9-]+\.)?prebid\.media\.net$/i },
  { bidder: "sonobi", pattern: /^(?:[a-z0-9-]+\.)?apex\.go\.sonobi\.com$/i },
  { bidder: "conversant", pattern: /^(?:[a-z0-9-]+\.)?web\.hb\.ad\.cpe\.dotomi\.com$/i },
];

export function emptyPrebidRuntimeSignals(error?: string): PrebidRuntimeSignals {
  return {
    present: false,
    version: null,
    bidderTimeout: null,
    priceGranularity: null,
    hasFloors: false,
    adUnitCount: null,
    bidderCount: null,
    bidResponseAdUnitCount: null,
    biddersWithBidsCount: null,
    biddersWithoutBidsCount: null,
    userIdCount: null,
    eidCount: null,
    auctionEnded: false,
    scriptLoadCount: 0,
    versionCount: 0,
    hasConsentModule: false,
    hasS2s: false,
    slotMappedCount: null,
    slotUnmappedCount: null,
    ...(error ? { error: clip(error) } : {}),
  };
}

/** Header-bidding endpoint label. Direct vendor tags stay on the normal provider names. */
export function prebidBidderLabel(value: string): string | undefined {
  const hosts = new Set<string>();
  for (const match of value.matchAll(/https?:\/\/([^/\s'")\]]+)/gi)) hosts.add(stripHost(match[1] ?? ""));
  for (const match of value.matchAll(/\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b/gi)) hosts.add(stripHost(match[1] ?? ""));
  for (const host of hosts) {
    for (const rule of PREBID_BIDDER_HOSTS) {
      if (rule.pattern.test(host)) return `Prebid.js (${rule.bidder})`;
    }
  }
  return undefined;
}

export function prebidRuntimeFindings(signals: PrebidRuntimeSignals, pageLabel: string): RevenueAuditFinding[] {
  const sample = normalizeSignals(signals);
  const findings: RevenueAuditFinding[] = [runtimeFinding(sample, pageLabel)];
  if (sample.scriptLoadCount > 1) findings.push(duplicateFinding(sample, pageLabel));
  if (!sample.present) return findings;
  findings.push(floorsFinding(sample, pageLabel));
  const participation = participationFinding(sample, pageLabel);
  if (participation) findings.push(participation);
  if (sample.scriptLoadCount <= 1 && sample.scriptLoadCount > 0) findings.push(singleLoadFinding(pageLabel));
  const consent = consentFinding(sample, pageLabel);
  if (consent) findings.push(consent);
  const s2s = s2sFinding(sample, pageLabel);
  if (s2s) findings.push(s2s);
  const slots = slotFinding(sample, pageLabel);
  if (slots) findings.push(slots);
  return findings;
}

export function prebidRuntimeCheck(signals: PrebidRuntimeSignals): CheckRun {
  const sample = normalizeSignals(signals);
  if (!sample.present) {
    return {
      name: "rendered prebid auction health",
      status: "info",
      evidence: sample.error
        ? `Prebid runtime probe did not finish. ${sample.error}`
        : "No runtime Prebid wrapper was observed.",
    };
  }
  const noBids = (sample.adUnitCount ?? 0) > 0 && sample.bidResponseAdUnitCount === 0 && sample.auctionEnded;
  return {
    name: "rendered prebid auction health",
    status: noBids ? "warn" : "info",
    evidence: `Prebid present; ${sample.adUnitCount ?? "unknown"} ad unit(s), ${sample.bidderCount ?? "unknown"} bidder(s), ${sample.bidResponseAdUnitCount ?? "unknown"} ad unit(s) with bid responses${sample.hasFloors ? "; floors configured" : ""}.`,
  };
}

/**
 * Runs inside the page. It must not call module helpers: Playwright copies only
 * this function. Waits are capped at 8s for pbjs and 6s for auctionEnd.
 */
export async function readPrebidRuntimeInPage(options?: PrebidProbeOptions): Promise<PrebidRuntimeSignals> {
  const clipText = (value: unknown): string => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 180);
  const blank = (error?: string): PrebidRuntimeSignals => ({
    present: false,
    version: null,
    bidderTimeout: null,
    priceGranularity: null,
    hasFloors: false,
    adUnitCount: null,
    bidderCount: null,
    bidResponseAdUnitCount: null,
    biddersWithBidsCount: null,
    biddersWithoutBidsCount: null,
    userIdCount: null,
    eidCount: null,
    auctionEnded: false,
    scriptLoadCount: 0,
    versionCount: 0,
    hasConsentModule: false,
    hasS2s: false,
    slotMappedCount: null,
    slotUnmappedCount: null,
    ...(error ? { error: clipText(error) } : {}),
  });
  const clamp = (value: unknown, min: number, max: number, fallback: number): number => {
    const number = typeof value === "number" && Number.isFinite(value) ? value : fallback;
    return Math.min(max, Math.max(min, number));
  };
  const libraryUrl = (value: unknown): string | undefined => {
    if (typeof value !== "string" || !value) return undefined;
    const path = value.split("?")[0]?.split("#")[0] ?? value;
    if (/\/prebid(?:\.min|[-\d.]*)\.js$/i.test(path) || /\/prebid\/[^/]+\.js$/i.test(path)) return path;
    return undefined;
  };

  try {
    // Literals, not outer consts: Playwright copies only this function into the page.
    const waitMs = clamp(options?.waitMs, 0, 8_000, 8_000);
    const auctionWaitMs = clamp(options?.auctionWaitMs, 0, 6_000, 6_000);
    const pollMs = clamp(options?.pollMs, 50, 1_000, 250);
    const scope = globalThis as typeof globalThis & {
      window?: Window & Record<string, unknown>;
      document?: Document;
    };
    const win = scope.window;
    if (!win) return blank("No browser window was available.");
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const deadline = Date.now() + waitMs;
    let pbjs = win.pbjs as PbjsApi | undefined;
    while (!pbjs && Date.now() < deadline) {
      await sleep(pollMs);
      pbjs = win.pbjs as PbjsApi | undefined;
    }

    const urls = new Set<string>();
    const addUrl = (value: unknown) => {
      const url = libraryUrl(value);
      if (url) urls.add(url);
    };
    const doc = scope.document;
    if (doc && typeof doc.querySelectorAll === "function") {
      for (const node of Array.from(doc.querySelectorAll("script"))) addUrl((node as HTMLScriptElement).src);
    }
    const performanceApi = (win as { performance?: { getEntriesByType?: (type: string) => Array<{ name?: string }> } }).performance
      ?? (scope as { performance?: { getEntriesByType?: (type: string) => Array<{ name?: string }> } }).performance;
    if (typeof performanceApi?.getEntriesByType === "function") {
      for (const entry of performanceApi.getEntriesByType("resource")) addUrl(entry?.name);
    }

    const diag = blank();
    diag.scriptLoadCount = urls.size;
    diag.present = Boolean(pbjs);
    if (!pbjs) return diag;

    try {
      diag.version = typeof pbjs.version === "string" && pbjs.version ? pbjs.version.slice(0, 40) : null;
      diag.versionCount = diag.version ? 1 : 0;
      const cfg = typeof pbjs.getConfig === "function" ? pbjs.getConfig() || {} : {};
      const rawTimeout = cfg.bidderTimeout !== undefined ? cfg.bidderTimeout : (win as { PREBID_TIMEOUT?: unknown }).PREBID_TIMEOUT;
      const timeout = typeof rawTimeout === "number" ? rawTimeout : typeof rawTimeout === "string" && /^\d{2,6}$/.test(rawTimeout) ? Number(rawTimeout) : Number.NaN;
      diag.bidderTimeout = Number.isFinite(timeout) ? timeout : null;
      if (typeof cfg.priceGranularity === "string") diag.priceGranularity = cfg.priceGranularity.slice(0, 40);
      else if (cfg.priceGranularity && typeof cfg.priceGranularity === "object") diag.priceGranularity = "custom";
      diag.hasFloors = Boolean(cfg.floors && typeof cfg.floors === "object");
      diag.hasS2s = Boolean(cfg.s2sConfig && typeof cfg.s2sConfig === "object");
      diag.hasConsentModule = Boolean(
        cfg.consentManagement || cfg.consentManagementTcf || cfg.consentManagementGpp || cfg.consentManagementUsp,
      );

      const adUnits = Array.isArray(pbjs.adUnits) ? pbjs.adUnits : [];
      diag.adUnitCount = adUnits.length;
      const configured = new Set<string>();
      for (const unit of adUnits) {
        for (const bid of unit?.bids || []) {
          if (bid && typeof bid.bidder === "string" && bid.bidder) configured.add(bid.bidder);
        }
      }
      diag.bidderCount = configured.size;

      if (typeof pbjs.onEvent === "function" && typeof pbjs.getEvents === "function") {
        const ended = () => (pbjs?.getEvents?.() || []).some((event) => event?.eventType === "auctionEnd");
        let settled = ended();
        const auctionDeadline = Date.now() + auctionWaitMs;
        while (!settled && Date.now() < auctionDeadline) {
          await sleep(pollMs);
          settled = ended();
        }
        diag.auctionEnded = settled;
      }

      if (typeof pbjs.getBidResponses === "function") {
        const responses = pbjs.getBidResponses() || {};
        const codes = Object.keys(responses);
        diag.bidResponseAdUnitCount = codes.length;
        const withBids = new Set<string>();
        for (const code of codes) {
          for (const bid of responses[code]?.bids || []) {
            if (bid && typeof bid.bidder === "string" && bid.bidder) withBids.add(bid.bidder);
          }
        }
        diag.biddersWithBidsCount = withBids.size;
        let missing = 0;
        for (const name of configured) if (!withBids.has(name)) missing += 1;
        diag.biddersWithoutBidsCount = missing;
      }

      if (typeof pbjs.getUserIds === "function") {
        const ids = pbjs.getUserIds() || {};
        diag.userIdCount = ids && typeof ids === "object" ? Object.keys(ids).length : 0;
      }
      if (typeof pbjs.getUserIdsAsEids === "function") {
        const eids = pbjs.getUserIdsAsEids() || [];
        diag.eidCount = Array.isArray(eids) ? eids.length : 0;
      }

      const gptKeys = new Set<string>();
      try {
        const slots = (win as GptWindow).googletag?.pubads?.().getSlots?.() || [];
        for (const slot of slots) {
          const path = typeof slot?.getAdUnitPath === "function" ? slot.getAdUnitPath() : "";
          const id = typeof slot?.getSlotElementId === "function" ? slot.getSlotElementId() : "";
          if (path) gptKeys.add(String(path));
          if (id) gptKeys.add(String(id));
        }
      } catch {
        gptKeys.clear();
      }
      if (gptKeys.size > 0 && adUnits.length > 0) {
        let mapped = 0;
        let unmapped = 0;
        for (const unit of adUnits) {
          const keys: string[] = [];
          if (unit?.code) keys.push(String(unit.code));
          const adslot = unit?.ortb2Imp?.ext?.data?.adserver?.adslot;
          if (adslot) keys.push(String(adslot));
          for (const bid of unit?.bids || []) {
            const params = bid?.params;
            if (!params) continue;
            for (const field of ["adSlot", "adUnitPath", "adslot", "unit"]) {
              if (params[field]) keys.push(String(params[field]));
            }
          }
          const hit = keys.some((key) => gptKeys.has(key) || [...gptKeys].some((slot) => slot.endsWith(`/${key}`)));
          if (hit) mapped += 1;
          else unmapped += 1;
        }
        diag.slotMappedCount = mapped;
        diag.slotUnmappedCount = unmapped;
      }
    } catch (error) {
      diag.error = clipText(error instanceof Error ? error.message : error);
    }
    return diag;
  } catch (error) {
    return blank(clipText(error instanceof Error ? error.message : error));
  }
}

interface PbjsApi {
  version?: unknown;
  adUnits?: Array<{ code?: unknown; bids?: Array<{ bidder?: unknown; params?: Record<string, unknown> }>; ortb2Imp?: { ext?: { data?: { adserver?: { adslot?: unknown } } } } }>;
  getConfig?: () => {
    bidderTimeout?: unknown;
    priceGranularity?: unknown;
    floors?: unknown;
    s2sConfig?: unknown;
    consentManagement?: unknown;
    consentManagementTcf?: unknown;
    consentManagementGpp?: unknown;
    consentManagementUsp?: unknown;
  };
  onEvent?: unknown;
  getEvents?: () => Array<{ eventType?: string }>;
  getBidResponses?: () => Record<string, { bids?: Array<{ bidder?: unknown }> }>;
  getUserIds?: () => Record<string, unknown>;
  getUserIdsAsEids?: () => unknown[];
}

interface GptWindow {
  googletag?: { pubads?: () => { getSlots?: () => Array<{ getAdUnitPath?: () => string; getSlotElementId?: () => string }> } };
}

function normalizeSignals(signals: PrebidRuntimeSignals | undefined): PrebidRuntimeSignals {
  return { ...emptyPrebidRuntimeSignals(), ...signals, present: Boolean(signals?.present) };
}

function runtimeFinding(signals: PrebidRuntimeSignals, pageLabel: string): RevenueAuditFinding {
  if (!signals.present) {
    return {
      status: "info",
      title: `Prebid.js runtime (${pageLabel})`,
      evidence: signals.error
        ? `Prebid runtime probe did not finish. ${signals.error}`
        : "No runtime Prebid wrapper was observed in this rendered sample.",
      impact: "Header bidding can still be injected later, or this page may not run Prebid.",
      recommendation: "Compare with the static HTML result and a first-party browser session before treating the page as non-Prebid.",
      confidence: "low",
    };
  }

  const parts = ["Prebid was present in the rendered sample."];
  if (signals.version) parts.push(`Version ${signals.version}.`);
  if (signals.bidderTimeout !== null) parts.push(`bidderTimeout ${signals.bidderTimeout}ms.`);
  else parts.push("bidderTimeout was not visible.");
  if (signals.priceGranularity) parts.push(`Price granularity ${signals.priceGranularity}.`);
  if (signals.adUnitCount !== null) parts.push(`${signals.adUnitCount} ad unit(s).`);
  if (signals.bidderCount !== null) parts.push(`${signals.bidderCount} configured bidder(s).`);
  if (signals.bidResponseAdUnitCount !== null) parts.push(`${signals.bidResponseAdUnitCount} ad unit(s) still had bid responses.`);
  if (signals.userIdCount !== null) parts.push(`${signals.userIdCount} user id(s).`);
  if (signals.eidCount !== null) parts.push(`${signals.eidCount} eid(s).`);
  if (signals.auctionEnded) parts.push("An auctionEnd event was observed.");
  if (signals.error) parts.push(`Probe note: ${signals.error}`);

  const timeoutOut =
    signals.bidderTimeout !== null &&
    (signals.bidderTimeout < RUNTIME_TIMEOUT_MIN_MS || signals.bidderTimeout > RUNTIME_TIMEOUT_MAX_MS);
  const noBids = (signals.adUnitCount ?? 0) > 0 && signals.bidResponseAdUnitCount === 0 && signals.auctionEnded;
  let status: RevenueAuditFinding["status"] = "info";
  let recommendation = "Validate timeout, floors, and granularity against fill, latency, and viewability by device and geography.";
  if (timeoutOut) {
    status = "warn";
    recommendation = "Compare this rendered timeout with fill and latency. The rendered range checked here is 500-1500ms.";
  } else if (noBids) {
    status = "warn";
    parts.push("getBidResponses can omit bids that have already rendered, so confirm the bidder network log before treating this as a no-bid.");
    recommendation = "Review bidder adapters, consent state, and network blocking, then confirm whether bids rendered before this sample.";
  } else if (
    signals.bidResponseAdUnitCount !== null &&
    signals.bidResponseAdUnitCount > 0 &&
    signals.bidderTimeout !== null &&
    !timeoutOut
  ) {
    status = "pass";
  }

  return {
    status,
    title: `Prebid.js runtime (${pageLabel})`,
    evidence: parts.join(" "),
    impact:
      status === "warn"
        ? "A timeout outside 500-1500ms, or an ended auction with no remaining bid responses, can mean lost bids or a sample that finished after render."
        : "The rendered sample shows whether Prebid is actually running, not only whether the HTML mentions it.",
    recommendation,
    confidence: signals.bidResponseAdUnitCount === null ? "low" : "medium",
  };
}

function floorsFinding(signals: PrebidRuntimeSignals, pageLabel: string): RevenueAuditFinding {
  return {
    status: signals.hasFloors ? "pass" : "info",
    title: `Prebid.js floors (${pageLabel})`,
    evidence: signals.hasFloors
      ? "Prebid floors are configured in this rendered sample."
      : "Prebid floors were not configured in this rendered sample.",
    impact: signals.hasFloors
      ? "A floors module was present. Floor amounts are omitted from this report."
      : "Without floors, low bids can win. This sample does not show floor amounts.",
    recommendation: "Confirm floor policy in the publisher's own Prebid config. This check does not read or write floor values.",
    confidence: "medium",
  };
}

function participationFinding(signals: PrebidRuntimeSignals, pageLabel: string): RevenueAuditFinding | undefined {
  if ((signals.bidResponseAdUnitCount ?? 0) <= 0) return undefined;
  if (signals.bidderCount === null || signals.biddersWithoutBidsCount === null) return undefined;
  const missing = signals.biddersWithoutBidsCount;
  const total = signals.bidderCount;
  if (missing <= 0) {
    return {
      status: "pass",
      title: `Prebid.js bidder participation (${pageLabel})`,
      evidence: `All ${total} configured bidders returned at least one bid in this sample.`,
      impact: "Configured demand returned bids in the rendered auction sample.",
      recommendation: "Re-check participation by geography and consent state. Counts move between auctions.",
      confidence: "medium",
    };
  }
  return {
    status: "info",
    title: `Prebid.js bidder participation (${pageLabel})`,
    evidence: `${missing} of ${total} configured bidders returned no bids in this sample.`,
    impact: "Some configured bidders did not return a bid in this auction. Names are omitted.",
    recommendation: "Compare the no-bid count with bidder timeouts, consent, and network errors before disabling a bidder.",
    confidence: "medium",
  };
}

function duplicateFinding(signals: PrebidRuntimeSignals, pageLabel: string): RevenueAuditFinding {
  return {
    status: "warn",
    title: `Prebid.js duplicate loads (${pageLabel})`,
    evidence: `${signals.scriptLoadCount} Prebid library URL(s) were loaded in this rendered sample.`,
    impact: "More than one Prebid script can mix versions and auction the same slots twice.",
    recommendation: "Load Prebid once and let the wrapper configure that instance.",
    confidence: "medium",
  };
}

function singleLoadFinding(pageLabel: string): RevenueAuditFinding {
  return {
    status: "pass",
    title: `Prebid.js duplicate loads (${pageLabel})`,
    evidence: "One Prebid library URL was loaded in this rendered sample.",
    impact: "A single Prebid load avoids version clashes.",
    recommendation: "Keep the wrapper on one Prebid script.",
    confidence: "medium",
  };
}

function consentFinding(signals: PrebidRuntimeSignals, pageLabel: string): RevenueAuditFinding | undefined {
  if (!signals.hasConsentModule) return undefined;
  return {
    status: "info",
    title: `Prebid.js consent gating (${pageLabel})`,
    evidence: "A Prebid consent module is configured. This sample cannot tell whether an auction ran before consent.",
    impact: "Consent configuration is visible. Auction order against the consent signal was not measured.",
    recommendation: "Run a first-visit test in the relevant geography and compare CMP timing with the first auction.",
    confidence: "low",
  };
}

function s2sFinding(signals: PrebidRuntimeSignals, pageLabel: string): RevenueAuditFinding | undefined {
  if (!signals.hasS2s) return undefined;
  return {
    status: "info",
    title: `Prebid.js server-side config (${pageLabel})`,
    evidence: "Prebid s2sConfig is present. Stored requests and bidder names are not listed.",
    impact: "Some demand may be requested server-side rather than from the browser.",
    recommendation: "Confirm the server-side account and stored request in the publisher's Prebid config.",
    confidence: "medium",
  };
}

function slotFinding(signals: PrebidRuntimeSignals, pageLabel: string): RevenueAuditFinding | undefined {
  if (signals.slotMappedCount === null || signals.slotUnmappedCount === null) return undefined;
  const total = signals.slotMappedCount + signals.slotUnmappedCount;
  if (signals.slotUnmappedCount === 0) {
    return {
      status: "pass",
      title: `Prebid.js slot mapping (${pageLabel})`,
      evidence: `All ${total} Prebid ad unit(s) matched a GPT slot id or path in this sample.`,
      impact: "The rendered Prebid units lined up with GPT slots visible in the same sample.",
      recommendation: "Re-check mapping when slot paths change.",
      confidence: "medium",
    };
  }
  return {
    status: "info",
    title: `Prebid.js slot mapping (${pageLabel})`,
    evidence: `${signals.slotUnmappedCount} of ${total} Prebid ad unit(s) had no matching GPT slot id or path in this sample.`,
    impact: "A Prebid unit that does not match a GPT slot can auction inventory that never displays.",
    recommendation: "Compare ad unit codes and GPT paths in the publisher's wrapper config. This match is only the ids visible in the sample.",
    confidence: "low",
  };
}

function stripHost(value: string): string {
  return value.replace(/:\d+$/, "").replace(/\.$/, "").toLowerCase();
}

function clip(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 180);
}
