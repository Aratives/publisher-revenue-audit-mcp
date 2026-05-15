import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { getAuditChecklist } from "../audit/checklist.js";
import { runPublisherRevenueAudit } from "../audit/runAudit.js";
import type { RevenueAuditReport } from "../audit/types.js";

const auditInputSchema = {
  domain: z.string().min(1).describe("Publisher domain to screen, for example example.com."),
  vertical: z
    .enum(["news", "sports", "entertainment", "technology", "education", "gaming", "other"])
    .optional()
    .describe("Optional publisher vertical used for interpretation."),
  metrics: z
    .object({
      impressionsPerPageview: z.number().positive().optional(),
      impressionsPerSession: z.number().positive().optional(),
      pageviewsPerSession: z.number().positive().optional(),
      dashboardViewabilityRate: z.number().min(0).max(100).optional(),
      fillRate: z.number().min(0).max(100).optional(),
      averageCpm: z.number().nonnegative().optional(),
      revenuePerSession: z.number().nonnegative().optional(),
    })
    .optional()
    .describe("Optional publisher-supplied metrics used for directional revenue interpretation."),
  options: z
    .object({
      format: z.enum(["markdown", "json", "markdown_and_json"]).default("markdown").optional(),
      maxPages: z.number().int().min(1).max(5).default(2).optional(),
      includeEvidence: z.boolean().default(true).optional(),
      enableBrowser: z
        .boolean()
        .default(false)
        .optional()
        .describe(
          "When true, run optional Playwright diagnostics for rendered slots, provider-aware network/console errors, selected provider privacy-review signals, and bfcache signals.",
        ),
      includeScreenshots: z
        .boolean()
        .default(false)
        .optional()
        .describe("When true with enableBrowser, save a full-page screenshot artifact using a relative artifact path."),
      artifactsDir: z
        .string()
        .min(1)
        .default("audit-artifacts")
        .optional()
        .describe("Relative directory for optional artifacts. Absolute paths and parent traversal are rejected."),
      enablePageSpeed: z
        .boolean()
        .default(false)
        .optional()
        .describe("When true, request public PageSpeed/Core Web Vitals diagnostics."),
      pageSpeedStrategy: z.enum(["mobile", "desktop"]).default("mobile").optional(),
      concurrency: z
        .number()
        .int()
        .min(1)
        .max(5)
        .default(2)
        .optional()
        .describe("Maximum number of audit collection tasks to run at once."),
    })
    .optional()
    .describe("Optional output and audit controls."),
};

export function createServer(): McpServer {
  const server = new McpServer({
    name: "publisher-revenue-screen",
    version: "0.1.0",
  });

  server.tool(
    "run_publisher_revenue_audit",
    "Run a public, platform-neutral publisher revenue-readiness screen using directional public evidence.",
    auditInputSchema,
    async (input) => {
      const report = await runPublisherRevenueAudit(input);
      return {
        content: [
          {
            type: "text",
            text: formatReportForMcp(report, input.options?.format),
          },
        ],
      };
    },
  );

  server.tool(
    "get_publisher_revenue_audit_checklist",
    "Return the public checklist and interpretation notes used by the publisher revenue-readiness screen.",
    {},
    async () => ({
      content: [
        {
          type: "text",
          text: getAuditChecklist(),
        },
      ],
    }),
  );

  return server;
}

function formatReportForMcp(
  report: RevenueAuditReport,
  format: "markdown" | "json" | "markdown_and_json" = "markdown",
): string {
  if (format === "json") return JSON.stringify(report, null, 2);
  if (format === "markdown_and_json") {
    return [
      report.markdown,
      "",
      "## Structured JSON",
      "",
      "```json",
      JSON.stringify(report, null, 2),
      "```",
    ].join("\n");
  }
  return report.markdown;
}
