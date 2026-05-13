# Sample Report

# Publisher Public Revenue Screen: example.com

Generated: 2026-05-13T12:00:00.000Z
Status: completed

## Executive Summary

Public evidence screen completed for example.com. 0 fail, 1 warn, 2 manual-review, and 4 pass finding(s) were generated. The highest-value next step is to validate flagged public signals against ad-server, analytics, consent, and browser evidence.

## Status Legend

- FAIL: Public evidence suggests broken or inaccessible monetization plumbing that should be checked first.
- WARN: Public evidence suggests a risk signal, but publisher-side validation is still required.
- MANUAL_REVIEW: The public crawl found a question to validate; it is not a confirmed issue.
- INFO/PASS: Contextual or reassuring public signal.

## What To Do First

- P1: Consent signals - Privacy + Ad Ops should validate with first-visit geography tests, CMP event timing, privacy strings, and request mode.

## Revenue Impact Matrix

### 1. P1: Consent signals

- Impact: Regulated traffic can lose addressability or create compliance risk without correct consent sequencing.
- Confidence: low
- Effort: medium
- Owner: Privacy + Ad Ops
- Validate with: EU/UK first-visit test, CMP event timing, TCF/GPP values, and personalized/non-personalized ad requests.

## Actionable Public Signals

### [WARN] Consent signals (homepage)

Evidence: No common CMP vendor or consent API signal detected in static HTML.

Why it matters: Regulated traffic can lose addressability or create compliance risk without correct consent sequencing.

First action: Run a true EU/UK first-visit test and verify CMP event timing, TCF/GPP values, and ad request mode.

Likely owner: Privacy + Ad Ops

Evidence to collect: First-visit browser tests by geography, CMP event timing, TCF/GPP/USP strings, and ad request privacy parameters.

What good looks like: Consent APIs and privacy strings are available before relevant auctions in tested regulated geographies.

Confidence: low

## Manual Review Items

### [MANUAL_REVIEW] Revenue-driver metrics needed

Evidence: No impressions/pageview or impressions/session value was supplied.

Why it matters: Public crawling cannot measure true monetizable depth or session inventory.

First action: Validate impressions per pageview, impressions per session, pageviews per session, fill, CPM, and RPS in the ad server and analytics.

Likely owner: Revenue operations + Ad Ops

Evidence to collect: Ad-server, analytics, browser, and template-level evidence before treating this as confirmed.

What good looks like: Publisher-side systems confirm the public signal is expected or resolved.

Confidence: high

## Limitations

- This public evidence screen sampled the homepage plus up to 1 discovered same-domain content page(s). It does not crawl a full site.
- The report does not prove revenue loss, revenue lift, fill rate, CPM/RPM, IAB viewability, Better Ads status, policy compliance, or consent compliance.
- Commercial impact should be validated against the publisher's ad server, analytics, consent tooling, and direct browser testing before decisions.
