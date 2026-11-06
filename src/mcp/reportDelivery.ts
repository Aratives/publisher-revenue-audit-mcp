import { createHmac } from "node:crypto";
import { Redis } from "ioredis";
import { z } from "zod";

import { normalizeTarget } from "../issues/target.js";
import { renderDiagnosticPdf, type DiagnosticPdfReport } from "./reportPdf.js";

export type ReportDeliveryResult = {
  status: "accepted" | "already_accepted" | "rate_limited" | "unavailable" | "failed" | "unknown";
};

export type DeliverDiagnosticReport = (input: {
  recipient: string;
  report: DiagnosticPdfReport;
  reportType: string;
}) => Promise<ReportDeliveryResult>;

export interface ReportDeliveryConfig {
  apiKey: string;
  fromEmail: string;
  redisUrl: string;
  hmacKey: string;
}

export const REPORT_DELIVERY_LIMITS = Object.freeze({
  duplicateSeconds: 3600,
  recipientDaily: 3,
  globalHourly: 60,
  globalDaily: 250,
  hourSeconds: 3600,
  daySeconds: 86400,
  maximumPdfBytes: 2 * 1024 * 1024,
  maximumMarkdownBytes: 128 * 1024,
  providerTimeoutMs: 8000,
  renderTimeoutMs: 2000,
});

type Reservation = "reserved" | "already_accepted" | "rate_limited" | "unknown" | "failed";
type StoredOutcome = "accepted" | "failed" | "unknown" | "rate_limited";
export type ReportDeliveryKeys = readonly [duplicate: string, recipient: string, globalHour: string, globalDay: string];

/** Reserve all quotas and the duplicate guard in one atomic store operation. */
export interface ReportDeliveryStore {
  reserve(keys: ReportDeliveryKeys): Promise<Reservation>;
  settle(duplicateKey: string, status: StoredOutcome): Promise<void>;
  close(): Promise<void>;
}

export interface ReportDeliveryDependencies {
  store?: ReportDeliveryStore;
  fetchImpl?: typeof fetch;
  renderPdf?: (report: DiagnosticPdfReport) => Promise<Buffer>;
  providerTimeoutMs?: number;
  renderTimeoutMs?: number;
}

const SENDGRID_MAIL_URL = "https://api.sendgrid.com/v3/mail/send";
const KEY_PREFIX = "prma:diagnostic-email:v1:";
const emailSchema = z.string().email().max(320);
const REPORT_TYPES = new Set([
  "run_publisher_revenue_audit",
  "check_https_certificate",
  "check_crawler_blocks",
  "run_agentic_readiness_audit",
]);

// The markers contain only fixed statuses; addresses, hostnames and reports never enter Redis.
// A pending send is ambiguous after a crash, so it suppresses retries just like an unknown send.
export const RESERVE_REPORT_DELIVERY_LUA = `
local existing = redis.call('GET', KEYS[1])
if existing == 'accepted' then return 'already_accepted' end
if existing == 'failed' then return 'failed' end
if existing == 'rate_limited' then return 'rate_limited' end
if existing then return 'unknown' end
local limits = {tonumber(ARGV[2]), tonumber(ARGV[3]), tonumber(ARGV[4])}
for i = 2, 4 do
  if tonumber(redis.call('GET', KEYS[i]) or '0') >= limits[i - 1] then
    return 'rate_limited'
  end
end
redis.call('SET', KEYS[1], 'pending', 'EX', ARGV[1])
local ttls = {tonumber(ARGV[6]), tonumber(ARGV[5]), tonumber(ARGV[6])}
for i = 2, 4 do
  local count = redis.call('INCR', KEYS[i])
  if count == 1 then redis.call('EXPIRE', KEYS[i], ttls[i - 1]) end
end
return 'reserved'
`;

const SETTLE_REPORT_DELIVERY_LUA = `
if redis.call('GET', KEYS[1]) == 'pending' then
  redis.call('SET', KEYS[1], ARGV[1], 'KEEPTTL', 'XX')
end
return 1
`;

export function createRedisReportDeliveryStore(redisUrl: string): ReportDeliveryStore {
  const client = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 1500,
    commandTimeout: 1500,
    retryStrategy: () => null,
  });
  // Errors are converted to the public "unavailable" status without logging customer data.
  client.on("error", () => undefined);
  const ready = async () => {
    if (client.status === "wait" || client.status === "end") await client.connect();
  };
  return {
    async reserve(keys) {
      await ready();
      const result = await client.eval(
        RESERVE_REPORT_DELIVERY_LUA,
        keys.length,
        ...keys,
        REPORT_DELIVERY_LIMITS.duplicateSeconds,
        REPORT_DELIVERY_LIMITS.recipientDaily,
        REPORT_DELIVERY_LIMITS.globalHourly,
        REPORT_DELIVERY_LIMITS.globalDaily,
        REPORT_DELIVERY_LIMITS.hourSeconds,
        REPORT_DELIVERY_LIMITS.daySeconds,
      );
      if (!["reserved", "already_accepted", "rate_limited", "unknown", "failed"].includes(String(result))) {
        throw new Error("Unexpected delivery reservation status");
      }
      return result as Reservation;
    },
    async settle(key, status) {
      await ready();
      await client.eval(SETTLE_REPORT_DELIVERY_LUA, 1, key, status);
    },
    async close() {
      client.disconnect();
    },
  };
}

