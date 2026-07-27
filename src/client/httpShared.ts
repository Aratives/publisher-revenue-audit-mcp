import { ResponseBodyLimitError, isAbortError, readJsonResponseBody } from "./responseBody.js";

/** Narrow an unknown value to a plain object/record. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** True for http://localhost|127.0.0.1|::1 — the only non-https origins allowed in dev. */
export function isLoopbackHttp(url: URL): boolean {
  return (
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1" || url.hostname === "[::1]")
  );
}

/**
 * First trimmed, non-empty string among the candidates, else "".
 * Treats "", whitespace-only, null, and undefined all as "unset" — unlike `??`,
 * which only falls through on null/undefined and would let a blank env var
 * short-circuit a configured default.
 */
export function firstNonEmpty(...values: Array<string | undefined | null>): string {
  for (const value of values) {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed !== "") return trimmed;
    }
  }
  return "";
}

/** Shared integer-millisecond timeout validation, parameterized by bounds, label, and error factory. */
export function validateTimeoutMs(
  value: number,
  bounds: { min: number; max: number; label: string; makeError: (message: string) => Error },
): number {
  if (!Number.isInteger(value) || value < bounds.min || value > bounds.max) {
    throw bounds.makeError(`${bounds.label} must be an integer from ${bounds.min} to ${bounds.max} milliseconds.`);
  }
  return value;
}

/** Pull a { code?, message? } out of a JSON error envelope ({ error: { code, message } }) or a raw string body. */
export function extractApiErrorMessage(body: unknown): { code?: string; message?: string } {
  if (isRecord(body) && isRecord(body.error)) {
    const code = typeof body.error.code === "string" ? body.error.code : undefined;
    const message = typeof body.error.message === "string" ? body.error.message : undefined;
    // Surge errors usually carry only a machine code; dropping it left the CLI printing
    // a bare "returned HTTP 422" with no way to know what was wrong.
    if (message || code) return { code, message };
  }
  if (isRecord(body)) {
    const code = typeof body.code === "string" ? body.code : undefined;
    const message = typeof body.message === "string" ? body.message : undefined;
    if (message) return { code, message };
    if (Array.isArray(body.errors)) {
      const first = body.errors.find((entry): entry is Record<string, unknown> => isRecord(entry));
      const nestedCode = typeof first?.code === "string" ? first.code : code;
      const nestedMessage = typeof first?.message === "string" ? first.message : undefined;
      if (nestedMessage) return { code: nestedCode, message: nestedMessage };
    }
  }
  if (typeof body === "string" && body.trim()) return { message: body };
  return {};
}

export function parseRetryAfterSeconds(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const retryAt = Date.parse(value);
  if (!Number.isFinite(retryAt)) return undefined;
  return Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
}

export interface JsonRequestConfig {
  url: URL | string;
  method: string;
  headers: HeadersInit;
  body?: BodyInit;
  timeoutMs: number;
  maxResponseBytes: number;
  fetchImpl: typeof fetch;
  emptyValue: unknown;
  label: string;
  onTimeout: (timeoutMs: number) => Error;
  onBodyLimit: (message: string) => Error;
  onRequestFailed: (message: string) => Error;
}

/**
 * Shared fetch lifecycle: AbortController + timeout, byte-limited JSON body read,
 * and abort/limit/failure error classification. Callers own response.ok handling
 * and any response post-processing, plus their own error classes (via the on* factories).
 */
export async function fetchJsonWithLimits(config: JsonRequestConfig): Promise<{ response: Response; body: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);

  try {
    const response = await config.fetchImpl(config.url, {
      method: config.method,
      headers: config.headers,
      body: config.body,
      signal: controller.signal,
    });
    try {
      const body = await readJsonResponseBody(response, {
        emptyValue: config.emptyValue,
        label: config.label,
        maxBytes: config.maxResponseBytes,
        signal: controller.signal,
      });
      return { response, body };
    } catch (bodyError) {
      // A non-2xx response whose error body is oversized would otherwise surface as a
      // generic body-limit message, hiding the HTTP status the caller maps to a
      // specific error. We don't need the giant error body — hand back the status with
      // an empty body so the caller's response.ok path produces a status-aware error.
      if (bodyError instanceof ResponseBodyLimitError && !response.ok) {
        return { response, body: config.emptyValue };
      }
      throw bodyError;
    }
  } catch (error) {
    if (isAbortError(error)) throw config.onTimeout(config.timeoutMs);
    if (error instanceof ResponseBodyLimitError) throw config.onBodyLimit(error.message);
    const message = error instanceof Error ? error.message : String(error);
    throw config.onRequestFailed(message);
  } finally {
    clearTimeout(timer);
  }
}
