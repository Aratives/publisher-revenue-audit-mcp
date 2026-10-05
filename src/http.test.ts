import test from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";

import { createAuditHttpServer } from "./http.js";
import type { RevenueAuditReport } from "./audit/types.js";

test("HTTP backend exposes health and unauthenticated audit endpoint", async () => {
  const originalApiKey = process.env.SULVO_AUDIT_API_KEY;
  process.env.SULVO_AUDIT_API_KEY = "legacy-test-key";

  const server = createAuditHttpServer({ maxBodyBytes: 20_000 });
  await listen(server);

  try {
    const baseUrl = getBaseUrl(server);
    const health = await fetch(`${baseUrl}/healthz`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });

    const audit = await fetch(`${baseUrl}/v1/publisher-revenue-audits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        tool: "run_publisher_revenue_audit",
        input: { domain: "localhost", options: { format: "json", maxPages: 1 } },
      }),
    });
    const parsed = (await audit.json()) as { report?: RevenueAuditReport };
    assert.equal(audit.status, 200);
    assert.equal(parsed.report?.status, "failed");
    assert.equal(parsed.report?.domain, "localhost");
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.report ?? {}, "whiteLabel"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.report ?? {}, "partnerId"), false);
    assert.equal(parsed.report?.checksRun.length, 0);
  } finally {
    await close(server);
    if (originalApiKey === undefined) delete process.env.SULVO_AUDIT_API_KEY;
    else process.env.SULVO_AUDIT_API_KEY = originalApiKey;
  }
});

test("HTTP backend issues stateless, authenticated audit artifacts", async () => {
  const server = createAuditHttpServer({
    runAudit: async () => ({
      ...sampleReport,
      findings: [{
        status: "warn",
        title: "Example finding",
        evidence: "public evidence",
        impact: "material",
        recommendation: "fix it",
        confidence: "high",
      }],
    }),
    artifactSigningKey: "artifact-signing-test-key",
    internalApiKey: "internal-test-key",
    artifactTtlMs: 60_000,
  });
  await listen(server);
  try {
    const baseUrl = getBaseUrl(server);
    const audit = await fetch(`${baseUrl}/v1/publisher-revenue-audits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { domain: "example.com" } }),
    });
    const result = await audit.json() as { auditArtifactId: string };
    assert.match(result.auditArtifactId, /^paa1\./);

    const unauthorized = await fetch(`${baseUrl}/internal/audit-artifacts/${encodeURIComponent(result.auditArtifactId)}`);
    assert.equal(unauthorized.status, 401);

    const resolved = await fetch(
      `${baseUrl}/internal/audit-artifacts/${encodeURIComponent(result.auditArtifactId)}`,
      { headers: { "x-auth": "internal-test-key" } },
    );
    assert.equal(resolved.status, 200);
    const artifact = await resolved.json() as { domain: string; findings: Array<Record<string, string>> };
    assert.equal(artifact.domain, "example.com");
    assert.equal(artifact.findings.length, 1);
    assert.deepEqual(Object.keys(artifact.findings[0] ?? {}).sort(), ["code", "id", "label", "severity"]);

    const tampered = `${result.auditArtifactId.slice(0, -1)}x`;
    const invalid = await fetch(`${baseUrl}/internal/audit-artifacts/${encodeURIComponent(tampered)}`, {
      headers: { "x-auth": "internal-test-key" },
    });
    assert.equal(invalid.status, 410);
  } finally {
    await close(server);
  }
});

test("HTTP backend returns stable error envelopes", async () => {
  const server = createAuditHttpServer({ maxBodyBytes: 10, runAudit: async () => sampleReport });
  await listen(server);

  try {
    const baseUrl = getBaseUrl(server);
    const missing = await fetch(`${baseUrl}/missing`);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), {
      error: {
        code: "not_found",
        message: "Not found.",
      },
    });

    const invalidJson = await fetch(`${baseUrl}/v1/publisher-revenue-audits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    assert.equal(invalidJson.status, 400);
    assert.deepEqual(await invalidJson.json(), {
      error: {
        code: "invalid_json_body",
        message: "Request body must be valid JSON.",
      },
    });

    const tooLarge = await fetch(`${baseUrl}/v1/publisher-revenue-audits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { domain: "example.com" } }),
    });
    assert.equal(tooLarge.status, 413);
    assert.deepEqual(await tooLarge.json(), {
      error: {
        code: "request_body_too_large",
        message: "Request body is too large.",
      },
    });
  } finally {
    await close(server);
  }
});

