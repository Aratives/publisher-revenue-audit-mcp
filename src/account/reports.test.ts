import test from "node:test";
import assert from "node:assert/strict";

import {
  SulvoApiError,
  deleteAdvancedReport,
  formatSulvoReport,
  getDirectBidderAnalysisReport,
  getReportByDate,
  listAdvancedReports,
  saveAdvancedReport,
} from "./reports.js";

const API = "https://surge.sulvo.test/api";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test("getReportByDate sends the API key as a Bearer token with normalized query params", async () => {
  let receivedUrl = "";
  let receivedAuth: unknown;
  let receivedCookie: unknown;
  const fetchImpl: typeof fetch = async (url, init) => {
    receivedUrl = String(url);
    const headers = init?.headers as Record<string, string>;
    receivedAuth = headers.authorization;
    receivedCookie = headers.cookie;
    return jsonResponse({ data: [{ date: "2026-06-01", impressions: 1000, earnings: 2.5 }] });
  };

  const data = await getReportByDate(
    { start: "2026-06-01", end: "2026-06-07", domains: ["https://www.example.com/"], adRoots: ["root-1"], adProvider: "relabe" },
    { apiKey: "key-123", apiUrl: API, fetchImpl },
  );

  const url = new URL(receivedUrl);
  assert.equal(url.pathname, "/api/v1/reports/by-date");
  assert.equal(receivedAuth, "Bearer key-123");
  assert.equal(receivedCookie, undefined); // reads use the key, not the session cookie
  assert.equal(url.searchParams.get("start"), "2026-06-01T00:00:00.000Z");
  assert.equal(url.searchParams.get("end"), "2026-06-07T23:59:59.999Z");
  assert.deepEqual(url.searchParams.getAll("domains"), ["example.com"]);
  assert.deepEqual(url.searchParams.getAll("adRoots"), ["root-1"]);
  assert.equal(url.searchParams.get("adProvider"), "relabe");
  assert.deepEqual(data, [{ date: "2026-06-01", impressions: 1000, earnings: 2.5 }]);
});

test("read reports preserve upstream data; MCP/CLI formatting owns redaction", async () => {
  const upstreamRow = {
    month: "2019-01",
    rows: 375,
    domainCount: 2,
    dashboardEarnings: 1898.094,
    grossEarnings: 2515.98,
    impressions: 1999738,
    Pageviews: 0,
    adrequest: 5756425,
    adrequests: 5756426,
    adRequest: 5756426,
    adRequests: 5756427,
    RequestRpm: 0.3297,
    requestRPM: 0.3297,
    clicks: 0,
    dashboardCpm: 0.9492,
  };
  const fetchImpl: typeof fetch = async () =>
    jsonResponse({
      data: [upstreamRow],
    });

  const data = await getReportByDate({ start: "2019-01-01", end: "2019-01-31" }, { apiKey: "key-123", apiUrl: API, fetchImpl });

  assert.deepEqual(data, [upstreamRow]);
});

test("read reports require an API key", async () => {
  const original = process.env.SULVO_API_KEY;
  delete process.env.SULVO_API_KEY;
  try {
    await assert.rejects(
      () => getReportByDate({ start: "2026-06-01", end: "2026-06-07" }, { apiUrl: API, fetchImpl: async () => jsonResponse({ data: [] }) }),
      (error) => error instanceof SulvoApiError && /SULVO_API_KEY/.test(error.message),
    );
  } finally {
    restore("SULVO_API_KEY", original);
  }
});

test("getDirectBidderAnalysisReport passes the bidder and returns the keyed envelope", async () => {
  let receivedUrl = "";
  const fetchImpl: typeof fetch = async (url) => {
    receivedUrl = String(url);
    return jsonResponse({ data: { "example.com": [{ directBidder: "sovrn", directEarnings: 12.3 }] } });
  };
  const data = await getDirectBidderAnalysisReport(
    { directBidder: "sovrn", start: "2026-06-01", end: "2026-06-01" },
    { apiKey: "k", apiUrl: API, fetchImpl },
  );
  const url = new URL(receivedUrl);
  assert.equal(url.pathname, "/api/v1/reports/direct-bidder-analysis");
  assert.equal(url.searchParams.get("directBidder"), "sovrn");
  assert.ok(data && typeof data === "object" && "example.com" in (data as Record<string, unknown>));

  await assert.rejects(
    () => getDirectBidderAnalysisReport({ directBidder: "" }, { apiKey: "k", apiUrl: API, fetchImpl }),
    SulvoApiError,
  );
});

