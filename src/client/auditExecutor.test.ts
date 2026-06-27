import test from "node:test";
import assert from "node:assert/strict";

import {
  buildNoBackendGuidanceReport,
  executePublisherRevenueAudit,
  resolveAuditExecutionMode,
} from "./auditExecutor.js";
import { RemoteAuditRequestError, hasConfiguredAuditApiUrl } from "./remote.js";
import type { RevenueAuditReport } from "../publicTypes.js";

const SAMPLE: RevenueAuditReport = {
  domain: "example.com",
  generatedAt: "2026-06-15T00:00:00.000Z",
  status: "completed",
  summary: "Sample.",
  findings: [],
  revenueImpactMatrix: [],
  checksRun: [],
  artifacts: [],
  limitations: [],
  markdown: "# Publisher Public Revenue Screen: example.com",
};

const REDACTED = "Evidence omitted because includeEvidence=false.";

function missingEngineError(): NodeJS.ErrnoException {
  const error = new Error("Cannot find module '../audit/runAudit.js'") as NodeJS.ErrnoException;
  error.code = "ERR_MODULE_NOT_FOUND";
  return error;
}

test("resolveAuditExecutionMode validates and normalizes mode values", () => {
  assert.equal(resolveAuditExecutionMode("auto"), "auto");
  assert.equal(resolveAuditExecutionMode("remote"), "remote");
  assert.equal(resolveAuditExecutionMode("local"), "local");
  assert.equal(resolveAuditExecutionMode(""), "auto"); // blank -> auto, not an error
  assert.equal(resolveAuditExecutionMode("  "), "auto"); // whitespace -> auto
  assert.equal(resolveAuditExecutionMode(" local "), "local"); // trimmed
  assert.throws(() => resolveAuditExecutionMode("bogus"));
});

test("blank SULVO_AUDIT_MODE env resolves to auto instead of throwing", () => {
  const original = process.env.SULVO_AUDIT_MODE;
  process.env.SULVO_AUDIT_MODE = "";
  try {
    assert.equal(resolveAuditExecutionMode(), "auto");
  } finally {
    if (original === undefined) delete process.env.SULVO_AUDIT_MODE;
    else process.env.SULVO_AUDIT_MODE = original;
  }
});

test("hasConfiguredAuditApiUrl reflects explicit, env, and baked-in default", () => {
  const originalUrl = process.env.SULVO_AUDIT_API_URL;
  const originalAltUrl = process.env.PUBLISHER_REVENUE_AUDIT_API_URL;
  delete process.env.SULVO_AUDIT_API_URL;
  delete process.env.PUBLISHER_REVENUE_AUDIT_API_URL;
  try {
    assert.equal(hasConfiguredAuditApiUrl(), true);
    assert.equal(hasConfiguredAuditApiUrl("https://audit.example/v1/publisher-revenue-audits"), true);
    // A set-but-blank env var must NOT count as configured (firstNonEmpty, not ??).
    process.env.SULVO_AUDIT_API_URL = "   ";
    assert.equal(hasConfiguredAuditApiUrl(), true);
    process.env.SULVO_AUDIT_API_URL = "https://audit.example/v1/publisher-revenue-audits";
    assert.equal(hasConfiguredAuditApiUrl(), true);
  } finally {
    restoreEnv("SULVO_AUDIT_API_URL", originalUrl);
    restoreEnv("PUBLISHER_REVENUE_AUDIT_API_URL", originalAltUrl);
  }
});

test("auto mode prefers the local engine over the baked-in default backend", async () => {
  // A private/dev build has the engine: auto + no explicit URL must run locally and
  // never hit the hosted default.
  const originalUrl = process.env.SULVO_AUDIT_API_URL;
  delete process.env.SULVO_AUDIT_API_URL;
  let remoteCalled = false;
  try {
    const report = await executePublisherRevenueAudit(
      { domain: "engine.example" },
      {},
      {
        runRemote: async () => { remoteCalled = true; return SAMPLE; },
        loadLocalEngine: async () => ({ runPublisherRevenueAudit: async (input) => ({ ...SAMPLE, domain: input.domain }) }),
      },
    );
    assert.equal(remoteCalled, false);
    assert.equal(report.domain, "engine.example");
  } finally {
    restoreEnv("SULVO_AUDIT_API_URL", originalUrl);
  }
});

