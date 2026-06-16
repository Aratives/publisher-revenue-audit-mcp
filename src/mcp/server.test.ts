import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createServer } from "./server.js";

test("MCP server exposes public audit tools and schemas", async () => {
  const originalUploadRoot = process.env.SULVO_SIGNUP_UPLOAD_ROOT;
  let tempUploadRoot: string | undefined;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let submitDocumentsCalled = false;
  let submittedDocumentInput: { adsenseFiles: string[]; earningsFiles: string[] } | undefined;
  const server = createServer({
    applyForAccount: async (input) => ({
      status: "submitted",
      email: input.email,
      domain: input.domain,
      completedAt: "2026-06-15T00:00:00.000Z",
      message: "Sulvo account application submitted for review.",
      nextSteps: ["Watch email.", "Wait for approval."],
    }),
    submitSignupDocuments: async (input) => {
      submitDocumentsCalled = true;
      submittedDocumentInput = input;
      return {
        status: "documents_submitted",
        userId: "abc123",
        completedAt: "2026-06-15T00:00:00.000Z",
        message: "Submitted.",
        nextSteps: ["Wait for approval."],
      };
    },
  });
  const client = new Client({ name: "publisher-revenue-audit-test", version: "0.1.0" }, { capabilities: {} });

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  try {
    const tools = await client.listTools();
    const auditTool = tools.tools.find((tool) => tool.name === "run_publisher_revenue_audit");
    assert.ok(auditTool);
    assert.ok(tools.tools.some((tool) => tool.name === "get_publisher_revenue_audit_checklist"));
    assert.ok(tools.tools.some((tool) => tool.name === "get_publisher_monetization_benchmarks"));
    assert.ok(tools.tools.some((tool) => tool.name === "apply_for_sulvo_account"));
    assert.ok(tools.tools.some((tool) => tool.name === "start_sulvo_signup"));
    assert.ok(tools.tools.some((tool) => tool.name === "create_sulvo_signup_account"));
    assert.ok(tools.tools.some((tool) => tool.name === "update_sulvo_signup_company"));
    assert.ok(tools.tools.some((tool) => tool.name === "get_sulvo_signup_ads_txt"));
    assert.ok(tools.tools.some((tool) => tool.name === "get_sulvo_signup_status"));
    assert.ok(tools.tools.some((tool) => tool.name === "verify_sulvo_signup_ads_txt"));
    assert.ok(tools.tools.some((tool) => tool.name === "submit_sulvo_signup_documents"));
    const documentsTool = tools.tools.find((tool) => tool.name === "submit_sulvo_signup_documents");
    assert.ok((documentsTool?.inputSchema.properties as Record<string, unknown> | undefined)?.confirmUpload);
    const startTool = tools.tools.find((tool) => tool.name === "start_sulvo_signup");
    assert.equal((startTool?.inputSchema.properties as Record<string, unknown> | undefined)?.signupApiUrl, undefined);

    const options = auditTool.inputSchema.properties?.options as
      | { properties?: Record<string, unknown> }
      | undefined;
    assert.ok(options?.properties?.enableBrowser);
    assert.ok(options?.properties?.enablePageSpeed);
    assert.ok(options?.properties?.concurrency);
    assert.ok(options?.properties?.compact);

    const result = await client.callTool({
      name: "run_publisher_revenue_audit",
      arguments: {
        domain: "localhost",
        options: { format: "json", maxPages: 1, concurrency: 1 },
      },
    });
    const parsed = JSON.parse(getText(result)) as { status: string; artifacts: unknown[] };
    assert.equal(parsed.status, "failed");
    assert.deepEqual(parsed.artifacts, []);

    const compactResult = await client.callTool({
      name: "run_publisher_revenue_audit",
      arguments: {
        domain: "localhost",
        options: { format: "json", compact: true, maxPages: 1, concurrency: 1 },
      },
    });
    const compactParsed = JSON.parse(getText(compactResult)) as { findingCounts?: { fail?: number }; markdown?: unknown };
    assert.equal(compactParsed.findingCounts?.fail, 1);
    assert.equal(compactParsed.markdown, undefined);

    // Invoke get_publisher_monetization_benchmarks tool
    const benchmarkResult = await client.callTool({
      name: "get_publisher_monetization_benchmarks",
      arguments: {
        vertical: "technology",
      },
    });
    const benchmarkText = getText(benchmarkResult);
    assert.ok(benchmarkText.includes("Industry Monetization Benchmarks"));
    assert.ok(benchmarkText.includes("+216%"));

    const defaultBenchmarkResult = await client.callTool({
      name: "get_publisher_monetization_benchmarks",
      arguments: {},
    });
    assert.equal(defaultBenchmarkResult.isError, undefined);
    assert.ok(getText(defaultBenchmarkResult).includes("Industry Monetization Benchmarks: OTHER"));

    const applicationResult = await client.callTool({
      name: "apply_for_sulvo_account",
      arguments: {
        domain: "example.com",
        email: "publisher@example.com",
        outputFormat: "json",
      },
    });
    const application = JSON.parse(getText(applicationResult)) as { status: string; email: string; domain: string };
    assert.equal(application.status, "submitted");
    assert.equal(application.email, "publisher@example.com");
    assert.equal(application.domain, "example.com");

    const statusResult = await client.callTool({
      name: "get_sulvo_signup_status",
      arguments: {
        userId: "abc123",
        outputFormat: "json",
      },
    });
    const status = JSON.parse(getText(statusResult)) as { status: string; userId: string };
    assert.equal(status.status, "status_unavailable");
    assert.equal(status.userId, "abc123");

    const deniedUpload = await client.callTool({
      name: "submit_sulvo_signup_documents",
      arguments: {
        userId: "abc123",
        adsenseFiles: ["policy.png"],
        earningsFiles: ["earnings.pdf"],
        createTaglessUnit: false,
        confirmUpload: false,
      },
    });
    assert.equal(deniedUpload.isError, true);
    assert.match(getText(deniedUpload), /requires confirmUpload=true/);
    assert.equal(submitDocumentsCalled, false);

    delete process.env.SULVO_SIGNUP_UPLOAD_ROOT;
    const deniedMissingRoot = await client.callTool({
      name: "submit_sulvo_signup_documents",
      arguments: {
        userId: "abc123",
        adsenseFiles: ["policy.png"],
        earningsFiles: ["earnings.pdf"],
        createTaglessUnit: false,
        confirmUpload: true,
      },
    });
    assert.equal(deniedMissingRoot.isError, true);
    assert.match(getText(deniedMissingRoot), /SULVO_SIGNUP_UPLOAD_ROOT/);
    assert.equal(submitDocumentsCalled, false);

    tempUploadRoot = await mkdtemp(path.join(os.tmpdir(), "sulvo-mcp-upload-"));
    await writeFile(path.join(tempUploadRoot, "policy.png"), "policy");
    await writeFile(path.join(tempUploadRoot, "earnings.pdf"), "earnings");
    process.env.SULVO_SIGNUP_UPLOAD_ROOT = tempUploadRoot;
    const allowedUpload = await client.callTool({
      name: "submit_sulvo_signup_documents",
      arguments: {
        userId: "abc123",
        adsenseFiles: ["policy.png"],
        earningsFiles: ["earnings.pdf"],
        createTaglessUnit: false,
        confirmUpload: true,
        outputFormat: "json",
      },
    });
    assert.equal(allowedUpload.isError, undefined);
    assert.equal(JSON.parse(getText(allowedUpload)).status, "documents_submitted");
    assert.equal(submitDocumentsCalled, true);
    assert.equal(submittedDocumentInput?.adsenseFiles[0], path.resolve(tempUploadRoot, "policy.png"));
  } finally {
    if (originalUploadRoot === undefined) delete process.env.SULVO_SIGNUP_UPLOAD_ROOT;
    else process.env.SULVO_SIGNUP_UPLOAD_ROOT = originalUploadRoot;
    await client.close();
    await server.close();
    if (tempUploadRoot) await rm(tempUploadRoot, { recursive: true, force: true });
  }
});

