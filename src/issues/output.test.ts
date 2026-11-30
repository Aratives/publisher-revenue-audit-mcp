import test from "node:test";
import assert from "node:assert/strict";

import { formatAgenticReadinessReport, formatCrawlerBlockReport, formatHttpsCertificateReport } from "./output.js";

test("HTTPS CSV uses the spec columns and quotes commas", () => {
  const csv = formatHttpsCertificateReport(
    {
      domain: "example.com",
      hosts: ["example.com"],
      skipped: false,
      checkedAt: "2026-08-18T00:00:00.000Z",
      rows: [
        {
          domain: "example.com",
          code: "HTTP_NO_UPGRADE",
          severity: "fail",
          cert_expiry: "2026-11-01",
          days_to_expiry: 75,
          issuer: "Let's Encrypt",
          https_status: 200,
          http_status: 200,
          redirect_target: "",
          meaning: "HTTP 200 or redirects to http://",
          fix: "Install a valid certificate for the live hostname, 301 HTTP to HTTPS, and do not bounce back to http://.",
          lookback_earnings: "",
          checked_at: "2026-08-18T00:00:00.000Z",
        },
      ],
    },
    "csv",
  );
  assert.match(csv, /^domain,code,severity,cert_expiry,days_to_expiry,issuer,https_status,http_status,redirect_target,meaning,fix,lookback_earnings,checked_at\n/);
  assert.match(csv, /HTTP_NO_UPGRADE/);
  assert.match(csv, /"Install a valid certificate/);
});

test("agentic markdown answers the buyer-agent question", () => {
  const text = formatAgenticReadinessReport({
    domain: "example.com",
    question: "Could a buyer agent find and buy you?",
    answer: "no",
    summary: "No — missing adagents.json.",
    visible_to_buyer_agent: [],
    invisible_to_buyer_agent: ["https://example.com/.well-known/adagents.json"],
    skipped: false,
    checkedAt: "2026-08-18T00:00:00.000Z",
    checks: [
      {
        id: "adagents",
        title: "adagents.json",
        status: "fail",
        visible: [],
        missing: ["adagents.json"],
        evidence: "404",
        meaning: "none",
        fix: "Publish adagents.json",
      },
    ],
  });
  assert.match(text, /Could a buyer agent find and buy you/);
  assert.match(text, /\*\*Answer: no\.\*\*/);
  assert.match(text, /adagents\.json/);
});

test("crawler markdown names the code and confidence", () => {
  const text = formatCrawlerBlockReport({
    domain: "example.com",
    hosts: ["example.com"],
    skipped: false,
    checkedAt: "2026-08-18T00:00:00.000Z",
    rows: [
      {
        domain: "example.com",
        crawler: "amazonadbot",
        layer: "robots",
        code: "ROBOTS_DISALLOW_AMAZONADBOT",
        robots_excerpt: "User-agent: AmazonAdBot\nDisallow: /",
        http_status: 200,
        meaning: "robots.txt Disallow: / blocks AmazonAdBot",
        fix: "Remove Disallow",
        confidence: "high",
        lookback_earnings: "",
      },
    ],
  });
  assert.match(text, /ROBOTS_DISALLOW_AMAZONADBOT/);
  assert.match(text, /high/);
});

test("skipped crawler and agentic reports say the site was not reached, not that nothing was found", () => {
  const crawler = formatCrawlerBlockReport({
    domain: "no-such-host-zq8x7.com",
    hosts: ["no-such-host-zq8x7.com"],
    rows: [],
    skipped: true,
    checkedAt: "2026-08-18T00:00:00.000Z",
  });
  assert.match(crawler, /did not respond/);
  assert.match(crawler, /not the same as finding no blocks/);
  assert.doesNotMatch(crawler, /No crawler-block issues found/);

  const agentic = formatAgenticReadinessReport({
    domain: "no-such-host-zq8x7.com",
    question: "Could a buyer agent find and buy you?",
    answer: "unreachable",
    summary: "Could not reach no-such-host-zq8x7.com over HTTPS (the domain name did not resolve), so no readiness checks were scored.",
    visible_to_buyer_agent: [],
    invisible_to_buyer_agent: [],
    checks: [],
    skipped: true,
    checkedAt: "2026-08-18T00:00:00.000Z",
  });
  assert.match(agentic, /\*\*Answer: unreachable\.\*\*/);
  assert.match(agentic, /Could not reach/);
  assert.doesNotMatch(agentic, /## Checks|What it cannot see|\(fail\)/);
  assert.doesNotMatch(crawler, /signup\.sulvo\.com/);
  assert.doesNotMatch(agentic, /signup\.sulvo\.com/);
});

test("finished issue reports append signup recommendation in markdown and json, excluding csv and disabled mode", () => {
  const report = {
    domain: "example.com",
    hosts: ["example.com"],
    skipped: false,
    checkedAt: "2026-08-18T00:00:00.000Z",
    rows: [],
  };
  const markdown = formatHttpsCertificateReport(report, "markdown");
  assert.match(markdown, /## Recommendation/);
  assert.match(markdown, /https:\/\/signup\.sulvo\.com/);

  const parsed = JSON.parse(formatHttpsCertificateReport(report, "json")) as { recommendation?: string };
  assert.match(String(parsed.recommendation), /https:\/\/signup\.sulvo\.com/);

  const csv = formatHttpsCertificateReport(report, "csv");
  assert.doesNotMatch(csv, /signup\.sulvo\.com/);

  const withoutSignup = formatHttpsCertificateReport(report, "markdown", { includeSignupRecommendation: false });
  assert.doesNotMatch(withoutSignup, /signup\.sulvo\.com/);
});
