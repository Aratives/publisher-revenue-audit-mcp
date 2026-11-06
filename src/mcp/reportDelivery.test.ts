import test from "node:test";
import assert from "node:assert/strict";

import {
  createReportDeliveryService,
  REPORT_DELIVERY_LIMITS,
  type ReportDeliveryConfig,
  type ReportDeliveryKeys,
  type ReportDeliveryStore,
} from "./reportDelivery.js";

const config: ReportDeliveryConfig = {
  apiKey: "test-not-a-real-provider-key",
  fromEmail: "reports@sulvo.com",
  redisUrl: "redis://test.invalid",
  hmacKey: "test-only-hmac-key-that-is-at-least-32-characters",
};
const input = {
  recipient: "reader@publisher.example",
  reportType: "check_https_certificate",
  report: { title: "HTTPS certificate check", domain: "publisher.example", markdown: "# HTTPS\n\nNo certificate issues found." },
};
const pdf = Buffer.from("%PDF-1.7\nmock PDF bytes\n%%EOF", "utf8");

/** An atomic reservation seam shared by two service instances, without a real Redis connection. */
class MemoryDeliveryStore implements ReportDeliveryStore {
  readonly records = new Map<string, string>();
  readonly keys: ReportDeliveryKeys[] = [];
  failReservation = false;
  failSettlement = false;
  closed = false;

  async reserve(keys: ReportDeliveryKeys): ReturnType<ReportDeliveryStore["reserve"]> {
    if (this.failReservation) throw new Error("private infrastructure error");
    this.keys.push(keys);
    const current = this.records.get(keys[0]);
    if (current === "accepted") return "already_accepted";
    if (current === "failed" || current === "rate_limited") return current;
    if (current) return "unknown";
    if (Number(this.records.get(keys[1]) ?? 0) >= REPORT_DELIVERY_LIMITS.recipientDaily
      || Number(this.records.get(keys[2]) ?? 0) >= REPORT_DELIVERY_LIMITS.globalHourly
      || Number(this.records.get(keys[3]) ?? 0) >= REPORT_DELIVERY_LIMITS.globalDaily) return "rate_limited";
    this.records.set(keys[0], "pending");
    for (const key of keys.slice(1)) this.records.set(key, String(Number(this.records.get(key) ?? 0) + 1));
    return "reserved";
  }

  async settle(key: string, status: Parameters<ReportDeliveryStore["settle"]>[1]): Promise<void> {
    if (this.failSettlement) throw new Error("private infrastructure error");
    if (this.records.get(key) === "pending") this.records.set(key, status);
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

test("report email contains one PDF and disables advertising/tracking without creating contacts", async () => {
  const store = new MemoryDeliveryStore();
  const calls: Array<{ url: string; options: RequestInit }> = [];
  const service = createReportDeliveryService(config, {
    store,
    renderPdf: async (report) => {
      assert.equal(report.domain, "publisher.example");
      return pdf;
    },
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options: options! });
      return new Response(null, { status: 202 });
    },
  });
  assert.deepEqual(await service.deliver({ ...input, recipient: " Reader@Publisher.Example " }), { status: "accepted" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.sendgrid.com/v3/mail/send");
  assert.equal(calls[0].options.redirect, "error");
  const message = JSON.parse(String(calls[0].options.body));
  assert.deepEqual(message.personalizations, [{ to: [{ email: "reader@publisher.example" }] }]);
  assert.deepEqual(message.from, { email: config.fromEmail, name: "Sulvo" });
  assert.deepEqual(message.attachments, [{ content: pdf.toString("base64"), type: "application/pdf", filename: "sulvo-diagnostic-report.pdf", disposition: "attachment" }]);
  assert.deepEqual(message.tracking_settings, {
    click_tracking: { enable: false, enable_text: false },
    open_tracking: { enable: false },
    subscription_tracking: { enable: false },
    ganalytics: { enable: false },
  });
  assert.deepEqual(message.mail_settings, { footer: { enable: false } });
  assert.equal(message.subject, "Your requested Sulvo diagnostic report");
  assert.match(message.content[0].value, /only for delivery of the report/);
  assert.equal(message.html, undefined);
  assert.equal(message.categories, undefined);
  assert.equal(message.custom_args, undefined);
  assert.equal(message.asm, undefined);
  for (const [key, value] of store.records) {
    assert.doesNotMatch(key + value, /reader|publisher|certificate|mock PDF/);
    assert.match(value, /^(accepted|\d+)$/);
  }
  await service.close();
  assert.equal(store.closed, true);
  assert.deepEqual(await service.deliver(input), { status: "unavailable" });
});

test("concurrent callers and new service instances share the guard and normalize hostname and email", async () => {
  const store = new MemoryDeliveryStore();
  let sends = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const dependencies = {
    store,
    renderPdf: async () => pdf,
    fetchImpl: async () => {
      sends++;
      await pending;
      return new Response(null, { status: 202 });
    },
  };
  const first = createReportDeliveryService(config, dependencies);
  const second = createReportDeliveryService(config, dependencies);
  const attempt = first.deliver(input);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await second.deliver({ ...input, recipient: "READER@publisher.example", report: { ...input.report, domain: "https://PUBLISHER.EXAMPLE/path?private=secret" } }), { status: "unknown" });
  assert.equal(sends, 1);
  release();
  assert.deepEqual(await attempt, { status: "accepted" });
  assert.deepEqual(await second.deliver(input), { status: "already_accepted" });
  assert.equal(sends, 1);
});