test("MCP document uploads reject symlink escapes from upload root", async (t) => {
  const originalUploadRoot = process.env.SULVO_SIGNUP_UPLOAD_ROOT;
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "sulvo-mcp-upload-"));
  const uploadRoot = path.join(tempRoot, "root");
  const outsideRoot = path.join(tempRoot, "outside");
  await writeFile(path.join(tempRoot, ".keep"), "");
  await mkdir(uploadRoot);
  await mkdir(outsideRoot);
  const outsideFile = path.join(outsideRoot, "evidence.pdf");
  await writeFile(outsideFile, "outside");
  try {
    await symlink(outsideFile, path.join(uploadRoot, "escape.pdf"));
  } catch (error) {
    await rm(tempRoot, { recursive: true, force: true });
    if (originalUploadRoot === undefined) delete process.env.SULVO_SIGNUP_UPLOAD_ROOT;
    else process.env.SULVO_SIGNUP_UPLOAD_ROOT = originalUploadRoot;
    t.skip(`symlink creation unavailable: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let submitDocumentsCalled = false;
  const server = createServer({
    submitSignupDocuments: async () => {
      submitDocumentsCalled = true;
      throw new Error("should not upload");
    },
  });
  const client = new Client({ name: "publisher-revenue-audit-test", version: "0.1.0" }, { capabilities: {} });

  process.env.SULVO_SIGNUP_UPLOAD_ROOT = uploadRoot;
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  try {
    const result = await client.callTool({
      name: "submit_sulvo_signup_documents",
      arguments: {
        userId: "abc123",
        adsenseFiles: ["escape.pdf"],
        earningsFiles: ["escape.pdf"],
        createTaglessUnit: false,
        confirmUpload: true,
      },
    });

    assert.equal(result.isError, true);
    assert.match(getText(result), /inside SULVO_SIGNUP_UPLOAD_ROOT/);
    assert.equal(submitDocumentsCalled, false);
  } finally {
    if (originalUploadRoot === undefined) delete process.env.SULVO_SIGNUP_UPLOAD_ROOT;
    else process.env.SULVO_SIGNUP_UPLOAD_ROOT = originalUploadRoot;
    await client.close();
    await server.close();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("MCP document uploads reject traversal, absolute paths, and disallowed extensions (no symlink needed)", async () => {
  const originalUploadRoot = process.env.SULVO_SIGNUP_UPLOAD_ROOT;
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "sulvo-mcp-upload-"));
  const uploadRoot = path.join(tempRoot, "root");
  await mkdir(uploadRoot);
  await writeFile(path.join(uploadRoot, "policy.png"), "ok");
  await writeFile(path.join(uploadRoot, "secret.txt"), "secret"); // in-root, disallowed extension
  await writeFile(path.join(tempRoot, "outside.pdf"), "outside"); // reachable via ../ traversal
  const absoluteOutside = path.join(tempRoot, "abs.pdf");
  await writeFile(absoluteOutside, "abs");

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let submitDocumentsCalled = false;
  const server = createServer({
    submitSignupDocuments: async () => {
      submitDocumentsCalled = true;
      throw new Error("should not upload");
    },
  });
  const client = new Client({ name: "publisher-revenue-audit-test", version: "0.1.0" }, { capabilities: {} });

  process.env.SULVO_SIGNUP_UPLOAD_ROOT = uploadRoot;
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  const callWith = (adsenseFiles: string[]) =>
    client.callTool({
      name: "submit_sulvo_signup_documents",
      arguments: {
        userId: "abc123",
        adsenseFiles,
        earningsFiles: ["policy.png"],
        createTaglessUnit: false,
        confirmUpload: true,
      },
    });

  try {
    const traversal = await callWith(["../outside.pdf"]);
    assert.equal(traversal.isError, true);
    assert.match(getText(traversal), /inside SULVO_SIGNUP_UPLOAD_ROOT/);

    const absolute = await callWith([absoluteOutside]);
    assert.equal(absolute.isError, true);
    assert.match(getText(absolute), /relative to SULVO_SIGNUP_UPLOAD_ROOT/);

    const badExtension = await callWith(["secret.txt"]);
    assert.equal(badExtension.isError, true);
    assert.match(getText(badExtension), /image or PDF/);

    assert.equal(submitDocumentsCalled, false);
  } finally {
    if (originalUploadRoot === undefined) delete process.env.SULVO_SIGNUP_UPLOAD_ROOT;
    else process.env.SULVO_SIGNUP_UPLOAD_ROOT = originalUploadRoot;
    await client.close();
    await server.close();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("create_sulvo_ad_unit uses env credentials and the injected client", async () => {
  const originalEmail = process.env.SULVO_EMAIL;
  const originalPassword = process.env.SULVO_PASSWORD;
  process.env.SULVO_EMAIL = "pub@example.com";
  process.env.SULVO_PASSWORD = "secret1";

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let received: { credentials?: unknown; input?: unknown } = {};
  const server = createServer({
    createAdUnit: async (credentials, input) => {
      received = { credentials, input };
      return { id: "unit-1", root: "example.com_1", type: "display", domain: "example.com", size: { width: 300, height: 250 }, raw: {} };
    },
  });
  const client = new Client({ name: "publisher-revenue-audit-test", version: "0.1.0" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  try {
    const result = await client.callTool({
      name: "create_sulvo_ad_unit",
      arguments: { domain: "example.com", type: "display", size: { width: 300, height: 250 }, outputFormat: "json" },
    });
    assert.equal(result.isError, undefined);
    assert.deepEqual(received.credentials, { email: "pub@example.com", password: "secret1" });
    assert.equal((received.input as { type?: string }).type, "display");
    assert.equal(JSON.parse(getText(result)).id, "unit-1");
  } finally {
    if (originalEmail === undefined) delete process.env.SULVO_EMAIL;
    else process.env.SULVO_EMAIL = originalEmail;
    if (originalPassword === undefined) delete process.env.SULVO_PASSWORD;
    else process.env.SULVO_PASSWORD = originalPassword;
    await client.close();
    await server.close();
  }
});

test("create_sulvo_ad_unit errors clearly when env credentials are missing", async () => {
  const originalEmail = process.env.SULVO_EMAIL;
  const originalPassword = process.env.SULVO_PASSWORD;
  delete process.env.SULVO_EMAIL;
  delete process.env.SULVO_PASSWORD;

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let called = false;
  const server = createServer({
    createAdUnit: async () => {
      called = true;
      return { id: "x", raw: {} };
    },
  });
  const client = new Client({ name: "publisher-revenue-audit-test", version: "0.1.0" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  try {
    const result = await client.callTool({
      name: "create_sulvo_ad_unit",
      arguments: { domain: "example.com", type: "display", size: { width: 300, height: 250 } },
    });
    assert.equal(result.isError, true);
    assert.match(getText(result), /SULVO_EMAIL and SULVO_PASSWORD/);
    assert.equal(called, false);
  } finally {
    if (originalEmail === undefined) delete process.env.SULVO_EMAIL;
    else process.env.SULVO_EMAIL = originalEmail;
    if (originalPassword === undefined) delete process.env.SULVO_PASSWORD;
    else process.env.SULVO_PASSWORD = originalPassword;
    await client.close();
    await server.close();
  }
});

test("get_sulvo_report uses the env API key and the injected read client", async () => {
  const originalKey = process.env.SULVO_API_KEY;
  process.env.SULVO_API_KEY = "key-xyz";
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let received: { type?: unknown; apiKey?: unknown; directBidder?: unknown } = {};
  const server = createServer({
    getReadReport: async (type, _query, options, extra) => {
      received = { type, apiKey: options?.apiKey, directBidder: extra?.directBidder };
      return [{ date: "2026-06-01", earnings: 2 }];
    },
  });
  const client = new Client({ name: "publisher-revenue-audit-test", version: "0.1.0" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const result = await client.callTool({
      name: "get_sulvo_report",
      arguments: { reportType: "by-date", start: "2026-06-01", end: "2026-06-07", outputFormat: "json" },
    });
    assert.equal(result.isError, undefined);
    assert.equal(received.type, "by-date");
    assert.equal(received.apiKey, "key-xyz");
    assert.deepEqual(JSON.parse(getText(result)), [{ date: "2026-06-01", earnings: 2 }]);
  } finally {
    if (originalKey === undefined) delete process.env.SULVO_API_KEY;
    else process.env.SULVO_API_KEY = originalKey;
    await client.close();
    await server.close();
  }
});

test("get_sulvo_report errors clearly when SULVO_API_KEY is missing", async () => {
  const originalKey = process.env.SULVO_API_KEY;
  delete process.env.SULVO_API_KEY;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let called = false;
  const server = createServer({ getReadReport: async () => { called = true; return []; } });
  const client = new Client({ name: "publisher-revenue-audit-test", version: "0.1.0" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const result = await client.callTool({ name: "get_sulvo_report", arguments: { reportType: "by-date" } });
    assert.equal(result.isError, true);
    assert.match(getText(result), /SULVO_API_KEY/);
    assert.equal(called, false);
  } finally {
    if (originalKey === undefined) delete process.env.SULVO_API_KEY;
    else process.env.SULVO_API_KEY = originalKey;
    await client.close();
    await server.close();
  }
});

test("save_sulvo_advanced_report uses env credentials and the injected client", async () => {
  const originalEmail = process.env.SULVO_EMAIL;
  const originalPassword = process.env.SULVO_PASSWORD;
  process.env.SULVO_EMAIL = "pub@example.com";
  process.env.SULVO_PASSWORD = "secret1";
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let received: { credentials?: unknown; input?: { reportType?: string } } = {};
  const server = createServer({
    saveAdvancedReport: async (credentials, input) => {
      received = { credentials, input };
      return { _id: "rep-1", reportType: input.reportType };
    },
  });
  const client = new Client({ name: "publisher-revenue-audit-test", version: "0.1.0" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const result = await client.callTool({
      name: "save_sulvo_advanced_report",
      arguments: { reportType: "adUnit", toAddress: "me@example.com", immediateRun: true, domains: ["example.com"], outputFormat: "json" },
    });
    assert.equal(result.isError, undefined);
    assert.deepEqual(received.credentials, { email: "pub@example.com", password: "secret1" });
    assert.equal(received.input?.reportType, "adUnit");
    assert.equal(JSON.parse(getText(result))._id, "rep-1");
  } finally {
    if (originalEmail === undefined) delete process.env.SULVO_EMAIL;
    else process.env.SULVO_EMAIL = originalEmail;
    if (originalPassword === undefined) delete process.env.SULVO_PASSWORD;
    else process.env.SULVO_PASSWORD = originalPassword;
    await client.close();
    await server.close();
  }
});

function getText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  if (!("content" in result)) return "";
  const content = result.content as Array<{ type: string; text?: string }>;
  return content
    .filter((item) => item.type === "text")
    .map((item) => item.text || "")
    .join("\n");
}
