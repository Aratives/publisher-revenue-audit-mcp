import type { CheckRun, RevenueAuditFinding } from "../types.js";
import type { PageSpeedAttribution } from "./pageSpeed.js";
import { SULVO_TAG_PATTERN } from "./sulvo.js";

export interface AdPageSample {
  url: string;
  html: string;
  label: string;
  status: number;
}

export interface AdWeightInput {
  pages: AdPageSample[];
  attribution?: PageSpeedAttribution | null;
  /** Prompt 2: only pages that already serve Sulvo. Public and Prompt 3 audits use any ad page. */
  requireSulvo?: boolean;
}

const AD_SIGNAL = /sulvo\.com|demand[.-]supply|googlesyndication|doubleclick|googletagservices|googleadservices|adsbygoogle|amazon-adsystem|prebid|rubiconproject|pubmatic|openx\.net|casalemedia|indexexchange|criteo|taboola|outbrain|fundingchoices|securepubads|div-gpt-ad/i;

type Band = "good" | "needs" | "poor" | "unknown";
type Severity = "fail" | "warn";

export function pageCarriesAds(html: string): boolean {
  return AD_SIGNAL.test(html);
}

export function pageCarriesSulvo(html: string): boolean {
  return SULVO_TAG_PATTERN.test(html);
}

export function analyzeAdWeight(input: AdWeightInput): { findings: RevenueAuditFinding[]; checks: CheckRun[] } {
  const eligible = input.pages.filter((page) => (input.requireSulvo ? pageCarriesSulvo(page.html) : pageCarriesAds(page.html)));
  if (eligible.length === 0) {
    const evidence = input.requireSulvo
      ? "No sampled page includes a Sulvo tag, so ad weight was not judged for the rest of the site."
      : "No sampled page includes an ad tag, so ad weight was not judged.";
    return {
      findings: [finding("info", evidence, "There is no ad-carrying page in this sample to balance against Core Web Vitals.", "Run the check on a template that actually serves ads.")],
      checks: [{ name: "Ad weight against Core Web Vitals", status: "info", evidence }],
    };
  }

  const labels = eligible.map((page) => page.label).join(", ");
  const headScripts = eligible.flatMap((page) => headAdScripts(page.html).map((script) => `${page.label}: ${script}`));
  const unreserved = eligible.reduce((sum, page) => sum + unreservedAdSlots(page.html), 0);
  const attribution = input.attribution;
  const problems: Array<{ severity: Severity; text: string }> = [];
  const scored = Boolean(
    attribution &&
      [attribution.lcpScore, attribution.clsScore, attribution.inpScore, attribution.tbtScore].some((score) => score !== null && score !== undefined),
  );

  if (attribution && scored) {
    const lcpBand = band(attribution.lcpScore);
    const clsBand = band(attribution.clsScore);
    const inpBand = worstBand(band(attribution.inpScore), band(attribution.tbtScore));
    if (lcpBand !== "good" && lcpBand !== "unknown" && AD_SIGNAL.test(attribution.lcpText)) {
      problems.push({
        severity: lcpBand === "poor" ? "fail" : "warn",
        text: `LCP is ${lcpBand} and the LCP element matches the ad stack (${clip(attribution.lcpText)}). Keep the unit. Give it a fixed size under the headline image so the article paints first.`,
      });
    }
    if (clsBand !== "good" && clsBand !== "unknown" && (AD_SIGNAL.test(attribution.shiftText) || unreserved > 0)) {
      problems.push({
        severity: clsBand === "poor" ? "fail" : "warn",
        text: `CLS is ${clsBand}${AD_SIGNAL.test(attribution.shiftText) ? " and a layout shift matches an ad" : ""}. ${unreserved} sampled ad slot(s) have no reserved height. Set a min-height on those slots and keep the impression.`,
      });
    }
    if (inpBand !== "good" && inpBand !== "unknown" && (AD_SIGNAL.test(attribution.thirdPartyText) || headScripts.length >= 2)) {
      problems.push({
        severity: inpBand === "poor" ? "fail" : "warn",
        text: `INP/TBT is ${inpBand} and ad scripts are on the critical path (${headScripts.length} ad script(s) in <head>${attribution.thirdPartyText ? `; ${clip(attribution.thirdPartyText)}` : ""}). Keep one demand path. Load extra bidder scripts after the first screen.`,
      });
    }
  } else if (unreserved > 0 || headScripts.some((script) => script.includes("blocking"))) {
    problems.push({
      severity: "warn",
      text: `Lab LCP, INP, and CLS attribution was not available, but the HTML can still hurt one of those metrics. ${unreserved} ad slot(s) have no reserved height. ${headScripts.filter((script) => script.includes("blocking")).length} ad script(s) in <head> are neither async nor defer. Reserve the slots and defer extra bidder scripts.`,
    });
  }

  const scope = `Checked ${eligible.length} ad page(s): ${labels}. This is not a full-site SEO or speed audit.`;
  if (problems.length === 0) {
    const evidence = `${scope} The ad stack is not the clear cause of a weak LCP, INP, or CLS in this sample. No unit needs to be removed for speed.`;
    return {
      findings: [finding("pass", evidence, "Speed work should stay on the content and template, not on deleting a paying unit.", "Re-check after a template change if field LCP, INP, or CLS drops.")],
      checks: [{ name: "Ad weight against Core Web Vitals", status: "pass", evidence }],
    };
  }

  const status: Severity = problems.some((problem) => problem.severity === "fail") ? "fail" : "warn";
  const evidence = `${scope} ${problems.map((problem) => problem.text).join(" ")}`.slice(0, 900);
  return {
    findings: [
      finding(
        status,
        evidence,
        "A slow or shifting page can cut scroll depth and viewable time. Removing the paying unit would cut revenue to buy the metric.",
        "Lighten the ad stack by reserving slot height and delaying below-fold bidder scripts. Keep the unit that is in view.",
      ),
    ],
    checks: [{ name: "Ad weight against Core Web Vitals", status, evidence }],
  };
}

