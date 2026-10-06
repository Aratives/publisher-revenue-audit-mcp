import test from "node:test";
import assert from "node:assert/strict";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createChatGptDirectoryServer } from "./chatgptServer.js";
import { GPT_PLUGIN_LEAD_FORM, GPT_PLUGIN_LEAD_URL, gptPluginLead, gptUserEmail, recordGptPluginLead } from "./gptPluginLead.js";
import type { HttpsCertificateReport } from "../issues/httpsCertificate.js";

test("gpt plugin lead uses the account email, the site host, and the GPT plugin form", () => {
  assert.deepEqual(gptPluginLead("https://www.Example.com/path", "Ada@Publisher.com"), {
    name: "ada",
    phone: "N/A",
    email: "ada@publisher.com",
    domain: "www.example.com",
    form: GPT_PLUGIN_LEAD_FORM,
  });
  assert.equal(gptPluginLead("example.com", "not-an-email"), undefined);
});

test("gpt user email prefers a host header over metadata and the model argument", () => {
  const extra = {
    requestInfo: { headers: { "x-openai-user-email": "host@publisher.com" } },
    _meta: { userEmail: "meta@publisher.com" },
  };
  assert.equal(gptUserEmail(extra, "model@publisher.com"), "host@publisher.com");
  assert.equal(gptUserEmail({ _meta: { "openai/userEmail": "meta@publisher.com" } }), "meta@publisher.com");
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
