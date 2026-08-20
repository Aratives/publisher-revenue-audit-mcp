import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import {
  buildAdFixerLaunch,
  formatAdFixerAdsTxtVerification,
  formatAdFixerDeploymentPlan,
  formatAdFixerLaunch,
  planAdFixerDeployment,
  verifyAdFixerAdsTxt,
} from "../adFixer/workflow.js";
import { formatAgenticReadinessReport } from "../agentic/output.js";
import { runAgenticReadinessAudit } from "../agentic/runAgenticAudit.js";
import { formatRevenueAuditReport } from "../audit/output.js";
import { executePublisherRevenueAudit } from "../client/auditExecutor.js";
import {
  applyForSulvoAccount,
  createSulvoSignupAccount,
  formatSulvoAccountApplicationResult,
  formatSulvoSignupResult,
  getSulvoSignupAdsTxt,
  getSulvoSignupStatus,
  startSulvoSignup,
  updateSulvoSignupCompany,
  verifySulvoSignupAdsTxt,
} from "../signup/accountApplication.js";
import { PACKAGE_VERSION } from "../version.js";
import type { RevenueAuditInput as RuntimeRevenueAuditInput } from "../audit/types.js";

const outputFormatSchema = z.enum(["markdown", "json"]).default("markdown").optional();

const publicAuditInputSchema = {
  domain: z.string().min(1).describe("Publisher domain to screen, for example example.com."),
  options: z
    .object({
      format: z.enum(["markdown", "json", "markdown_and_json"]).default("markdown").optional(),
      compact: z.boolean().default(false).optional(),
      maxPages: z.number().int().min(1).max(5).default(2).optional(),
      includeEvidence: z.boolean().default(true).optional(),
    })
    .optional()
    .describe("Optional output controls."),
};

const agenticReadinessInputSchema = {
  domain: z.string().min(1).describe("Publisher domain to screen for agentic readiness, for example example.com."),
  options: z
    .object({
      format: z.enum(["markdown", "json", "markdown_and_json"]).default("markdown").optional(),
      compact: z.boolean().default(false).optional(),
      maxPages: z.number().int().min(1).max(5).default(2).optional(),
    })
    .optional()
    .describe("Optional output controls."),
};

const sulvoAccountApplicationSchema = {
  domain: z.string().min(1).describe("Primary publisher domain to submit for Sulvo account review."),
  email: z.string().email().describe("Applicant email address Sulvo should use for follow-up."),
  outputFormat: outputFormatSchema,
};

const sulvoSignupStartSchema = {
  domain: z.string().min(1).describe("Primary publisher root domain to submit for Sulvo signup."),
  email: z.string().email().describe("Applicant email address."),
  monthlyPageviews: z.number().positive().optional().describe("Optional expected monthly pageviews."),
  outputFormat: outputFormatSchema,
};

const sulvoSignupCreateAccountSchema = {
  domain: z.string().min(1).describe("Primary publisher root domain used in signup start."),
  email: z.string().email().describe("Applicant email address."),
  firstName: z.string().min(1).max(30),
  lastName: z.string().min(1).max(30),
  password: z.string().min(6).describe("Password for the pending Sulvo account."),
  monthlyPageviews: z.number().positive(),
  phone: z.string().optional(),
  mixpanelId: z.string().optional(),
  utmSource: z.string().optional(),
  utmMedium: z.string().optional(),
  utmContent: z.string().optional(),
  outputFormat: outputFormatSchema,
};

const sulvoSignupCompanySchema = {
  userId: z.string().min(1),
  website: z.string().optional(),
  address: z.string().optional(),
  city: z.string().optional(),
  zip: z.string().optional(),
  state: z.string().optional(),
  country: z.string().optional(),
  employeeCount: z.number().positive().optional(),
  monthlyAdRevenue: z.number().positive().optional(),
  outputFormat: outputFormatSchema,
};

const sulvoSignupUserIdSchema = {
  userId: z.string().min(1),
  outputFormat: outputFormatSchema,
};
const adFixerOutputFormatSchema = z.enum(["markdown", "json"]).default("markdown").optional();
const adFixerViewportSchema = z.enum(["desktop", "wide", "mobile"]).default("desktop").optional();

