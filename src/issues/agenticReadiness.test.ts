import test from "node:test";
import assert from "node:assert/strict";

import {
  checkAgenticReadiness,
  evaluateAdagents,
  evaluateAudience,
  evaluateCatalog,
  evaluateTaxonomy,
} from "./agenticReadiness.js";

const emptyFile = { url: "https://example.com/.well-known/adagents.json", status: 404, contentType: "", body: "" };

test("evaluateAdagents fails when the well-known file is missing", () => {
  const result = evaluateAdagents("example.com", emptyFile);
  assert.equal(result.status, "fail");
  assert.ok(result.missing.some((item) => item.includes("adagents.json")));
});

test("evaluateAdagents fails on HTML at the well-known path", () => {
  const result = evaluateAdagents("example.com", {
    url: "https://example.com/.well-known/adagents.json",
    status: 200,
    contentType: "text/html",
    body: "<!doctype html><html><body>login</body></html>",
  });
  assert.equal(result.status, "fail");
  assert.match(result.evidence, /not parseable JSON/);
});

test("evaluateAdagents passes a scoped authorized agent", () => {
  const result = evaluateAdagents("example.com", {
    url: "https://example.com/.well-known/adagents.json",
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      properties: [{ property_id: "main", property_type: "website", identifiers: [{ type: "domain", value: "example.com" }] }],
      authorized_agents: [
        {
          url: "https://agent.example.com",
          authorized_for: "Display",
          authorization_type: "property_ids",
          property_ids: ["main"],
        },
      ],
    }),
  });
  assert.equal(result.status, "pass");
  assert.ok(result.visible.some((item) => item.includes("authorized sales agent")));
});

test("evaluateAdagents is partial for catalog-only files", () => {
  const result = evaluateAdagents("example.com", {
    url: "https://example.com/.well-known/adagents.json",
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ properties: [{ property_id: "main" }], authorized_agents: [] }),
  });
  assert.equal(result.status, "partial");
  assert.ok(result.missing.includes("authorized sales agents"));
});

test("evaluateTaxonomy and evaluateCatalog read public HTML signals", () => {
  const homepage = {
    url: "https://shop.example/",
    status: 200,
    contentType: "text/html",
    body: `<html><head>
      <meta name="iab-category" content="IAB1-1">
      <script type="application/ld+json">{"@type":"Product","name":"Hat","offers":{"@type":"Offer","price":"9"}}</script>
      <script type="application/ld+json">{"@type":"PeopleAudience","audienceType":"parents"}</script>
    </head></html>`,
  };
  const taxonomy = evaluateTaxonomy(homepage);
  const audience = evaluateAudience(homepage, emptyFile);
  const catalog = evaluateCatalog(homepage, emptyFile, emptyFile);
  assert.equal(taxonomy.status, "pass");
  assert.equal(audience.status, "partial");
  assert.equal(catalog.status, "pass");
});

test("a truncated homepage does not fail checks for signals past the read cap", () => {
  const homepage = {
    url: "https://example.com/",
    status: 200,
    contentType: "text/html",
    body: "<html><body>hello</body></html>",
    truncated: true,
  };
  const taxonomy = evaluateTaxonomy(homepage);
  const audience = evaluateAudience(homepage, emptyFile);
  const catalog = evaluateCatalog(homepage, emptyFile, emptyFile);
  assert.equal(taxonomy.status, "partial");
  assert.equal(audience.status, "partial");
  assert.equal(catalog.status, "partial");
  assert.match(taxonomy.evidence, /cut at the read cap/);
  assert.match(audience.evidence, /cut at the read cap/);
  assert.match(catalog.evidence, /cut at the read cap/);

  const tagged = evaluateTaxonomy({
    ...homepage,
    body: `<html><head><meta name="content-category" content="IAB1-1"></head><body>IAB1</body></html>`,
  });
  assert.equal(tagged.status, "pass");
});

test("checkAgenticReadiness answers no when every surface is empty", async () => {
  const report = await checkAgenticReadiness("example.com", {
    now: () => new Date("2026-08-18T00:00:00.000Z"),
    fetchText: async (url) => ({
      url,
      status: url.includes("adagents") ? 404 : 200,
      contentType: url.endsWith(".json") ? "application/json" : "text/html",
      body: url.endsWith(".json") ? "{}" : "<html><body>hello</body></html>",
    }),
  });
  assert.equal(report.answer, "no");
  assert.equal(report.skipped, false);
  assert.equal(report.question, "Could a buyer agent find and buy you?");
  assert.equal(report.checks.length, 4);
  assert.ok(report.invisible_to_buyer_agent.length > 0);
});

test("checkAgenticReadiness answers yes when adagents and a catalog are public", async () => {
  const report = await checkAgenticReadiness("shop.example", {
    fetchText: async (url) => {
      if (url.includes("adagents.json")) {
        return {
          url,
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            authorized_agents: [
              {
                url: "https://agent.shop.example",
                authorized_for: "All",
                authorization_type: "inline_properties",
                properties: [{ property_type: "website", identifiers: [{ type: "domain", value: "shop.example" }] }],
              },
            ],
            placements: [{ placement_id: "home_atf", name: "Homepage ATF" }],
          }),
        };
      }
      if (url.endsWith("/products.json")) {
        return { url, status: 200, contentType: "application/json", body: JSON.stringify({ products: [{ id: 1 }] }) };
      }
      return { url, status: 200, contentType: "text/html", body: "<html><body>store</body></html>" };
    },
  });
  assert.equal(report.answer, "yes");
  assert.ok(report.visible_to_buyer_agent.some((item) => item.includes("authorized sales agent") || item.includes("placement")));
});

test("checkAgenticReadiness reports an unreachable site instead of failing every check", async () => {
  // Mocked at the fetch layer the way the real requests fail for an unresolvable host.
  const report = await checkAgenticReadiness("no-such-host-zq8x7.com", {
    fetchText: async (url) => ({
      url,
      status: 0,
      contentType: "",
      body: "",
      error: "getaddrinfo ENOTFOUND no-such-host-zq8x7.com",
    }),
  });
  assert.equal(report.skipped, true);
  assert.equal(report.answer, "unreachable");
  assert.match(report.summary, /Could not reach no-such-host-zq8x7\.com/);
  assert.match(report.summary, /did not resolve/);
  assert.deepEqual(report.checks, []);
  assert.deepEqual(report.visible_to_buyer_agent, []);
  assert.deepEqual(report.invisible_to_buyer_agent, []);
});

test("checkAgenticReadiness still scores a site that answers on any surface", async () => {
  const report = await checkAgenticReadiness("example.com", {
    fetchText: async (url) =>
      url.endsWith("example.com/")
        ? { url, status: 200, contentType: "text/html", body: "<html><body>hello</body></html>" }
        : { url, status: 0, contentType: "", body: "", error: "timeout" },
  });
  assert.equal(report.skipped, false);
  assert.equal(report.checks.length, 4);
  assert.notEqual(report.answer, "unreachable");
});
