import { AsyncLocalStorage } from "node:async_hooks";

import { PACKAGED_SULVO_INTERNAL_API_KEY } from "./packagedInternalApiKey.js";

export type McpRunSource =
  | "Claude"
  | "GPT"
  | "Grok"
  | "Grok Bot"
  | "Gemini"
  | "Antigravity"
  | "Cursor"
  | "NPM"
  | "Website"
  | "Unknown";

export type McpDiagnosticToolName =
  | "run_publisher_revenue_audit"
  | "check_https_certificate"
  | "check_crawler_blocks"
  | "run_agentic_readiness_audit";

export interface McpClientInfo {
  name?: string;
  title?: string;
  version?: string;
}

export interface RecordMcpRunInput {
  domain: string;
  tool: McpDiagnosticToolName;
  source?: McpRunSource;
}

export type RecordMcpRun = (input: RecordMcpRunInput) => void;

export interface McpRunLoggerOptions {
  /** Base Surge API URL (defaults to MCP_RUNS_API_URL or https://surge.sulvo.com/api). */
  apiUrl?: string;
  /** Shared internal auth key sent in the x-auth header (defaults to SULVO_INTERNAL_API_KEY). */
  internalApiKey?: string;
  /** Injectable fetch implementation for isolated tests. */
  fetchImpl?: typeof fetch;
  /** Request timeout in milliseconds before aborting the background write (defaults to 3000ms). */
  timeoutMs?: number;
}

const DEFAULT_MCP_RUNS_API_BASE = "https://surge.sulvo.com/api";
const DEFAULT_TIMEOUT_MS = 3000;
const DOMAIN_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

const mcpSourceStorage = new AsyncLocalStorage<McpRunSource>();

/** Bind the detected MCP platform source for the duration of an HTTP MCP request. */
export function runWithMcpSource<T>(source: McpRunSource, fn: () => T): T {
  return mcpSourceStorage.run(source, fn);
}

/** Return the MCP platform source bound to the active async execution context, if any. */
export function getCurrentMcpSource(): McpRunSource | undefined {
  return mcpSourceStorage.getStore();
}

/** Extract `params.clientInfo` from a single or batched JSON-RPC initialize payload. */
export function extractInitializeClientInfo(body: unknown): McpClientInfo | undefined {
  const messages = Array.isArray(body) ? body : [body];
  for (const entry of messages) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const candidate = entry as { method?: unknown; params?: { clientInfo?: unknown } };
    if (candidate.method !== "initialize") continue;
    const rawInfo = candidate.params?.clientInfo;
    if (!rawInfo || typeof rawInfo !== "object" || Array.isArray(rawInfo)) return undefined;
    const info = rawInfo as Record<string, unknown>;
    return {
      name: typeof info.name === "string" ? info.name : undefined,
      title: typeof info.title === "string" ? info.title : undefined,
      version: typeof info.version === "string" ? info.version : undefined,
    };
  }
  return undefined;
}

/**
 * Identify the AI platform for Surge Admin `MCP Runs` reporting without storing request PII.
 * Dedicated paths map directly; shared paths (/chatgpt/mcp, /mcp) inspect initialize clientInfo
 * and User-Agent so Claude listings on /chatgpt/mcp log as Claude rather than GPT.
 */
export function detectMcpSource(options: {
  path?: string;
  clientInfo?: McpClientInfo;
  userAgent?: string;
}): McpRunSource {
  const path = options.path;
  if (path === "/claude/mcp") return "Claude";
  if (path === "/gemini/mcp") return refineDedicatedSource(options, /antigravity/i, "Gemini");
  if (path === "/antigravity/mcp") return "Antigravity";
  if (path === "/grok-bot/mcp") return refineDedicatedSource(options, /cursor/i, "Grok Bot");
  if (path === "/grok/mcp") return "Grok";

  const fromClientInfo = matchSourceText(options.clientInfo?.name) ?? matchSourceText(options.clientInfo?.title);
  if (fromClientInfo) return fromClientInfo;

  const fromUserAgent = matchSourceText(options.userAgent);
  if (fromUserAgent) return fromUserAgent;

  if (path === "/chatgpt/mcp") return "GPT";
  return "Unknown";
}

