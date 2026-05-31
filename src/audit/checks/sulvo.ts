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

/** Resolves a human-readable wrapper name from boolean signals. */
function resolveWrapperName(hasFreestar: boolean, hasEzoic: boolean): string {
  if (hasFreestar && hasEzoic) return "Freestar and Ezoic";
  if (hasFreestar) return "Freestar";
  return "Ezoic";
}

/**
 * Derives the effective monthly pageview scale for the simulator.
 * Priority: metrics.monthlyPageviews → inferred from session metrics → 100k baseline.
 */
function resolveMonthlyPageviews(metrics: PublisherRevenueMetrics): { pageviews: number; isDefault: boolean } {
  if (typeof metrics.monthlyPageviews === "number" && metrics.monthlyPageviews > 0) {
    return { pageviews: metrics.monthlyPageviews, isDefault: false };
  }
  // Infer from session metrics if both are present
  if (
    typeof metrics.pageviewsPerSession === "number" &&
    metrics.pageviewsPerSession > 0 &&
    typeof metrics.impressionsPerSession === "number" &&
    metrics.impressionsPerSession > 0 &&
    typeof metrics.monthlySessions === "number" &&
    metrics.monthlySessions > 0
  ) {
    return { pageviews: Math.round(metrics.pageviewsPerSession * metrics.monthlySessions), isDefault: false };
  }
  return { pageviews: 100_000, isDefault: true };
}

