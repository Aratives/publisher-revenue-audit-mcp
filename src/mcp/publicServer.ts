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
import { registerOnboardingTools } from "./onboardingTools.js";
import { createStoredConnectorAccessTokenProvider, loadConnectorAccessToken } from "../client/connectorCredentials.js";
import type { RevenueAuditInput } from "../publicTypes.js";
import type { SulvoAccountApplicationOptions, SulvoAccountApplicationResult } from "../signup/accountApplication.js";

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

  registerIssueTools(server);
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
    "get_sulvo_boost_setup",
    "Instructions for setting up Sulvo Boost: first-party serving from the publisher's own CDN that recovers ad-blocked impressions. Covers Cloudflare, AWS and Fastly, plus the WordPress plugin for publishers who would rather not use a terminal.",
    {
      cdn: z.enum(["cloudflare", "aws", "fastly"]).optional()
        .describe("The CDN fronting the site; omit to get all three options."),
    },
    async (input) => ({
      content: [{ type: "text", text: formatBoostSetup(input.cdn) }],
    }),
  );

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
    "apply_for_sulvo_account",
    "Submit an unauthenticated Sulvo account application lead through the current signup API.",
    sulvoAccountApplicationSchema,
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
    async (input) => {
      const result = await createSignupAccount(input, signupOptionsFrom());
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "update_sulvo_signup_company",
    "Run Sulvo signup step 3: save optional company information for a pending signup.",
    sulvoSignupCompanySchema,
    async (input) => {
      const result = await updateSignupCompany(input, signupOptionsFrom());
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "get_sulvo_signup_ads_txt",
    "Run Sulvo signup step 4a: fetch the ads.txt lines the publisher must add for site ownership verification.",
    sulvoSignupUserIdSchema,
    async (input) => {
      const result = await getSignupAdsTxt(input.userId, signupOptionsFrom());
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "verify_sulvo_signup_ads_txt",
    "Run Sulvo signup step 4b: verify whether the submitted publisher domain has the required ads.txt lines.",
    sulvoSignupUserIdSchema,
    async (input) => {
      const result = await verifySignupAdsTxt(input.userId, signupOptionsFrom());
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "get_sulvo_signup_status",
    "Return the current signup status capability.",
    sulvoSignupUserIdSchema,
    async (input) => {
      const result = await getSignupStatus(input.userId, signupOptionsFrom());
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "submit_sulvo_signup_documents",
    "Explain how to complete Sulvo signup document review.",
    {},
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

function publicAuditInput(input: z.infer<z.ZodObject<typeof publicAuditInputSchema>>): RevenueAuditInput {
  const options = { ...(input.options ?? {}), publicAdapter: true } as RevenueAuditInput["options"] & {
    publicAdapter: true;
  };
  return { domain: input.domain, options };
}

function signupOptionsFrom(): SulvoAccountApplicationOptions {
  return {};
}

const BOOST_REQUIREMENTS: Record<string, string> = {
  cloudflare: "Node 18+, the site proxied through Cloudflare (orange cloud), and a Wrangler login or API token.",
  aws: "Node 18+ and AWS credentials able to deploy the provided CloudFormation template.",
  fastly: "Node 18+ and a Fastly API token for the service fronting the site.",
};

export function formatBoostSetup(cdn?: "cloudflare" | "aws" | "fastly"): string {
  const cdns = cdn ? [cdn] : (Object.keys(BOOST_REQUIREMENTS) as Array<keyof typeof BOOST_REQUIREMENTS>);
  const lines = [
    "# Sulvo Boost setup",
    "",
    "Boost deploys a small worker into the publisher's OWN CDN account so Sulvo serves first-party — recovering impressions lost to ad blockers and speeding up ad delivery. Everything runs in the publisher's account; they control it and can remove it any time.",
    "",
    "Run the guided installer (downloads itself, then asks for zone, host, and the Sulvo account id `ai` — shown in the Surge dashboard under Recover > Boost):",
    "",
  ];
  for (const key of cdns) {
    lines.push(`## ${key}`, "", "```bash", `npx -y -p publisher-revenue-audit-mcp publisher-revenue-audit boost --cdn ${key}`, "```", "", `Needs: ${BOOST_REQUIREMENTS[key]}`, "");
  }
  lines.push("The installer is fully interactive; an agent with shell access can run the command and relay its prompts to the publisher.");
  lines.push("");
  lines.push(
    "x402 agent payments are on by default: AI agents and scrapers pay a per-page USDC micropayment on Base instead of reading gated pages free, and human wallet/QR contributions work the same way. Everything settles to the Treasury and is automatically paid out to the publisher with their earnings, with no fee — no wallet setup. Works on all three CDN bundles (the HTML agent gate applies on Cloudflare and Fastly; AWS covers discovery + the paid content API).",
  );
  // A publisher scripting a fleet of sites asks an agent for these by name. The CLI accepts
  // them so the values are validated in one place, but it CANNOT save them — they are stored
  // per domain on the Sulvo account and writing them needs a dashboard session. Saying so
  // here keeps an agent from reporting "configured" when nothing was written.
  lines.push("");
  lines.push(
    "## Advanced Boost settings (dashboard-only)",
    "",
    "What the unblock mural asks a reader for is a per-domain setting on the publisher's Sulvo account: the contribution option (`micropayment`, `paid-subscription`, or `email-capture`), the product name shown in the sign-in prompt, and the redirect URL a paid-subscription mural sends readers to.",
    "",
    "The CLI accepts them as flags and validates them:",
    "",
    "```bash",
    `npx -y -p publisher-revenue-audit-mcp publisher-revenue-audit boost --cdn ${cdns[0]} \\`,
    "  --contribution paid-subscription \\",
    "  --product-name \"The Daily\" \\",
    "  --publisher-redirect-url https://example.com/subscribe",
    "```",
    "",
    "IMPORTANT: the CLI does NOT apply them. There is no public API for these settings — saving them requires a signed-in Sulvo dashboard session, which neither the CLI nor this MCP server holds. The command checks the values (and refuses `paid-subscription` without a redirect URL, because that combination makes the mural fall through to the pay button) and then prints where to enter them. Tell the publisher to set them in the Sulvo dashboard: Recover > Boost > choose the domain > Advanced settings. Never report them as configured from a CLI run.",
  );
  // Publishers ask agents "how do I set this up on WordPress" and got nothing back, because the
  // plugin existed nowhere in this surface. Stated together with what it cannot do, so an agent
  // cannot read it as an equivalent option: the plugin routes the worker to the script path
  // only, which recovers impressions but leaves the pages themselves ungated.
  lines.push("");
  lines.push(
    "## WordPress (no terminal)",
    "",
    "A publisher on WordPress who does not want to use a terminal can install the Unblocker Boost plugin (https://publisher-revenue-audit.sulvo.com/boost/installers/wordpress.zip) and deploy the worker to Cloudflare from one form in WP Admin. It still needs the site to be on Cloudflare — a plugin alone cannot serve first-party, because WordPress sits at the origin behind the CDN.",
    "",
    "IMPORTANT when recommending it: the plugin routes the worker to the script path only. That recovers ad-blocked impressions in full, but it does NOT enable x402 agent payments — charging agents needs the worker in front of the pages themselves, which only the CLI command above sets up. Recommend the plugin for impression recovery without a terminal; recommend the CLI when the publisher wants agents to pay.",
  );
  return lines.join("\n");
}