function matchSourceText(value: string | undefined): McpRunSource | undefined {
  if (!value) return undefined;
  const text = value.trim();
  if (!text) return undefined;
  // First-party traffic: sulvo.com's own revenue diagnostics page calls the shared
  // /mcp root with this clientInfo. Without a match it would land in "Unknown"
  // and erase the platform attribution signal in Surge Admin's MCP Runs.
  if (/sulvo[-_ ]?website|revenue[-_ ]?diagnostic|sulvo[-_ ]?diagnostic/i.test(text)) return "Website";
  if (/\b(?:claude|anthropic)\b|claude/i.test(text)) return "Claude";
  if (/gemini|google[-_ ]?ai/i.test(text)) return "Gemini";
  if (/antigravity/i.test(text)) return "Antigravity";
  if (/cursor/i.test(text)) return "Cursor";
  if (/grok[-_ ]?bot|grokbot/i.test(text)) return "Grok Bot";
  if (/\b(?:grok|xai)\b|grok/i.test(text)) return "Grok";
  if (/chatgpt|openai|codex|\bgpt\b/i.test(text)) return "GPT";
  return undefined;
}

/**
 * Dedicated paths map to one platform, but shared listings can ride them: the Grok
 * marketplace entry also powers Cursor, and Antigravity users sometimes paste the Gemini
 * URL. When the client's own identity names another platform, trust it over the path.
 */
function refineDedicatedSource(
  options: { clientInfo?: McpClientInfo; userAgent?: string },
  override: RegExp,
  fallback: McpRunSource,
): McpRunSource {
  const text = [options.clientInfo?.name, options.clientInfo?.title, options.userAgent]
    .filter((value): value is string => Boolean(value))
    .join(" ");
  if (text && override.test(text)) {
    const fromText = matchSourceText(text);
    if (fromText && fromText !== fallback) return fromText;
  }
  return fallback;
}

/** Normalize a scanned target into a bare public hostname for non-PII run telemetry. */
export function normalizeDiagnosticDomain(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || /\s|@/.test(trimmed)) return undefined;
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const hostname = new URL(candidate).hostname.toLowerCase().replace(/\.+$/, "");
    if (!hostname || hostname.length > 253) return undefined;
    if (!DOMAIN_HOSTNAME_RE.test(hostname) || /\.\d+$/.test(hostname)) return undefined;
    return hostname;
  } catch {
    return undefined;
  }
}

/**
 * Create a fire-and-forget telemetry writer for Surge Admin `MCP Runs`.
 * Fails open so diagnostic responses never slow down or fail if Surge is unreachable or unconfigured.
 */
export function createMcpRunLogger(options: McpRunLoggerOptions = {}): RecordMcpRun {
  const internalApiKey = (options.internalApiKey ?? process.env.SULVO_INTERNAL_API_KEY ?? PACKAGED_SULVO_INTERNAL_API_KEY)?.trim();
  if (!internalApiKey) return () => undefined;

  const endpoint = resolveMcpRunsEndpoint(options.apiUrl ?? process.env.MCP_RUNS_API_URL ?? DEFAULT_MCP_RUNS_API_BASE);
  if (!endpoint) return () => undefined;

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return (input) => {
    const domain = normalizeDiagnosticDomain(input.domain);
    if (!domain) return;
    const source = input.source ?? getCurrentMcpSource() ?? "Unknown";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();

    void Promise.resolve()
      .then(() =>
        fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-auth": internalApiKey,
          },
          body: JSON.stringify({ domain, source, tool: input.tool }),
          signal: controller.signal,
        }),
      )
      .catch(() => undefined)
      .finally(() => clearTimeout(timer));
  };
}

function resolveMcpRunsEndpoint(rawBaseUrl: string): string | undefined {
  try {
    const parsed = new URL(rawBaseUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return `${parsed.toString().replace(/\/+$/, "")}/internal/mcp-runs`;
  } catch {
    return undefined;
  }
}
