import test from "node:test";
import assert from "node:assert/strict";

import {
  createMcpRunLogger,
  detectMcpSource,
  extractInitializeClientInfo,
  normalizeDiagnosticDomain,
  runWithMcpSource,
} from "./mcpRunLogger.js";

test("normalizeDiagnosticDomain extracts bare public hostnames and rejects invalid targets", () => {
  assert.equal(normalizeDiagnosticDomain("Example.COM"), "example.com");
  assert.equal(normalizeDiagnosticDomain("https://Sub.Publisher.co.uk/article?a=1"), "sub.publisher.co.uk");
  assert.equal(normalizeDiagnosticDomain("example.com.:8443"), "example.com");
  assert.equal(normalizeDiagnosticDomain("example.com."), "example.com");
  assert.equal(normalizeDiagnosticDomain(""), undefined);
  assert.equal(normalizeDiagnosticDomain("localhost"), undefined);
  assert.equal(normalizeDiagnosticDomain("127.0.0.1"), undefined);
  assert.equal(normalizeDiagnosticDomain("user@example.com"), undefined);
  assert.equal(normalizeDiagnosticDomain("not a domain"), undefined);
});

test("detectMcpSource classifies explicit endpoints, shared path clientInfo/User-Agent, and fallbacks", () => {
  assert.equal(detectMcpSource({ path: "/claude/mcp" }), "Claude");
  assert.equal(detectMcpSource({ path: "/gemini/mcp" }), "Gemini");
  assert.equal(detectMcpSource({ path: "/antigravity/mcp" }), "Antigravity");
  assert.equal(detectMcpSource({ path: "/grok-bot/mcp" }), "Grok Bot");
  assert.equal(detectMcpSource({ path: "/grok/mcp" }), "Grok");

  // The Grok Bot listing also powers Cursor, and Antigravity users may paste the Gemini URL:
  // a client that names itself wins over the dedicated path's fallback.
  assert.equal(detectMcpSource({ path: "/grok-bot/mcp", clientInfo: { name: "cursor-vscode" } }), "Cursor");
  assert.equal(detectMcpSource({ path: "/grok-bot/mcp", userAgent: "Cursor/2026.11" }), "Cursor");
  assert.equal(detectMcpSource({ path: "/gemini/mcp", clientInfo: { name: "antigravity-cli" } }), "Antigravity");
  assert.equal(detectMcpSource({ path: "/grok-bot/mcp", clientInfo: { name: "grok-bot/1.0" } }), "Grok Bot");

  assert.equal(detectMcpSource({ path: "/chatgpt/mcp", clientInfo: { name: "claude-ai" } }), "Claude");
  assert.equal(detectMcpSource({ path: "/chatgpt/mcp", userAgent: "Claude-User" }), "Claude");
  assert.equal(detectMcpSource({ path: "/chatgpt/mcp", clientInfo: { name: "gemini-cli" } }), "Gemini");
  assert.equal(detectMcpSource({ path: "/chatgpt/mcp", userAgent: "Google-AI-Gemini/1.0" }), "Gemini");
  assert.equal(detectMcpSource({ path: "/chatgpt/mcp", userAgent: "Grok-Bot/1.0" }), "Grok Bot");
  assert.equal(detectMcpSource({ path: "/chatgpt/mcp", clientInfo: { name: "grok" } }), "Grok");
  assert.equal(detectMcpSource({ path: "/chatgpt/mcp", clientInfo: { name: "cursor-ide" } }), "Cursor");
  assert.equal(detectMcpSource({ path: "/chatgpt/mcp", clientInfo: { name: "openai-mcp" } }), "GPT");
  assert.equal(detectMcpSource({ path: "/chatgpt/mcp", clientInfo: { name: "generic-client" } }), "GPT");

  assert.equal(detectMcpSource({ path: "/mcp", clientInfo: { name: "anthropic-claude" } }), "Claude");
  assert.equal(detectMcpSource({ path: "/mcp", userAgent: "gemini-code-assist" }), "Gemini");
  assert.equal(detectMcpSource({ path: "/mcp", clientInfo: { name: "generic-client" } }), "Unknown");

  // First-party traffic from sulvo.com's revenue diagnostics page must not land in
  // "Unknown": it rides the shared /mcp root with its own clientInfo.
  assert.equal(detectMcpSource({ path: "/mcp", clientInfo: { name: "sulvo-website", version: "2.0.0" } }), "Website");
  assert.equal(detectMcpSource({ path: "/mcp", userAgent: "Sulvo-Diagnostic-Server/1.0" }), "Website");
  assert.equal(detectMcpSource({ path: "/mcp", clientInfo: { title: "Revenue Diagnostic" } }), "Website");
  assert.equal(detectMcpSource({ path: "/gemini/mcp", clientInfo: { name: "sulvo-website" } }), "Gemini");
});

test("extractInitializeClientInfo reads single and batched JSON-RPC initialize requests", () => {
  assert.deepEqual(
    extractInitializeClientInfo({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "claude-ai", title: "Claude", version: "1.0" } },
    }),
    { name: "claude-ai", title: "Claude", version: "1.0" },
  );
  assert.deepEqual(
    extractInitializeClientInfo([
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", id: 2, method: "initialize", params: { clientInfo: { name: "gemini" } } },
    ]),
    { name: "gemini", title: undefined, version: undefined },
  );
  assert.equal(extractInitializeClientInfo({ jsonrpc: "2.0", id: 3, method: "tools/list" }), undefined);
});

test("createMcpRunLogger is a no-op without an internal key and posts non-PII telemetry with x-auth", async () => {
  const unconfiguredCalls: string[] = [];
  const noop = createMcpRunLogger({
    internalApiKey: "",
    fetchImpl: async (url) => {
      unconfiguredCalls.push(String(url));
      return new Response(null, { status: 204 });
    },
  });
  noop({ domain: "example.com", tool: "check_https_certificate", source: "Claude" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(unconfiguredCalls, []);

  const captured: Array<{ url: string; headers: HeadersInit | undefined; body: unknown }> = [];
  const logger = createMcpRunLogger({
    apiUrl: "https://surge.example/api/",
    internalApiKey: "secret-internal-key",
    fetchImpl: async (url, init) => {
      captured.push({ url: String(url), headers: init?.headers, body: JSON.parse(String(init?.body)) });
      return new Response(null, { status: 204 });
    },
  });

  runWithMcpSource("Claude", () => {
    logger({ domain: "https://Publisher.EXAMPLE/news", tool: "run_publisher_revenue_audit" });
  });
  logger({ domain: "localhost", tool: "check_https_certificate" });

  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(captured.length, 1);
  assert.equal(captured[0]?.url, "https://surge.example/api/internal/mcp-runs");
  assert.deepEqual(captured[0]?.headers, {
    "content-type": "application/json",
    "x-auth": "secret-internal-key",
  });
  assert.deepEqual(captured[0]?.body, {
    domain: "publisher.example",
    source: "Claude",
    tool: "run_publisher_revenue_audit",
  });

  const failingLogger = createMcpRunLogger({
    apiUrl: "https://surge.example/api",
    internalApiKey: "secret-internal-key",
    fetchImpl: async () => {
      throw new Error("Surge unreachable");
    },
  });
  assert.doesNotThrow(() => failingLogger({ domain: "example.com", tool: "check_crawler_blocks", source: "Gemini" }));
  await new Promise((resolve) => setTimeout(resolve, 10));
});
