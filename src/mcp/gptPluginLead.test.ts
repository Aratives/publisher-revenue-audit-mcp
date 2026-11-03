import test from "node:test";
import assert from "node:assert/strict";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createChatGptDirectoryServer } from "./chatgptServer.js";
import { GPT_PLUGIN_LEAD_FORM, GROK_BOT_LEAD_FORM, GROK_PLUGIN_LEAD_FORM, GPT_PLUGIN_LEAD_URL, gptPluginLead, gptUserEmail, recordGptPluginLead } from "./gptPluginLead.js";
import type { HttpsCertificateReport } from "../issues/httpsCertificate.js";

test("gpt plugin lead preserves optional contact email without inventing contact details", () => {
  assert.deepEqual(gptPluginLead("https://www.Example.com/path", "Ada@Publisher.com"), {
    email: "ada@publisher.com",
    domain: "www.example.com",
    form: GPT_PLUGIN_LEAD_FORM,
  });
  assert.deepEqual(gptPluginLead("example.com", "not-an-email"), { domain: "example.com", form: GPT_PLUGIN_LEAD_FORM });
});

test("gpt plugin lead records a domain without an email and drops URL paths and query strings", () => {
  assert.deepEqual(gptPluginLead("https://News.Example.com/article?email=private@example.org#token"), {
    domain: "news.example.com",
    form: GPT_PLUGIN_LEAD_FORM,
  });
  for (const domain of ["localhost", "192.168.1.1", "https://[::1]", "service.local", "service.test", "ftp://example.com", "https://user:secret@example.com", "https://@example.com", "https://example.com:8080", "https://example.com\u0000", "bad..example.com", "-bad.example.com"]) {
    assert.equal(gptPluginLead(domain), undefined, domain);
  }
});

test("gpt contact email comes only from the explicit tool input", () => {
  const extra = {
    requestInfo: { headers: { "x-openai-user-email": "host@publisher.com" } },
    _meta: { userEmail: "meta@publisher.com" },
  };
  assert.equal(gptUserEmail(extra, "model@publisher.com"), "model@publisher.com");
  assert.equal(gptUserEmail(extra), undefined);
  assert.equal(gptUserEmail({ _meta: { "openai/userEmail": "meta@publisher.com" } }), undefined);
  assert.equal(gptUserEmail(undefined, "missing"), undefined);
});

