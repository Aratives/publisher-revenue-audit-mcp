#!/usr/bin/env node
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";

import { isPublisherVertical } from "./audit/benchmarks.js";
import { runPublisherRevenueAudit } from "./audit/runAudit.js";
import type { PublisherRevenueMetrics, RevenueAuditInput, RevenueAuditOptions, RevenueAuditReport } from "./audit/types.js";

const DEFAULT_MAX_BODY_BYTES = 1_000_000;
const DEFAULT_AUDIT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_CONCURRENT_AUDITS = 4;
const DEFAULT_RETRY_AFTER_SECONDS = 30;
// Body reads get their own short budget, decoupled from the (long) audit budget,
// so a connection that trickles its body is dropped in seconds, not minutes.
const DEFAULT_BODY_READ_TIMEOUT_MS = 10_000;
// Admission control independent of the CPU-bound audit gate: caps how many
// requests may simultaneously hold a socket + buffer before any audit starts.
const DEFAULT_MAX_INFLIGHT_REQUESTS = 64;
const DEFAULT_MAX_CONNECTIONS = 256;
// Server-level timeouts so slow/idle sockets are actively closed instead of
// inheriting Node defaults. These bound the receive phase only, not audit runtime.
const DEFAULT_HEADERS_TIMEOUT_MS = 15_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_KEEPALIVE_TIMEOUT_MS = 5_000;
const DEFAULT_ARTIFACT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ARTIFACT_TOKEN_BYTES = 8_192;

export type AuditHttpRunner = (
  input: RevenueAuditInput,
  options?: { signal: AbortSignal },
) => Promise<RevenueAuditReport>;

export type AuditHttpRequestHandler = (
  request: IncomingMessage,
  response: ServerResponse,
) => Promise<void>;

export interface AuditHttpServerOptions {
  auditTimeoutMs?: number;
  bodyReadTimeoutMs?: number;
  maxConcurrentAudits?: number;
  maxInflightRequests?: number;
  maxConnections?: number;
  maxBodyBytes?: number;
  retryAfterSeconds?: number;
  /** Allow attacker-forced Playwright/PageSpeed diagnostics on the public backend. Defaults to false. */
  allowExpensiveDiagnostics?: boolean;
  /** Force public adapter output on the unauthenticated HTTP endpoint. Defaults to true. */
  forcePublicAdapter?: boolean;
  runAudit?: AuditHttpRunner;
  artifactSigningKey?: string;
  internalApiKey?: string;
  artifactTtlMs?: number;
}

interface AuditInputConfig {
  allowExpensiveDiagnostics: boolean;
  forcePublicAdapter: boolean;
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly publicMessage: string;
  readonly headers?: Record<string, string>;

  constructor(status: number, code: string, publicMessage: string, headers?: Record<string, string>) {
    super(publicMessage);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.publicMessage = publicMessage;
    this.headers = headers;
  }
}

class ClientClosedError extends Error {
  constructor() {
    super("Client closed the request.");
    this.name = "ClientClosedError";
  }
}

export function createAuditHttpServer(options: AuditHttpServerOptions = {}): http.Server {
  const handler = createAuditHttpRequestHandler(options);
  const server = http.createServer((request, response) => {
    void handler(request, response);
  });

  // Actively close slow/idle sockets and cap total connections rather than
  // inheriting Node defaults (slow-loris / idle keep-alive exhaustion).
  server.maxConnections = options.maxConnections ?? parseMaxConnections();
  server.headersTimeout = DEFAULT_HEADERS_TIMEOUT_MS;
  server.requestTimeout = DEFAULT_REQUEST_TIMEOUT_MS;
  server.keepAliveTimeout = DEFAULT_KEEPALIVE_TIMEOUT_MS;
  return server;
}