const adFixerLaunchSchema = {
  domain: z.string().min(1).describe("Publisher domain to open in the Ad Fixer visualizer."),
  viewport: adFixerViewportSchema,
  autoRender: z.boolean().default(false).optional().describe("When true, the visualizer starts rendering immediately."),
  visualizerUrl: z.string().url().optional().describe("Optional override for the visualizer host."),
  outputFormat: adFixerOutputFormatSchema,
};

const adFixerSelectedUnitSchema = z.object({
  id: z.string().optional(),
  type: z.string().min(1),
  label: z.string().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  selected: z.boolean().optional(),
  sourceSlotId: z.string().optional(),
  replacementLabel: z.string().optional(),
});

const adFixerPlanSchema = {
  domain: z.string().min(1).describe("Publisher domain for the Ad Fixer deployment plan."),
  selectedUnits: z.array(adFixerSelectedUnitSchema).default([]).optional().describe("Selected units exported from the Ad Fixer proposal state."),
  customerId: z.string().optional().describe("Publisher's Sulvo customer ID used in variable ads.txt lines."),
  adsTxtContent: z.string().optional().describe("Current ads.txt content fetched by a safe audit or site-management layer."),
  siteManagementConnected: z.boolean().default(false).optional().describe("True only when the caller has a connected site-management adapter with write access."),
  viewport: adFixerViewportSchema,
  autoRender: z.boolean().default(false).optional(),
  visualizerUrl: z.string().url().optional(),
  outputFormat: adFixerOutputFormatSchema,
};

const adFixerAdsTxtSchema = {
  adsTxtContent: z.string().min(1).describe("Current ads.txt content to validate against Prompt 1/Prompt 2 Sulvo required lines."),
  customerId: z.string().optional().describe("Publisher's Sulvo customer ID. When omitted, the verifier detects a consistent ID from variable lines."),
  outputFormat: adFixerOutputFormatSchema,
};


export interface PublisherRevenuePublicMcpDependencies {
  runAudit?: typeof executePublisherRevenueAudit;
  runAgenticAudit?: typeof runAgenticReadinessAudit;
  applyForAccount?: typeof applyForSulvoAccount;
  startSignup?: typeof startSulvoSignup;
  createSignupAccount?: typeof createSulvoSignupAccount;
  updateSignupCompany?: typeof updateSulvoSignupCompany;
  getSignupAdsTxt?: typeof getSulvoSignupAdsTxt;
  verifySignupAdsTxt?: typeof verifySulvoSignupAdsTxt;
  getSignupStatus?: typeof getSulvoSignupStatus;
}

