export type PublisherVertical =
  | "news"
  | "sports"
  | "entertainment"
  | "technology"
  | "education"
  | "gaming"
  | "other";

export interface RevenueAuditInput {
  domain: string;
  vertical?: PublisherVertical;
  metrics?: PublisherRevenueMetrics;
  options?: RevenueAuditOptions;
}

export interface PublisherRevenueMetrics {
  impressionsPerPageview?: number;
  impressionsPerSession?: number;
  pageviewsPerSession?: number;
  dashboardViewabilityRate?: number;
  fillRate?: number;
  averageCpm?: number;
  revenuePerSession?: number;
  monthlyPageviews?: number;
  monthlySessions?: number;
}

export type RevenueAuditFormat = "markdown" | "json" | "markdown_and_json";

export interface RevenueAuditOptions {
  format?: RevenueAuditFormat;
  compact?: boolean;
  maxPages?: number;
  includeEvidence?: boolean;
  enableBrowser?: boolean;
  includeScreenshots?: boolean;
  artifactsDir?: string;
  enablePageSpeed?: boolean;
  pageSpeedStrategy?: "mobile" | "desktop";
  concurrency?: number;
  whiteLabel?: boolean;
  partnerId?: string;
}

export type FindingStatus = "pass" | "info" | "warn" | "fail" | "manual_review";

export interface RevenueAuditFinding {
  status: FindingStatus;
  title: string;
  evidence: string;
  impact: string;
  recommendation: string;
  confidence: "low" | "medium" | "high";
}

export interface RevenueImpactMatrixItem {
  priority: "P0" | "P1" | "P2";
  issue: string;
  impact: string;
  confidence: "low" | "medium" | "high";
  effort: "low" | "medium" | "high";
  owner: string;
  validateWith: string;
}

export interface CheckRun {
  name: string;
  status: FindingStatus;
  evidence: string;
}

export interface RevenueAuditArtifact {
  type: "screenshot" | "report" | "json" | "trace";
  name: string;
  relativePath: string;
  mimeType: string;
  description: string;
}

export interface RevenueAuditReport {
  auditArtifactId?: string;
  domain: string;
  generatedAt: string;
  status: "completed" | "partial" | "failed";
  summary: string;
  findings: RevenueAuditFinding[];
  revenueImpactMatrix: RevenueImpactMatrixItem[];
  checksRun: CheckRun[];
  artifacts: RevenueAuditArtifact[];
  limitations: string[];
  markdown: string;
  whiteLabel?: boolean;
  partnerId?: string;
  includeEvidence?: boolean;
}