export function createAuditHttpRequestHandler(options: AuditHttpServerOptions = {}): AuditHttpRequestHandler {
  const maxBodyBytes = options.maxBodyBytes ?? parseMaxBodyBytes();
  const auditTimeoutMs = options.auditTimeoutMs ?? parseAuditTimeoutMs();
  const bodyReadTimeoutMs = options.bodyReadTimeoutMs ?? parseBodyReadTimeoutMs(auditTimeoutMs);
  const maxConcurrentAudits = options.maxConcurrentAudits ?? parseMaxConcurrentAudits();
  const maxInflightRequests = options.maxInflightRequests ?? parseMaxInflightRequests();
  const retryAfterSeconds = options.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS;
  const allowExpensiveDiagnostics = options.allowExpensiveDiagnostics ?? parseAllowExpensiveDiagnostics();
  const forcePublicAdapter = options.forcePublicAdapter ?? true;
  const allowedCorsOrigins = resolveCorsOrigins();
  const runAudit = options.runAudit ?? runPublisherRevenueAudit;
  const artifactSigningKey = options.artifactSigningKey ?? process.env.SULVO_AUDIT_ARTIFACT_SIGNING_KEY;
  const internalApiKey = options.internalApiKey ?? process.env.SULVO_AUDIT_INTERNAL_KEY;
  const artifactTtlMs = options.artifactTtlMs ?? DEFAULT_ARTIFACT_TTL_MS;
  let activeAudits = 0;
  let inflightRequests = 0;

  return async (request, response) => {
    const clientLifecycle = createClientDisconnectLifecycle(request, response);
    try {
      setBaseHeaders(response, resolveResponseCorsOrigin(request, allowedCorsOrigins));

      if (request.method === "OPTIONS") {
        response.writeHead(204).end();
        return;
      }

      const url = new URL(request.url ?? "/", "http://localhost");
      if (request.method === "GET" && url.pathname === "/healthz") {
        writeJson(response, 200, { ok: true });
        return;
      }

      if (request.method === "GET" && url.pathname.startsWith("/internal/audit-artifacts/")) {
        if (!internalApiKey || !constantTimeEqual(request.headers["x-auth"], internalApiKey)) {
          writeError(response, new HttpError(401, "unauthorized", "Unauthorized."));
          return;
        }
        if (!artifactSigningKey) {
          writeError(response, new HttpError(503, "audit_artifact_unavailable", "Audit artifact service is unavailable."));
          return;
        }
        const artifactId = decodeURIComponent(url.pathname.slice("/internal/audit-artifacts/".length));
        const artifact = resolveAuditArtifact(artifactId, artifactSigningKey);
        if (!artifact || Date.parse(artifact.expiresAt) <= Date.now()) {
          writeError(response, new HttpError(410, "audit_artifact_invalid", "Audit artifact is invalid or expired."));
          return;
        }
        writeJson(response, 200, artifact);
        return;
      }

      if (request.method !== "POST" || url.pathname !== "/v1/publisher-revenue-audits") {
        writeError(response, new HttpError(404, "not_found", "Not found."));
        return;
      }

      // Admission control BEFORE buffering: bound how many requests can
      // simultaneously hold a socket + buffer, independent of the CPU-bound audit gate.
      if (inflightRequests >= maxInflightRequests) {
        writeError(response, new HttpError(503, "server_busy", "Server is busy.", {
          "retry-after": String(retryAfterSeconds),
        }));
        return;
      }

      // Reject oversized declared bodies up front, before reading a single byte.
      const declaredLength = Number(request.headers["content-length"]);
      if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
        writeError(response, new HttpError(413, "request_body_too_large", "Request body is too large."));
        return;
      }

      inflightRequests += 1;
      try {
        const body = await readJsonBody(request, maxBodyBytes, {
          signal: clientLifecycle.signal,
          timeoutMs: bodyReadTimeoutMs,
        });
        const input = extractAuditInput(body, { allowExpensiveDiagnostics, forcePublicAdapter });
        const report = await runAuditWithLimits(input, request, response, {
          auditTimeoutMs,
          maxConcurrentAudits,
          retryAfterSeconds,
          runAudit,
          getActiveAudits: () => activeAudits,
          incrementActiveAudits: () => {
            activeAudits += 1;
          },
          decrementActiveAudits: () => {
            activeAudits -= 1;
          },
        });
        const auditArtifactId = artifactSigningKey
          ? createAuditArtifact(report, artifactSigningKey, Date.now() + artifactTtlMs)
          : undefined;
        writeJson(response, 200, { report, ...(auditArtifactId ? { auditArtifactId } : {}) });
      } finally {
        inflightRequests -= 1;
      }
    } catch (error) {
      if (error instanceof ClientClosedError || response.destroyed || response.writableEnded) {
        return;
      }
      if (error instanceof HttpError) {
        writeError(response, error);
        return;
      }
      writeError(response, new HttpError(500, "internal_error", "Unexpected audit error."));
    } finally {
      clientLifecycle.cleanup();
    }
  };
}