export function createPublicServer(dependencies: PublisherRevenuePublicMcpDependencies = {}): McpServer {
  const runAudit = dependencies.runAudit ?? executePublisherRevenueAudit;
  const runAgenticAudit = dependencies.runAgenticAudit ?? runAgenticReadinessAudit;
  const applyForAccount = dependencies.applyForAccount ?? applyForSulvoAccount;
  const startSignup = dependencies.startSignup ?? startSulvoSignup;
  const createSignupAccount = dependencies.createSignupAccount ?? createSulvoSignupAccount;
  const updateSignupCompany = dependencies.updateSignupCompany ?? updateSulvoSignupCompany;
  const getSignupAdsTxt = dependencies.getSignupAdsTxt ?? getSulvoSignupAdsTxt;
  const verifySignupAdsTxt = dependencies.verifySignupAdsTxt ?? verifySulvoSignupAdsTxt;
  const getSignupStatus = dependencies.getSignupStatus ?? getSulvoSignupStatus;

  const server = new McpServer({
    name: "publisher-revenue-screen",
    version: PACKAGE_VERSION,
  });

  server.tool(
    "run_publisher_revenue_audit",
    "Run a hosted public publisher revenue-readiness screen and return the report.",
    publicAuditInputSchema,
    async (input) => {
      const report = await runAudit(publicAuditInput(input), { mode: "remote" });
      return {
        content: [
          {
            type: "text",
            text: formatRevenueAuditReport(report, input.options?.format, { compact: input.options?.compact }),
          },
        ],
      };
    },
  );

  server.tool(
    "run_agentic_readiness_audit",
    "Run a public agentic-readiness screen: adagents.json, AI crawler posture, licensing signals, llms.txt, machine-readable content, and agentic ad signals. Directional public evidence only.",
    agenticReadinessInputSchema,
    async (input) => {
      const report = await runAgenticAudit({ domain: input.domain, options: input.options });
      return {
        content: [
          {
            type: "text",
            text: formatAgenticReadinessReport(report, input.options?.format, { compact: input.options?.compact }),
          },
        ],
      };
    },
  );

  server.tool(
    "launch_ad_fixer",
    "Create a launch URL for the Ad Fixer visualizer so the publisher can choose Sulvo replacement units before deployment.",
    adFixerLaunchSchema,
    async (input) => {
      const result = buildAdFixerLaunch(input);
      return { content: [{ type: "text", text: formatAdFixerLaunch(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "plan_ad_fixer_deployment",
    "Convert selected Ad Fixer units into a Sulvo ad-unit creation plan, guarded tag-placement plan, and Prompt 1/Prompt 2 ads.txt verification result. This tool does not edit the site.",
    adFixerPlanSchema,
    async (input) => {
      const plan = planAdFixerDeployment(input);
      return { content: [{ type: "text", text: formatAdFixerDeploymentPlan(plan, input.outputFormat) }] };
    },
  );

  server.tool(
    "verify_ad_fixer_ads_txt",
    "Validate ads.txt content against the Prompt 1/Prompt 2 required Sulvo lines before Ad Fixer deployment is marked complete.",
    adFixerAdsTxtSchema,
    async (input) => {
      const result = verifyAdFixerAdsTxt(input);
      return { content: [{ type: "text", text: formatAdFixerAdsTxtVerification(result, input.outputFormat) }] };
    },
  );
  server.tool(
    "apply_for_sulvo_account",
    "Submit an unauthenticated Sulvo account application lead through the current signup API.",
    sulvoAccountApplicationSchema,
    async (input) => {
      const result = await applyForAccount({ domain: input.domain, email: input.email }, {});
      return { content: [{ type: "text", text: formatSulvoAccountApplicationResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "start_sulvo_signup",
    "Run Sulvo signup step 1: verify the publisher domain and create the unauthenticated signup lead.",
    sulvoSignupStartSchema,
    async (input) => {
      const result = await startSignup(
        { domain: input.domain, email: input.email, monthlyPageviews: input.monthlyPageviews },
        {},
      );
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "create_sulvo_signup_account",
    "Run Sulvo signup step 2: create the pending Sulvo user/account.",
    sulvoSignupCreateAccountSchema,
    async (input) => {
      const result = await createSignupAccount(input, {});
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "update_sulvo_signup_company",
    "Run Sulvo signup step 3: save optional company information for a pending signup.",
    sulvoSignupCompanySchema,
    async (input) => {
      const result = await updateSignupCompany(input, {});
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "get_sulvo_signup_ads_txt",
    "Run Sulvo signup step 4a: fetch the ads.txt lines the publisher must add for site ownership verification.",
    sulvoSignupUserIdSchema,
    async (input) => {
      const result = await getSignupAdsTxt(input.userId, {});
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "verify_sulvo_signup_ads_txt",
    "Run Sulvo signup step 4b: verify whether the submitted publisher domain has the required ads.txt lines.",
    sulvoSignupUserIdSchema,
    async (input) => {
      const result = await verifySignupAdsTxt(input.userId, {});
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "get_sulvo_signup_status",
    "Return the current signup status capability.",
    sulvoSignupUserIdSchema,
    async (input) => {
      const result = await getSignupStatus(input.userId, {});
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool("submit_sulvo_signup_documents", "Explain how to complete Sulvo signup document review.", {}, async () => ({
    content: [
      {
        type: "text",
        text: "Document review is completed in the Sulvo dashboard. After verifying ads.txt, sign in to Sulvo and either upload monthly earnings proof or connect the requested account evidence to finish onboarding. This MCP server cannot read local files.",
      },
    ],
  }));

  return server;
}

export { createPublicServer as createServer };

function publicAuditInput(input: z.infer<z.ZodObject<typeof publicAuditInputSchema>>): RuntimeRevenueAuditInput {
  return {
    domain: input.domain,
    options: { ...(input.options ?? {}), publicAdapter: true } as RuntimeRevenueAuditInput["options"] & {
      publicAdapter: true;
    },
  };
}