test("auto mode falls through to the baked-in default backend when the local engine is absent", async () => {
  // A public install (no engine): auto + no explicit URL falls back to the hosted default.
  const originalUrl = process.env.SULVO_AUDIT_API_URL;
  delete process.env.SULVO_AUDIT_API_URL;
  let remoteCalled = false;
  try {
    const report = await executePublisherRevenueAudit(
      { domain: "example.com" },
      {},
      {
        runRemote: async (input) => { remoteCalled = true; return { ...SAMPLE, domain: input.domain }; },
        loadLocalEngine: async () => { throw missingEngineError(); },
      },
    );
    assert.equal(remoteCalled, true);
    assert.equal(report.domain, "example.com");
  } finally {
    restoreEnv("SULVO_AUDIT_API_URL", originalUrl);
  }
});

test("auto mode returns guidance when the baked-in default route is not deployed", async () => {
  const originalUrl = process.env.SULVO_AUDIT_API_URL;
  const originalAltUrl = process.env.PUBLISHER_REVENUE_AUDIT_API_URL;
  delete process.env.SULVO_AUDIT_API_URL;
  delete process.env.PUBLISHER_REVENUE_AUDIT_API_URL;
  let remoteCalled = false;
  try {
    const report = await executePublisherRevenueAudit(
      { domain: "example.com" },
      {},
      {
        runRemote: async () => {
          remoteCalled = true;
          throw new RemoteAuditRequestError("Remote audit returned HTTP 404.", 404, "not_found");
        },
        loadLocalEngine: async () => { throw missingEngineError(); },
      },
    );
    assert.equal(remoteCalled, true);
    assert.equal(report.status, "partial");
    assert.match(report.summary, /No automated audit backend/);
  } finally {
    restoreEnv("SULVO_AUDIT_API_URL", originalUrl);
    restoreEnv("PUBLISHER_REVENUE_AUDIT_API_URL", originalAltUrl);
  }
});

test("buildNoBackendGuidanceReport remains the documented no-URL safety net", () => {
  // The guidance fallback is unreachable through the executor while a default URL
  // is baked in, but the builder is still exercised directly so the safety net for
  // empty-default (fork/pre-deploy) builds keeps working.
  const report = buildNoBackendGuidanceReport({ domain: "example.com" });
  assert.equal(report.status, "partial");
  assert.match(report.summary, /No automated audit backend/);
});

test("mode=local with a missing engine throws loudly instead of falling back", async () => {
  await assert.rejects(
    () =>
      executePublisherRevenueAudit(
        { domain: "example.com" },
        { mode: "local" },
        { loadLocalEngine: async () => { throw missingEngineError(); } },
      ),
    /local audit engine is not available in this build/,
  );
});

test("remote mode dispatches to the injected remote client", async () => {
  let called = false;
  const report = await executePublisherRevenueAudit(
    { domain: "example.com" },
    { mode: "remote", apiUrl: "https://audit.example/v1/publisher-revenue-audits" },
    {
      runRemote: async (input) => {
        called = true;
        return { ...SAMPLE, domain: input.domain };
      },
    },
  );
  assert.equal(called, true);
  assert.equal(report.domain, "example.com");
});

test("remote mode returns guidance when the baked-in default route is not deployed", async () => {
  const originalUrl = process.env.SULVO_AUDIT_API_URL;
  const originalAltUrl = process.env.PUBLISHER_REVENUE_AUDIT_API_URL;
  delete process.env.SULVO_AUDIT_API_URL;
  delete process.env.PUBLISHER_REVENUE_AUDIT_API_URL;
  let engineLoaded = false;
  try {
    const report = await executePublisherRevenueAudit(
      { domain: "example.com" },
      { mode: "remote" },
      {
        runRemote: async () => {
          throw new RemoteAuditRequestError("Remote audit returned HTTP 404.", 404, "not_found");
        },
        loadLocalEngine: async () => {
          engineLoaded = true;
          return { runPublisherRevenueAudit: async () => SAMPLE };
        },
      },
    );
    assert.equal(engineLoaded, false);
    assert.equal(report.status, "partial");
    assert.match(report.summary, /No automated audit backend/);
  } finally {
    restoreEnv("SULVO_AUDIT_API_URL", originalUrl);
    restoreEnv("PUBLISHER_REVENUE_AUDIT_API_URL", originalAltUrl);
  }
});

