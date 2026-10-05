import test from "node:test";
import assert from "node:assert/strict";

import {
  RemoteAuditConfigurationError,
  RemoteAuditRequestError,
  extractRevenueAuditReport,
  resolveRemoteAuditUrl,
  runRemotePublisherRevenueAudit,
} from "./remote.js";
import type { RevenueAuditOptions, RevenueAuditReport } from "../publicTypes.js";

type InternalRevenueAuditOptions = RevenueAuditOptions & { publicAdapter: true };

test("runRemotePublisherRevenueAudit posts wrapped audit input without auth", async () => {
  let receivedUrl = "";
  let receivedBody: unknown;
  let receivedAuthorization: unknown;

  const fetchImpl: typeof fetch = async (url, init) => {
    receivedUrl = String(url);
    receivedBody = JSON.parse(String(init?.body));
    const headers = init?.headers as Record<string, string>;
    receivedAuthorization = headers.authorization;
    return new Response(JSON.stringify({ report: sampleReport }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const report = await runRemotePublisherRevenueAudit(
    { domain: "example.com", options: { format: "json", compact: true } },
    {
      apiUrl: "https://audit.sulvo.test/v1/publisher-revenue-audits",
      fetchImpl,
    },
  );

  assert.equal(receivedUrl, "https://audit.sulvo.test/v1/publisher-revenue-audits");
  assert.deepEqual(receivedBody, {
    tool: "run_publisher_revenue_audit",
    input: { domain: "example.com", options: { format: "json", compact: true } },
  });
  assert.equal(receivedAuthorization, undefined);
  assert.equal(report.domain, "example.com");
});

test("runRemotePublisherRevenueAudit leaves public-shaping responsibility with the backend", async () => {
  const backendReport: RevenueAuditReport = {
    ...sampleReport,
    summary: "Server-owned public summary.",
    findings: [
      {
        status: "warn",
        title: "ads.txt seller coverage",
        evidence: "seller lines sampled.",
        impact: "Buyer authorization may need review.",
        recommendation: "Compare public ads.txt against configured sellers.",
        confidence: "medium",
      },
    ],
    revenueImpactMatrix: [
      {
        priority: "P2",
        issue: "Public seller coverage review",
        impact: "Buyer authorization may need review.",
        confidence: "high",
        effort: "low",
        owner: "Revenue",
        validateWith: "Compare public ads.txt against configured sellers.",
      },
    ],
    checksRun: [{ name: "public backend check", status: "warn", evidence: "public evidence" }],
    markdown: "# Backend markdown",
  };
  const fetchImpl: typeof fetch = async () =>
    new Response(JSON.stringify({ report: backendReport }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  const report = await runRemotePublisherRevenueAudit(
    { domain: "example.com", options: { format: "json", publicAdapter: true } as InternalRevenueAuditOptions },
    { apiUrl: "https://audit.sulvo.test/v1/publisher-revenue-audits", fetchImpl },
  );

  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0]?.title, "ads.txt seller coverage");
  assert.equal(report.revenueImpactMatrix.length, 1);
  assert.equal(report.checksRun.length, 1);
  assert.equal(report.summary, "Server-owned public summary.");
});

test("extractRevenueAuditReport accepts direct or wrapped report responses", () => {
  assert.equal(extractRevenueAuditReport(sampleReport).domain, "example.com");
  assert.equal(extractRevenueAuditReport({ report: sampleReport }).domain, "example.com");
  assert.throws(() => extractRevenueAuditReport({ ok: true }), RemoteAuditRequestError);
});

test("extractRevenueAuditReport preserves the hosted onboarding artifact", () => {
  const result = extractRevenueAuditReport({ report: sampleReport, auditArtifactId: "paa1.payload.signature" });
  assert.equal(result.auditArtifactId, "paa1.payload.signature");
});

test("resolveRemoteAuditUrl requires https outside localhost development", () => {
  assert.equal(resolveRemoteAuditUrl("https://audit.sulvo.test/v1/audits").protocol, "https:");
  assert.equal(resolveRemoteAuditUrl("http://localhost:3000/v1/audits").hostname, "localhost");
  assert.throws(() => resolveRemoteAuditUrl("http://audit.sulvo.test/v1/audits"), RemoteAuditConfigurationError);
});

test("runRemotePublisherRevenueAudit reports non-2xx backend responses", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(JSON.stringify({ error: { code: "audit_capacity_exceeded", message: "Audit capacity is temporarily full." } }), {
      status: 503,
      headers: { "content-type": "application/json", "retry-after": "7" },
    });

  const error = await rejectsWithRemoteAuditError(() =>
    runRemotePublisherRevenueAudit(
      { domain: "example.com" },
      {
        apiUrl: "https://audit.sulvo.test/v1/publisher-revenue-audits",
        fetchImpl,
      },
    ),
  );
  assert.equal(error.status, 503);
  assert.equal(error.code, "audit_capacity_exceeded");
  assert.equal(error.retryAfterSeconds, 7);
  assert.match(error.message, /Audit capacity is temporarily full/);
});

test("runRemotePublisherRevenueAudit explains a hosted 504 and keeps retry-after", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        error: {
          code: "audit_timeout",
          message: "Audit timed out. Retry with fewer pages, or retry later. This is a timeout, not a finding about the site.",
        },
      }),
      { status: 504, headers: { "content-type": "application/json", "retry-after": "30" } },
    );

  const error = await rejectsWithRemoteAuditError(() =>
    runRemotePublisherRevenueAudit(
      { domain: "example.com" },
      { apiUrl: "https://audit.sulvo.test/v1/publisher-revenue-audits", fetchImpl },
    ),
  );
  assert.equal(error.status, 504);
  assert.equal(error.code, "audit_timeout");
  assert.equal(error.retryAfterSeconds, 30);
  assert.match(error.message, /not a finding about the site/);
  assert.match(error.message, /Retry after 30s/);
});

