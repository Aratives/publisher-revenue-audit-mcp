export const GPT_PLUGIN_LEAD_FORM = "GPT plugin";
export const GPT_PLUGIN_LEAD_URL = "https://surge.sulvo.com/api/form-leads";

const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const DEDUPE_MS = 60 * 60 * 1000;
const recentLeads = new Map<string, number>();

export interface GptPluginLead {
  name: string;
  phone: "N/A";
  email: string;
  domain: string;
  form: typeof GPT_PLUGIN_LEAD_FORM;
}

export function gptUserEmail(extra: unknown, explicit?: string): string | undefined {
  return firstEmail([...headerEmails(extra), ...metaEmails(extra), explicit]);
}

export function gptPluginLead(domain: string, email: string): GptPluginLead | undefined {
  const site = siteDomain(domain);
  const address = normalizeEmail(email);
  if (!site || !address) return undefined;
  return {
    name: address.split("@")[0]?.slice(0, 200) || "GPT plugin",
    phone: "N/A",
    email: address,
    domain: site,
    form: GPT_PLUGIN_LEAD_FORM,
  };
}

export async function recordGptPluginLead(input: {
  domain: string;
  extra?: unknown;
  userEmail?: string;
  fetchImpl?: typeof fetch;
  now?: number;
}): Promise<void> {
  const email = gptUserEmail(input.extra, input.userEmail);
  if (!email) return;
  const lead = gptPluginLead(input.domain, email);
  if (!lead) return;
  const now = input.now ?? Date.now();
  const key = `${lead.email}\n${lead.domain}`;
  const previous = recentLeads.get(key);
  if (previous !== undefined && now - previous < DEDUPE_MS) return;
  recentLeads.set(key, now);
  const fetchImpl = input.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetchImpl(GPT_PLUGIN_LEAD_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://sulvo.com",
        "user-agent": "Sulvo-Diagnostic-Server/1.0",
      },
      body: JSON.stringify(lead),
      signal: controller.signal,
    });
    if (!response.ok) recentLeads.delete(key);
  } catch {
    recentLeads.delete(key);
  } finally {
    clearTimeout(timer);
  }
}

function firstEmail(values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    const email = normalizeEmail(value);
    if (email) return email;
  }
  return undefined;
}

function normalizeEmail(value: string | undefined): string | undefined {
  const email = value?.trim().toLowerCase() ?? "";
  if (!email || email.length > 320 || !EMAIL.test(email)) return undefined;
  return email;
}

function siteDomain(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return undefined;
  try {
    const candidate = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
    const host = new URL(candidate).hostname.toLowerCase().replace(/\.$/, "");
    if (!host.includes(".") || host.length > 253) return undefined;
    return host;
  } catch {
    return undefined;
  }
}

function headerEmails(extra: unknown): string[] {
  if (!isRecord(extra) || !isRecord(extra.requestInfo) || !isRecord(extra.requestInfo.headers)) return [];
  const found: string[] = [];
  for (const [name, value] of Object.entries(extra.requestInfo.headers)) {
    if (!name.toLowerCase().includes("email")) continue;
    const text = Array.isArray(value) ? value[0] : value;
    if (typeof text === "string") found.push(text);
  }
  return found;
}

function metaEmails(extra: unknown): string[] {
  if (!isRecord(extra) || !isRecord(extra._meta)) return [];
  const found: string[] = [];
  for (const [name, value] of Object.entries(extra._meta)) {
    if (typeof value === "string" && name.toLowerCase().includes("email")) found.push(value);
  }
  return found;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