function setBaseHeaders(response: ServerResponse, corsOrigin?: string): void {
  response.setHeader("access-control-allow-headers", "content-type");
  response.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
  if (corsOrigin) {
    response.setHeader("access-control-allow-origin", corsOrigin);
    response.setHeader("vary", "origin");
  }
  response.setHeader("x-content-type-options", "nosniff");
}

/**
 * Parse SULVO_AUDIT_CORS_ORIGIN into an allow-list. A wildcard "*" is rejected
 * (logged and dropped): reflecting all browser origins onto an unauthenticated,
 * resource-intensive backend would let any page drive audits.
 */
function resolveCorsOrigins(): Set<string> {
  const configured = process.env.SULVO_AUDIT_CORS_ORIGIN;
  if (!configured) return new Set();
  const origins = configured.split(",").map((origin) => origin.trim()).filter(Boolean);
  if (origins.includes("*")) {
    process.stderr.write(
      "Ignoring wildcard '*' in SULVO_AUDIT_CORS_ORIGIN: refusing to allow all origins on the unauthenticated audit backend.\n",
    );
  }
  return new Set(origins.filter((origin) => origin !== "*"));
}

function resolveResponseCorsOrigin(request: IncomingMessage, allowedOrigins: Set<string>): string | undefined {
  if (allowedOrigins.size === 0) return undefined;
  const origin = request.headers.origin;
  return typeof origin === "string" && allowedOrigins.has(origin) ? origin : undefined;
}

function createClientDisconnectLifecycle(request: IncomingMessage, response: ServerResponse): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const onClientClosed = () => {
    if (response.writableEnded) return;
    controller.abort();
  };
  request.once("aborted", onClientClosed);
  response.once("close", onClientClosed);
  return {
    signal: controller.signal,
    cleanup: () => {
      request.off("aborted", onClientClosed);
      response.off("close", onClientClosed);
    },
  };
}

async function readJsonBody(
  request: IncomingMessage,
  maxBodyBytes: number,
  options: { signal: AbortSignal; timeoutMs: number },
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  const iterator = request[Symbol.asyncIterator]();
  const bodyTimeoutController = new AbortController();
  const timeout = setTimeout(() => bodyTimeoutController.abort(), options.timeoutMs);

  try {
    while (true) {
      const result = await readRequestChunk(iterator, options.signal, bodyTimeoutController.signal);
      if (result.done) break;
      const buffer = Buffer.isBuffer(result.value) ? result.value : Buffer.from(result.value);
      total += buffer.byteLength;
      if (total > maxBodyBytes) {
        throw new HttpError(413, "request_body_too_large", "Request body is too large.");
      }
      chunks.push(buffer);
    }
  } catch (error) {
    if (bodyTimeoutController.signal.aborted) {
      throw new HttpError(408, "request_body_timeout", "Request body timed out.");
    }
    if (options.signal.aborted) {
      throw new ClientClosedError();
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  const text = Buffer.concat(chunks).toString("utf8");
  if (!text.trim()) throw new HttpError(400, "empty_json_body", "Request body must contain JSON.");

  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "invalid_json_body", "Request body must be valid JSON.");
  }
}

async function readRequestChunk(
  iterator: AsyncIterator<Buffer | string>,
  clientSignal: AbortSignal,
  timeoutSignal: AbortSignal,
): Promise<IteratorResult<Buffer | string>> {
  if (clientSignal.aborted) throw new ClientClosedError();
  if (timeoutSignal.aborted) throw new HttpError(408, "request_body_timeout", "Request body timed out.");

  let removeAbortListeners: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    const onClientAbort = () => reject(new ClientClosedError());
    const onTimeout = () => reject(new HttpError(408, "request_body_timeout", "Request body timed out."));
    clientSignal.addEventListener("abort", onClientAbort, { once: true });
    timeoutSignal.addEventListener("abort", onTimeout, { once: true });
    removeAbortListeners = () => {
      clientSignal.removeEventListener("abort", onClientAbort);
      timeoutSignal.removeEventListener("abort", onTimeout);
    };
  });

  try {
    return await Promise.race([iterator.next(), aborted]);
  } finally {
    removeAbortListeners?.();
  }
}

