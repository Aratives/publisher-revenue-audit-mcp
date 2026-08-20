export type AgenticReadinessFormat = "markdown" | "json" | "markdown_and_json";

export interface AgenticReadinessInput {
  domain: string;
  options?: AgenticReadinessOptions;
}

export interface AgenticReadinessOptions {
  format?: AgenticReadinessFormat;
  compact?: boolean;
  maxPages?: number;
}

export type AgenticAreaStatus = "pass" | "warn" | "fail" | "unknown";

/**
 * Qualitative per-area readiness. Deliberately not a numeric score:
 * "declared" means the public signal for the area is present, "partial" means
 * some expected signals are present, "absent" means none were found, and
 * "unknown" means the check could not collect public evidence.
 */
export type AgenticAreaReadiness = "declared" | "partial" | "absent" | "unknown";

export interface AgenticAreaResult {
  area: string;
  status: AgenticAreaStatus;
  readiness: AgenticAreaReadiness;
  evidence: string;
  recommendation: string;
}

export type AiCrawlerStatus = "blocked" | "allowed" | "not_mentioned";
export type AiCrawlerPosture = "open" | "selective" | "closed" | "undeclared";

export interface AiCrawlerEntry {
  name: string;
  status: AiCrawlerStatus;
}

export interface AgenticReadinessReport {
  domain: string;
  generatedAt: string;
  status: "completed" | "partial" | "failed";
  summary: string;
  areas: AgenticAreaResult[];
  aiCrawlers: {
    posture: AiCrawlerPosture;
    crawlers: AiCrawlerEntry[];
  };
  adagentsJsonDraft: Record<string, unknown>;
  adagentsDraftNotes: string[];
  limitations: string[];
  markdown: string;
}