export function createReportDeliveryService(
  config: ReportDeliveryConfig,
  dependencies: ReportDeliveryDependencies = {},
): { deliver: DeliverDiagnosticReport; close: () => Promise<void> } {
  const fromEmail = normalizedEmail(config.fromEmail);
  const configured = Boolean(config.apiKey.trim() && fromEmail && config.redisUrl.trim() && config.hmacKey.length >= 32);
  const store = dependencies.store ?? (configured ? createRedisReportDeliveryStore(config.redisUrl) : undefined);
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const renderPdf = dependencies.renderPdf ?? renderDiagnosticPdf;
  const providerTimeout = boundedTimeout(dependencies.providerTimeoutMs, REPORT_DELIVERY_LIMITS.providerTimeoutMs);
  const renderTimeout = boundedTimeout(dependencies.renderTimeoutMs, REPORT_DELIVERY_LIMITS.renderTimeoutMs);
  let closed = false;

  const deliver: DeliverDiagnosticReport = async (input) => {
    if (!configured || !store || closed) return { status: "unavailable" };
    const recipient = normalizedEmail(input.recipient);
    let domain: string;
    try {
      domain = normalizeTarget(input.report.domain).hostname;
    } catch {
      return { status: "failed" };
    }
    if (!recipient || !REPORT_TYPES.has(input.reportType) || !input.report.title.trim()
      || input.report.title.length > 160 || !input.report.markdown.trim()
      || Buffer.byteLength(input.report.markdown, "utf8") > REPORT_DELIVERY_LIMITS.maximumMarkdownBytes) {
      return { status: "failed" };
    }
    const digest = (...values: string[]) => createHmac("sha256", config.hmacKey).update(JSON.stringify(values)).digest("hex");
    const keys: ReportDeliveryKeys = [
      `${KEY_PREFIX}duplicate:${digest(recipient, domain, input.reportType)}`,
      `${KEY_PREFIX}recipient:${digest(recipient)}`,
      `${KEY_PREFIX}global-hour`,
      `${KEY_PREFIX}global-day`,
    ];
    let reservation: Reservation;
    try {
      reservation = await store.reserve(keys);
    } catch {
      return { status: "unavailable" };
    }
    if (reservation !== "reserved") return { status: reservation };
    const finish = async (status: StoredOutcome): Promise<ReportDeliveryResult> => {
      // A lost settlement leaves the original pending guard intact. It never permits a resend.
      await store.settle(keys[0], status).catch(() => undefined);
      return { status };
    };

    let pdf: Buffer;
    try {
      pdf = await withTimeout(renderPdf({ ...input.report, domain }), renderTimeout);
      if (!Buffer.isBuffer(pdf) || pdf.length > REPORT_DELIVERY_LIMITS.maximumPdfBytes
        || pdf.subarray(0, 5).toString("ascii") !== "%PDF-") {
        return finish("failed");
      }
    } catch {
      return finish("failed");
    }

    const controller = new AbortController();
    try {
      const response = await withTimeout(fetchImpl(SENDGRID_MAIL_URL, {
        method: "POST",
        redirect: "error",
        headers: { authorization: `Bearer ${config.apiKey}`, "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          personalizations: [{ to: [{ email: recipient }] }],
          from: { email: fromEmail, name: "Sulvo" },
          subject: "Your requested Sulvo diagnostic report",
          content: [{
            type: "text/plain",
            value: "The PDF you requested is attached. It contains your public website diagnostic findings and limitations. This message is only for delivery of the report; it does not subscribe you to marketing or sales follow-up.",
          }],
          attachments: [{ content: pdf.toString("base64"), type: "application/pdf", filename: "sulvo-diagnostic-report.pdf", disposition: "attachment" }],
          mail_settings: { footer: { enable: false } },
          tracking_settings: {
            click_tracking: { enable: false, enable_text: false },
            open_tracking: { enable: false },
            subscription_tracking: { enable: false },
            ganalytics: { enable: false },
          },
        }),
      }), providerTimeout, () => controller.abort());
      // The provider response can contain recipient data. Neither read nor log its body.
      void response.body?.cancel().catch(() => undefined);
      if (response.status === 202) return finish("accepted");
      if (response.status === 429) return finish("rate_limited");
      // 5xx and unexpected success responses cannot prove that the provider did not accept it.
      if (response.status >= 500 || (response.status >= 200 && response.status < 300)) return finish("unknown");
      return finish("failed");
    } catch {
      return finish("unknown");
    }
  };

  return {
    deliver,
    async close() {
      closed = true;
      await store?.close();
    },
  };
}

function normalizedEmail(value: string): string | undefined {
  const candidate = value.trim().toLowerCase();
  return emailSchema.safeParse(candidate).success ? candidate : undefined;
}

function boundedTimeout(value: number | undefined, maximum: number): number {
  return value !== undefined && Number.isFinite(value) ? Math.max(1, Math.min(value, maximum)) : maximum;
}

async function withTimeout<T>(operation: Promise<T>, timeoutMs: number, onTimeout?: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          onTimeout?.();
          reject(new Error("Delivery operation timed out"));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