test("HTTP backend forces public adapter mode even when callers omit it", async () => {
  let receivedOptions: Record<string, unknown> | undefined;
  const server = createAuditHttpServer({
    runAudit: async (input) => {
      receivedOptions = input.options as Record<string, unknown> | undefined;
      return { ...sampleReport, domain: input.domain };
    },
  });
  await listen(server);

  try {
    const response = await fetch(`${getBaseUrl(server)}/v1/publisher-revenue-audits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { domain: "example.com" } }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json() as { report: RevenueAuditReport }).report.domain, "example.com");
    assert.equal(receivedOptions?.publicAdapter, true);
  } finally {
    await close(server);
  }
});

test("HTTP backend rejects private adapter options on the public endpoint", async () => {
  const server = createAuditHttpServer({ runAudit: async () => sampleReport });
  await listen(server);
  const post = (options: unknown) =>
    fetch(`${getBaseUrl(server)}/v1/publisher-revenue-audits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { domain: "example.com", options } }),
    });

  try {
    for (const options of [{ whiteLabel: true }, { partnerId: "private-partner" }]) {
      const response = await post(options);
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), {
        error: {
          code: "invalid_audit_input",
          message: "input.options.whiteLabel and input.options.partnerId are not supported on this endpoint.",
        },
      });
    }

    const invalidPublicAdapter = await post({ publicAdapter: "false" });
    assert.equal(invalidPublicAdapter.status, 400);
    assert.equal((await invalidPublicAdapter.json()).error.message, "input.options.publicAdapter must be a boolean.");
  } finally {
    await close(server);
  }
});

test("HTTP backend times out stalled request bodies before running audits", async () => {
  let runAuditCalled = false;
  const server = createAuditHttpServer({
    auditTimeoutMs: 20,
    runAudit: async () => {
      runAuditCalled = true;
      return sampleReport;
    },
  });
  await listen(server);

  try {
    const response = await postStalledAuditBody(getBaseUrl(server));
    assert.equal(response.statusCode, 408);
    assert.equal(runAuditCalled, false);
    assert.deepEqual(JSON.parse(response.body), {
      error: {
        code: "request_body_timeout",
        message: "Request body timed out.",
      },
    });
  } finally {
    await close(server);
  }
});

test("HTTP backend handles client disconnects before audit start", async () => {
  let runAuditCalled = false;
  const server = createAuditHttpServer({
    runAudit: async () => {
      runAuditCalled = true;
      return sampleReport;
    },
  });
  await listen(server);

  try {
    const req = postPartialAuditRequest(getBaseUrl(server));
    req.on("error", () => undefined);
    req.destroy();
    await settleMicrotasks();

    assert.equal(runAuditCalled, false);
    const followUp = await postAudit(getBaseUrl(server));
    assert.equal(followUp.status, 200);
  } finally {
    await close(server);
  }
});

test("HTTP backend validates audit input before running audits", async () => {
  let runAuditCalled = false;
  const server = createAuditHttpServer({
    runAudit: async () => {
      runAuditCalled = true;
      return sampleReport;
    },
  });
  await listen(server);

  try {
    const invalid = await fetch(`${getBaseUrl(server)}/v1/publisher-revenue-audits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        input: {
          domain: "example.com",
          options: { enableBrowser: "false" },
        },
      }),
    });

    assert.equal(invalid.status, 400);
    assert.equal(runAuditCalled, false);
    assert.deepEqual(await invalid.json(), {
      error: {
        code: "invalid_audit_input",
        message: "input.options.enableBrowser must be a boolean.",
      },
    });

    const invalidArtifactsDir = await fetch(`${getBaseUrl(server)}/v1/publisher-revenue-audits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        input: {
          domain: "example.com",
          options: { enableBrowser: true, includeScreenshots: true, artifactsDir: "../outside" },
        },
      }),
    });

    assert.equal(invalidArtifactsDir.status, 400);
    assert.equal(runAuditCalled, false);
    assert.deepEqual(await invalidArtifactsDir.json(), {
      error: {
        code: "invalid_audit_input",
        message: "input.options.artifactsDir must be a relative directory inside the current workspace.",
      },
    });
  } finally {
    await close(server);
  }
});