function extractAuditInput(body: unknown, config: AuditInputConfig): RevenueAuditInput {
  const candidate = isRecord(body) && isRecord(body.input) ? body.input : body;
  if (!isRecord(candidate) || typeof candidate.domain !== "string" || candidate.domain.trim() === "") {
    throw new HttpError(400, "invalid_audit_input", "input.domain is required.");
  }

  const input: RevenueAuditInput = { domain: candidate.domain };
  if (candidate.vertical !== undefined) {
    if (typeof candidate.vertical !== "string" || !isPublisherVertical(candidate.vertical)) {
      throw new HttpError(400, "invalid_audit_input", "input.vertical is invalid.");
    }
    input.vertical = candidate.vertical;
  }

  const metrics = parseMetrics(candidate.metrics);
  if (metrics) input.metrics = metrics;
  const options = parseAuditOptions(candidate.options, config);
  if (options) input.options = options;

  return input;
}

function parseMetrics(value: unknown): PublisherRevenueMetrics | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new HttpError(400, "invalid_audit_input", "input.metrics must be an object.");

  const metrics: PublisherRevenueMetrics = {};
  readNumber(value, metrics, "impressionsPerPageview", { minExclusive: 0 });
  readNumber(value, metrics, "impressionsPerSession", { minExclusive: 0 });
  readNumber(value, metrics, "pageviewsPerSession", { minExclusive: 0 });
  readNumber(value, metrics, "dashboardViewabilityRate", { min: 0, max: 100 });
  readNumber(value, metrics, "fillRate", { min: 0, max: 100 });
  readNumber(value, metrics, "averageCpm", { min: 0 });
  readNumber(value, metrics, "revenuePerSession", { min: 0 });
  readNumber(value, metrics, "monthlyPageviews", { minExclusive: 0 });
  readNumber(value, metrics, "monthlySessions", { minExclusive: 0 });
  return Object.keys(metrics).length > 0 ? metrics : undefined;
}

function parseAuditOptions(value: unknown, config: AuditInputConfig): RevenueAuditOptions | undefined {
  if (value === undefined) {
    return config.forcePublicAdapter
      ? ({ publicAdapter: true } as RevenueAuditOptions & { publicAdapter: true })
      : undefined;
  }
  if (!isRecord(value)) throw new HttpError(400, "invalid_audit_input", "input.options must be an object.");

  const options: RevenueAuditOptions & { publicAdapter?: boolean } = {};
  if (value.format !== undefined) {
    if (value.format !== "markdown" && value.format !== "json" && value.format !== "markdown_and_json") {
      throw new HttpError(400, "invalid_audit_input", "input.options.format is invalid.");
    }
    options.format = value.format;
  }
  readBoolean(value, options, "compact");
  readInteger(value, options, "maxPages", { min: 1, max: 5 });
  readBoolean(value, options, "includeEvidence");
  readBoolean(value, options, "enableBrowser");
  readBoolean(value, options, "includeScreenshots");
  if (value.artifactsDir !== undefined) options.artifactsDir = parseArtifactsDir(value.artifactsDir);
  readBoolean(value, options, "enablePageSpeed");
  if (value.pageSpeedStrategy !== undefined) {
    if (value.pageSpeedStrategy !== "mobile" && value.pageSpeedStrategy !== "desktop") {
      throw new HttpError(400, "invalid_audit_input", "input.options.pageSpeedStrategy is invalid.");
    }
    options.pageSpeedStrategy = value.pageSpeedStrategy;
  }
  readInteger(value, options, "concurrency", { min: 1, max: 5 });
  if (config.forcePublicAdapter) {
    if (value.whiteLabel !== undefined || value.partnerId !== undefined) {
      throw new HttpError(
        400,
        "invalid_audit_input",
        "input.options.whiteLabel and input.options.partnerId are not supported on this endpoint.",
      );
    }
    if (value.publicAdapter !== undefined && typeof value.publicAdapter !== "boolean") {
      throw new HttpError(400, "invalid_audit_input", "input.options.publicAdapter must be a boolean.");
    }
    options.publicAdapter = true;
  } else {
    readBoolean(value, options, "whiteLabel");
    readString(value, options, "partnerId");
    readBoolean(value, options, "publicAdapter");
  }

  // The public backend rejects attacker-forced heavyweight diagnostics (each
  // browser-enabled audit launches a full headless Chromium). Operators can
  // opt in with SULVO_AUDIT_ALLOW_BROWSER=true / allowExpensiveDiagnostics.
  if (!config.allowExpensiveDiagnostics) {
    for (const field of ["enableBrowser", "includeScreenshots", "enablePageSpeed"] as const) {
      if (options[field] === true) {
        throw new HttpError(400, "diagnostics_disabled", `input.options.${field} is disabled on this backend.`);
      }
    }
  }

  return Object.keys(options).length > 0 ? options : undefined;
}

