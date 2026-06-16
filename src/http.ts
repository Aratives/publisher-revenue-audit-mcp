#!/usr/bin/env node
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isPublisherVertical } from "./audit/benchmarks.js";
import { runPublisherRevenueAudit } from "./audit/runAudit.js";
import type { PublisherRevenueMetrics, RevenueAuditInput, RevenueAuditOptions, RevenueAuditReport } from "./audit/types.js";

const DEFAULT_MAX_BODY_BYTES = 1_000_000;
const DEFAULT_AUDIT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_CONCURRENT_AUDITS = 4;
const DEFAULT_RETRY_AFTER_SECONDS = 30;

export type AuditHttpRunner = (
  input: RevenueAuditInput,
  options?: { signal: AbortSignal },
) => Promise<RevenueAuditReport>;

export interface AuditHttpServerOptions {
  auditTimeoutMs?: number;
  maxConcurrentAudits?: number;
  maxBodyBytes?: number;
  retryAfterSeconds?: number;
  runAudit?: AuditHttpRunner;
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
  const maxBodyBytes = options.maxBodyBytes ?? parseMaxBodyBytes();
  const auditTimeoutMs = options.auditTimeoutMs ?? parseAuditTimeoutMs();
  const maxConcurrentAudits = options.maxConcurrentAudits ?? parseMaxConcurrentAudits();
  const retryAfterSeconds = options.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS;
  const runAudit = options.runAudit ?? runPublisherRevenueAudit;
  let activeAudits = 0;

  return http.createServer(async (request, response) => {
    const clientLifecycle = createClientDisconnectLifecycle(request, response);
    try {
      setBaseHeaders(response);

      if (request.method === "OPTIONS") {
        response.writeHead(204).end();
        return;
      }

      const url = new URL(request.url ?? "/", "http://localhost");
      if (request.method === "GET" && url.pathname === "/healthz") {
        writeJson(response, 200, { ok: true });
        return;
      }

      if (request.method !== "POST" || url.pathname !== "/v1/publisher-revenue-audits") {
        writeError(response, new HttpError(404, "not_found", "Not found."));
        return;
      }

      const body = await readJsonBody(request, maxBodyBytes, {
        signal: clientLifecycle.signal,
        timeoutMs: auditTimeoutMs,
      });
      const input = extractAuditInput(body);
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
      writeJson(response, 200, { report });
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
  });
}

function setBaseHeaders(response: ServerResponse): void {
  response.setHeader("access-control-allow-headers", "content-type");
  response.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
  const corsOrigin = process.env.SULVO_AUDIT_CORS_ORIGIN;
  if (corsOrigin) response.setHeader("access-control-allow-origin", corsOrigin);
  response.setHeader("x-content-type-options", "nosniff");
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

function extractAuditInput(body: unknown): RevenueAuditInput {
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
  const options = parseAuditOptions(candidate.options);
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

function parseAuditOptions(value: unknown): RevenueAuditOptions | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new HttpError(400, "invalid_audit_input", "input.options must be an object.");

  const options: RevenueAuditOptions = {};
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
  readBoolean(value, options, "whiteLabel");
  readString(value, options, "partnerId");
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
      reject(new HttpError(504, "audit_timeout", "Audit timed out."));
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
