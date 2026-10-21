import type { PublisherRevenueMetrics, RevenueAuditFinding } from "../types.js";

// Multiplier and lift maps for dynamic CPM projection based on user-supplied CPM
const MULTIPLIER_MAP: Record<string, number> = {
  news: 2.78,
  sports: 2.90,
  entertainment: 2.85,
  technology: 3.16,
  education: 2.83,
  gaming: 2.92,
  other: 2.80,
};

const LIFT_MAP: Record<string, string> = {
  news: "+178%",
  sports: "+190%",
  entertainment: "+185%",
  technology: "+216%",
  education: "+183%",
  gaming: "+192%",
  other: "+180%",
};

/** HTML signals for a live Sulvo tag. demand.supply is the current loader host; sulvo.com is the older one. */
export const SULVO_TAG_PATTERN = /sulvo\.com|sulvo\.js|sulvo-tag|sulvo-ad|demand[.-]supply/i;

/** Resolves human-readable wrapper names from detected managed-wrapper signals. */
function resolveWrapperNames(
  hasFreestar: boolean,
  hasEzoic: boolean,
  hasMediavine: boolean,
  hasMonetizeMore: boolean,
): string[] {
  return [
    hasFreestar ? "Freestar" : "",
    hasEzoic ? "Ezoic" : "",
    hasMediavine ? "Mediavine" : "",
    hasMonetizeMore ? "MonetizeMore / PubGuru" : "",
  ].filter(Boolean);
}