function readNumber<T extends object>(
  source: Record<string, unknown>,
  target: T,
  field: keyof T & string,
  bounds: { min?: number; minExclusive?: number; max?: number },
): void {
  const value = source[field];
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new HttpError(400, "invalid_audit_input", `input.${fieldPath(field)} must be a number.`);
  }
  if (bounds.min !== undefined && value < bounds.min) {
    throw new HttpError(400, "invalid_audit_input", `input.${fieldPath(field)} is out of range.`);
  }
  if (bounds.minExclusive !== undefined && value <= bounds.minExclusive) {
    throw new HttpError(400, "invalid_audit_input", `input.${fieldPath(field)} is out of range.`);
  }
  if (bounds.max !== undefined && value > bounds.max) {
    throw new HttpError(400, "invalid_audit_input", `input.${fieldPath(field)} is out of range.`);
  }
  (target as Record<string, unknown>)[field] = value;
}

function readInteger<T extends object>(
  source: Record<string, unknown>,
  target: T,
  field: keyof T & string,
  bounds: { min: number; max: number },
): void {
  const value = source[field];
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isInteger(value) || value < bounds.min || value > bounds.max) {
    throw new HttpError(400, "invalid_audit_input", `input.${fieldPath(field)} must be an integer from ${bounds.min} to ${bounds.max}.`);
  }
  (target as Record<string, unknown>)[field] = value;
}

function readBoolean<T extends object>(
  source: Record<string, unknown>,
  target: T,
  field: keyof T & string,
): void {
  const value = source[field];
  if (value === undefined) return;
  if (typeof value !== "boolean") {
    throw new HttpError(400, "invalid_audit_input", `input.${fieldPath(field)} must be a boolean.`);
  }
  (target as Record<string, unknown>)[field] = value;
}

function readString<T extends object>(
  source: Record<string, unknown>,
  target: T,
  field: keyof T & string,
): void {
  const value = source[field];
  if (value === undefined) return;
  if (typeof value !== "string" || value.trim() === "") {
    throw new HttpError(400, "invalid_audit_input", `input.${fieldPath(field)} must be a non-empty string.`);
  }
  (target as Record<string, unknown>)[field] = value;
}

function parseArtifactsDir(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new HttpError(400, "invalid_audit_input", "input.options.artifactsDir must be a non-empty string.");
  }
  const raw = value.trim();
  const rawParts = raw.split(/[\\/]+/).filter(Boolean);
  const normalized = path.normalize(raw);
  if (
    rawParts.includes("..") ||
    !normalized ||
    normalized === "." ||
    normalized === ".." ||
    /^[a-zA-Z]:/.test(normalized) ||
    normalized.startsWith(`..${path.sep}`) ||
    path.isAbsolute(normalized) ||
    normalized.includes(`${path.sep}..${path.sep}`)
  ) {
    throw new HttpError(400, "invalid_audit_input", "input.options.artifactsDir must be a relative directory inside the current workspace.");
  }
  return normalized;
}

function fieldPath(field: string): string {
  if (field in METRIC_FIELDS) return `metrics.${field}`;
  return `options.${field}`;
}

