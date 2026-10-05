// The MCP SDK drops a tool call at 60s (DEFAULT_REQUEST_TIMEOUT_MSEC) unless that
// client set resetTimeoutOnProgress. This server cannot raise the client's timer.
// Stop the audit first and return a real error, and send progress for clients that
// do extend the timer.

const DEFAULT_INTERVAL_MS = 10_000;
export const MCP_AUDIT_BUDGET_MS = 50_000;

export const MCP_AUDIT_BUDGET_MESSAGE =
  "The audit exceeded the 50 second MCP time budget. MCP clients drop the tool call at 60 seconds and replace the result with a bare timeout, so this tool stops first. Retry with fewer pages, or run publisher-revenue-audit, which waits 110 seconds. This is a timeout, not a finding about the site.";

export interface AuditProgressNotification {
  method: "notifications/progress";
  params: {
    progressToken: string | number;
    progress: number;
    message: string;
  };
}

export async function withAuditProgress<T>(
  extra: unknown,
  work: Promise<T>,
  intervalMs = DEFAULT_INTERVAL_MS,
): Promise<T> {
  const token = readProgressToken(extra);
  const send = readSend(extra);
  if (token === undefined || !send) return work;

  let progress = 0;
  const timer = setInterval(() => {
    progress += 1;
    void Promise.resolve(
      send({
        method: "notifications/progress",
        params: {
          progressToken: token,
          progress,
          message: "Hosted audit is still running.",
        },
      }),
    ).catch(() => undefined);
  }, intervalMs);

  try {
    return await work;
  } finally {
    clearInterval(timer);
  }
}

export async function runWithinMcpBudget<T>(
  work: (signal: AbortSignal) => Promise<T>,
  budgetMs = MCP_AUDIT_BUDGET_MS,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  try {
    return await work(controller.signal);
  } catch (error) {
    if (controller.signal.aborted && isAbortError(error)) {
      throw new Error(MCP_AUDIT_BUDGET_MESSAGE);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function readProgressToken(extra: unknown): string | number | undefined {
  if (!isRecord(extra)) return undefined;
  const meta = extra._meta;
  if (!isRecord(meta)) return undefined;
  const token = meta.progressToken;
  if (typeof token === "string" || typeof token === "number") return token;
  return undefined;
}

function readSend(
  extra: unknown,
): ((notification: AuditProgressNotification) => Promise<void> | void) | undefined {
  if (!isRecord(extra)) return undefined;
  const send = extra.sendNotification;
  if (typeof send !== "function") return undefined;
  return send as (notification: AuditProgressNotification) => Promise<void> | void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