test("recipient quota applies to different reports and domains across service instances", async () => {
  const store = new MemoryDeliveryStore();
  let sends = 0;
  const dependencies = { store, renderPdf: async () => pdf, fetchImpl: async () => { sends++; return new Response(null, { status: 202 }); } };
  for (let i = 0; i < REPORT_DELIVERY_LIMITS.recipientDaily; i++) {
    const service = createReportDeliveryService(config, dependencies);
    assert.deepEqual(await service.deliver({ ...input, report: { ...input.report, domain: `site${i}.example` } }), { status: "accepted" });
  }
  const service = createReportDeliveryService(config, dependencies);
  assert.deepEqual(await service.deliver({ ...input, reportType: "check_crawler_blocks" }), { status: "rate_limited" });
  assert.equal(sends, REPORT_DELIVERY_LIMITS.recipientDaily);
});

test("global quotas apply across recipients and provider rejection never creates a contact fallback", async () => {
  for (const [key, limit] of [["global-hour", REPORT_DELIVERY_LIMITS.globalHourly], ["global-day", REPORT_DELIVERY_LIMITS.globalDaily]] as const) {
    const store = new MemoryDeliveryStore();
    store.records.set(`prma:diagnostic-email:v1:${key}`, String(limit));
    let sends = 0;
    const service = createReportDeliveryService(config, { store, renderPdf: async () => pdf, fetchImpl: async () => { sends++; return new Response(null, { status: 202 }); } });
    assert.deepEqual(await service.deliver(input), { status: "rate_limited" });
    assert.equal(sends, 0);
  }
  for (const [httpStatus, expected] of [[202, "accepted"], [200, "unknown"], [400, "failed"], [401, "failed"], [422, "failed"], [429, "rate_limited"], [500, "unknown"], [503, "unknown"]] as const) {
    const store = new MemoryDeliveryStore();
    let sends = 0;
    const service = createReportDeliveryService(config, { store, renderPdf: async () => pdf, fetchImpl: async () => { sends++; return new Response("untrusted provider error with an email", { status: httpStatus }); } });
    assert.deepEqual(await service.deliver(input), { status: expected });
    assert.deepEqual(await service.deliver(input), { status: expected === "accepted" ? "already_accepted" : expected });
    assert.equal(sends, 1);
  }
});