test("remote mode with an explicit env URL surfaces a missing route instead of returning guidance", async () => {
  const originalUrl = process.env.SULVO_AUDIT_API_URL;
  const originalAltUrl = process.env.PUBLISHER_REVENUE_AUDIT_API_URL;
  process.env.SULVO_AUDIT_API_URL = "https://audit.example/v1/publisher-revenue-audits";
  delete process.env.PUBLISHER_REVENUE_AUDIT_API_URL;
  try {
    await assert.rejects(
      () =>
        executePublisherRevenueAudit(
          { domain: "example.com" },
          { mode: "remote" },
          {
            runRemote: async () => {
              throw new RemoteAuditRequestError("Remote audit returned HTTP 404.", 404, "not_found");
            },
          },
        ),
      RemoteAuditRequestError,
    );
  } finally {
    restoreEnv("SULVO_AUDIT_API_URL", originalUrl);
    restoreEnv("PUBLISHER_REVENUE_AUDIT_API_URL", originalAltUrl);
  }
});

test("auto mode with a configured URL goes remote and never loads the local engine", async () => {
  let remoteCalled = false;
  let engineLoaded = false;
  await executePublisherRevenueAudit(
    { domain: "example.com" },
    { apiUrl: "https://audit.example/v1/publisher-revenue-audits" },
    {
      runRemote: async () => { remoteCalled = true; return SAMPLE; },
      loadLocalEngine: async () => { engineLoaded = true; return { runPublisherRevenueAudit: async () => SAMPLE }; },
    },
  );
  assert.equal(remoteCalled, true);
  assert.equal(engineLoaded, false);
});

test("auto mode with an explicit URL surfaces a missing route instead of returning guidance", async () => {
  await assert.rejects(
    () =>
      executePublisherRevenueAudit(
        { domain: "example.com" },
        { apiUrl: "https://audit.example/v1/publisher-revenue-audits" },
        {
          runRemote: async () => {
            throw new RemoteAuditRequestError("Remote audit returned HTTP 404.", 404, "not_found");
          },
          loadLocalEngine: async () => ({ runPublisherRevenueAudit: async () => SAMPLE }),
        },
      ),
    RemoteAuditRequestError,
  );
});

test("local engine output is returned unchanged when present", async () => {
  const originalUrl = process.env.SULVO_AUDIT_API_URL;
  delete process.env.SULVO_AUDIT_API_URL;
  try {
    const report = await executePublisherRevenueAudit(
      { domain: "engine.example" },
      {},
      { loadLocalEngine: async () => ({ runPublisherRevenueAudit: async (input) => ({ ...SAMPLE, domain: input.domain }) }) },
    );
    assert.equal(report.domain, "engine.example");
  } finally {
    restoreEnv("SULVO_AUDIT_API_URL", originalUrl);
  }
});

test("buildNoBackendGuidanceReport returns partial setup guidance with a single H1", () => {
  const report = buildNoBackendGuidanceReport({ domain: "example.com" });
  assert.equal(report.status, "partial");
  assert.equal(report.domain, "example.com");
  assert.match(report.markdown, /Publisher Public Revenue Screen: example\.com/);
  assert.match(report.markdown, /setup guidance/);
  assert.ok(report.findings.some((finding) => finding.status === "manual_review"));
  assert.ok(report.limitations.length > 0);
  assert.equal(report.revenueImpactMatrix.length, 0);
  const h1Count = report.markdown.split("\n").filter((line) => /^# /.test(line)).length;
  assert.equal(h1Count, 1);
});

test("buildNoBackendGuidanceReport redacts findings AND checks when includeEvidence=false", () => {
  const report = buildNoBackendGuidanceReport({ domain: "example.com", options: { includeEvidence: false } });
  assert.ok(report.findings.every((finding) => finding.evidence === REDACTED));
  assert.ok(report.checksRun.every((check) => check.evidence === REDACTED));
});

test("fallback guidance omits branded private-adapter details across the entire serialized report", () => {
  const report = buildNoBackendGuidanceReport({ domain: "example.com" });
  const json = JSON.stringify(report);
  assert.ok(!/Sulvo/i.test(json), "white-label report must not mention Sulvo anywhere");
  assert.ok(!json.includes("SULVO_AUDIT_API_URL"), "white-label report must not leak the Sulvo env var");
  assert.equal(Object.prototype.hasOwnProperty.call(report, "whiteLabel"), false);
});

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
