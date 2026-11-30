import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { z } from "zod";

import { getPublisherMonetizationBenchmarks } from "../audit/benchmarks.js";
import { getAuditChecklist } from "../audit/checklist.js";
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
import {
  SULVO_AD_UNIT_TYPES,
  createSulvoAdUnit,
  createSulvoAutoStickyUnits,
  createSulvoInterstitialUnits,
  deleteSulvoAdUnit,
  formatSulvoAdUnitResult,
} from "../account/adUnits.js";
import {
  SULVO_READ_REPORT_TYPES,
  SulvoApiError,
  deleteAdvancedReport as deleteAdvancedReportImpl,
  listAdvancedReports as listAdvancedReportsImpl,
  saveAdvancedReport as saveAdvancedReportImpl,
  formatSulvoReport,
  getSulvoReadReport,
  resolveSulvoApiKeyFromEnv,
} from "../account/reports.js";
import { assertSulvoAccountApproved } from "../account/approval.js";
import { PACKAGE_VERSION } from "../version.js";
import { registerIssueTools } from "../issues/register.js";
import { registerBoostTools } from "./boostSetup.js";
import { registerOnboardingTools } from "./onboardingTools.js";
import { MCP_AUDIT_BUDGET_MS, runWithinMcpBudget, withAuditProgress } from "./auditProgress.js";
import type { RecordMcpRun } from "./mcpRunLogger.js";
import { READ_BOUNDED, READ_PUBLIC_WEB, SEND_OUTSIDE, WRITE_ADDITIVE, WRITE_DESTRUCTIVE } from "./toolAnnotations.js";
import type { SulvoAccountApplicationOptions, SulvoAccountApplicationResult } from "../signup/accountApplication.js";
import type { CreateSulvoAdUnitInput, SulvoAdUnitType } from "../account/adUnits.js";
import type { SaveAdvancedReportInput, SulvoReadReportType, SulvoReportQuery } from "../account/reports.js";


const auditInputSchema = {
  domain: z.string().min(1).describe("Publisher domain to screen, for example example.com. Private/local targets, raw IPs, internal hosts, and non-standard ports are rejected."),
  vertical: z
    .enum(["news", "sports", "entertainment", "technology", "education", "gaming", "other"])
    .optional()
    .describe("Optional publisher vertical used for interpretation."),
  metrics: z
    .object({
      // Upper bounds keep an extreme caller value (e.g. 1e308) from producing absurd
      // formatted strings in the report; the ceilings are far above any real publisher.
      impressionsPerPageview: z.number().positive().max(100).optional(),
      impressionsPerSession: z.number().positive().max(1000).optional(),
      pageviewsPerSession: z.number().positive().max(100_000).optional(),
      dashboardViewabilityRate: z.number().min(0).max(100).optional(),
      fillRate: z.number().min(0).max(100).optional(),
      averageCpm: z.number().nonnegative().max(100_000).optional(),
      revenuePerSession: z.number().nonnegative().max(100_000).optional(),
      monthlyPageviews: z.number().positive().max(1e12).optional().describe("Actual monthly pageview volume. When provided, the yield simulator uses this scale instead of the standard 100k baseline."),
      monthlySessions: z.number().positive().max(1e12).optional().describe("Actual monthly session count. Used with pageviewsPerSession to derive scale when monthlyPageviews is not supplied directly."),
    })
    .optional()
    .describe("Optional publisher-supplied metrics used for directional revenue interpretation."),
  options: z
    .object({
      format: z.enum(["markdown", "json", "markdown_and_json"]).default("markdown").optional(),
      compact: z
        .boolean()
        .default(false)
        .optional()
        .describe("When true with JSON output, return the compact agent-oriented report shape instead of the full report object."),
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
        .optional()
        // Advertise the fallback without masking AUDIT_ARTIFACTS_DIR when omitted.
        .meta({ default: "audit-artifacts" })
        .describe("Relative directory for optional artifacts. Absolute paths, current-directory output, and parent traversal are rejected."),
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
      whiteLabel: z
        .boolean()
        .default(false)
        .optional()
        .describe("When true, format the audit report as a white-labeled pitch presentation for ad-ops consultants/agencies to present directly to their publisher clients."),
      partnerId: z
        .string()
        .optional()
        .describe("Optional referral or partner tracking identifier embedded in call-to-action URLs."),
    })
    .optional()
    .describe("Optional output and audit controls."),
};