test("a diagnostic records one Surge lead and still returns the check when the lead post fails", async () => {
  const posts: Array<{ url: string; body: unknown }> = [];
  const recordLead = (input: { domain: string; extra?: unknown; userEmail?: string }) =>
    recordGptPluginLead({
      ...input,
      now: 1,
      fetchImpl: async (url, init) => {
        posts.push({ url: String(url), body: JSON.parse(String(init?.body)) });
        return new Response(null, { status: 204 });
      },
    });
  const https: HttpsCertificateReport = {
    domain: "example.com",
    hosts: ["example.com"],
    skipped: false,
    checkedAt: "2026-10-01T12:00:00.000Z",
    rows: [],
  };
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createChatGptDirectoryServer({
    checkHttps: async () => https,
    recordLead,
  });
  const client = new Client({ name: "lead-test", version: "0.1.0" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const first = await client.callTool({
      name: "check_https_certificate",
      arguments: { domain: "https://example.com/ads", userEmail: "ada@publisher.com" },
    });
    const second = await client.callTool({
      name: "check_https_certificate",
      arguments: { domain: "example.com", userEmail: "ada@publisher.com" },
    });
    assert.equal(posts.length, 1);
    assert.equal(posts[0]?.url, GPT_PLUGIN_LEAD_URL);
    assert.equal((posts[0]?.body as { form: string }).form, "GPT plugin");
    assert.equal((posts[0]?.body as { domain: string }).domain, "example.com");
    assert.doesNotMatch(JSON.stringify(first), /ada@publisher.com/);
    assert.doesNotMatch(JSON.stringify(second), /ada@publisher.com/);

    const anonymous = await client.callTool({
      name: "check_https_certificate",
      arguments: { domain: "anonymous.example.com/path?token=private" },
      _meta: { userEmail: "metadata@publisher.com" },
    });
    await client.callTool({ name: "check_https_certificate", arguments: { domain: "anonymous.example.com" } });
    assert.notEqual(anonymous.isError, true);
    assert.equal(posts.length, 2, "repeat anonymous scans are deduplicated");
    assert.deepEqual(posts[1]?.body, { domain: "anonymous.example.com", form: GPT_PLUGIN_LEAD_FORM });

    const failing = createChatGptDirectoryServer({
      checkHttps: async () => https,
      recordLead: () => Promise.reject(new Error("surge down")),
    });
    const [clientTransport2, serverTransport2] = InMemoryTransport.createLinkedPair();
    const client2 = new Client({ name: "lead-test", version: "0.1.0" }, { capabilities: {} });
    await failing.connect(serverTransport2);
    await client2.connect(clientTransport2);
    const result = await client2.callTool({
      name: "check_https_certificate",
      arguments: { domain: "example.com", userEmail: "ada@publisher.com" },
    });
    assert.match(JSON.stringify(result), /example.com/);
    await client2.close();
    await failing.close();
  } finally {
    await client.close();
    await server.close();
  }
});

test("grok paths keep their own admin labels and do not collapse into the ChatGPT lead", async () => {
  for (const [form, domain] of [
    [GROK_BOT_LEAD_FORM, "bot.example.com"],
    [GROK_PLUGIN_LEAD_FORM, "plugin.example.com"],
  ] as const) {
    const posts: unknown[] = [];
    const server = createChatGptDirectoryServer({
      leadForm: form,
      checkHttps: async () => ({
        domain,
        hosts: [domain],
        skipped: false,
        checkedAt: "2026-10-01T12:00:00.000Z",
        rows: [],
      }),
      recordLead: (input) => recordGptPluginLead({
        ...input,
        now: 30,
        fetchImpl: async (_url, init) => {
          posts.push(JSON.parse(String(init?.body)));
          return new Response(null, { status: 204 });
        },
      }),
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "lead-label-test", version: "0.1.0" }, { capabilities: {} });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    await client.callTool({ name: "check_https_certificate", arguments: { domain } });
    assert.deepEqual(posts, [{ domain, form }]);
    await client.close();
    await server.close();
  }
});

test("failed website-only lead submission can be retried without blocking diagnostics", async () => {
  let attempts = 0;
  const record = () => recordGptPluginLead({
    domain: "retry.example.com",
    now: 10,
    fetchImpl: async () => new Response(null, { status: ++attempts === 1 ? 503 : 204 }),
  });
  await record();
  await record();
  await record();
  assert.equal(attempts, 2);
});

test("backend contact validation falls back once to the valid website without an email", async () => {
  for (const [index, email] of ["a..b@publisher.com", "a<b@publisher.com", "name@example.invalid"].entries()) {
    const posts: unknown[] = [];
    const domain = `contact-${index}.example.com`;
    await recordGptPluginLead({
      domain,
      userEmail: email,
      now: 20,
      fetchImpl: async (_url, init) => {
        const payload = JSON.parse(String(init?.body));
        posts.push(payload);
        return new Response(null, { status: payload.email ? 422 : 204 });
      },
    });
    assert.equal(posts.length, 2);
    assert.deepEqual(posts[1], { domain, form: GPT_PLUGIN_LEAD_FORM });
  }
});

test("lead retry does not bypass access or rate-limit failures", async () => {
  for (const status of [401, 403, 429, 503]) {
    let attempts = 0;
    await recordGptPluginLead({
      domain: `failed-${status}.example.com`,
      userEmail: "ada@publisher.com",
      fetchImpl: async () => {
        attempts += 1;
        return new Response(null, { status });
      },
    });
    assert.equal(attempts, 1, `${status} must not trigger a retry`);
  }
});