test("saveAdvancedReport posts to /api/v2 with the Bearer key and validates input", async () => {
  let receivedAuth: unknown;
  let receivedCookie: unknown;
  let receivedBody: Record<string, unknown> | undefined;
  const fetchImpl: typeof fetch = async (url, init) => {
    assert.equal(String(url), "https://surge.sulvo.test/api/v2/reports/save-advanced-report");
    receivedAuth = (init?.headers as Record<string, string>).authorization;
    receivedCookie = (init?.headers as Record<string, string>).cookie;
    receivedBody = JSON.parse(String(init?.body));
    return jsonResponse({ data: { _id: "rep-1", reportType: "dimensions" } });
  };

  const saved = await saveAdvancedReport(
    { reportType: "dimensions", toAddress: "Me@Example.com", immediateRun: true, domains: ["https://www.example.com/"], dimensions: ["country"] },
    "key-123",
    { apiUrl: API, fetchImpl },
  );

  assert.equal(receivedAuth, "Bearer key-123");
  assert.equal(receivedCookie, undefined); // writes use the key, not a session cookie
  assert.equal(receivedBody?.reportType, "dimensions");
  assert.equal(receivedBody?.toAddress, "me@example.com");
  assert.equal(receivedBody?.immediateRun, true);
  assert.deepEqual(receivedBody?.domains, ["example.com"]);
  assert.deepEqual(receivedBody?.dimensions, ["country"]);
  assert.equal((saved as { _id?: string })._id, "rep-1");
});

test("listAdvancedReports GETs /api/v2 with the Bearer key", async () => {
  let receivedMethod: unknown;
  let receivedAuth: unknown;
  const fetchImpl: typeof fetch = async (url, init) => {
    receivedMethod = init?.method;
    receivedAuth = (init?.headers as Record<string, string>).authorization;
    assert.equal(String(url), "https://surge.sulvo.test/api/v2/reports/advanced-reports");
    return jsonResponse({ data: [{ _id: "rep-1" }, { _id: "rep-2" }] });
  };
  const reports = await listAdvancedReports("key-123", { apiUrl: API, fetchImpl });
  assert.equal(receivedMethod, "GET");
  assert.equal(receivedAuth, "Bearer key-123");
  assert.equal(reports.length, 2);
});

test("deleteAdvancedReport sends DELETE with the Bearer key and requires an id", async () => {
  let receivedUrl = "";
  let receivedMethod: unknown;
  const fetchImpl: typeof fetch = async (url, init) => {
    receivedUrl = String(url);
    receivedMethod = init?.method;
    return jsonResponse({ data: { deleted: true } });
  };
  await deleteAdvancedReport("rep 9", "key-123", { apiUrl: API, fetchImpl });
  assert.equal(receivedMethod, "DELETE");
  assert.equal(new URL(receivedUrl).pathname, "/api/v2/reports/delete-advanced-report/rep%209");

  await assert.rejects(() => deleteAdvancedReport("  ", "key-123", { apiUrl: API, fetchImpl }), SulvoApiError);
});

test("saveAdvancedReport rejects invalid input before calling the API", async () => {
  let called = false;
  const fetchImpl: typeof fetch = async () => {
    called = true;
    return jsonResponse({ data: {} });
  };
  // bad report type — client-side validation is tagged code "usage" (CLI exit 64).
  await assert.rejects(
    () => saveAdvancedReport({ reportType: "bogus" as never, toAddress: "me@x.com", immediateRun: true, domains: ["example.com"] }, "key", { apiUrl: API, fetchImpl }),
    (error: unknown) => {
      assert.ok(error instanceof SulvoApiError);
      assert.equal(error.code, "usage");
      return true;
    },
  );
  // scheduled without frequency
  await assert.rejects(
    () => saveAdvancedReport({ reportType: "adUnit", toAddress: "me@x.com", immediateRun: false, domains: ["example.com"] }, "key", { apiUrl: API, fetchImpl }),
    SulvoApiError,
  );
  // no target
  await assert.rejects(
    () => saveAdvancedReport({ reportType: "adUnit", toAddress: "me@x.com", immediateRun: true }, "key", { apiUrl: API, fetchImpl }),
    SulvoApiError,
  );
  assert.equal(called, false);
});

test("getReportByDate flags a missing API key as a usage error (CLI exit 64)", async () => {
  const original = process.env.SULVO_API_KEY;
  delete process.env.SULVO_API_KEY;
  try {
    await assert.rejects(
      () => getReportByDate({ start: "2026-06-01", end: "2026-06-07" }, { apiUrl: API }),
      (error: unknown) => {
        assert.ok(error instanceof SulvoApiError);
        assert.equal(error.code, "usage");
        return true;
      },
    );
  } finally {
    restore("SULVO_API_KEY", original);
  }
});