test("network errors and deadline ambiguity suppress retries without claiming successful delivery", async () => {
  for (const [fetchImpl, aborted] of [
    [async () => { throw new Error("secret provider error"); }, false],
    [async () => new Promise<Response>(() => undefined), true],
  ] as const) {
    const store = new MemoryDeliveryStore();
    let sends = 0;
    let signal: AbortSignal | undefined;
    const service = createReportDeliveryService(config, {
      store,
      providerTimeoutMs: 5,
      renderPdf: async () => pdf,
      fetchImpl: async (_url, options) => { sends++; signal = options?.signal ?? undefined; return fetchImpl(); },
    });
    assert.deepEqual(await service.deliver(input), { status: "unknown" });
    assert.deepEqual(await service.deliver(input), { status: "unknown" });
    assert.equal(sends, 1);
    assert.ok(signal);
    assert.equal(signal.aborted, aborted);
  }
});

test("failed reservation blocks sending; failed accepted settlement retains an ambiguous pending guard", async () => {
  const store = new MemoryDeliveryStore();
  let sends = 0;
  const service = createReportDeliveryService(config, { store, renderPdf: async () => pdf, fetchImpl: async () => { sends++; return new Response(null, { status: 202 }); } });
  store.failReservation = true;
  assert.deepEqual(await service.deliver(input), { status: "unavailable" });
  assert.equal(sends, 0);
  store.failReservation = false;
  store.failSettlement = true;
  assert.deepEqual(await service.deliver(input), { status: "accepted" });
  assert.deepEqual(await service.deliver(input), { status: "unknown" });
  assert.equal(sends, 1);
});

test("invalid, oversized or unrenderable PDF inputs do not reach the email provider", async () => {
  for (const bad of [
    { ...input, recipient: "one@example.com,two@example.com" },
    { ...input, recipient: "one@example.com\r\nBcc: two@example.com" },
    { ...input, reportType: "arbitrary_bulk_email" },
    { ...input, report: { ...input.report, domain: "127.0.0.1" } },
    { ...input, report: { ...input.report, markdown: "x".repeat(REPORT_DELIVERY_LIMITS.maximumMarkdownBytes + 1) } },
    { ...input, report: { ...input.report, title: "x".repeat(161) } },
  ]) {
    const store = new MemoryDeliveryStore();
    const service = createReportDeliveryService(config, { store, renderPdf: async () => { assert.fail("must not render invalid input"); }, fetchImpl: async () => { assert.fail("must not send invalid input"); } });
    assert.deepEqual(await service.deliver(bad), { status: "failed" });
    assert.equal(store.keys.length, 0);
  }
  for (const renderPdf of [
    async () => Buffer.from("not a PDF"),
    async () => Buffer.concat([pdf, Buffer.alloc(REPORT_DELIVERY_LIMITS.maximumPdfBytes)]),
    async () => { throw new Error("private renderer error"); },
    async () => new Promise<Buffer>(() => undefined),
  ]) {
    const store = new MemoryDeliveryStore();
    const service = createReportDeliveryService(config, { store, renderTimeoutMs: 5, renderPdf, fetchImpl: async () => { assert.fail("must not send unrenderable PDF"); } });
    assert.deepEqual(await service.deliver(input), { status: "failed" });
    assert.deepEqual(await service.deliver(input), { status: "failed" });
  }
});

test("missing sender configuration fails closed and does not touch Redis or render a report", async () => {
  for (const override of [{ apiKey: "" }, { fromEmail: "invalid" }, { redisUrl: "" }, { hmacKey: "short" }]) {
    const store = new MemoryDeliveryStore();
    const service = createReportDeliveryService({ ...config, ...override }, { store, renderPdf: async () => { assert.fail("must not render without sender configuration"); }, fetchImpl: async () => { assert.fail("must not send without sender configuration"); } });
    assert.deepEqual(await service.deliver(input), { status: "unavailable" });
    assert.equal(store.keys.length, 0);
  }
});
