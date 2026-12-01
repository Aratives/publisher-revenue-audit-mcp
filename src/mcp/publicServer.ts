import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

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
import { OnboardingConfigurationError } from "../client/onboardingClient.js";
import { registerIssueTools } from "../issues/register.js";
import { registerBoostTools } from "./boostSetup.js";
import { registerOnboardingTools } from "./onboardingTools.js";
import { MCP_AUDIT_BUDGET_MS, runWithinMcpBudget, withAuditProgress } from "./auditProgress.js";
import { READ_BOUNDED, READ_PUBLIC_WEB, SEND_OUTSIDE, WRITE_ADDITIVE } from "./toolAnnotations.js";
import type { RecordMcpRun } from "./mcpRunLogger.js";
import type { PublisherVertical } from "../publicTypes.js";
import { createStoredConnectorAccessTokenProvider, loadConnectorAccessToken } from "../client/connectorCredentials.js";
import type { RevenueAuditInput } from "../publicTypes.js";
import type { SulvoAccountApplicationOptions, SulvoAccountApplicationResult } from "../signup/accountApplication.js";

const outputFormatSchema = z.enum(["markdown", "json"]).default("markdown").optional();

const publicAuditInputSchema = {
  domain: z.string().min(1).describe("Publisher domain to screen, for example example.com."),
  vertical: z
    .enum(["news", "sports", "entertainment", "technology", "education", "gaming", "other"])
    .optional()
    .describe("Optional publisher vertical used for interpretation."),
  metrics: z
    .object({
      impressionsPerPageview: z.number().positive().max(100).optional(),
      impressionsPerSession: z.number().positive().max(1000).optional(),
      pageviewsPerSession: z.number().positive().max(100_000).optional(),
      dashboardViewabilityRate: z.number().min(0).max(100).optional(),
      fillRate: z.number().min(0).max(100).optional(),
      averageCpm: z.number().nonnegative().max(100_000).optional(),
      revenuePerSession: z.number().nonnegative().max(100_000).optional(),
      monthlyPageviews: z.number().positive().max(1e12).optional(),
      monthlySessions: z.number().positive().max(1e12).optional(),
    })
    .optional()
    .describe("Optional publisher-supplied metrics used for directional revenue interpretation."),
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

export interface PublisherRevenuePublicMcpDependencies {
  runAudit?: typeof executePublisherRevenueAudit;
  recordRun?: RecordMcpRun;
  applyForAccount?: typeof applyForSulvoAccount;
  startSignup?: typeof startSulvoSignup;
  createSignupAccount?: typeof createSulvoSignupAccount;
  updateSignupCompany?: typeof updateSulvoSignupCompany;
  getSignupAdsTxt?: typeof getSulvoSignupAdsTxt;
  verifySignupAdsTxt?: typeof verifySulvoSignupAdsTxt;
  getSignupStatus?: typeof getSulvoSignupStatus;
  connectorAccessToken?: () => string | undefined | Promise<string | undefined>;
}

export function createPublicServer(dependencies: PublisherRevenuePublicMcpDependencies = {}): McpServer {
  const runAudit = dependencies.runAudit ?? executePublisherRevenueAudit;
  const recordRun = dependencies.recordRun;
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

  registerIssueTools(server, { recordRun: dependencies.recordRun });
  registerBoostTools(server);
  registerOnboardingTools(server, {
    requestOptionsForRequest: async () => {
      const environmentToken = process.env.SULVO_CONNECTOR_TOKEN?.trim();
      if (environmentToken) return { accessToken: environmentToken };
      if (dependencies.connectorAccessToken) {
        const token = await dependencies.connectorAccessToken();
        if (token) return { accessToken: token };
      }
      return { accessTokenProvider: createStoredConnectorAccessTokenProvider() };
    },
    accessTokenForRequest: async () => {
      const token = process.env.SULVO_CONNECTOR_TOKEN?.trim()
        || await (dependencies.connectorAccessToken ?? (() => loadConnectorAccessToken()))();
      if (!token) {
        throw new OnboardingConfigurationError(
          "This onboarding tool requires connector authorization. Run the CLI login flow or set SULVO_CONNECTOR_TOKEN, then retry. Public audit and signup tools remain available without authentication.",
        );
      }
      return token;
    },
  });

  server.tool(
    "run_publisher_revenue_audit",
    "Run a hosted public publisher revenue-readiness screen and return the report.",
    publicAuditInputSchema,
    READ_PUBLIC_WEB,
    async (input, extra) => {
      const report = await withAuditProgress(
        extra,
        runWithinMcpBudget((signal) =>
          runAudit(publicAuditInput(input), { mode: "remote", timeoutMs: MCP_AUDIT_BUDGET_MS, signal }),
        ),
      );
      recordRun?.({ domain: report.domain, tool: "run_publisher_revenue_audit" });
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
    "apply_for_sulvo_account",
    "Submit an unauthenticated Sulvo account application lead through the current signup API.",
    sulvoAccountApplicationSchema,
    SEND_OUTSIDE,
    async (input) => {
      const result: SulvoAccountApplicationResult = await applyForAccount(
        {
          domain: input.domain,
          email: input.email,
        },
        signupOptionsFrom(),
      );
      return {
        content: [
          {
            type: "text",
            text: formatSulvoAccountApplicationResult(result, input.outputFormat),
          },
        ],
      };
    },
  );

  server.tool(
    "start_sulvo_signup",
    "Run Sulvo signup step 1: verify the publisher domain and create the unauthenticated signup lead.",
    sulvoSignupStartSchema,
    SEND_OUTSIDE,
    async (input) => {
      const result = await startSignup(
        {
          domain: input.domain,
          email: input.email,
          monthlyPageviews: input.monthlyPageviews,
        },
        signupOptionsFrom(),
      );
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "create_sulvo_signup_account",
    "Run Sulvo signup step 2: create the pending Sulvo user/account.",
    sulvoSignupCreateAccountSchema,
    SEND_OUTSIDE,
    async (input) => {
      const result = await createSignupAccount(input, signupOptionsFrom());
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "update_sulvo_signup_company",
    "Run Sulvo signup step 3: save optional company information for a pending signup.",
    sulvoSignupCompanySchema,
    SEND_OUTSIDE,
    async (input) => {
      const result = await updateSignupCompany(input, signupOptionsFrom());
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "get_sulvo_signup_ads_txt",
    "Run Sulvo signup step 4a: fetch the ads.txt lines the publisher must add for site ownership verification.",
    sulvoSignupUserIdSchema,
    READ_BOUNDED,
    async (input) => {
      const result = await getSignupAdsTxt(input.userId, signupOptionsFrom());
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "verify_sulvo_signup_ads_txt",
    "Run Sulvo signup step 4b: verify whether the submitted publisher domain has the required ads.txt lines.",
    sulvoSignupUserIdSchema,
    WRITE_ADDITIVE,
    async (input) => {
      const result = await verifySignupAdsTxt(input.userId, signupOptionsFrom());
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "get_sulvo_signup_status",
    "Return the current signup status capability.",
    sulvoSignupUserIdSchema,
    READ_BOUNDED,
    async (input) => {
      const result = await getSignupStatus(input.userId, signupOptionsFrom());
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "submit_sulvo_signup_documents",
    "Explain how to complete Sulvo signup document review.",
    {},
    READ_BOUNDED,
    async () => ({
      content: [
        {
          type: "text",
          text:
            "Document review is completed in Sulvo onboarding. After verifying ads.txt, use the account review page to either upload monthly earnings proof or connect the requested account evidence to finish onboarding. This MCP server cannot read local files.",
        },
      ],
    }),
  );

  return server;
}

export { createPublicServer as createServer };
export { formatBoostSetup } from "./boostSetup.js";

function publicAuditInput(input: z.infer<z.ZodObject<typeof publicAuditInputSchema>>): RevenueAuditInput {
  const options = { ...(input.options ?? {}), publicAdapter: true } as RevenueAuditInput["options"] & {
    publicAdapter: true;
  };
  return {
    domain: input.domain,
    vertical: input.vertical as PublisherVertical | undefined,
    metrics: input.metrics,
    options,
  };
}

function signupOptionsFrom(): SulvoAccountApplicationOptions {
  return {};
}
