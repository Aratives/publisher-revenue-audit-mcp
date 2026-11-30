import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { checkAgenticReadiness } from "./agenticReadiness.js";
import { MCP_ISSUE_BUDGET_MESSAGE, MCP_ISSUE_BUDGET_MS, withDeadline } from "./cli.js";
import { checkCrawlerBlocks } from "./crawlerBlocks.js";
import { checkHttpsCertificate } from "./httpsCertificate.js";
import { READ_PUBLIC_WEB } from "../mcp/toolAnnotations.js";
import {
  formatAgenticReadinessReport,
  formatCrawlerBlockReport,
  formatHttpsCertificateReport,
  type IssueOutputFormat,
} from "./output.js";

const domainSchema = {
  domain: z.string().min(1).describe("Publisher domain, for example example.com."),
  outputFormat: z.enum(["markdown", "json", "csv"]).default("markdown").optional(),
};

export interface IssueToolRunRecord {
  domain: string;
  tool: "check_https_certificate" | "check_crawler_blocks" | "run_agentic_readiness_audit";
}

export interface RegisterIssueToolsOptions {
  recordRun?: (run: IssueToolRunRecord) => void;
}

export function registerIssueTools(server: McpServer, options: RegisterIssueToolsOptions = {}): void {
  server.tool(
    "check_https_certificate",
    "Check a publisher domain for HTTPS and certificate issues: expired/untrusted/hostname-mismatch certs, HTTPS down, HTTP that does not upgrade, and certs expiring within 14 days. Does not write a finding when both HTTP and HTTPS are unreachable.",
    domainSchema,
    READ_PUBLIC_WEB,
    async (input) => {
      const report = await withDeadline(checkHttpsCertificate(input.domain), MCP_ISSUE_BUDGET_MS, MCP_ISSUE_BUDGET_MESSAGE);
      options.recordRun?.({ domain: report.domain, tool: "check_https_certificate" });
      return {
        content: [{ type: "text", text: formatHttpsCertificateReport(report, formatOf(input.outputFormat)) }],
      };
    },
  );

  server.tool(
    "run_agentic_readiness_audit",
    "Free top-of-funnel scan: could a buyer agent find and buy this publisher? Checks adagents.json, standardized taxonomy tagging, audience segments in a readable schema, and a product/deals catalog. Returns what a buyer agent would see and what it cannot.",
    domainSchema,
    READ_PUBLIC_WEB,
    async (input) => {
      const report = await withDeadline(checkAgenticReadiness(input.domain), MCP_ISSUE_BUDGET_MS, MCP_ISSUE_BUDGET_MESSAGE);
      options.recordRun?.({ domain: report.domain, tool: "run_agentic_readiness_audit" });
      return {
        content: [{ type: "text", text: formatAgenticReadinessReport(report, formatOf(input.outputFormat)) }],
      };
    },
  );

  server.tool(
    "check_crawler_blocks",
    "Check whether robots.txt or a live probe blocks AmazonAdBot / Google ad crawlers. robots.txt Disallow and Amazon Crawl-delay are high-confidence fails. A WAF 403 against our scanner is a medium-confidence warn that needs verification.",
    domainSchema,
    READ_PUBLIC_WEB,
    async (input) => {
      const report = await withDeadline(checkCrawlerBlocks(input.domain), MCP_ISSUE_BUDGET_MS, MCP_ISSUE_BUDGET_MESSAGE);
      options.recordRun?.({ domain: report.domain, tool: "check_crawler_blocks" });
      return {
        content: [{ type: "text", text: formatCrawlerBlockReport(report, formatOf(input.outputFormat)) }],
      };
    },
  );
}

function formatOf(value: string | undefined): IssueOutputFormat {
  if (value === "json" || value === "csv") return value;
  return "markdown";
}