test("HTTP backend returns 503 when audit capacity is full", async () => {
  let releaseFirstAudit!: () => void;
  let markFirstAuditStarted!: () => void;
  const firstAuditStarted = new Promise<void>((resolve) => {
    markFirstAuditStarted = resolve;
  });
  const firstAuditCanFinish = new Promise<void>((resolve) => {
    releaseFirstAudit = resolve;
  });

  const server = createAuditHttpServer({
    maxConcurrentAudits: 1,
    retryAfterSeconds: 7,
    runAudit: async () => {
      markFirstAuditStarted();
      await firstAuditCanFinish;
      return sampleReport;
    },
  });
  await listen(server);

  try {
    const baseUrl = getBaseUrl(server);
    const first = postAudit(baseUrl);
    await firstAuditStarted;

    const second = await postAudit(baseUrl);
    assert.equal(second.status, 503);
    assert.equal(second.headers.get("retry-after"), "7");
    assert.deepEqual(await second.json(), {
      error: {
        code: "audit_capacity_exceeded",
        message: "Audit capacity is temporarily full.",
      },
    });

    releaseFirstAudit();
    assert.equal((await first).status, 200);
  } finally {
    releaseFirstAudit();
    await close(server);
  }
});

test("HTTP backend returns 504 when an audit exceeds the server timeout", async () => {
  let auditSignal: AbortSignal | undefined;
  let auditCalls = 0;
  const server = createAuditHttpServer({
    auditTimeoutMs: 20,
    maxConcurrentAudits: 1,
    runAudit: async (_input, options) => {
      auditCalls += 1;
      auditSignal = options?.signal;
      if (auditCalls > 1) return sampleReport;
      return new Promise<RevenueAuditReport>(() => undefined);
    },
  });
  await listen(server);

  try {
    const timeout = await postAudit(getBaseUrl(server));
    assert.equal(timeout.status, 504);
    assert.equal(auditSignal?.aborted, true);
    assert.equal(timeout.headers.get("retry-after"), "30");
    assert.deepEqual(await timeout.json(), {
      error: {
        code: "audit_timeout",
        message: "Audit timed out. Retry with fewer pages, or retry later. This is a timeout, not a finding about the site.",
      },
    });

    const followUp = await postAudit(getBaseUrl(server));
    assert.equal(followUp.status, 200);
  } finally {
    await close(server);
  }
});

test("HTTP backend aborts the audit when the client disconnects", async () => {
  let auditCalls = 0;
  let markAuditStarted!: () => void;
  let markAuditAborted!: () => void;
  const auditStarted = new Promise<void>((resolve) => {
    markAuditStarted = resolve;
  });
  const auditAborted = new Promise<void>((resolve) => {
    markAuditAborted = resolve;
  });

  const server = createAuditHttpServer({
    maxConcurrentAudits: 1,
    runAudit: async (_input, options) => {
      auditCalls += 1;
      if (auditCalls > 1) return sampleReport;
      options?.signal?.addEventListener("abort", markAuditAborted, { once: true });
      markAuditStarted();
      return new Promise<RevenueAuditReport>(() => undefined);
    },
  });
  await listen(server);

  try {
    const req = postAuditRequest(getBaseUrl(server));
    req.on("error", () => undefined);
    await auditStarted;
    req.destroy();
    await auditAborted;
    await settleMicrotasks();

    const followUp = await postAudit(getBaseUrl(server));
    assert.equal(followUp.status, 200);
  } finally {
    await close(server);
  }
});