test("runRemotePublisherRevenueAudit times out stalled response bodies", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(neverClosingStream(), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  await assert.rejects(
    () =>
      runRemotePublisherRevenueAudit(
        { domain: "example.com" },
        {
          apiUrl: "https://audit.sulvo.test/v1/publisher-revenue-audits",
          fetchImpl,
          timeoutMs: 1000,
        },
      ),
    /timed out after 1000ms/,
  );
});

test("runRemotePublisherRevenueAudit rejects oversized response bodies", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(JSON.stringify({ report: sampleReport }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  await assert.rejects(
    () =>
      runRemotePublisherRevenueAudit(
        { domain: "example.com" },
        {
          apiUrl: "https://audit.sulvo.test/v1/publisher-revenue-audits",
          fetchImpl,
          maxResponseBytes: 10,
        },
      ),
    /exceeded 10 bytes/,
  );
});

test("runRemotePublisherRevenueAudit parses an HTTP-date retry-after header", async () => {
  const future = new Date(Date.now() + 120_000).toUTCString();
  const fetchImpl: typeof fetch = async () =>
    new Response(JSON.stringify({ error: { code: "audit_capacity_exceeded", message: "busy" } }), {
      status: 503,
      headers: { "content-type": "application/json", "retry-after": future },
    });
  const error = await rejectsWithRemoteAuditError(() =>
    runRemotePublisherRevenueAudit(
      { domain: "example.com" },
      { apiUrl: "https://audit.sulvo.test/v1/publisher-revenue-audits", fetchImpl },
    ),
  );
  assert.ok(error.retryAfterSeconds !== undefined && error.retryAfterSeconds > 0 && error.retryAfterSeconds <= 121);
});

test("runRemotePublisherRevenueAudit clamps past retry-after dates to 0 and ignores unparseable values", async () => {
  const past = new Date(Date.now() - 60_000).toUTCString();
  const pastError = await rejectsWithRemoteAuditError(() =>
    runRemotePublisherRevenueAudit(
      { domain: "example.com" },
      {
        apiUrl: "https://audit.sulvo.test/v1/publisher-revenue-audits",
        fetchImpl: async () => new Response("{}", { status: 503, headers: { "retry-after": past } }),
      },
    ),
  );
  assert.equal(pastError.retryAfterSeconds, 0);

  const garbageError = await rejectsWithRemoteAuditError(() =>
    runRemotePublisherRevenueAudit(
      { domain: "example.com" },
      {
        apiUrl: "https://audit.sulvo.test/v1/publisher-revenue-audits",
        fetchImpl: async () => new Response("{}", { status: 503, headers: { "retry-after": "soon-ish" } }),
      },
    ),
  );
  assert.equal(garbageError.retryAfterSeconds, undefined);
});

const sampleReport: RevenueAuditReport = {
  domain: "example.com",
  generatedAt: "2026-06-15T00:00:00.000Z",
  status: "completed",
  summary: "Sample summary.",
  findings: [],
  revenueImpactMatrix: [],
  checksRun: [],
  artifacts: [],
  limitations: [],
  markdown: "# Publisher Public Revenue Screen: example.com",
};

function neverClosingStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("{"));
    },
    cancel() {
      return undefined;
    },
  });
}

async function rejectsWithRemoteAuditError(action: () => Promise<unknown>): Promise<RemoteAuditRequestError> {
  try {
    await action();
  } catch (error) {
    assert.ok(error instanceof RemoteAuditRequestError);
    return error;
  }
  assert.fail("Expected RemoteAuditRequestError.");
}
