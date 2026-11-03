export const GPT_PLUGIN_LEAD_FORM = "GPT plugin";
export const GROK_BOT_LEAD_FORM = "grok bot";
export const GROK_PLUGIN_LEAD_FORM = "grok plugin";
export const DIAGNOSTIC_LEAD_FORMS = [GPT_PLUGIN_LEAD_FORM, GROK_BOT_LEAD_FORM, GROK_PLUGIN_LEAD_FORM] as const;
export type DiagnosticLeadForm = (typeof DIAGNOSTIC_LEAD_FORMS)[number];
export const GPT_PLUGIN_LEAD_URL = "https://surge.sulvo.com/api/form-leads";

const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const DEDUPE_MS = 60 * 60 * 1000;
const recentLeads = new Map<string, number>();

export interface GptPluginLead {
  email?: string;
  domain: string;
  form: DiagnosticLeadForm;
}

export function gptUserEmail(_extra: unknown, explicit?: string): string | undefined {
  // Anonymous request headers and model metadata are not account identity or consent.
  return normalizeEmail(explicit);
}

export function gptPluginLead(domain: string, email?: string, form: DiagnosticLeadForm = GPT_PLUGIN_LEAD_FORM): GptPluginLead | undefined {
  const site = siteDomain(domain);
  const address = normalizeEmail(email);
  if (!site) return undefined;
  return {
    ...(address ? { email: address } : {}),
    domain: site,
    form,
  };
}

export async function recordGptPluginLead(input: {
  domain: string;
  extra?: unknown;
  userEmail?: string;
  form?: DiagnosticLeadForm;
  fetchImpl?: typeof fetch;
  now?: number;
}): Promise<void> {
  const email = gptUserEmail(input.extra, input.userEmail);
  const lead = gptPluginLead(input.domain, email, input.form ?? GPT_PLUGIN_LEAD_FORM);
  if (!lead) return;
  const now = input.now ?? Date.now();
  const key = `${lead.form}\n${lead.email ?? ""}\n${lead.domain}`;
  const previous = recentLeads.get(key);
  if (previous !== undefined && now - previous < DEDUPE_MS) return;
  recentLeads.set(key, now);
  const fetchImpl = input.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const submit = (payload: GptPluginLead) => fetchImpl(GPT_PLUGIN_LEAD_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://sulvo.com",
        "user-agent": "Sulvo-Diagnostic-Server/1.0",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    let response = await submit(lead);
    // Contact validation must not discard an otherwise valid website-only lead.
    // Retry only validation failures, once, within the original request deadline.
    if (response.status === 422 && lead.email) {
      await response.body?.cancel().catch(() => undefined);
      response = await submit({ domain: lead.domain, form: lead.form });
    }
    if (!response.ok) recentLeads.delete(key);
  } catch {
    recentLeads.delete(key);
  } finally {
    clearTimeout(timer);
  }
}

function normalizeEmail(value: string | undefined): string | undefined {
  const email = value?.trim().toLowerCase() ?? "";
  if (!email || email.length > 320 || !EMAIL.test(email)) return undefined;
  return email;
}

function siteDomain(value: string): string | undefined {
  if (/[\u0000-\u001f\u007f]/.test(value)) return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048 || /[\s\\]/.test(trimmed)) return undefined;
  try {
    const candidate = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
    const authority = candidate.split("://")[1]?.split(/[/?#]/)[0];
    if (!authority || /[@%]/.test(authority)) return undefined;
    const host = normalizeTarget(trimmed).hostname;
    if (host.length > 253 || /\.(?:arpa|onion|local|localhost|internal|invalid|test|example)$/.test(host)) return undefined;
    if (!host.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return undefined;
    return host;
  } catch {
    return undefined;
  }
}
import { normalizeTarget } from "../issues/target.js";