test("HTTP backend enforces numeric, integer, enum, and string input bounds", async () => {
  const server = createAuditHttpServer({ runAudit: async () => sampleReport });
  await listen(server);
  const post = (input: unknown) =>
    fetch(`${getBaseUrl(server)}/v1/publisher-revenue-audits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input }),
    });

  try {
    const cases: Array<{ input: unknown }> = [
      { input: { domain: "example.com", metrics: { fillRate: 150 } } },
      { input: { domain: "example.com", metrics: { averageCpm: -1 } } },
      { input: { domain: "example.com", metrics: { impressionsPerPageview: 0 } } },
      { input: { domain: "example.com", options: { maxPages: 9 } } },
      { input: { domain: "example.com", options: { concurrency: 0 } } },
      { input: { domain: "example.com", options: { format: "xml" } } },
      { input: { domain: "example.com", options: { pageSpeedStrategy: "tablet" } } },
      { input: { domain: "example.com", options: { partnerId: "" } } },
    ];
    for (const testCase of cases) {
      const response = await post(testCase.input);
      assert.equal(response.status, 400, JSON.stringify(testCase.input));
      assert.equal((await response.json()).error.code, "invalid_audit_input");
    }
  } finally {
    await close(server);
  }
});

test("HTTP backend accepts the unwrapped (bare) audit input shape", async () => {
  const server = createAuditHttpServer({ runAudit: async (input) => ({ ...sampleReport, domain: input.domain }) });
  await listen(server);
  try {
    const ok = await fetch(`${getBaseUrl(server)}/v1/publisher-revenue-audits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ domain: "bare.example", options: { format: "json", maxPages: 1 } }),
    });
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as { report: { domain: string } }).report.domain, "bare.example");

    const missing = await fetch(`${getBaseUrl(server)}/v1/publisher-revenue-audits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ options: {} }),
    });
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).error.message, "input.domain is required.");
  } finally {
    await close(server);
  }
});

test("HTTP backend rejects attacker-forced heavyweight diagnostics unless explicitly allowed", async () => {
  const blocked = createAuditHttpServer({ runAudit: async () => sampleReport });
  await listen(blocked);
  try {
    const response = await fetch(`${getBaseUrl(blocked)}/v1/publisher-revenue-audits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { domain: "example.com", options: { enableBrowser: true } } }),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, "diagnostics_disabled");
  } finally {
    await close(blocked);
  }

  const allowed = createAuditHttpServer({
    allowExpensiveDiagnostics: true,
    runAudit: async (input) => ({ ...sampleReport, domain: input.domain }),
  });
  await listen(allowed);
  try {
    const response = await fetch(`${getBaseUrl(allowed)}/v1/publisher-revenue-audits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { domain: "example.com", options: { enableBrowser: true, format: "json", maxPages: 1 } } }),
    });
    assert.equal(response.status, 200);
  } finally {
    await close(allowed);
  }
});

function listen(server: ReturnType<typeof createAuditHttpServer>): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function close(server: ReturnType<typeof createAuditHttpServer>): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function getBaseUrl(server: ReturnType<typeof createAuditHttpServer>): string {
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

function postAudit(baseUrl: string): Promise<Response> {
  return fetch(`${baseUrl}/v1/publisher-revenue-audits`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      tool: "run_publisher_revenue_audit",
      input: { domain: "example.com", options: { format: "json", maxPages: 1 } },
    }),
  });
}

function postAuditRequest(baseUrl: string): ReturnType<typeof httpRequest> {
  const url = new URL(`${baseUrl}/v1/publisher-revenue-audits`);
  const body = JSON.stringify({
    tool: "run_publisher_revenue_audit",
    input: { domain: "example.com", options: { format: "json", maxPages: 1 } },
  });
  const req = httpRequest(
    url,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body),
      },
    },
  );
  req.write(body);
  req.end();
  return req;
}

function postPartialAuditRequest(baseUrl: string): ReturnType<typeof httpRequest> {
  const url = new URL(`${baseUrl}/v1/publisher-revenue-audits`);
  const req = httpRequest(
    url,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": "1000",
      },
    },
  );
  req.write('{"input":');
  return req;
}

function postStalledAuditBody(baseUrl: string): Promise<{ statusCode: number | undefined; body: string }> {
  return new Promise((resolve, reject) => {
    const req = postPartialAuditRequest(baseUrl);
    req.on("response", (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        body += chunk;
      });
      response.on("end", () => {
        req.destroy();
        resolve({ statusCode: response.statusCode, body });
      });
    });
    req.on("error", reject);
  });
}

function settleMicrotasks(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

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