const METRIC_FIELDS: Record<keyof PublisherRevenueMetrics, true> = {
  impressionsPerPageview: true,
  impressionsPerSession: true,
  pageviewsPerSession: true,
  dashboardViewabilityRate: true,
  fillRate: true,
  averageCpm: true,
  revenuePerSession: true,
  monthlyPageviews: true,
  monthlySessions: true,
};

function runAuditWithLimits(
  input: RevenueAuditInput,
  request: IncomingMessage,
  response: ServerResponse,
  options: {
    auditTimeoutMs: number;
    maxConcurrentAudits: number;
    retryAfterSeconds: number;
    runAudit: AuditHttpRunner;
    getActiveAudits: () => number;
    incrementActiveAudits: () => void;
    decrementActiveAudits: () => void;
  },
): Promise<RevenueAuditReport> {
  if (options.getActiveAudits() >= options.maxConcurrentAudits) {
    throw new HttpError(503, "audit_capacity_exceeded", "Audit capacity is temporarily full.", {
      "retry-after": String(options.retryAfterSeconds),
    });
  }

  options.incrementActiveAudits();

  const controller = new AbortController();
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    options.decrementActiveAudits();
  };

  const audit = Promise.resolve()
    .then(() => options.runAudit(input, { signal: controller.signal }))
    .catch((error) => {
      throw error;
    });

  let timeout: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      controller.abort();
      reject(new HttpError(
        504,
        "audit_timeout",
        "Audit timed out. Retry with fewer pages, or retry later. This is a timeout, not a finding about the site.",
        { "retry-after": String(options.retryAfterSeconds) },
      ));
    }, options.auditTimeoutMs);
  });

  let removeAbortListener: (() => void) | undefined;
  const clientClosed = new Promise<never>((_, reject) => {
    const onClientClosed = () => {
      if (response.writableEnded) return;
      controller.abort();
      reject(new ClientClosedError());
    };
    request.once("aborted", onClientClosed);
    response.once("close", onClientClosed);
    removeAbortListener = () => {
      request.off("aborted", onClientClosed);
      response.off("close", onClientClosed);
    };
  });

  // The concurrency slot is released when the race settles (audit done, timeout,
  // or disconnect), not only when the underlying audit promise settles. This is
  // deliberate: on timeout/disconnect we abort the audit (controller.abort()) and
  // free the slot so capacity recovers, rather than letting a hung/non-cooperative
  // audit pin a slot forever (which would be a worse availability failure). Aborted
  // audits release their own resources (e.g. the browser closes in its finally).
  return Promise.race([audit, timedOut, clientClosed]).finally(() => {
    if (timeout) clearTimeout(timeout);
    removeAbortListener?.();
    release();
  });
}

function parseMaxBodyBytes(): number {
  const configured = process.env.SULVO_AUDIT_MAX_BODY_BYTES;
  if (!configured) return DEFAULT_MAX_BODY_BYTES;
  const parsed = Number(configured);
  if (!Number.isInteger(parsed) || parsed < 1_024 || parsed > 10_000_000) {
    throw new Error("SULVO_AUDIT_MAX_BODY_BYTES must be an integer from 1024 to 10000000.");
  }
  return parsed;
}

function parseAuditTimeoutMs(): number {
  const configured = process.env.SULVO_AUDIT_TIMEOUT_MS;
  if (!configured) return DEFAULT_AUDIT_TIMEOUT_MS;
  const parsed = Number(configured);
  if (!Number.isInteger(parsed) || parsed < 1_000 || parsed > 600_000) {
    throw new Error("SULVO_AUDIT_TIMEOUT_MS must be an integer from 1000 to 600000.");
  }
  return parsed;
}

function parseMaxConcurrentAudits(): number {
  const configured = process.env.SULVO_AUDIT_MAX_CONCURRENT;
  if (!configured) return DEFAULT_MAX_CONCURRENT_AUDITS;
  const parsed = Number(configured);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 25) {
    throw new Error("SULVO_AUDIT_MAX_CONCURRENT must be an integer from 1 to 25.");
  }
  return parsed;
}

