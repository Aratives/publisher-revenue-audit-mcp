#!/usr/bin/env node

const DEFAULT_LIVE_AUDIT_URL = "https://publisher-revenue-audit.sulvo.com/v1/publisher-revenue-audits";
const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_RESPONSE_BYTES = 1_000_000;

if (process.argv.includes("--self-test")) {
  await runSelfTest();
  process.exit(0);
}

const url = process.env.PUBLISHER_REVENUE_AUDIT_LIVE_URL || DEFAULT_LIVE_AUDIT_URL;
const timeoutMs = parseTimeout(process.env.PUBLISHER_REVENUE_AUDIT_LIVE_TIMEOUT_MS);
const maxResponseBytes = parseMaxResponseBytes(process.env.PUBLISHER_REVENUE_AUDIT_LIVE_MAX_RESPONSE_BYTES);
const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), timeoutMs);

try {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "accept": "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      input: {
        domain: "example.com",
        options: {
          format: "json",
          maxPages: 1,
        },
      },
    }),
    signal: controller.signal,
  });
  const text = await readResponseTextWithLimit(response, maxResponseBytes, controller.signal);
  if (!response.ok) {
    throw new Error(`Live audit endpoint returned HTTP ${response.status}: ${text.slice(0, 500)}`);
  }

  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`Live audit endpoint did not return JSON: ${text.slice(0, 500)}`);
  }

  const report = body?.report;
  if (!report || typeof report !== "object") {
    throw new Error("Live audit endpoint response did not include report.");
  }
  if (!["completed", "partial", "failed"].includes(report.status)) {
    throw new Error(`Live audit endpoint returned invalid report status: ${String(report.status)}`);
  }
  if (
    !Array.isArray(report.findings) ||
    !Array.isArray(report.revenueImpactMatrix) ||
    !Array.isArray(report.checksRun) ||
    !Array.isArray(report.artifacts) ||
    !Array.isArray(report.limitations)
  ) {
    throw new Error("Live audit endpoint returned an invalid report shape.");
  }
  if (Object.prototype.hasOwnProperty.call(report, "whiteLabel") || Object.prototype.hasOwnProperty.call(report, "partnerId")) {
    throw new Error("Live audit endpoint returned private adapter fields.");
  }
  if (report.revenueImpactMatrix.length > 0 || report.checksRun.length > 0 || report.artifacts.length > 0) {
    throw new Error("Live audit endpoint returned internal check details instead of public-shaped output.");
  }

  console.log(`Live audit endpoint check passed for ${url}.`);
} catch (error) {
  if (error instanceof Error && error.name === "AbortError") {
    throw new Error(`Live audit endpoint timed out after ${timeoutMs}ms: ${url}`);
  }
  throw error;
} finally {
  clearTimeout(timeout);
}

function parseTimeout(value) {
  if (!value) return DEFAULT_TIMEOUT_MS;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1_000 || parsed > 600_000) {
    throw new Error("PUBLISHER_REVENUE_AUDIT_LIVE_TIMEOUT_MS must be an integer from 1000 to 600000.");
  }
  return parsed;
}

function parseMaxResponseBytes(value) {
  if (!value) return DEFAULT_MAX_RESPONSE_BYTES;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1_024 || parsed > 10_000_000) {
    throw new Error("PUBLISHER_REVENUE_AUDIT_LIVE_MAX_RESPONSE_BYTES must be an integer from 1024 to 10000000.");
  }
  return parsed;
}

async function readResponseTextWithLimit(response, maxBytes, signal) {
  if (!response.body) return "";

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;

  while (true) {
    const { done, value } = await readChunk(reader, signal);
    if (done) break;
    if (!value) continue;

    const buffer = Buffer.from(value);
    total += buffer.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`Live audit endpoint response exceeded ${maxBytes} bytes.`);
    }
    chunks.push(buffer);
  }

  return Buffer.concat(chunks, total).toString("utf8");
}

async function readChunk(reader, signal) {
  if (signal.aborted) {
    await reader.cancel().catch(() => undefined);
    throwAbortError();
  }

  let removeAbortListener;
  const aborted = new Promise((_, reject) => {
    const onAbort = () => {
      void reader.cancel().catch(() => undefined);
      reject(createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    removeAbortListener = () => signal.removeEventListener("abort", onAbort);
  });

  try {
    const result = await Promise.race([reader.read(), aborted]);
    if (signal.aborted) throwAbortError();
    return result;
  } finally {
    removeAbortListener?.();
  }
}

function createAbortError() {
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

function throwAbortError() {
  throw createAbortError();
}

async function runSelfTest() {
  const controller = new AbortController();
  const exact = await readResponseTextWithLimit(new Response("abcd"), 4, controller.signal);
  if (exact !== "abcd") throw new Error("self-test exact-size read failed.");

  let rejected = false;
  try {
    await readResponseTextWithLimit(new Response("abcde"), 4, controller.signal);
  } catch (error) {
    rejected = error instanceof Error && /exceeded 4 bytes/.test(error.message);
  }
  if (!rejected) throw new Error("self-test oversized response was not rejected.");

  console.log("self-test passed");
}
