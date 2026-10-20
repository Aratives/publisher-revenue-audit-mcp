import test from "node:test";
import assert from "node:assert/strict";

import { analyzeAdPageIndexation, googlebotBlocksPath } from "./adPageIndexation.js";

const adPage = "<html><head><script src=\"https://live.demand.supply/up.js\"></script></head><body><h1>Story</h1></body></html>";

test("analyzeAdPageIndexation fails a noindex tag on an ad page", () => {
  const html = adPage.replace("</head>", "<meta name=\"robots\" content=\"noindex, follow\"></head>");
  const result = analyzeAdPageIndexation({
    pages: [{ url: "https://example.com/news/story", html, label: "content page 1", status: 200 }],
    robotsTxt: "User-agent: *\nAllow: /\n",
    robotsChecked: true,
  });
  assert.equal(result.findings[0]?.status, "fail");
  assert.match(result.findings[0]?.evidence || "", /noindex/);
  assert.match(result.findings[0]?.evidence || "", /Not a 200-factor SEO audit/);
});

test("analyzeAdPageIndexation warns when the canonical leaves the ad URL", () => {
  const html = adPage.replace("</head>", "<link rel=\"canonical\" href=\"https://other.example/news/story\"></head>");
  const result = analyzeAdPageIndexation({
    pages: [{ url: "https://example.com/news/story", html, label: "content page 1", status: 200 }],
    robotsChecked: true,
    robotsTxt: "",
  });
  assert.equal(result.findings[0]?.status, "warn");
  assert.match(result.findings[0]?.evidence || "", /canonical host/);
});

test("analyzeAdPageIndexation warns on a soft 404 and ignores a page with no ads", () => {
  const soft = "<html><head><title>404 Page not found</title><script src=\"https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js\"></script></head><body><h1>Page not found</h1></body></html>";
  const clean = "<html><head><title>About</title></head><body><h1>About</h1></body></html>";
  const result = analyzeAdPageIndexation({
    pages: [
      { url: "https://example.com/missing", html: soft, label: "homepage", status: 200 },
      { url: "https://example.com/about", html: clean, label: "about", status: 200 },
    ],
    robotsChecked: false,
  });
  assert.equal(result.findings[0]?.status, "warn");
  assert.match(result.findings[0]?.evidence || "", /soft|missing page|HTTP 200/i);
  assert.doesNotMatch(result.findings[0]?.evidence || "", /about/);
});

test("googlebotBlocksPath prefers the Googlebot group over a blanket disallow", () => {
  const robots = ["User-agent: *", "Disallow: /", "User-agent: Googlebot", "Allow: /news", "Disallow: /private"].join("\n");
  assert.equal(googlebotBlocksPath(robots, "https://example.com/news/story"), false);
  assert.equal(googlebotBlocksPath(robots, "https://example.com/private/deals"), true);
});