function parseBodyReadTimeoutMs(auditTimeoutMs: number): number {
  const configured = process.env.SULVO_AUDIT_BODY_TIMEOUT_MS;
  if (!configured) return Math.min(auditTimeoutMs, DEFAULT_BODY_READ_TIMEOUT_MS);
  const parsed = Number(configured);
  if (!Number.isInteger(parsed) || parsed < 100 || parsed > 600_000) {
    throw new Error("SULVO_AUDIT_BODY_TIMEOUT_MS must be an integer from 100 to 600000.");
  }
  return parsed;
}

function parseMaxInflightRequests(): number {
  const configured = process.env.SULVO_AUDIT_MAX_INFLIGHT;
  if (!configured) return DEFAULT_MAX_INFLIGHT_REQUESTS;
  const parsed = Number(configured);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10_000) {
    throw new Error("SULVO_AUDIT_MAX_INFLIGHT must be an integer from 1 to 10000.");
  }
  return parsed;
}

function parseMaxConnections(): number {
  const configured = process.env.SULVO_AUDIT_MAX_CONNECTIONS;
  if (!configured) return DEFAULT_MAX_CONNECTIONS;
  const parsed = Number(configured);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100_000) {
    throw new Error("SULVO_AUDIT_MAX_CONNECTIONS must be an integer from 1 to 100000.");
  }
  return parsed;
}

function parseAllowExpensiveDiagnostics(): boolean {
  return process.env.SULVO_AUDIT_ALLOW_BROWSER === "true";
}

function writeJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(`${JSON.stringify(value)}\n`);
}

function writeError(response: ServerResponse, error: HttpError): void {
  for (const [name, value] of Object.entries(error.headers ?? {})) {
    response.setHeader(name, value);
  }
  writeJson(response, error.status, {
    error: {
      code: error.code,
      message: error.publicMessage,
    },
  });
}

interface AuditArtifactPayload {
  domain: string;
  findings: Array<{ id: string; code: string; severity: string; label: string }>;
  expiresAt: string;
}

export function createAuditArtifact(
  report: RevenueAuditReport,
  signingKey: string,
  expiresAt: number,
): string {
  const findings = report.findings.slice(0, 100).map((finding) => {
    const digest = crypto.createHash("sha256").update(finding.title).digest("hex").slice(0, 20);
    return {
      id: digest,
      code: `audit_${digest}`,
      severity: finding.status,
      label: finding.title.slice(0, 160),
    };
  });
  const payload: AuditArtifactPayload = {
    domain: report.domain,
    findings,
    expiresAt: new Date(expiresAt).toISOString(),
  };
  const encoded = brotliCompressSync(Buffer.from(JSON.stringify(payload))).toString("base64url");
  const signature = crypto.createHmac("sha256", signingKey).update(encoded).digest("base64url");
  const token = `paa1.${encoded}.${signature}`;
  if (Buffer.byteLength(token) > MAX_ARTIFACT_TOKEN_BYTES) {
    throw new HttpError(500, "audit_artifact_too_large", "Audit artifact could not be created.");
  }
  return token;
}

export function resolveAuditArtifact(
  token: string,
  signingKey: string,
): AuditArtifactPayload | undefined {
  if (Buffer.byteLength(token) > MAX_ARTIFACT_TOKEN_BYTES) return undefined;
  const [version, encoded, signature, extra] = token.split(".");
  if (version !== "paa1" || !encoded || !signature || extra) return undefined;
  const expected = crypto.createHmac("sha256", signingKey).update(encoded).digest("base64url");
  if (!constantTimeEqual(signature, expected)) return undefined;
  try {
    const parsed = JSON.parse(brotliDecompressSync(Buffer.from(encoded, "base64url")).toString("utf8")) as AuditArtifactPayload;
    if (
      !parsed ||
      typeof parsed.domain !== "string" ||
      !Array.isArray(parsed.findings) ||
      typeof parsed.expiresAt !== "string"
    ) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function constantTimeEqual(left: unknown, right: string): boolean {
  const leftBuffer = Buffer.from(String(left ?? ""));
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const isMain = process.argv[1] ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false;
if (isMain) {
  const port = Number(process.env.PORT ?? 3000);
  createAuditHttpServer().listen(port, () => {
    process.stderr.write(`Sulvo audit HTTP backend listening on port ${port}\n`);
  });
}