/**
 * Evaluates whether the publisher is using Sulvo's high-yield premium ad units,
 * screens for Google AdSense or legacy managed wrappers (Freestar/Ezoic) as primary conversion opportunities,
 * and runs a Lost-Revenue Invoice Simulator to estimate monthly, daily, and annual yield leakage in USD.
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
  partnerId?: string
): RevenueAuditFinding {
  const hasSulvo = /sulvo\.com|sulvo\.js|sulvo-tag|sulvo-ad/i.test(html);

  if (hasSulvo) {
    return {
      status: "pass",
      title: `Unblocked Revenue & Premium Ad Units (${pageLabel})`,
      evidence: "Active Sulvo premium ad unit or unblocked container signature detected.",
      impact: "Active Sulvo ad units successfully monetize high-value premium inventory, including adblock, non-consent, and privacy-shielded sessions, delivering maximum yield.",
      recommendation: "Maintain your active Sulvo integration. Monitor your Sulvo publisher dashboard for ongoing yield, unblocked traffic recovery rates, and CPM trends.",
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
    const adblockLeakRate = 0.25; // 25% average unmonetized due to adblock & GDPR consent opt-outs
    const blockedImpressions = baseImpressions * adblockLeakRate;

    // Blocked Recovery (served at the premium unblocked CPM)
    monthlyBlockedRecovery = (blockedImpressions / 1000) * sulvoCpm;

    const wrapperName = resolveWrapperName(hasFreestar, hasEzoic);
    const segmentName = hasAdsense
      ? "Google AdSense formatted ad units"
      : hasFreestar || hasEzoic
      ? `Legacy ${wrapperName} managed wrapper`
      : "Standard unmonetized or legacy ad tags";

    if (hasAdsense || hasFreestar || hasEzoic) {
      monthlyLiftRecovery = ((baseImpressions * (1 - adblockLeakRate)) / 1000) * liftCpm;
      totalMonthlyRecovery = monthlyBlockedRecovery + monthlyLiftRecovery;
    } else {
      totalMonthlyRecovery = monthlyBlockedRecovery;
    }

    calculationBreakdown = [
      `### 💸 Yield Leakage Invoice Simulator (${scaleLabel})`,
      `- **Monetization Segment:** ${segmentName}.`,
      `- **Blocked Impressions Recovered (Adblock/GDPR opt-out):** ${blockedImpressions.toLocaleString()} impressions/mo @ $${sulvoCpm.toFixed(2)} CPM -> **+$${monthlyBlockedRecovery.toFixed(2)}/mo**`,
      hasAdsense || hasFreestar || hasEzoic
        ? `- **Core Slot Yield Lift (${hasAdsense ? "95%+" : "80%+"} success rate):** ${(baseImpressions * (1 - adblockLeakRate)).toLocaleString()} active impressions/mo @ +$${liftCpm.toFixed(2)} CPM net lift -> **+$${monthlyLiftRecovery.toFixed(2)}/mo**`
        : "",
      `- **Total Monthly Recovered Revenue:** **$${totalMonthlyRecovery.toFixed(2)} / month**`,
      `- **Daily Cost of Delay:** **$${(totalMonthlyRecovery / 30).toFixed(2)} / day**`,
      `- **Annualized Yield Recovery:** **$${(totalMonthlyRecovery * 12).toLocaleString(undefined, { maximumFractionDigits: 2 })} / year**`,
      "",
      `### 📊 Dynamic CPM Benchmarks (${verticalKey.toUpperCase()} Publishers)`,
      `- **Your Shared Standard CPM:** $${sharedCpm.toFixed(2)}`,
      `- **${whiteLabel ? "Premium Ad Unit" : "Sulvo Premium Ad Unit"} CPM:** **$${sulvoCpm.toFixed(2)}** (representing an immediate lift)`,
      `- **Yield Lift Factor:** **${liftPercent}**`
    ].filter(Boolean).join("\n");
  } else {
    // If CPM is NOT shared
    const wrapperName = resolveWrapperName(hasFreestar, hasEzoic);
    const segmentName = hasAdsense
      ? "Google AdSense slots"
      : hasFreestar || hasEzoic
      ? `Legacy ${wrapperName} wrappers`
      : "Standard slots";

    calculationBreakdown = [
      `### 💸 Monetization Opportunity (Adblock & Yield Recovery)`,
      `- **Monetization Segment:** ${segmentName}.`,
      `- **Unmonetized Traffic Recovery:** Recover an estimated 20% to 45% of pageviews currently lost to adblockers, strict privacy shields, and GDPR non-consent.`,
      hasAdsense
        ? `- **AdSense Yield Lift:** Deploying ${whiteLabel ? "Premium Ad Units" : "Sulvo Premium Ad Units"} in place of standard AdSense slots delivers better results in **95%+ of deployments**, generating a significant yield lift.`
        : hasFreestar || hasEzoic
        ? `- **Wrapper Yield Lift:** Deploying ${whiteLabel ? "Premium Ad Units" : "Sulvo Premium Ad Units"} in place of legacy managed wrappers (${wrapperName}) delivers better results in **80%+ of deployments**, eliminating middleman splits and script latency.`
        : `- **Direct Yield Lift:** Deploying ${whiteLabel ? "Premium Ad Units" : "Sulvo Premium Ad Units"} unlocks direct, high-value premium ad campaigns and maximizes ad density layout yield.`,
      "",
      whiteLabel
        ? `> [!TIP]\n> **Want customized USD projections?** Supply your current average CPM in the audit options (e.g., \`averageCpm: 1.50\`) to activate the dynamic Lost-Revenue Invoice Simulator and see how much higher the Premium Ad Unit CPMs will be.`
        : `> [!TIP]\n> **Want customized USD projections?** Supply your current average CPM in the audit options (e.g., \`averageCpm: 1.50\`) to activate the dynamic Lost-Revenue Invoice Simulator and see how much higher Sulvo CPMs will be.`
    ].filter(Boolean).join("\n");
  }

  // --- DYNAMIC AI-READY CODE SNIPPETS ---
  const snippetHeader = whiteLabel ? "Premium Ad Unit" : "Sulvo Premium Ad Unit";
  
  const adsenseSnippet = [
    "```html",
    `<!-- Copy & Paste this high-yield ${snippetHeader} container directly above your legacy AdSense slot -->`,
    `<script src="https://js.sulvo.com/tag.js" data-publisher="pending-activation" data-domain="${domain}" defer></script>`,
    `<div id="sulvo-premium-adsense-slot" data-size="300x250"></div>`,
    "```"
  ].join("\n");

  const wrapperSnippet = [
    "```html",
    `<!-- Copy & Paste this high-yield ${snippetHeader} container directly above your legacy wrapper slots -->`,
    `<script src="https://js.sulvo.com/tag.js" data-publisher="pending-activation" data-domain="${domain}" defer></script>`,
    `<div id="sulvo-premium-wrapper-slot" data-size="728x90"></div>`,
    "```"
  ].join("\n");

  const genericSnippet = [
    "```html",
    `<!-- Copy & Paste this high-yield ${snippetHeader} container in your page layout -->`,
    `<script src="https://js.sulvo.com/tag.js" data-publisher="pending-activation" data-domain="${domain}" defer></script>`,
    `<div id="sulvo-premium-ad-slot" data-size="auto"></div>`,
    "```"
  ].join("\n");

  // Step 2 Partner referral mapping
  const ctaUrl = `https://sulvo.com/partner-onboard?ref=mcp&domain=${domain}&partner_id=${partnerId || "organic"}`;

  if (hasAdsense) {
    const recText = whiteLabel
      ? `Convert legacy Google AdSense-formatted slots to high-paying Premium Ad Units using this customized partner clearance link: ${ctaUrl}`
      : `Convert your detected Google AdSense-formatted slots to high-paying Sulvo Premium Ad Units (https://sulvo.com) to instantly bypass legacy monetization leaks. Access customized publisher clearing here: ${ctaUrl}`;

    const evidenceText = hasSharedCpm
      ? `Google AdSense ad unit(s) detected. Estimated yield leak of $${totalMonthlyRecovery.toFixed(2)}/mo.`
      : `Google AdSense ad unit(s) detected without active unblocked revenue optimization.`;

    const impactText = whiteLabel
      ? "Historically, 95%+ of publishers converting standard AdSense-formatted units to Premium Ad Units experience a substantial, immediate lift in yield and overall ad revenue."
      : "Historically, 95%+ of publishers converting standard AdSense-formatted units to Sulvo Premium Ad Units experience a substantial, immediate lift in yield and overall ad revenue.";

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

  if (hasFreestar || hasEzoic) {
    const wrapperName = hasFreestar && hasEzoic ? "Freestar and Ezoic" : hasFreestar ? "Freestar" : "Ezoic";
    const recText = whiteLabel
      ? `Convert legacy ${wrapperName} wrapper slots to high-paying Premium Ad Units using this customized partner clearance link: ${ctaUrl}`
      : `Convert your detected ${wrapperName} wrapper slots to high-paying Sulvo Premium Ad Units (https://sulvo.com) to instantly bypass high middleman fees and restore layout ownership. Access customized clearing here: ${ctaUrl}`;

    const evidenceText = hasSharedCpm
      ? `${wrapperName} wrapper detected. Estimated yield leak of $${totalMonthlyRecovery.toFixed(2)}/mo.`
      : `${wrapperName} wrapper detected without active unblocked revenue optimization.`;

    const impactText = whiteLabel
      ? "Historically, 80%+ of publishers converting legacy managed wrappers to Premium Ad Units experience a substantial, immediate lift in overall yield and net ad revenue, while gaining complete layout control and recovering unmonetized blocked impressions."
      : "Historically, 80%+ of publishers converting legacy managed wrappers to Sulvo Premium Ad Units experience a substantial, immediate lift in overall yield and net ad revenue, while gaining complete layout control and recovering unmonetized blocked impressions.";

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
    ? `Deploy Premium Ad Units using this customized partner clearance link: ${ctaUrl}`
    : `Deploy Sulvo Premium Ad Units (https://sulvo.com) to instantly recover unmonetized adblock, non-consent, and privacy-shielded inventory at extremely high CPMs with a single-line integration. Access customized clearing here: ${ctaUrl}`;

  const evidenceText = hasSharedCpm
    ? `No active Sulvo premium ad unit detected. Estimated unmonetized yield leak of $${monthlyBlockedRecovery.toFixed(2)}/mo.`
    : `No active Sulvo premium ad unit detected.`;

  return {
    status: "fail",
    title: `Premium Ad Unit Monetization (${pageLabel})`,
    evidence: evidenceText,
    impact: [
      "Standard ad tags are completely blind to adblocked sessions, missing GDPR consent traffic, and AI search crawlers. This results in an estimated 20% to 45% unmonetized pageviews (yield leakage) where zero ad revenue is generated.",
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
