export interface JsonResponseBodyOptions {
  emptyValue: unknown;
  label: string;
  maxBytes: number;
  signal: AbortSignal;
}

export class ResponseBodyLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResponseBodyLimitError";
  }
}

export async function readJsonResponseBody(response: Response, options: JsonResponseBodyOptions): Promise<unknown> {
  const text = await readResponseText(response, options);
  if (!text.trim()) return options.emptyValue;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/** Canonical AbortError used across the fetch/stream helpers. */
export function createAbortError(): Error {
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

/** Throw a canonical AbortError if the signal is already aborted. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw createAbortError();
}

/** Forward an external abort signal to a callback; returns a detach function (or undefined when no signal). */
export function linkAbortSignal(signal: AbortSignal | undefined, abort: () => void): (() => void) | undefined {
  if (!signal) return undefined;
  const onAbort = () => abort();
  signal.addEventListener("abort", onAbort, { once: true });
  return () => signal.removeEventListener("abort", onAbort);
}

async function readResponseText(
  response: Response,
  options: Pick<JsonResponseBodyOptions, "label" | "maxBytes" | "signal">,
): Promise<string> {
  if (!response.body) return "";

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await readChunk(reader, options.signal);
    if (done) break;
    if (!value) continue;

    const buffer = Buffer.from(value);
    total += buffer.byteLength;
    if (total > options.maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ResponseBodyLimitError(`${options.label} exceeded ${options.maxBytes} bytes.`);
    }
    chunks.push(buffer);
  }

  return Buffer.concat(chunks, total).toString("utf8");
}

async function readChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal.aborted) {
    await reader.cancel().catch(() => undefined);
    throw createAbortError();
  }

  let removeAbortListener: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    const onAbort = () => {
      void reader.cancel().catch(() => undefined);
      reject(createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    removeAbortListener = () => signal.removeEventListener("abort", onAbort);
  });

  try {
    const result = await Promise.race([reader.read(), aborted]);
    if (signal.aborted) throw createAbortError();
    return result;
  } finally {
    removeAbortListener?.();
  }
}