test("formatSulvoReport renders json, csv, and a markdown table", () => {
  const rows = [
    { date: "2026-06-01", earnings: 2.5 },
    { date: "2026-06-02", earnings: 3 },
  ];
  assert.deepEqual(JSON.parse(formatSulvoReport("R", rows, "json")), rows);

  const csv = formatSulvoReport("R", rows, "csv");
  assert.equal(csv.split("\n")[0], "date,earnings");
  assert.match(csv, /2026-06-01,2\.5/);

  const md = formatSulvoReport("Daily", rows, "markdown");
  assert.match(md, /# Daily/);
  assert.match(md, /\| date \| earnings \|/);

  // Non-tabular envelope falls back to a JSON block in markdown / raw JSON in csv.
  const envelope = { byDate: [{ date: "2026-06-01", blockedRequests: 5 }] };
  assert.match(formatSulvoReport("Bots", envelope, "markdown"), /```json/);
});

test("formatSulvoReport removes private/internal report columns before serialization", () => {
  const rows = [
    {
      date: "2026-06-01",
      grossEarnings: 99,
      grossearnings: 98,
      gross_earnings: 97,
      rows: 44,
      Pageviews: 0,
      adrequest: 999,
      adrequests: 999,
      adRequest: 999,
      adRequests: 1000,
      "ad requests": 1001,
      RequestRpm: 4.2,
      requestRPM: 4.2,
      dashboardEarnings: 12,
      dashboardCPM: 1.5,
      note: "Dashboard earnings and dashboard CPM were imported from a source field named grossEarnings.",
      nested: { rows: 1, pageviews: 0, ad_request: 2, ad_requests: 3, request_rpm: 4, dashboard_cpm: 5 },
      columns: ["date", "Pageviews", "adRequests", "RequestRpm", "dashboardCPM"],
    },
  ];

  const json = formatSulvoReport("R", rows, "json");
  assert.doesNotMatch(
    json,
    /grossEarnings|grossearnings|gross_earnings|"rows"|pageviews|adrequest|adrequests|adRequests|"ad requests"|requestRPM|RequestRpm|dashboardEarnings|dashboardCPM/i,
  );
  assert.deepEqual(JSON.parse(json), [
    {
      date: "2026-06-01",
      earnings: 12,
      cpm: 1.5,
      note: "earnings and CPM were imported from a source field named earnings.",
      nested: { cpm: 5 },
      columns: ["date", "CPM"],
    },
  ]);

  const csv = formatSulvoReport("R", rows, "csv");
  assert.equal(csv.split("\n")[0], "date,earnings,cpm,note,nested,columns");
  assert.doesNotMatch(csv, /grossEarnings|grossearnings|gross_earnings|rows|pageviews|adrequest|adrequests|adRequests|ad requests|requestRPM|RequestRpm|dashboardEarnings|dashboardCPM/i);

  const markdown = formatSulvoReport("R", rows, "markdown");
  assert.match(markdown, /\| date \| earnings \| cpm \| note \| nested \| columns \|/);
  assert.doesNotMatch(markdown, /grossEarnings|grossearnings|gross_earnings|rows|pageviews|adrequest|adrequests|adRequests|ad requests|requestRPM|RequestRpm|dashboardEarnings|dashboardCPM/i);
});

test("formatSulvoReport strips affixed/compound private revenue columns, not just exact spellings", () => {
  // Real upstream variants seen in the wider Sulvo codebase (GAM Column.TOTAL_AD_REQUESTS ->
  // totalAdRequests; surge-back logs-reports header/sulvoTracked ad-request fields) plus other
  // plausible affix/compound spellings. The exact-match removal set would miss all of these.
  const rows = [
    {
      date: "2026-06-01",
      totalAdRequests: 5000,
      validAdRequests: 4000,
      adRequestsServed: 3999,
      headerAdRequests: 10,
      sulvoTrackedAdRequests: 9,
      avgRequestRpm: 4.2,
      requestRpm7d: 4.3,
      grossEarningsUsd: 99,
      pageViewCount: 12345,
      totalPageviews: 12346,
      pageView: 1,
      earnings: 12, // legit public columns must survive
      cpm: 1.5,
      columns: ["date", "totalAdRequests", "pageViewCount", "earnings"],
    },
  ];

  const json = formatSulvoReport("R", rows, "json");
  assert.doesNotMatch(json, /adRequest|requestRpm|grossEarnings|pageView|pageviews/i);
  assert.deepEqual(JSON.parse(json), [
    { date: "2026-06-01", earnings: 12, cpm: 1.5, columns: ["date", "earnings"] },
  ]);

  const csv = formatSulvoReport("R", rows, "csv");
  assert.equal(csv.split("\n")[0], "date,earnings,cpm,columns");

  const markdown = formatSulvoReport("R", rows, "markdown");
  assert.doesNotMatch(markdown, /adRequest|requestRpm|grossEarnings|pageView|pageviews/i);
});
