export interface AuditChecklistOptions {
  /** Default true. False drops the lines that only apply when live browser diagnostics run. */
  includeBrowserChecks?: boolean;
  /** Directory tools accept only fill and viewability figures supplied for the check. */
  limitedMetrics?: boolean;
}

export function getAuditChecklist(options: AuditChecklistOptions = {}): string {
  const includeBrowserChecks = options.includeBrowserChecks !== false;
  return [
    "# Publisher Public Revenue Screen Checklist",
    "",
    "Use this public evidence screen for publisher sites where only public web evidence and optional caller-supplied metrics are available.",
    "",
    "Core checks:",
    "- Public server-side warning/error output",
    "- GPT, AdSense, Prebid, Amazon APS/TAM, and other visible demand signals",
    "- Consent and privacy signals",
    "- Refresh and ad UX risk",
    "- ads.txt accessibility and structural hygiene",
    "- HTTPS/certificate: expiry, hostname, trust, HTTP-to-HTTPS upgrade, and 14-day expiry warning",
    "- Ad crawler access: robots.txt Disallow/Crawl-delay for AmazonAdBot and Googlebot family, plus a live AmazonAdBot probe",
    "- Agentic readiness: adagents.json, standardized taxonomy tagging, audience segments, and a product/deals catalog a buyer agent can read",
    "- Supply-chain transparency signals",
    "- Core Web Vitals and bfcache readiness",
    "- Whether the ad stack is what is hurting LCP, INP, or CLS, and what can be lightened without removing the paying unit",
    "- Short indexation check on sampled pages that carry ads: canonical, noindex, soft 404, and obvious crawl traps",
    ...(includeBrowserChecks
      ? [
          "- Rendered ad-like slot inventory, collapsed slots, provider-aware request/console error signals, and selected provider privacy-review signals",
          "- Rendered Prebid auction health: wrapper version, bidder timeout, price granularity, floors configured, ad-unit and bidder counts, how many bidders returned bids, and user-ID/EID counts",
        ]
      : []),
    options.limitedMetrics
      ? "- Optional relevant figures already supplied by the user: dashboard fill rate and viewability percentage"
      : "- Optional caller-supplied revenue-driver inputs: ad density, page depth, dashboard viewability/fill balance, and session depth",
    "- Policy and trust signals: legal pages, restricted keywords, thin content, and social/contact links for manual review",
    "",
    "Interpretation notes:",
    "- This screen does not prove revenue loss, revenue lift, fill, CPM/RPM, IAB viewability, Better Ads status, policy compliance, or consent compliance.",
    ...(includeBrowserChecks
      ? ["- Live browser samples are directional and should be validated against ad-server, consent, browser, and analytics evidence."]
      : []),
    "- Keyword-only policy matches require manual review before being treated as confirmed violations.",
    "- Consent behavior must be tested in the relevant geography and first-visit state before drawing compliance conclusions.",
  ].join("\n");
}
