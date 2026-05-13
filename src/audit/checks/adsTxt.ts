import type { CheckRun, RevenueAuditFinding } from "../types.js";

export interface AdsTxtRecord {
  domain: string;
  publisherId: string;
  relationship: "DIRECT" | "RESELLER" | string;
  certificationAuthorityId?: string;
  raw: string;
}

export interface AdsTxtAnalysis {
  records: AdsTxtRecord[];
  variables: Map<string, string>;
  malformedLines: string[];
  duplicateCount: number;
  directCount: number;
  resellerCount: number;
  sellerDomainCount: number;
}

export function parseAdsTxt(body: string): AdsTxtAnalysis {
  const records: AdsTxtRecord[] = [];
  const variables = new Map<string, string>();
  const malformedLines: string[] = [];
  const seen = new Set<string>();
  let duplicateCount = 0;

  for (const rawLine of body.split(/\r?\n/)) {
    const withoutComment = rawLine.replace(/\s*#.*$/, "").trim();
    if (!withoutComment) continue;

    const variableMatch = withoutComment.match(/^([A-Z][A-Z0-9_-]+)\s*=\s*(.+)$/i);
    if (variableMatch) {
      variables.set(variableMatch[1].toUpperCase(), variableMatch[2].trim());
      continue;
    }

    const parts = withoutComment.split(",").map((part) => part.trim());
    if (parts.length < 3 || parts.some((part) => !part)) {
      malformedLines.push(rawLine.trim());
      continue;
    }

    const record: AdsTxtRecord = {
      domain: parts[0].toLowerCase(),
      publisherId: parts[1],
      relationship: parts[2].toUpperCase(),
      certificationAuthorityId: parts[3],
      raw: withoutComment,
    };
    const key = `${record.domain}|${record.publisherId}|${record.relationship}|${record.certificationAuthorityId || ""}`;
    if (seen.has(key)) duplicateCount++;
    seen.add(key);
    records.push(record);
  }

  const directCount = records.filter((record) => record.relationship === "DIRECT").length;
  const resellerCount = records.filter((record) => record.relationship === "RESELLER").length;
  const sellerDomainCount = new Set(records.map((record) => record.domain)).size;

  return { records, variables, malformedLines, duplicateCount, directCount, resellerCount, sellerDomainCount };
}

export function evaluateAdsTxt(status: number, body: string): {
  finding: RevenueAuditFinding;
  checks: CheckRun[];
  analysis?: AdsTxtAnalysis;
} {
  if (status < 200 || status >= 300 || !body.trim()) {
    return {
      finding: {
        status: "fail",
        title: "ads.txt not accessible",
        evidence: `ads.txt returned HTTP ${status}.`,
        impact: "Buyers may be unable to verify authorized sellers, which can reduce demand eligibility.",
        recommendation: "Publish a valid ads.txt file at the root of the domain and confirm it is reachable over HTTPS.",
        confidence: "high",
      },
      checks: [{ name: "ads.txt accessibility", status: "fail", evidence: `HTTP ${status}` }],
    };
  }

  const analysis = parseAdsTxt(body);
  const findings: string[] = [];
  const contextualSignals: string[] = [];
  if (analysis.records.length === 0) findings.push("no valid seller records");
  if (analysis.malformedLines.length > 0) findings.push(`${analysis.malformedLines.length} malformed line(s)`);
  if (analysis.duplicateCount > 0) findings.push(`${analysis.duplicateCount} duplicate record(s)`);
  if (analysis.records.length > 500) findings.push(`very large file (${analysis.records.length} records)`);
  if (!analysis.variables.has("OWNERDOMAIN")) contextualSignals.push("OWNERDOMAIN missing");
  if (!analysis.variables.has("MANAGERDOMAIN")) contextualSignals.push("MANAGERDOMAIN missing");

  const statusValue = findings.length > 0 ? "warn" : "pass";
  return {
    finding: {
      status: statusValue,
      title: "ads.txt hygiene",
      evidence:
        findings.length > 0
          ? findings.join("; ")
          : [
              `${analysis.records.length} valid record(s), ${analysis.directCount} DIRECT, ${analysis.resellerCount} RESELLER.`,
              contextualSignals.length > 0 ? `Contextual transparency signal(s) for manual review: ${contextualSignals.join("; ")}.` : "",
            ]
              .filter(Boolean)
              .join(" "),
      impact:
        findings.length > 0
          ? "ads.txt issues can weaken buyer trust or leave stale seller paths authorized."
          : "A reachable, parseable ads.txt file supports buyer confidence and supply-chain review. OWNERDOMAIN and MANAGERDOMAIN are contextual signals, not standalone failure conditions.",
      recommendation:
        findings.length > 0
          ? "Review malformed, duplicate, stale, and missing transparency entries against active seller IDs."
          : "Keep ads.txt aligned with active SSPs, wrappers, server-side bidders, and direct demand; review OWNERDOMAIN/MANAGERDOMAIN only in the context of the publisher's ownership and monetization setup.",
      confidence: "high",
    },
    checks: [
      { name: "ads.txt accessibility", status: "pass", evidence: "ads.txt was reachable." },
      {
        name: "ads.txt structure",
        status: statusValue,
        evidence: `${analysis.records.length} valid record(s), ${analysis.malformedLines.length} malformed, ${analysis.duplicateCount} duplicate.`,
      },
      {
        name: "ads.txt ownership context",
        status: contextualSignals.length > 0 ? "manual_review" : "pass",
        evidence:
          contextualSignals.length > 0
            ? `${contextualSignals.join("; ")}. Treat as context, not an automatic issue.`
            : "OWNERDOMAIN/MANAGERDOMAIN contextual signals are present.",
      },
    ],
    analysis,
  };
}
