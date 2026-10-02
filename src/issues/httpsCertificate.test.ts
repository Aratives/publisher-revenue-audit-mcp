import test from "node:test";
import assert from "node:assert/strict";

import {
  HTTPS_FIX,
  certificateCoversHost,
  checkHttpsCertificate,
  classifyHttpsObservation,
  type HostObservation,
} from "./httpsCertificate.js";

function observation(overrides: Partial<HostObservation> = {}): HostObservation {
  return {
    httpsReachable: true,
    httpReachable: true,
    httpUpgradesToHttps: true,
    certExpired: false,
    hostnameMismatch: false,
    untrusted: false,
    daysToExpiry: 90,
    certExpiry: "2026-11-01",
    issuer: "Let's Encrypt",
    httpsStatus: 200,
    httpStatus: 301,
    redirectTarget: "https://example.com/",
    ...overrides,
  };
}

test("classifyHttpsObservation writes no row when both HTTP and HTTPS are down", () => {
  const rows = classifyHttpsObservation(
    "example.com",
    observation({ httpsReachable: false, httpReachable: false }),
    "2026-08-18T00:00:00.000Z",
  );
  assert.deepEqual(rows, []);
});

test("classifyHttpsCertificate prefers CERT_EXPIRED over HTTPS_DOWN when a cert was read", () => {
  const rows = classifyHttpsObservation(
    "example.com",
    observation({ certExpired: true, daysToExpiry: -3, certExpiry: "2026-08-15" }),
    "2026-08-18T00:00:00.000Z",
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.code, "CERT_EXPIRED");
  assert.equal(rows[0]?.severity, "fail");
  assert.equal(rows[0]?.fix, HTTPS_FIX);
});

test("classifyHttpsObservation emits CERT_EXPIRES_SOON as a warn when expiry is within 14 days", () => {
  const rows = classifyHttpsObservation(
    "example.com",
    observation({ daysToExpiry: 10 }),
    "2026-08-18T00:00:00.000Z",
  );
  assert.equal(rows.map((row) => row.code).join(","), "CERT_EXPIRES_SOON");
  assert.equal(rows[0]?.severity, "warn");
});

test("classifyHttpsObservation flags HTTP that does not upgrade", () => {
  const rows = classifyHttpsObservation(
    "example.com",
    observation({ httpUpgradesToHttps: false, httpStatus: 200, redirectTarget: "" }),
    "2026-08-18T00:00:00.000Z",
  );
  assert.equal(rows.some((row) => row.code === "HTTP_NO_UPGRADE"), true);
});

test("certificateCoversHost matches SAN wildcards one label only", () => {
  const cert = { subjectaltname: "DNS:*.example.com, DNS:example.com" };
  assert.equal(certificateCoversHost(cert, "www.example.com"), true);
  assert.equal(certificateCoversHost(cert, "example.com"), true);
  assert.equal(certificateCoversHost(cert, "a.b.example.com"), false);
});

test("checkHttpsCertificate classifies injected host observations without network", async () => {
  const report = await checkHttpsCertificate("example.com", {
    now: () => new Date("2026-08-18T00:00:00.000Z"),
    resolveHost: async (host) => host === "example.com",
    probeTls: async () => ({
      ok: false,
      authorized: false,
      errorCode: "CERT_HAS_EXPIRED",
      certificate: { validTo: "Aug  1 00:00:00 2026 GMT", issuer: "CN=Let's Encrypt", subject: "CN=example.com", subjectaltname: "DNS:example.com" },
    }),
    requestHttps: async () => ({ status: 0, location: "" }),
    requestHttp: async () => ({ status: 301, location: "https://example.com/" }),
  });
  assert.equal(report.skipped, false);
  assert.equal(report.rows[0]?.code, "CERT_EXPIRED");
  assert.equal(report.rows[0]?.issuer, "Let's Encrypt");
});

test("checkHttpsCertificate reports skipped with no rows when the site cannot be reached", async () => {
  const offline = "getaddrinfo ENOTFOUND no-such-host-zq8x7.com";
  const report = await checkHttpsCertificate("no-such-host-zq8x7.com", {
    resolveHost: async () => false,
    probeTls: async () => ({ ok: false, authorized: false, errorCode: "ENOTFOUND", error: offline }),
    requestHttps: async () => ({ status: 0, location: "", error: offline }),
    requestHttp: async () => ({ status: 0, location: "", error: offline }),
  });
  assert.equal(report.skipped, true);
  assert.deepEqual(report.rows, []);
});