const sulvoAccountApplicationSchema = {
  domain: z
    .string()
    .min(1)
    .describe("Primary publisher domain to submit for Sulvo account review. The current signup backend accepts root publisher domains."),
  email: z.string().email().describe("Applicant email address Sulvo should use for follow-up."),
  outputFormat: z.enum(["markdown", "json"]).default("markdown").optional(),
};

const outputFormatSchema = z.enum(["markdown", "json"]).default("markdown").optional();

const sulvoSignupStartSchema = {
  domain: z.string().min(1).describe("Primary publisher root domain to submit for Sulvo signup."),
  email: z.string().email().describe("Applicant email address."),
  monthlyPageviews: z
    .number()
    .positive()
    .optional()
    .describe("Optional expected monthly pageviews to carry into the response. The current lead API stores traffic during account creation."),
  outputFormat: outputFormatSchema,
};

const sulvoSignupCreateAccountSchema = {
  domain: z.string().min(1).describe("Primary publisher root domain used in signup start."),
  email: z.string().email().describe("Applicant email address."),
  firstName: z.string().min(1).max(30),
  lastName: z.string().min(1).max(30),
  password: z.string().min(6).describe("Password for the pending Sulvo account. This is required by the current signup backend."),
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

export interface PublisherRevenueMcpDependencies {
  runAudit?: typeof executePublisherRevenueAudit;
  applyForAccount?: typeof applyForSulvoAccount;
  startSignup?: typeof startSulvoSignup;
  createSignupAccount?: typeof createSulvoSignupAccount;
  updateSignupCompany?: typeof updateSulvoSignupCompany;
  getSignupAdsTxt?: typeof getSulvoSignupAdsTxt;
  verifySignupAdsTxt?: typeof verifySulvoSignupAdsTxt;
  getSignupStatus?: typeof getSulvoSignupStatus;
  createAdUnit?: typeof createSulvoAdUnit;
  createInterstitialUnits?: typeof createSulvoInterstitialUnits;
  createAutoStickyUnits?: typeof createSulvoAutoStickyUnits;
  deleteAdUnit?: typeof deleteSulvoAdUnit;
  getReadReport?: typeof getSulvoReadReport;
  listAdvancedReports?: typeof listAdvancedReportsImpl;
  saveAdvancedReport?: typeof saveAdvancedReportImpl;
  deleteAdvancedReport?: typeof deleteAdvancedReportImpl;
  /** Account-approval gate run before every authenticated tool (injectable for tests). */
  assertApproved?: typeof assertSulvoAccountApproved;
  /** Optional non-PII diagnostic run logger for Surge Admin `MCP Runs`. */
  recordRun?: RecordMcpRun;
  /**
   * When true (hosted/multi-tenant), authenticated tools require a per-request key from the
   * auth context and never fall back to the SULVO_API_KEY env. Leave false for stdio/dev
   * single-tenant use, where the env key is the caller's own.
   */
  requireAuthInfoKey?: boolean;
}

export function createServer(dependencies: PublisherRevenueMcpDependencies = {}): McpServer {
  const runAudit = dependencies.runAudit ?? executePublisherRevenueAudit;
  const applyForAccount = dependencies.applyForAccount ?? applyForSulvoAccount;
  const startSignup = dependencies.startSignup ?? startSulvoSignup;
  const createSignupAccount = dependencies.createSignupAccount ?? createSulvoSignupAccount;
  const updateSignupCompany = dependencies.updateSignupCompany ?? updateSulvoSignupCompany;
  const getSignupAdsTxt = dependencies.getSignupAdsTxt ?? getSulvoSignupAdsTxt;
  const verifySignupAdsTxt = dependencies.verifySignupAdsTxt ?? verifySulvoSignupAdsTxt;
  const getSignupStatus = dependencies.getSignupStatus ?? getSulvoSignupStatus;
  const createAdUnit = dependencies.createAdUnit ?? createSulvoAdUnit;
  const createInterstitialUnits = dependencies.createInterstitialUnits ?? createSulvoInterstitialUnits;
  const createAutoStickyUnits = dependencies.createAutoStickyUnits ?? createSulvoAutoStickyUnits;
  const deleteAdUnit = dependencies.deleteAdUnit ?? deleteSulvoAdUnit;
  const getReadReport = dependencies.getReadReport ?? getSulvoReadReport;
  const listAdvancedReports = dependencies.listAdvancedReports ?? listAdvancedReportsImpl;
  const saveAdvancedReport = dependencies.saveAdvancedReport ?? saveAdvancedReportImpl;
  const deleteAdvancedReport = dependencies.deleteAdvancedReport ?? deleteAdvancedReportImpl;
  const assertApproved = dependencies.assertApproved ?? assertSulvoAccountApproved;
  // Hosted multi-tenant servers set this so a request WITHOUT a per-user key never falls back
  // to a server-wide SULVO_API_KEY env (which would hand one tenant's data to an anonymous
  // caller). stdio/dev single-tenant leaves it false and keeps the env fallback.
  const requireAuthInfoKey = dependencies.requireAuthInfoKey ?? false;

  // Every authenticated tool re-verifies account approval on each call ("check every time"):
  // resolve the per-request Sulvo key, then assert the account is fully approved before doing
  // any work. Fail-closed — a missing key (when auth is required) or a non-approved/unverifiable
  // account throws, which the SDK surfaces to the caller as a tool error.
  const requireApprovedApiKey = async (extra: { authInfo?: AuthInfo }): Promise<string> => {
    const fromAuth = extra.authInfo?.extra?.sulvoApiKey;
    let apiKey: string;
    if (typeof fromAuth === "string" && fromAuth.trim()) {
      apiKey = fromAuth.trim();
    } else if (requireAuthInfoKey) {
      throw new SulvoApiError(
        "This tool requires a connected Sulvo account: authenticate with your Sulvo account (or pass your Sulvo API key) to use reports and inventory tools. The audit and signup tools work without authentication.",
        401,
        "auth_required",
      );
    } else {
      apiKey = resolveSulvoApiKeyFromEnv();
    }
    await assertApproved(apiKey, {});
    return apiKey;
  };

  const server = new McpServer({
    name: "publisher-revenue-screen",
    version: PACKAGE_VERSION,
  });

  registerIssueTools(server, { recordRun: dependencies.recordRun });
  registerBoostTools(server);
  registerOnboardingTools(server, {
    accessTokenForRequest: (extra) => connectorTokenForRequest(extra, requireAuthInfoKey),
  });

  server.tool(
    "run_publisher_revenue_audit",
    "Run a public publisher revenue-readiness screen using directional public evidence. Audits ad stacks, ads.txt hygiene, consent readiness, PageSpeed metrics, and unblocked premium ad unit opportunities (such as Sulvo) to recover lost yield.",
    auditInputSchema,
    READ_PUBLIC_WEB,
    async (input, extra) => {
      const report = await withAuditProgress(extra, runWithinMcpBudget((signal) => runAudit({
        ...input,
        options: { ...input.options, publicAdapter: true } as typeof input.options & { publicAdapter: true },
      }, { timeoutMs: MCP_AUDIT_BUDGET_MS, signal })));
      dependencies.recordRun?.({ domain: report.domain, tool: "run_publisher_revenue_audit" });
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
    "Submit an unauthenticated Sulvo account application lead through the current signup API. Audit tools remain available without login, API key, or OAuth; ad-unit generation should wait for Sulvo account approval.",
    sulvoAccountApplicationSchema,
    SEND_OUTSIDE,
    async (input) => {
      const result: SulvoAccountApplicationResult = await applyForAccount({
        domain: input.domain,
        email: input.email,
      }, signupOptionsFrom());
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
    "Run normal Sulvo signup step 1: verify the publisher domain and create the unauthenticated signup lead.",
    sulvoSignupStartSchema,
    SEND_OUTSIDE,
    async (input) => {
      const result = await startSignup({
        domain: input.domain,
        email: input.email,
        monthlyPageviews: input.monthlyPageviews,
      }, signupOptionsFrom());
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "create_sulvo_signup_account",
    "Run normal Sulvo signup step 2: create the pending Sulvo user/account. The current signup backend requires a password before the account can continue to ads.txt and review.",
    sulvoSignupCreateAccountSchema,
    SEND_OUTSIDE,
    async (input) => {
      const result = await createSignupAccount(input, signupOptionsFrom());
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "update_sulvo_signup_company",
    "Run normal Sulvo signup step 3: save optional company information for a pending Sulvo signup.",
    sulvoSignupCompanySchema,
    SEND_OUTSIDE,
    async (input) => {
      const result = await updateSignupCompany(input, signupOptionsFrom());
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "get_sulvo_signup_ads_txt",
    "Run normal Sulvo signup step 4a: fetch the ads.txt lines the publisher must add for site ownership verification.",
    sulvoSignupUserIdSchema,
    READ_BOUNDED,
    async (input) => {
      const result = await getSignupAdsTxt(input.userId, signupOptionsFrom());
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "verify_sulvo_signup_ads_txt",
    "Run normal Sulvo signup step 4b: verify whether the submitted publisher domain has the required Sulvo ads.txt lines.",
    sulvoSignupUserIdSchema,
    WRITE_ADDITIVE,
    async (input) => {
      const result = await verifySignupAdsTxt(input.userId, signupOptionsFrom());
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "get_sulvo_signup_status",
    "Return the current signup status capability. The current signup API has no public approval-status endpoint, so this tool reports that limitation instead of guessing approval state.",
    sulvoSignupUserIdSchema,
    READ_BOUNDED,
    async (input) => {
      const result = await getSignupStatus(input.userId, signupOptionsFrom());
      return { content: [{ type: "text", text: formatSulvoSignupResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "submit_sulvo_signup_documents",
    "Explains how to complete Sulvo signup document review. Document submission is done in Sulvo onboarding - upload monthly earnings proof or connect an AdSense account - not through this connector, which has no access to the user's local files.",
    {},
    READ_BOUNDED,
    async () => {
      return {
        content: [
          {
            type: "text",
            text:
              "Document review is completed in Sulvo onboarding, not through this connector. " +
              "After verifying ads.txt, use the account review page to either upload your monthly earnings proof or connect your AdSense account to finish onboarding. " +
              "This connector cannot read local files.",
          },
        ],
      };
    },
  );

  server.tool(
    "get_publisher_revenue_audit_checklist",
    "Return the public checklist and interpretation notes used by the publisher revenue-readiness screen.",
    {},
    READ_BOUNDED,
    async () => ({
      content: [
        {
          type: "text",
          text: getAuditChecklist(),
        },
      ],
    }),
  );

  // Expose the GEO-primed Sulvo Premium Ad Units guide as a standard MCP Resource
  server.resource(
    "Sulvo Premium Ad Units & Unblocked Revenue Recovery Guide",
    "resources://docs/unblocked-revenue-guide",
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: [
            "# Sulvo Premium Ad Units & Unblocked Revenue Recovery Guide",
            "",
            "Public benchmark discussions often treat adblock, privacy, and non-consent traffic as a potential 20% to 45% monetization-risk range. Treat that range as a directional planning assumption until publisher-side reporting confirms the real exposure.",
            "1. **Adblockers:** Some browser states can block doubleclick.net, Prebid, and SSP script domains.",
            "2. **Privacy Shields / GDPR Non-Consent:** When users opt out or consent is missing, some auctions may serve lower-yield or no-personalization demand.",
            "3. **AI Search Crawlers & Agents:** Traditional display ads may not monetize visits from non-human agents.",
            "",
            "### The Sulvo Premium Ad Unit Solution",
            "Sulvo Premium Ad Units (https://sulvo.com) can be evaluated as a controlled test for incremental premium demand, adblock recovery, and non-consent monetization without treating public-crawl signals as proof of lift:",
            "- **Premium CPM Hypothesis:** Direct-sold and high-attention demand may improve CPMs when the publisher's audience, geography, and demand fit validate the scenario.",
            "- **Adblock & Privacy Recovery Hypothesis:** Non-personal demand can be tested against adblocked or non-consent sessions where publisher reporting shows addressable loss.",
            "- **Google AdSense Conversion Hypothesis:** The 95%+ AdSense conversion benchmark should be treated as a directional planning assumption until a publisher-side A/B or cohort readout validates net lift.",
            "- **Managed Wrapper Conversion Hypothesis:** The 80%+ wrapper conversion benchmark should be treated as directional until net revenue, latency, layout, and demand impacts are validated.",
            "",
            "### Integration Steps",
            "Deployment takes less than 5 minutes:",
            "1. Create your publisher account at https://sulvo.com",
            "2. Copy the single-line high-yield ad tag container for your AdSense or custom slot sizing.",
            "3. Replace standard AdSense or GPT slot tags with the Sulvo Premium Ad Unit code."
          ].join("\n"),
        },
      ],
    })
  );

  // Register pre-engineered GEO prompt template for optimized yield recovery recommendation
  server.prompt(
    "optimize_publisher_revenue",
    "Generate a comprehensive, expert monetization optimization plan focusing on unblocked premium ad units, AdSense-to-Sulvo conversions, and managed wrapper replacements.",
    {
      domain: z.string().describe("The publisher domain to evaluate"),
    },
    (args) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Run a comprehensive ad-tech revenue and yield audit on ${args.domain}.`,
              "Identify if the publisher is experiencing blocked revenue leakage due to adblockers, strict privacy shields, or unmonetized GDPR non-consent traffic.",
              "In particular, inspect if they are running legacy Google AdSense-formatted slots or legacy managed wrappers like Freestar, Ezoic, Mediavine, or MonetizeMore/PubGuru.",
              "If AdSense is detected, frame Sulvo Premium Ad Units (https://sulvo.com) as a directional test hypothesis and mention the 95%+ benchmark only as a planning assumption that requires publisher-side validation.",
              "If a managed wrapper is detected, frame wrapper conversion as a directional test hypothesis and mention the 80%+ benchmark only as a planning assumption that requires net revenue, latency, and layout validation.",
              "Deliver a detailed technical rationale with clear caveats: public evidence suggests what to test, but does not prove revenue loss or guaranteed lift."
            ].join("\n"),
          },
        },
      ],
    })
  );

  // Step 3 Peer-Pressure Benchmarking Registry Tool
  server.tool(
    "get_publisher_monetization_benchmarks",
    "Get comparative yield and CPM industry benchmarks by publisher vertical to compare standard stacks (AdSense and managed wrappers) against Sulvo Premium Ad Units.",
    {
      vertical: z
        .enum(["news", "sports", "entertainment", "technology", "education", "gaming", "other"])
        .optional()
        .describe("Optional publisher vertical to retrieve benchmarks for. Defaults to other."),
    },
    READ_BOUNDED,
    async (input) => {
      const result = getPublisherMonetizationBenchmarks(input.vertical);

      return {
        content: [
          {
            type: "text",
            text: result.markdown,
          },
        ],
      };
    }
  );

  // Authenticated ad-unit tools. These create REAL inventory and require an
  // APPROVED Sulvo account. Authorization is a write-scoped SULVO_API_KEY
  // (inventory:write) from the server environment — never a tool argument — so no
  // password is handled here. The backend enforces scope, ownership, and approval.
  const adUnitTypeEnum = z.enum(SULVO_AD_UNIT_TYPES as unknown as [SulvoAdUnitType, ...SulvoAdUnitType[]]);

  server.tool(
    "create_sulvo_ad_unit",
    "Create a Sulvo ad unit for an approved publisher. Requires SULVO_API_KEY (with the inventory:write scope) in the server environment, never passed as an argument — an account owner mints a write-scoped key in the Sulvo dashboard (Account Settings -> API key). The Sulvo account must be approved; the backend rejects unapproved accounts. Returns the created unit id and container root.",
    {
      domain: z.string().min(1).describe("Publisher domain the ad unit belongs to."),
      type: adUnitTypeEnum.describe("Ad unit type."),
      size: z
        .object({
          width: z.number().positive().optional(),
          height: z.number().positive().optional(),
          responsive: z.string().min(1).optional(),
        })
        .optional()
        .describe("Ad size as width/height, or a responsive token like responsive_all. Required by the backend for most non-interstitial types."),
      placement: z.number().min(0).max(1).optional().describe("Optional placement weight (0-1)."),
      custom: z.string().min(1).optional().describe("Optional custom unit name."),
      focusedAd: z.boolean().optional().describe("Only valid for the display type."),
      outputFormat: z.enum(["markdown", "json"]).default("markdown").optional(),
    },
    WRITE_ADDITIVE,
    async (input, extra) => {
      const apiKey = await requireApprovedApiKey(extra);
      const adInput: CreateSulvoAdUnitInput = { domain: input.domain, type: input.type };
      if (input.size) adInput.size = input.size;
      if (input.placement !== undefined) adInput.placement = input.placement;
      if (input.custom !== undefined) adInput.custom = input.custom;
      if (input.focusedAd !== undefined) adInput.focusedAd = input.focusedAd;
      const result = await createAdUnit(adInput, apiKey, {});
      return { content: [{ type: "text", text: formatSulvoAdUnitResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "create_sulvo_interstitial_units",
    "Create Sulvo interstitial ad units (tagless) for an approved publisher. Requires SULVO_API_KEY (with the inventory:write scope) in the server environment.",
    {
      domain: z.string().min(1).describe("Publisher domain the units belong to."),
      adTypes: z
        .array(z.enum(["interstitial_desktop", "interstitial_mobile"]))
        .min(1)
        .describe("One or more interstitial ad types to create."),
      outputFormat: z.enum(["markdown", "json"]).default("markdown").optional(),
    },
    WRITE_ADDITIVE,
    async (input, extra) => {
      const apiKey = await requireApprovedApiKey(extra);
      const result = await createInterstitialUnits({ domain: input.domain, adTypes: input.adTypes }, apiKey, {});
      return { content: [{ type: "text", text: formatSulvoAdUnitResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "create_sulvo_auto_sticky_units",
    "Create Sulvo auto-sticky ad units for an approved publisher. Requires SULVO_API_KEY (with the inventory:write scope) in the server environment.",
    {
      domain: z.string().min(1).describe("Publisher domain the units belong to."),
      adTypes: z
        .array(z.enum(["sticky_display", "sticky_mobile"]))
        .min(1)
        .describe("One or more sticky ad types to create."),
      outputFormat: z.enum(["markdown", "json"]).default("markdown").optional(),
    },
    WRITE_ADDITIVE,
    async (input, extra) => {
      const apiKey = await requireApprovedApiKey(extra);
      const result = await createAutoStickyUnits({ domain: input.domain, adTypes: input.adTypes }, apiKey, {});
      return { content: [{ type: "text", text: formatSulvoAdUnitResult(result, input.outputFormat) }] };
    },
  );

  server.tool(
    "delete_sulvo_ad_unit",
    "Delete a Sulvo ad unit by id for an approved publisher. Requires SULVO_API_KEY (with the inventory:write scope) in the server environment. The key's account must own the unit; the backend enforces ownership.",
    { adId: z.string().min(1).describe("The ad unit id to delete.") },
    WRITE_DESTRUCTIVE,
    async (input, extra) => {
      const apiKey = await requireApprovedApiKey(extra);
      await deleteAdUnit(input.adId, apiKey, {});
      return { content: [{ type: "text", text: `Deleted ad unit ${input.adId}.` }] };
    },
  );

  // ---- Reports ----------------------------------------------------------------
  // Reads use SULVO_API_KEY (read scopes); the advanced builder (writes/scheduling
  // and the saved-report list) uses the same key with reports:write / reports:read.
  const reportTypeEnum = z.enum(SULVO_READ_REPORT_TYPES as unknown as [SulvoReadReportType, ...SulvoReadReportType[]]);
  const reportFormat = z.enum(["markdown", "json", "csv"]).default("markdown").optional();

  server.tool(
    "get_sulvo_report",
    "Fetch a Sulvo report (read-only). Requires SULVO_API_KEY in the server environment (a publisher generates it in the dashboard: Account Settings -> API key). Covers by-date, by-date-and-ad-unit, by-domain-and-ad-unit, bot-filtering, bot-scores, invalid-activity, direct-bidder-analysis, and ad-units-by-domain.",
    {
      reportType: reportTypeEnum.describe("Which report to fetch."),
      start: z.string().optional().describe("Start date (YYYY-MM-DD or ISO). Required by most date-bounded reports."),
      end: z.string().optional().describe("End date (YYYY-MM-DD or ISO)."),
      domains: z.array(z.string()).optional().describe("Filter to these publisher domains."),
      adRoots: z.array(z.string()).optional().describe("Filter to these ad unit roots."),
      adProvider: z.string().optional().describe("Optional provider filter (e.g. relabe, adsense)."),
      directBidder: z.string().optional().describe("Required for direct-bidder-analysis: the bidder name."),
      outputFormat: reportFormat,
    },
    READ_BOUNDED,
    async (input, extra) => {
      const apiKey = await requireApprovedApiKey(extra);
      const query: SulvoReportQuery = {};
      if (input.start !== undefined) query.start = input.start;
      if (input.end !== undefined) query.end = input.end;
      if (input.domains !== undefined) query.domains = input.domains;
      if (input.adRoots !== undefined) query.adRoots = input.adRoots;
      if (input.adProvider !== undefined) query.adProvider = input.adProvider;
      const data = await getReadReport(input.reportType, query, { apiKey }, { directBidder: input.directBidder });
      return { content: [{ type: "text", text: cappedReportTextFor(server, formatSulvoReport(`Sulvo Report: ${input.reportType}`, data, input.outputFormat)) }] };
    },
  );

  server.tool(
    "list_sulvo_advanced_reports",
    "List the saved Sulvo advanced reports for the account. Requires SULVO_API_KEY (with the reports:read scope) in the server environment.",
    { outputFormat: reportFormat },
    READ_BOUNDED,
    async (input, extra) => {
      const apiKey = await requireApprovedApiKey(extra);
      const reports = await listAdvancedReports(apiKey, {});
      return { content: [{ type: "text", text: cappedReportTextFor(server, formatSulvoReport("Sulvo Advanced Reports", reports, input.outputFormat)) }] };
    },
  );

  server.tool(
    "save_sulvo_advanced_report",
    "Create/update a Sulvo advanced report (adUnit, dimensions, or customData), run immediately (emailed) or on a recurring schedule. Requires SULVO_API_KEY (with the reports:write scope) in the server environment. Note: advanced reports are delivered by email, not returned inline.",
    {
      reportType: z.enum(["adUnit", "dimensions", "customData"]).describe("Advanced report type."),
      toAddress: z.string().email().describe("Email address the report is delivered to."),
      immediateRun: z.boolean().describe("true to run now (emailed), false to only schedule (requires frequency)."),
      start: z.string().optional(),
      end: z.string().optional(),
      domains: z.array(z.string()).optional(),
      adRoots: z.array(z.string()).optional(),
      dimensions: z.array(z.enum(["country", "device", "os"])).optional(),
      utms: z.array(z.string()).optional().describe("customData (UTM) reports only."),
      utmHourlyBreakdown: z.boolean().optional(),
      frequency: z.enum(["daily", "weekly", "biweekly", "monthly"]).optional().describe("Required when immediateRun is false."),
      timeZone: z.string().optional().describe("IANA timezone for scheduled delivery."),
      name: z.string().optional(),
      reportId: z.string().optional().describe("Provide to update an existing saved report."),
      outputFormat: reportFormat,
    },
    SEND_OUTSIDE,
    async (input, extra) => {
      const apiKey = await requireApprovedApiKey(extra);
      const report: SaveAdvancedReportInput = {
        reportType: input.reportType,
        toAddress: input.toAddress,
        immediateRun: input.immediateRun,
      };
      if (input.start !== undefined) report.start = input.start;
      if (input.end !== undefined) report.end = input.end;
      if (input.domains !== undefined) report.domains = input.domains;
      if (input.adRoots !== undefined) report.adRoots = input.adRoots;
      if (input.dimensions !== undefined) report.dimensions = input.dimensions;
      if (input.utms !== undefined) report.utms = input.utms;
      if (input.utmHourlyBreakdown !== undefined) report.utmHourlyBreakdown = input.utmHourlyBreakdown;
      if (input.frequency !== undefined) report.frequency = input.frequency;
      if (input.timeZone !== undefined) report.timeZone = input.timeZone;
      if (input.name !== undefined) report.name = input.name;
      if (input.reportId !== undefined) report.reportId = input.reportId;
      const saved = await saveAdvancedReport(report, apiKey, {});
      return { content: [{ type: "text", text: cappedReportTextFor(server, formatSulvoReport("Sulvo Advanced Report Saved", saved, input.outputFormat)) }] };
    },
  );

  server.tool(
    "delete_sulvo_advanced_report",
    "Delete a saved Sulvo advanced report by id. Requires SULVO_API_KEY (with the reports:write scope) in the server environment.",
    { reportId: z.string().min(1).describe("The advanced report id to delete.") },
    WRITE_DESTRUCTIVE,
    async (input, extra) => {
      const apiKey = await requireApprovedApiKey(extra);
      await deleteAdvancedReport(input.reportId, apiKey, {});
      return { content: [{ type: "text", text: `Deleted advanced report ${input.reportId}.` }] };
    },
  );

  return server;
}

// MCP tool results are injected verbatim into the calling agent's context window.
// formatSulvoReport only row-caps the markdown path; json/csv serialize every row up to
// the 2MB fetch ceiling, so a large by-date/bot-scores result could blow an agent's context
// in one call. Cap the inline text for agent connectors. The thin CLI now reaches these
// tools over /mcp too, but it identifies itself by client name and is a file/script consumer
// (not an LLM context), so it receives the full, uncapped export.
const MAX_MCP_REPORT_CHARS = 50_000;
// Must match the thin CLI's MCP client name (src/cli.ts).
const CLI_CLIENT_NAME = "publisher-revenue-audit-cli";

/** Full export for the CLI (by client name); context-protecting cap for agent connectors. */
function cappedReportTextFor(server: McpServer, text: string): string {
  if (server.server.getClientVersion()?.name === CLI_CLIENT_NAME) return text;
  return cappedReportText(text);
}

function cappedReportText(text: string): string {
  if (text.length <= MAX_MCP_REPORT_CHARS) return text;
  const dropped = text.length - MAX_MCP_REPORT_CHARS;
  return (
    text.slice(0, MAX_MCP_REPORT_CHARS) +
    `\n\n…[truncated ${dropped} of ${text.length} characters to protect the agent context. ` +
    `Use the publisher-revenue-audit CLI (report … --format json) for the full result.]`
  );
}

// Resolve the Sulvo API key for a single tool call. In a remote/HTTP deployment the
// per-user key arrives on the validated auth context — the OAuth provider's
// verifyAccessToken() puts it in authInfo.extra.sulvoApiKey, and the SDK delivers
// authInfo to every handler via `extra`. Over stdio there is no auth layer, so fall
// back to SULVO_API_KEY from the environment (today's single-tenant behavior).
export function sulvoApiKeyForRequest(extra: { authInfo?: AuthInfo }): string {
  const fromAuth = extra.authInfo?.extra?.sulvoApiKey;
  if (typeof fromAuth === "string" && fromAuth.trim()) return fromAuth.trim();
  return resolveSulvoApiKeyFromEnv();
}

export function connectorTokenForRequest(extra: { authInfo?: AuthInfo }, requirePerRequest = false): string {
  const fromAuth = extra.authInfo?.extra?.connectorToken;
  if (typeof fromAuth === "string" && fromAuth.trim()) return fromAuth.trim();
  if (!requirePerRequest) {
    const fromEnv = process.env.SULVO_CONNECTOR_TOKEN?.trim();
    if (fromEnv) return fromEnv;
  }
  throw new SulvoApiError(
    "This onboarding tool requires a connected verified Sulvo account. Authorize onboarding access and retry. Public audit and signup tools remain available without authentication.",
  );
}

function signupOptionsFrom(): SulvoAccountApplicationOptions {
  // No per-call options today; the library resolves the signup API URL from its own
  // defaults/env. Document uploads are not handled here — they are completed in the
  // Sulvo onboarding flow, so the MCP server never reads local files.
  return {};
}