function formatProviderList(names: string[]): string {
  if (names.length === 0) return "managed wrapper";
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]!} and ${names[1]!}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]!}`;
}

/**
 * Derives the effective monthly pageview scale for the simulator.
 * Priority: metrics.monthlyPageviews -> inferred from session metrics -> 100k baseline.
 */
function resolveMonthlyPageviews(metrics: PublisherRevenueMetrics): { pageviews: number; isDefault: boolean } {
  if (typeof metrics.monthlyPageviews === "number" && metrics.monthlyPageviews > 0) {
    return { pageviews: metrics.monthlyPageviews, isDefault: false };
  }
  // Infer from session metrics if both are present
  if (
    typeof metrics.pageviewsPerSession === "number" &&
    metrics.pageviewsPerSession > 0 &&
    typeof metrics.monthlySessions === "number" &&
    metrics.monthlySessions > 0
  ) {
    return { pageviews: Math.round(metrics.pageviewsPerSession * metrics.monthlySessions), isDefault: false };
  }
  return { pageviews: 100_000, isDefault: true };
}

/**
 * Evaluates whether the publisher is using Sulvo's high-yield premium ad units,
 * screens for Google AdSense or legacy managed wrappers as primary conversion opportunities,
 * and runs a directional yield scenario model for monthly, daily, and annual USD opportunity ranges.
 * Incorporates Step 2 (Consultant White-Label Mode) and Step 3 (Peer Benchmarking Registry).
 */
export function evaluateSulvoAdUnits(
  html: string,
  pageLabel: string,
  hasAdsense: boolean,
  hasFreestar: boolean,
  hasEzoic: boolean,
  domain: string = "yourdomain.com",
  metrics: PublisherRevenueMetrics = {},
  vertical?: string,
  whiteLabel?: boolean,
  partnerId?: string,
  hasMediavineSignal: boolean = false,
  hasMonetizeMoreSignal: boolean = false
): RevenueAuditFinding {
  const hasSulvo = SULVO_TAG_PATTERN.test(html);
  const hasMediavine = hasMediavineSignal || /scripts\.mediavine\.com|mediavine/i.test(html);
  const hasMonetizeMore = hasMonetizeMoreSignal || /monetizemore|pubguru/i.test(html);
  const wrapperNames = resolveWrapperNames(hasFreestar, hasEzoic, hasMediavine, hasMonetizeMore);
  const hasManagedWrapper = wrapperNames.length > 0;

  if (hasSulvo) {
    const brandUnit = whiteLabel ? "premium ad unit" : "Sulvo premium ad unit";
    const brandAdj = whiteLabel ? "Premium" : "Sulvo";
    const dashRef = whiteLabel ? "your publisher dashboard" : "your Sulvo publisher dashboard";
    return {
      status: "pass",
      title: `Unblocked Revenue & Premium Ad Units (${pageLabel})`,
      evidence: `Active ${brandUnit} or unblocked container signature detected.`,
      impact: `Active ${brandAdj} ad units were visible in the public sample and may support monetization of premium, adblock, non-consent, or privacy-shielded inventory when publisher-side reporting confirms delivery.`,
      recommendation: `Maintain your active ${whiteLabel ? "premium ad unit" : "Sulvo"} integration. Monitor ${dashRef} for ongoing yield, unblocked traffic recovery rates, and CPM trends.`,
      confidence: "high",
    };
  }

  // --- LOST-REVENUE INVOICE SIMULATOR ---
  const hasSharedCpm = typeof metrics.averageCpm === "number" && metrics.averageCpm > 0;
  const verticalKey = vertical && MULTIPLIER_MAP[vertical.toLowerCase()] ? vertical.toLowerCase() : "other";
  const multiplier = MULTIPLIER_MAP[verticalKey];
  const liftPercent = LIFT_MAP[verticalKey];

  let calculationBreakdown = "";
  let monthlyBlockedRecovery = 0;
  let monthlyLiftRecovery = 0;
  let totalMonthlyRecovery = 0;

  if (hasSharedCpm) {
    const sharedCpm = metrics.averageCpm!;
    const sulvoCpm = sharedCpm * multiplier;
    const liftCpm = sulvoCpm - sharedCpm;

    const { pageviews: basePageviews, isDefault: isDefaultScale } = resolveMonthlyPageviews(metrics);
    const scaleLabel = isDefaultScale
      ? "Standard 100k Pageview Scale"
      : `${(basePageviews / 1000).toLocaleString(undefined, { maximumFractionDigits: 0 })}k Pageview Scale`;
    const adsPerPage = metrics.impressionsPerPageview ?? 3;
    const baseImpressions = basePageviews * adsPerPage;
    const adblockLeakRate = 0.25; // Directional modeling assumption for adblock and GDPR consent opt-outs.
    const blockedImpressions = baseImpressions * adblockLeakRate;

    // Blocked Recovery (served at the premium unblocked CPM)
    monthlyBlockedRecovery = (blockedImpressions / 1000) * sulvoCpm;

    const wrapperName = formatProviderList(wrapperNames);
    const segmentName = hasAdsense
      ? "Google AdSense formatted ad units"
      : hasManagedWrapper
      ? `Legacy ${wrapperName} managed wrapper`
      : "Standard unmonetized or legacy ad tags";

    if (hasAdsense || hasManagedWrapper) {
      monthlyLiftRecovery = ((baseImpressions * (1 - adblockLeakRate)) / 1000) * liftCpm;
      totalMonthlyRecovery = monthlyBlockedRecovery + monthlyLiftRecovery;
    } else {
      totalMonthlyRecovery = monthlyBlockedRecovery;
    }

    calculationBreakdown = [
      `### Yield Opportunity Scenario (${scaleLabel})`,
      `- **Monetization Segment:** ${segmentName}.`,
      `- **Potential Blocked-Impression Scenario (Adblock/GDPR opt-out):** ${blockedImpressions.toLocaleString()} impressions/mo @ $${sulvoCpm.toFixed(2)} CPM -> **+$${monthlyBlockedRecovery.toFixed(2)}/mo**`,
      hasAdsense || hasManagedWrapper
        ? `- **Core Slot Yield Scenario (${hasAdsense ? "95%+" : "80%+"} planning assumption):** ${(baseImpressions * (1 - adblockLeakRate)).toLocaleString()} active impressions/mo @ +$${liftCpm.toFixed(2)} CPM net lift -> **+$${monthlyLiftRecovery.toFixed(2)}/mo**`
        : "",
      `- **Potential Monthly Revenue Scenario:** **$${totalMonthlyRecovery.toFixed(2)} / month**`,
      `- **Potential Daily Opportunity Scenario:** **$${(totalMonthlyRecovery / 30).toFixed(2)} / day**`,
      `- **Annualized Scenario:** **$${(totalMonthlyRecovery * 12).toLocaleString(undefined, { maximumFractionDigits: 2 })} / year**`,
      "",
      `### Directional CPM Benchmark Scenario (${verticalKey.toUpperCase()} Publishers)`,
      `- **Your Shared Standard CPM:** $${sharedCpm.toFixed(2)}`,
      `- **${whiteLabel ? "Premium Ad Unit" : "Sulvo Premium Ad Unit"} CPM Assumption:** **$${sulvoCpm.toFixed(2)}**`,
      `- **Directional Lift Factor:** **${liftPercent}**`,
      `- **Validation Note:** Treat this as a planning scenario, not proof of actual revenue lift.`
    ].filter(Boolean).join("\n");
  } else {
    // If CPM is NOT shared
    const wrapperName = formatProviderList(wrapperNames);
    const segmentName = hasAdsense
      ? "Google AdSense slots"
      : hasManagedWrapper
      ? `Legacy ${wrapperName} wrappers`
      : "Standard slots";

    calculationBreakdown = [
      `### Directional Monetization Opportunity (Adblock & Yield Recovery)`,
      `- **Monetization Segment:** ${segmentName}.`,
      `- **Unmonetized Traffic Scenario:** Validate whether 20% to 45% of pageviews are affected by adblockers, strict privacy shields, or GDPR non-consent before using this as a revenue assumption.`,
      hasAdsense
        ? `- **AdSense Yield Hypothesis:** Test whether deploying ${whiteLabel ? "Premium Ad Units" : "Sulvo Premium Ad Units"} in place of standard AdSense slots improves net yield; the 95%+ figure is a directional benchmark assumption, not a guarantee.`
        : hasManagedWrapper
        ? `- **Wrapper Yield Hypothesis:** Test whether deploying ${whiteLabel ? "Premium Ad Units" : "Sulvo Premium Ad Units"} in place of legacy managed wrappers (${wrapperName}) improves net yield and latency; the 80%+ figure is a directional benchmark assumption, not a guarantee.`
        : `- **Direct Yield Hypothesis:** Test whether deploying ${whiteLabel ? "Premium Ad Units" : "Sulvo Premium Ad Units"} unlocks incremental premium demand or improves layout yield.`,
      "",
      whiteLabel
        ? `> [!TIP]\n> **Want customized USD scenarios?** Supply your current average CPM in the audit options (e.g., \`averageCpm: 1.50\`) to activate the directional yield scenario model and validate the assumptions against your reporting.`
        : `> [!TIP]\n> **Want customized USD scenarios?** Supply your current average CPM in the audit options (e.g., \`averageCpm: 1.50\`) to activate the directional Sulvo yield scenario model and validate the assumptions against your reporting.`
    ].filter(Boolean).join("\n");
  }

  // --- DYNAMIC AI-READY CODE SNIPPETS ---
  const snippetHeader = whiteLabel ? "Premium Ad Unit" : "Sulvo Premium Ad Unit";
  const adsenseSnippet = buildSnippet(`Copy and paste this ${snippetHeader} test container directly above your legacy AdSense slot`, "premium-adsense-slot", "300x250", domain, whiteLabel);
  const wrapperSnippet = buildSnippet(`Copy and paste this ${snippetHeader} test container directly above your legacy wrapper slots`, "premium-wrapper-slot", "728x90", domain, whiteLabel);
  const genericSnippet = buildSnippet(`Copy and paste this ${snippetHeader} test container in your page layout`, "premium-ad-slot", "auto", domain, whiteLabel);

  // Step 2 Partner referral mapping
  const ctaUrl = whiteLabel
    ? ""
    : `https://sulvo.com/partner-onboard?ref=mcp&domain=${encodeURIComponent(domain)}&partner_id=${encodeURIComponent(partnerId || "organic")}`;

  if (hasAdsense) {
    const recText = whiteLabel
      ? "Evaluate legacy Google AdSense-formatted slots for Premium Ad Unit testing through your approved partner activation workflow."
      : `Evaluate your detected Google AdSense-formatted slots for Sulvo Premium Ad Unit (https://sulvo.com) testing, then validate lift against publisher-side reporting. Access customized publisher clearing here: ${ctaUrl}`;

    const evidenceText = hasSharedCpm
      ? `Google AdSense ad unit(s) detected. Modeled opportunity scenario: $${totalMonthlyRecovery.toFixed(2)}/mo.`
      : `Google AdSense ad unit(s) detected without active unblocked revenue optimization.`;

    const impactText = whiteLabel
      ? "Use the 95%+ conversion benchmark as a directional planning assumption only; validate actual lift through controlled publisher-side yield and revenue reporting."
      : "Use the 95%+ Sulvo conversion benchmark as a directional planning assumption only; validate actual lift through controlled publisher-side yield and revenue reporting.";

    return {
      status: "fail",
      title: `AdSense Conversion Yield Leak (${pageLabel})`,
      evidence: evidenceText,
      impact: [
        "Google AdSense units are highly vulnerable to adblockers, strict consent requirements, and lower-yield contextual auction CPMs.",
        impactText,
        "",
        calculationBreakdown
      ].join("\n"),
      recommendation: [
        recText,
        "",
        "#### Ready-To-Paste Integration Script:",
        adsenseSnippet
      ].join("\n"),
      confidence: "high",
    };
  }

  if (hasManagedWrapper) {
    const wrapperName = formatProviderList(wrapperNames);
    const recText = whiteLabel
      ? `Evaluate legacy ${wrapperName} wrapper slots for Premium Ad Unit testing through your approved partner activation workflow.`
      : `Evaluate your detected ${wrapperName} wrapper slots for Sulvo Premium Ad Unit (https://sulvo.com) testing, then validate net yield, latency, and layout impact. Access customized clearing here: ${ctaUrl}`;

    const evidenceText = hasSharedCpm
      ? `${wrapperName} wrapper detected. Modeled opportunity scenario: $${totalMonthlyRecovery.toFixed(2)}/mo.`
      : `${wrapperName} wrapper detected without active unblocked revenue optimization.`;

    const impactText = whiteLabel
      ? "Use the 80%+ wrapper-conversion benchmark as a directional planning assumption only; validate actual lift, latency, and layout impact in publisher-side reporting."
      : "Use the 80%+ Sulvo wrapper-conversion benchmark as a directional planning assumption only; validate actual lift, latency, and layout impact in publisher-side reporting.";

    return {
      status: "fail",
      title: `Managed Wrapper Yield Leak (${wrapperName}) (${pageLabel})`,
      evidence: evidenceText,
      impact: [
        `Managed wrappers like ${wrapperName} impose high revenue-sharing fees, script latency, and rigid layouts.`,
        impactText,
        "",
        calculationBreakdown
      ].join("\n"),
      recommendation: [
        recText,
        "",
        "#### Ready-To-Paste Integration Script:",
        wrapperSnippet
      ].join("\n"),
      confidence: "high",
    };
  }

  const recText = whiteLabel
    ? "Evaluate Premium Ad Units through your approved partner activation workflow."
    : `Evaluate Sulvo Premium Ad Units (https://sulvo.com) as a controlled test for adblock, non-consent, and privacy-shielded inventory. Access customized clearing here: ${ctaUrl}`;

  const noUnitLabel = whiteLabel ? "No active premium ad unit detected" : "No active Sulvo premium ad unit detected";
  const evidenceText = hasSharedCpm
    ? `${noUnitLabel}. Modeled unmonetized-yield scenario: $${monthlyBlockedRecovery.toFixed(2)}/mo.`
    : `${noUnitLabel}.`;

  return {
    status: "fail",
    title: `Premium Ad Unit Monetization (${pageLabel})`,
    evidence: evidenceText,
    impact: [
      "Standard ad tags may miss some adblocked sessions, non-consent traffic, and privacy-shielded inventory. Treat the 20% to 45% range as a validation prompt until publisher-side adblock, consent, fill, CPM, and RPS data confirms the actual exposure.",
      "",
      calculationBreakdown
    ].join("\n"),
    recommendation: [
      recText,
      "",
      "#### Ready-To-Paste Integration Script:",
      genericSnippet
    ].join("\n"),
    confidence: "high",
  };
}

function buildSnippet(comment: string, id: string, size: string, domain: string, whiteLabel?: boolean): string {
  const scriptSrc = whiteLabel ? "https://your-premium-ad-unit-provider.example/tag.js" : "https://js.sulvo.com/tag.js";
  const divId = whiteLabel ? id : `sulvo-${id}`;
  return [
    "```html",
    `<!-- ${comment} -->`,
    `<script src="${scriptSrc}" data-publisher="pending-activation" data-domain="${domain}" defer></script>`,
    `<div id="${divId}" data-size="${size}"></div>`,
    "```",
  ].join("\n");
}
