import test from "node:test";
import assert from "node:assert/strict";

import { checkCrawlerBlocks, parseRobotsGroups, probeFinding, robotsFindings } from "./crawlerBlocks.js";

test("parseRobotsGroups keeps allow/disallow scoped to the preceding user-agent group", () => {
  const groups = parseRobotsGroups(`
User-agent: *
Disallow: /

User-agent: AmazonAdBot
Allow: /
`);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0]?.agents, ["*"]);
  assert.equal(groups[0]?.rules[0]?.kind, "disallow");
  assert.deepEqual(groups[1]?.agents, ["amazonadbot"]);
  assert.equal(groups[1]?.rules[0]?.kind, "allow");
});

test("robotsFindings fails Amazon Disallow and crawl-delay, and ignores * when Amazon has its own group", () => {
  const blocked = robotsFindings("example.com", {
    status: 200,
    contentType: "text/plain",
    body: "User-agent: AmazonAdBot\nDisallow: /\nCrawl-delay: 10\n",
  });
  assert.deepEqual(
    blocked.map((row) => row.code).sort(),
    ["ROBOTS_CRAWLDELAY_AMAZONADBOT", "ROBOTS_DISALLOW_AMAZONADBOT"],
  );

  const allowed = robotsFindings("example.com", {
    status: 200,
    contentType: "text/plain",
    body: "User-agent: *\nDisallow: /\n\nUser-agent: AmazonAdBot\nAllow: /\n",
  });
  assert.equal(allowed.some((row) => row.code === "ROBOTS_DISALLOW_AMAZONADBOT"), false);
});

test("robotsFindings treats a missing file as allow-all and HTML/401 as unreadable", () => {
  assert.deepEqual(robotsFindings("example.com", { status: 404, contentType: "text/plain", body: "" }), []);
  const unreadable = robotsFindings("example.com", {
    status: 200,
    contentType: "text/html",
    body: "<!doctype html><html><body>login</body></html>",
  });
  assert.equal(unreadable[0]?.code, "ROBOTS_UNREADABLE");
  assert.equal(unreadable[0]?.confidence, "high");
});

test("robotsFindings fails Googlebot family Disallow including via *", () => {
  const rows = robotsFindings("example.com", {
    status: 200,
    contentType: "text/plain",
    body: "User-agent: *\nDisallow: /\n",
  });
  assert.equal(rows.some((row) => row.code === "ROBOTS_DISALLOW_GOOGLEBOT"), true);
  assert.equal(rows.some((row) => row.code === "ROBOTS_DISALLOW_AMAZONADBOT"), true);
});

test("probeFinding warns on 403/challenge and skips 5xx/timeout", () => {
  assert.equal(probeFinding("example.com", { status: 200, body: "ok" }), undefined);
  assert.equal(probeFinding("example.com", { status: 503, body: "" }), undefined);
  assert.equal(probeFinding("example.com", { status: 0, body: "", error: "timeout" }), undefined);
  const blocked = probeFinding("example.com", { status: 403, body: "cf-challenge" });
  assert.equal(blocked?.code, "WAF_BLOCK_AMAZONADBOT");
  assert.equal(blocked?.confidence, "medium");
  assert.equal(blocked?.layer, "probe");
});

test("checkCrawlerBlocks uses injected fetchers and does not treat WAF as a hard fail", async () => {
  const report = await checkCrawlerBlocks("example.com", {
    resolveHost: async (host) => host === "example.com",
    fetchRobots: async () => ({
      status: 200,
      contentType: "text/plain",
      body: "User-agent: AmazonAdBot\nDisallow: /\n",
    }),
    probe: async (_url, userAgent) =>
      userAgent.includes("AmazonAdBot") ? { status: 403, body: "captcha" } : { status: 200, body: "ok" },
  });
  assert.equal(report.rows.some((row) => row.code === "ROBOTS_DISALLOW_AMAZONADBOT" && row.layer === "robots"), true);
  assert.equal(report.rows.some((row) => row.code === "WAF_BLOCK_AMAZONADBOT" && row.confidence === "medium"), true);
});

test("checkCrawlerBlocks reports skipped, not an empty pass, when the site cannot be reached", async () => {
  // Mocked at the fetch layer the way the real requests fail for an unresolvable host.
  const offline = "getaddrinfo ENOTFOUND no-such-host-zq8x7.com";
  const report = await checkCrawlerBlocks("no-such-host-zq8x7.com", {
    resolveHost: async () => false,
    fetchRobots: async () => ({ status: 0, body: "", contentType: "", error: offline }),
    probe: async () => ({ status: 0, body: "", error: offline }),
  });
  assert.equal(report.skipped, true);
  assert.deepEqual(report.rows, []);
  assert.deepEqual(report.hosts, ["no-such-host-zq8x7.com"]);
});

test("checkCrawlerBlocks is not skipped when any host answers, even with no findings", async () => {
  const report = await checkCrawlerBlocks("example.com", {
    resolveHost: async () => true,
    fetchRobots: async (url) =>
      url.includes("www.") ? { status: 0, body: "", contentType: "", error: "timeout" } : { status: 404, body: "", contentType: "text/plain" },
    probe: async (url) => (url.includes("www.") ? { status: 0, body: "", error: "timeout" } : { status: 200, body: "ok" }),
  });
  assert.equal(report.skipped, false);
  assert.deepEqual(report.rows, []);
});