function finding(status: RevenueAuditFinding["status"], evidence: string, impact: string, recommendation: string): RevenueAuditFinding {
  return {
    status,
    title: "Ad weight against Core Web Vitals",
    evidence,
    impact,
    recommendation,
    confidence: status === "info" ? "low" : "medium",
  };
}

function band(score: number | null | undefined): Band {
  if (score === null || score === undefined || Number.isNaN(score)) return "unknown";
  if (score >= 0.9) return "good";
  if (score >= 0.5) return "needs";
  return "poor";
}

function worstBand(left: Band, right: Band): Band {
  const rank: Record<Band, number> = { poor: 0, needs: 1, unknown: 2, good: 3 };
  return rank[left] <= rank[right] ? left : right;
}

function headAdScripts(html: string): string[] {
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] || "";
  const tags = head.match(/<script\b[^>]*>/gi) || [];
  const found: string[] = [];
  for (const tag of tags) {
    const src = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1] || "";
    if (!src || !AD_SIGNAL.test(src)) continue;
    const blocking = !/\b(?:async|defer)\b/i.test(tag);
    found.push(`${blocking ? "blocking " : ""}${clip(src)}`);
  }
  return found;
}

function unreservedAdSlots(html: string): number {
  const divs = html.match(/<div\b[^>]*>/gi) || [];
  let count = 0;
  for (const tag of divs) {
    if (!/div-gpt-ad|adsbygoogle|sulvo|demand-supply|data-ad-slot/i.test(tag)) continue;
    if (/min-height|\bheight\s*:/i.test(tag)) continue;
    count += 1;
  }
  return count;
}

function clip(value: string): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > 160 ? `${clean.slice(0, 157)}...` : clean;
}
