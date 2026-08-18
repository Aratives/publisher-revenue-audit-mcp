#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { getPublisherMonetizationBenchmarks, isPublisherVertical } from "./audit/benchmarks.js";
import { getAuditChecklist } from "./audit/checklist.js";
import { formatRevenueAuditReport } from "./audit/output.js";
import { executePublisherRevenueAudit } from "./client/auditExecutor.js";
import {
  MAX_SIGNUP_UPLOAD_FILES_PER_FIELD,
  applyForSulvoAccount,
  createSulvoSignupAccount,
  formatSulvoAccountApplicationResult,
  formatSulvoSignupResult,
  getSulvoSignupAdsTxt,
  getSulvoSignupStatus,
  startSulvoSignup,
  submitSulvoSignupDocuments,
  updateSulvoSignupCompany,
  verifySulvoSignupAdsTxt,
} from "./signup/accountApplication.js";
import { SULVO_AD_UNIT_TYPES } from "./account/adUnits.js";
import {
  SULVO_ADVANCED_REPORT_TYPES,
  SULVO_READ_REPORT_TYPES,
  SULVO_REPORT_DIMENSIONS,
  SULVO_REPORT_FREQUENCIES,
  resolveSulvoApiKey,
} from "./account/reports.js";
import { PACKAGE_VERSION } from "./version.js";
import { isLoopbackHttp } from "./client/httpShared.js";
import { parseIssuesCommand, runIssuesCommand, type IssuesCommand } from "./issues/cli.js";
import { runPublicCli } from "./publicCli.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { AuditExecutionOptions } from "./client/auditExecutor.js";
import type {
  CreateSulvoAdUnitInput,
  CreateSulvoBatchUnitsInput,
  SulvoAdUnitResult,
  SulvoAdUnitSize,
  SulvoAdUnitType,
  SulvoClientOptions,
} from "./account/adUnits.js";
import type {
  SaveAdvancedReportInput,
  SulvoAdvancedReportType,
  SulvoReadReportType,
  SulvoReportDimension,
  SulvoReportFrequency,
  SulvoReportQuery,
  SulvoReportReadOptions,
} from "./account/reports.js";
import type {
  SulvoAccountApplicationInput,
  SulvoAccountApplicationOptions,
  SulvoSignupCompanyInput,
  SulvoSignupCreateAccountInput,
  SulvoSignupDocumentsInput,
  SulvoSignupResult,
  SulvoSignupStartInput,
} from "./signup/accountApplication.js";
import type {
  PublisherRevenueMetrics,
  PublisherVertical,
  RevenueAuditFormat,
  RevenueAuditInput,
  RevenueAuditOptions,
  RevenueAuditReport,
} from "./audit/types.js";

export const CLI_EXIT = {
  success: 0,
  partial: 2,
  failed: 3,
  runtimeError: 4,
  usage: 64,
} as const;

export type CliCommand =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "onboarding"; argv: string[] }
  | IssuesCommand
  | { kind: "checklist"; outputPath?: string }
  | { kind: "benchmarks"; vertical: PublisherVertical; format: "markdown" | "json"; outputPath?: string }
  | {
      kind: "apply";
      input: SulvoAccountApplicationInput;
      options: SulvoAccountApplicationOptions;
      format: "markdown" | "json";
      outputPath?: string;
    }
  | {
      kind: "signup-start";
      input: SulvoSignupStartInput;
      options: SulvoAccountApplicationOptions;
      format: "markdown" | "json";
      outputPath?: string;
    }
  | {
      kind: "signup-create-account";
      input: SulvoSignupCreateAccountInput;
      options: SulvoAccountApplicationOptions;
      format: "markdown" | "json";
      outputPath?: string;
    }
  | {
      kind: "signup-company";
      input: SulvoSignupCompanyInput;
      options: SulvoAccountApplicationOptions;
      format: "markdown" | "json";
      outputPath?: string;
    }
  | {
      kind: "signup-ads-txt" | "signup-verify-ads-txt" | "signup-status";
      userId: string;
      options: SulvoAccountApplicationOptions;
      format: "markdown" | "json";
      outputPath?: string;
    }
  | {
      kind: "signup-documents";
      input: SulvoSignupDocumentsInput;
      options: SulvoAccountApplicationOptions;
      format: "markdown" | "json";
      outputPath?: string;
    }
  | {
      kind: "audit";
      input: RevenueAuditInput;
      execution: AuditExecutionOptions;
      format: RevenueAuditFormat;
      compact: boolean;
      outputPath?: string;
    }
  | {
      kind: "ad-unit-create";
      apiKey: string;
      clientOptions: SulvoClientOptions;
      input: CreateSulvoAdUnitInput;
      format: "markdown" | "json";
      outputPath?: string;
    }
  | {
      kind: "ad-unit-interstitial" | "ad-unit-auto-sticky";
      apiKey: string;
      clientOptions: SulvoClientOptions;
      input: CreateSulvoBatchUnitsInput;
      format: "markdown" | "json";
      outputPath?: string;
    }
  | {
      kind: "ad-unit-delete";
      apiKey: string;
      clientOptions: SulvoClientOptions;
      adId: string;
      format: "markdown" | "json";
      outputPath?: string;
    }
  | {
      kind: "report-read";
      reportType: SulvoReadReportType;
      query: SulvoReportQuery;
      directBidder?: string;
      readOptions: SulvoReportReadOptions;
      format: "markdown" | "json" | "csv";
      outputPath?: string;
    }
  | {
      kind: "report-advanced-list";
      apiKey: string;
      clientOptions: SulvoClientOptions;
      format: "markdown" | "json" | "csv";
      outputPath?: string;
    }
  | {
      kind: "report-advanced-create";
      apiKey: string;
      clientOptions: SulvoClientOptions;
      input: SaveAdvancedReportInput;
      format: "markdown" | "json" | "csv";
      outputPath?: string;
    }
  | {
      kind: "report-advanced-delete";
      apiKey: string;
      clientOptions: SulvoClientOptions;
      reportId: string;
      format: "markdown" | "json" | "csv";
      outputPath?: string;
    };

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

export function parseCliArgs(argv: string[]): CliCommand {
  const args = expandEqualsArgs(argv);
  const first = args[0];

  if (!first || first === "help" || first === "--help" || first === "-h") return { kind: "help" };
  if (first === "version" || first === "--version" || first === "-v") return { kind: "version" };

  const command = isNamedCommand(first) ? first : "audit";
  const rest = command === "audit" && first !== "audit" ? args : args.slice(1);

  if (command === "checklist") {
    const { outputPath, help } = parseSharedOutputFlags(rest);
    if (help) return { kind: "help" };
    return { kind: "checklist", outputPath };
  }

  if (command === "benchmarks") {
    return parseBenchmarksCommand(rest);
  }

  if (command === "apply" || command === "apply-account" || command === "account-application") {
    return parseApplyCommand(rest);
  }
  if (command === "signup") {
    return parseSignupCommand(rest);
  }
  if (command === "onboarding") {
    return { kind: "onboarding", argv: ["onboarding", ...rest] };
  }
  if (command === "ad-unit" || command === "ad-units") {
    return parseAdUnitCommand(rest);
  }
  if (command === "report" || command === "reports") {
    return parseReportCommand(rest);
  }
  if (command === "issues") {
    return parseIssuesCommand(rest, CliUsageError);
  }
  if (command === "agentic") {
    return parseIssuesCommand(["agentic", ...rest], CliUsageError);
  }

  return parseAuditCommand(rest);
}

export function exitCodeForReport(report: RevenueAuditReport): number {
  if (report.status === "failed") return CLI_EXIT.failed;
  if (report.status === "partial") return CLI_EXIT.partial;
  return CLI_EXIT.success;
}

export function renderCommandOutput(command: Extract<CliCommand, { kind: "checklist" | "benchmarks" | "audit" }>, report?: RevenueAuditReport): string {
  if (command.kind === "checklist") return getAuditChecklist();
  if (command.kind === "benchmarks") {
    const result = getPublisherMonetizationBenchmarks(command.vertical);
    return command.format === "json" ? JSON.stringify(result, null, 2) : result.markdown;
  }
  if (!report) throw new Error("Audit report is required to render audit output.");
  return formatRevenueAuditReport(report, command.format, { compact: command.compact });
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  let command: CliCommand;
  try {
    command = parseCliArgs(argv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await writeToStderr(`Error: ${message}\n\n${usageText()}\n`);
    return CLI_EXIT.usage;
  }

  try {
    if (command.kind === "help") {
      await writeOutput(usageText());
      return CLI_EXIT.success;
    }
    if (command.kind === "version") {
      await writeOutput(`publisher-revenue-audit ${PACKAGE_VERSION}`);
      return CLI_EXIT.success;
    }
    if (command.kind === "checklist" || command.kind === "benchmarks") {
      await writeOutput(renderCommandOutput(command), command.outputPath);
      return CLI_EXIT.success;
    }
    if (command.kind === "onboarding") return runPublicCli(command.argv);
    if (command.kind === "issues") {
      const result = await runIssuesCommand(command);
      await writeOutput(result.text, command.outputPath);
      return result.failed ? CLI_EXIT.failed : CLI_EXIT.success;
    }
    if (command.kind === "apply") {
      const result = await applyForSulvoAccount(command.input, command.options);
      await writeOutput(formatSulvoAccountApplicationResult(result, command.format), command.outputPath);
      return result.status === "submitted" ? CLI_EXIT.success : CLI_EXIT.partial;
    }
    if (isSignupCliCommand(command)) {
      const result = await runSignupCliCommand(command);
      await writeOutput(formatSulvoSignupResult(result, command.format), command.outputPath);
      return signupExitCode(result.status);
    }
    if (isAdUnitCliCommand(command) || isReportCliCommand(command)) {
      // Authenticated commands run server-side in the hosted brain: the Sulvo key is sent
      // as the bearer to /mcp and the matching tool does the work. (audit + signup stay
      // client-side and keyless against their public backends.)
      return await runHostedCommand(command);
    }

    const report = await executePublisherRevenueAudit(command.input, command.execution);
    await writeOutput(renderCommandOutput(command, report), command.outputPath);
    return exitCodeForReport(report);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await writeToStderr(`Runtime error: ${message}\n`);
    return CLI_EXIT.runtimeError;
  }
}

function parseAuditCommand(args: string[]): CliCommand {
  const metrics: PublisherRevenueMetrics = {};
  const options: RevenueAuditOptions = {};
  const execution: AuditExecutionOptions = {};
  const positionals: string[] = [];
  let format: RevenueAuditFormat = "markdown";
  let formatExplicit = false;
  let compact = false;
  let outputPath: string | undefined;
  let vertical: PublisherVertical | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const booleanAssignment = parseBooleanAssignment(arg);
    if (booleanAssignment) {
      switch (booleanAssignment.flag) {
        case "--remote":
          execution.mode = booleanAssignment.value ? "remote" : "auto";
          break;
        case "--local":
          execution.mode = booleanAssignment.value ? "local" : "auto";
          break;
        case "--browser":
        case "--enable-browser":
          options.enableBrowser = booleanAssignment.value;
          break;
        case "--pagespeed":
        case "--enable-pagespeed":
          options.enablePageSpeed = booleanAssignment.value;
          break;
        case "--screenshots":
        case "--include-screenshots":
          options.includeScreenshots = booleanAssignment.value;
          break;
        case "--include-evidence":
          options.includeEvidence = booleanAssignment.value;
          break;
        case "--no-evidence":
          options.includeEvidence = !booleanAssignment.value;
          break;
        case "--white-label":
          options.whiteLabel = booleanAssignment.value;
          break;
        case "--compact":
          compact = booleanAssignment.value;
          break;
      }
      continue;
    }

    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }

    switch (arg) {
      case "--help":
      case "-h":
        return { kind: "help" };
      case "--json":
        format = "json";
        formatExplicit = true;
        break;
      case "--markdown":
        format = "markdown";
        formatExplicit = true;
        break;
      case "--markdown-and-json":
        format = "markdown_and_json";
        formatExplicit = true;
        break;
      case "--format":
        format = parseFormat(readValue(args, ++index, arg));
        formatExplicit = true;
        break;
      case "--compact":
        compact = true;
        break;
      case "--remote":
        execution.mode = "remote";
        break;
      case "--local":
        execution.mode = "local";
        break;
      case "--api-url":
        execution.apiUrl = readValue(args, ++index, arg);
        break;
      case "--api-timeout-ms":
        execution.timeoutMs = parseInteger(readValue(args, ++index, arg), arg, 1_000, 600_000);
        break;
      case "--out":
        outputPath = readValue(args, ++index, arg);
        break;
      case "--vertical":
        vertical = parseVertical(readValue(args, ++index, arg));
        break;
      case "--max-pages":
        options.maxPages = parseInteger(readValue(args, ++index, arg), arg, 1, 5);
        break;
      case "--concurrency":
        options.concurrency = parseInteger(readValue(args, ++index, arg), arg, 1, 5);
        break;
      case "--browser":
      case "--enable-browser":
        options.enableBrowser = true;
        break;
      case "--pagespeed":
      case "--enable-pagespeed":
        options.enablePageSpeed = true;
        break;
      case "--screenshots":
      case "--include-screenshots":
        options.includeScreenshots = true;
        break;
      case "--page-speed-strategy":
        options.pageSpeedStrategy = parseEnum(readValue(args, ++index, arg), arg, ["mobile", "desktop"] as const);
        break;
      case "--artifacts-dir":
        options.artifactsDir = readValue(args, ++index, arg);
        break;
      case "--include-evidence":
        options.includeEvidence = true;
        break;
      case "--no-evidence":
        options.includeEvidence = false;
        break;
      case "--white-label":
        options.whiteLabel = true;
        break;
      case "--partner-id":
        options.partnerId = readValue(args, ++index, arg);
        break;
      case "--average-cpm":
      case "--cpm":
        metrics.averageCpm = parseNonNegativeNumber(readValue(args, ++index, arg), arg);
        break;
      case "--monthly-pageviews":
        metrics.monthlyPageviews = parsePositiveNumber(readValue(args, ++index, arg), arg);
        break;
      case "--monthly-sessions":
        metrics.monthlySessions = parsePositiveNumber(readValue(args, ++index, arg), arg);
        break;
      case "--pageviews-per-session":
        metrics.pageviewsPerSession = parsePositiveNumber(readValue(args, ++index, arg), arg);
        break;
      case "--impressions-per-pageview":
        metrics.impressionsPerPageview = parsePositiveNumber(readValue(args, ++index, arg), arg);
        break;
      case "--impressions-per-session":
        metrics.impressionsPerSession = parsePositiveNumber(readValue(args, ++index, arg), arg);
        break;
      case "--fill-rate":
        metrics.fillRate = parsePercentage(readValue(args, ++index, arg), arg);
        break;
      case "--viewability":
      case "--dashboard-viewability-rate":
        metrics.dashboardViewabilityRate = parsePercentage(readValue(args, ++index, arg), arg);
        break;
      case "--revenue-per-session":
        metrics.revenuePerSession = parseNonNegativeNumber(readValue(args, ++index, arg), arg);
        break;
      default:
        throw new CliUsageError(`Unknown option: ${arg}`);
    }
  }

  if (positionals.length !== 1) {
    throw new CliUsageError(positionals.length === 0 ? "Missing publisher domain." : "Only one publisher domain is supported.");
  }
  if (compact && !formatExplicit) format = "json";
  if (compact && format !== "json") throw new CliUsageError("--compact requires JSON output.");

  options.format = format;
  const input: RevenueAuditInput = {
    domain: positionals[0]!,
    options,
  };
  if (vertical) input.vertical = vertical;
  if (Object.keys(metrics).length > 0) input.metrics = metrics;

  return { kind: "audit", input, execution, format, compact, outputPath };
}

function isNamedCommand(
  value: string,
): value is "audit" | "checklist" | "benchmarks" | "apply" | "apply-account" | "account-application" | "signup" | "onboarding" | "ad-unit" | "ad-units" | "report" | "reports" | "issues" | "agentic" {
  return (
    value === "audit" ||
    value === "checklist" ||
    value === "benchmarks" ||
    value === "apply" ||
    value === "apply-account" ||
    value === "account-application" ||
    value === "signup" ||
    value === "onboarding" ||
    value === "ad-unit" ||
    value === "ad-units" ||
    value === "report" ||
    value === "reports" ||
    value === "issues" ||
    value === "agentic"
  );
}

function parseApplyCommand(args: string[]): CliCommand {
  const positionals: string[] = [];
  const options: SulvoAccountApplicationOptions = {};
  let email = "";
  let format: "markdown" | "json" = "markdown";
  let outputPath: string | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }

    switch (arg) {
      case "--help":
      case "-h":
        return { kind: "help" };
      case "--email":
        email = readValue(args, ++index, arg);
        break;
      case "--domain":
        positionals.push(readValue(args, ++index, arg));
        break;
      case "--json":
        format = "json";
        break;
      case "--markdown":
        format = "markdown";
        break;
      case "--out":
        outputPath = readValue(args, ++index, arg);
        break;
      case "--signup-api-url":
        options.apiUrl = readValue(args, ++index, arg);
        break;
      case "--signup-timeout-ms":
        options.timeoutMs = parseInteger(readValue(args, ++index, arg), arg, 1_000, 120_000);
        break;
      default:
        // Non-dash tokens are consumed as positionals above, so arg is always an option here.
        throw new CliUsageError(`Unknown option: ${arg}`);
    }
  }

  if (!email) throw new CliUsageError("Sulvo account application requires --email.");
  if (positionals.length !== 1) {
    throw new CliUsageError(positionals.length === 0 ? "Sulvo account application requires a publisher domain." : "Only one publisher domain is supported.");
  }

  return {
    kind: "apply",
    input: {
      email,
      domain: positionals[0]!,
    },
    options,
    format,
    outputPath,
  };
}

function parseSignupCommand(args: string[]): CliCommand {
  const step = args[0];
  const rest = args.slice(1);
  if (!step || step === "--help" || step === "-h") return { kind: "help" };

  switch (step) {
    case "start":
      return parseSignupStartCommand(rest);
    case "create-account":
    case "account":
      return parseSignupCreateAccountCommand(rest);
    case "company":
      return parseSignupCompanyCommand(rest);
    case "ads-txt":
      return parseSignupUserIdCommand("signup-ads-txt", rest);
    case "verify-ads-txt":
      return parseSignupUserIdCommand("signup-verify-ads-txt", rest);
    case "status":
      return parseSignupUserIdCommand("signup-status", rest);
    case "documents":
      return parseSignupDocumentsCommand(rest);
    default:
      throw new CliUsageError(`Unknown signup step: ${step}`);
  }
}

function parseSignupStartCommand(args: string[]): CliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createSignupParseState();
  const positionals: string[] = [];
  let email = "";
  let monthlyPageviews: number | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const nextIndex = parseSignupSharedOption(args, index, state);
    if (nextIndex !== undefined) {
      index = nextIndex;
      continue;
    }
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    switch (arg) {
      case "--email":
        email = readValue(args, ++index, arg);
        break;
      case "--domain":
        positionals.push(readValue(args, ++index, arg));
        break;
      case "--monthly-pageviews":
        monthlyPageviews = parsePositiveNumber(readValue(args, ++index, arg), arg);
        break;
      default:
        throw new CliUsageError(`Unknown option: ${arg}`);
    }
  }

  if (!email) throw new CliUsageError("signup start requires --email.");
  if (positionals.length !== 1) {
    throw new CliUsageError(positionals.length === 0 ? "signup start requires a publisher domain." : "Only one publisher domain is supported.");
  }

  return {
    kind: "signup-start",
    input: { email, domain: positionals[0]!, monthlyPageviews },
    options: state.options,
    format: state.format,
    outputPath: state.outputPath,
  };
}

function parseSignupCreateAccountCommand(args: string[]): CliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createSignupParseState();
  const positionals: string[] = [];
  const input: Partial<SulvoSignupCreateAccountInput> = {};

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const nextIndex = parseSignupSharedOption(args, index, state);
    if (nextIndex !== undefined) {
      index = nextIndex;
      continue;
    }
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    switch (arg) {
      case "--domain":
        positionals.push(readValue(args, ++index, arg));
        break;
      case "--email":
        input.email = readValue(args, ++index, arg);
        break;
      case "--first-name":
        input.firstName = readValue(args, ++index, arg);
        break;
      case "--last-name":
        input.lastName = readValue(args, ++index, arg);
        break;
      case "--password":
        input.password = readValue(args, ++index, arg);
        break;
      case "--password-env": {
        const envName = readValue(args, ++index, arg);
        const envValue = process.env[envName];
        if (!envValue) throw new CliUsageError(`${arg} references an empty or missing environment variable: ${envName}`);
        input.password = envValue;
        break;
      }
      case "--monthly-pageviews":
        input.monthlyPageviews = parsePositiveNumber(readValue(args, ++index, arg), arg);
        break;
      case "--phone":
        input.phone = readValue(args, ++index, arg);
        break;
      case "--mixpanel-id":
        input.mixpanelId = readValue(args, ++index, arg);
        break;
      case "--utm-source":
        input.utmSource = readValue(args, ++index, arg);
        break;
      case "--utm-medium":
        input.utmMedium = readValue(args, ++index, arg);
        break;
      case "--utm-content":
        input.utmContent = readValue(args, ++index, arg);
        break;
      default:
        throw new CliUsageError(`Unknown option: ${arg}`);
    }
  }

  if (positionals.length !== 1) {
    throw new CliUsageError(positionals.length === 0 ? "signup create-account requires a publisher domain." : "Only one publisher domain is supported.");
  }
  const required: Array<keyof SulvoSignupCreateAccountInput> = ["email", "firstName", "lastName", "password", "monthlyPageviews"];
  const missing = required.filter((field) => input[field] === undefined || input[field] === "");
  if (missing.length > 0) throw new CliUsageError(`signup create-account missing required option(s): ${missing.join(", ")}.`);

  return {
    kind: "signup-create-account",
    input: {
      ...input,
      domain: positionals[0]!,
    } as SulvoSignupCreateAccountInput,
    options: state.options,
    format: state.format,
    outputPath: state.outputPath,
  };
}

function parseSignupCompanyCommand(args: string[]): CliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createSignupParseState();
  const input: Partial<SulvoSignupCompanyInput> = {};

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const nextIndex = parseSignupSharedOption(args, index, state);
    if (nextIndex !== undefined) {
      index = nextIndex;
      continue;
    }
    switch (arg) {
      case "--user-id":
        input.userId = readValue(args, ++index, arg);
        break;
      case "--website":
        input.website = readValue(args, ++index, arg);
        break;
      case "--address":
        input.address = readValue(args, ++index, arg);
        break;
      case "--city":
        input.city = readValue(args, ++index, arg);
        break;
      case "--zip":
        input.zip = readValue(args, ++index, arg);
        break;
      case "--state":
        input.state = readValue(args, ++index, arg);
        break;
      case "--country":
        input.country = readValue(args, ++index, arg);
        break;
      case "--employee-count":
        input.employeeCount = parsePositiveNumber(readValue(args, ++index, arg), arg);
        break;
      case "--monthly-ad-revenue":
        input.monthlyAdRevenue = parsePositiveNumber(readValue(args, ++index, arg), arg);
        break;
      default:
        throw new CliUsageError(arg.startsWith("-") ? `Unknown option: ${arg}` : `Unexpected argument: ${arg}`);
    }
  }

  if (!input.userId) throw new CliUsageError("signup company requires --user-id.");
  return {
    kind: "signup-company",
    input: input as SulvoSignupCompanyInput,
    options: state.options,
    format: state.format,
    outputPath: state.outputPath,
  };
}

function parseSignupUserIdCommand(kind: "signup-ads-txt" | "signup-verify-ads-txt" | "signup-status", args: string[]): CliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createSignupParseState();
  let userId = "";
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const nextIndex = parseSignupSharedOption(args, index, state);
    if (nextIndex !== undefined) {
      index = nextIndex;
      continue;
    }
    if (arg === "--user-id") {
      userId = readValue(args, ++index, arg);
    } else {
      throw new CliUsageError(arg.startsWith("-") ? `Unknown option: ${arg}` : `Unexpected argument: ${arg}`);
    }
  }
  if (!userId) throw new CliUsageError(`signup ${signupStepName(kind)} requires --user-id.`);
  return { kind, userId, options: state.options, format: state.format, outputPath: state.outputPath };
}

function parseSignupDocumentsCommand(args: string[]): CliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createSignupParseState();
  const input: SulvoSignupDocumentsInput = {
    userId: "",
    adsenseFiles: [],
    earningsFiles: [],
    createTaglessUnit: false,
  };
  let sawCreateTaglessUnit = false;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const nextIndex = parseSignupSharedOption(args, index, state);
    if (nextIndex !== undefined) {
      index = nextIndex;
      continue;
    }
    switch (arg) {
      case "--user-id":
        input.userId = readValue(args, ++index, arg);
        break;
      case "--adsense-file":
        input.adsenseFiles.push(readValue(args, ++index, arg));
        break;
      case "--earnings-file":
        input.earningsFiles.push(readValue(args, ++index, arg));
        break;
      case "--create-tagless-unit":
        input.createTaglessUnit = parseCliBoolean(readValue(args, ++index, arg), arg);
        sawCreateTaglessUnit = true;
        break;
      default:
        throw new CliUsageError(arg.startsWith("-") ? `Unknown option: ${arg}` : `Unexpected argument: ${arg}`);
    }
  }

  if (!input.userId) throw new CliUsageError("signup documents requires --user-id.");
  if (input.adsenseFiles.length === 0) throw new CliUsageError("signup documents requires at least one --adsense-file.");
  if (input.earningsFiles.length === 0) throw new CliUsageError("signup documents requires at least one --earnings-file.");
  if (input.adsenseFiles.length > MAX_SIGNUP_UPLOAD_FILES_PER_FIELD) {
    throw new CliUsageError(`signup documents supports at most ${MAX_SIGNUP_UPLOAD_FILES_PER_FIELD} --adsense-file values.`);
  }
  if (input.earningsFiles.length > MAX_SIGNUP_UPLOAD_FILES_PER_FIELD) {
    throw new CliUsageError(`signup documents supports at most ${MAX_SIGNUP_UPLOAD_FILES_PER_FIELD} --earnings-file values.`);
  }
  if (!sawCreateTaglessUnit) throw new CliUsageError("signup documents requires --create-tagless-unit true|false.");
  return {
    kind: "signup-documents",
    input,
    options: state.options,
    format: state.format,
    outputPath: state.outputPath,
  };
}

interface SignupParseState {
  options: SulvoAccountApplicationOptions;
  format: "markdown" | "json";
  outputPath?: string;
}

function createSignupParseState(): SignupParseState {
  return {
    options: {},
    format: "markdown",
  };
}

function parseSignupSharedOption(args: string[], index: number, state: SignupParseState): number | undefined {
  const arg = args[index]!;
  switch (arg) {
    case "--help":
    case "-h":
      throw new CliUsageError("Use `publisher-revenue-audit help` to show signup command usage.");
    case "--json":
      state.format = "json";
      return index;
    case "--markdown":
      state.format = "markdown";
      return index;
    case "--out":
      state.outputPath = readValue(args, index + 1, arg);
      return index + 1;
    case "--signup-api-url":
      state.options.apiUrl = readValue(args, index + 1, arg);
      return index + 1;
    case "--signup-timeout-ms":
      state.options.timeoutMs = parseInteger(readValue(args, index + 1, arg), arg, 1_000, 120_000);
      return index + 1;
    default:
      return undefined;
  }
}

function isSignupCliCommand(command: CliCommand): command is Extract<CliCommand, { kind: `signup-${string}` }> {
  return command.kind.startsWith("signup-");
}

async function runSignupCliCommand(command: Extract<CliCommand, { kind: `signup-${string}` }>): Promise<SulvoSignupResult> {
  switch (command.kind) {
    case "signup-start":
      return startSulvoSignup(command.input, command.options);
    case "signup-create-account":
      return createSulvoSignupAccount(command.input, command.options);
    case "signup-company":
      return updateSulvoSignupCompany(command.input, command.options);
    case "signup-ads-txt":
      return getSulvoSignupAdsTxt(command.userId, command.options);
    case "signup-verify-ads-txt":
      return verifySulvoSignupAdsTxt(command.userId, command.options);
    case "signup-status":
      return getSulvoSignupStatus(command.userId, command.options);
    case "signup-documents":
      return submitSulvoSignupDocuments(command.input, command.options);
  }
}

function signupExitCode(status: SulvoSignupResult["status"]): number {
  if (status === "domain_unavailable" || status === "ads_txt_not_verified" || status === "auto_denied" || status === "status_unavailable") {
    return CLI_EXIT.partial;
  }
  return CLI_EXIT.success;
}

interface AdUnitParseState {
  apiKey?: string;
  clientOptions: SulvoClientOptions;
  format: "markdown" | "json";
  outputPath?: string;
}

function createAdUnitParseState(): AdUnitParseState {
  return { clientOptions: {}, format: "markdown" };
}

function parseAdUnitCommand(args: string[]): CliCommand {
  const step = args[0];
  const rest = args.slice(1);
  if (!step || step === "--help" || step === "-h") return { kind: "help" };
  switch (step) {
    case "create":
      return parseAdUnitCreateCommand(rest);
    case "interstitial":
    case "interstitial-units":
      return parseAdUnitBatchCommand("ad-unit-interstitial", rest);
    case "auto-sticky":
    case "auto-sticky-units":
      return parseAdUnitBatchCommand("ad-unit-auto-sticky", rest);
    case "delete":
      return parseAdUnitDeleteCommand(rest);
    default:
      throw new CliUsageError(`Unknown ad-unit command: ${step}`);
  }
}

function parseAdUnitCreateCommand(args: string[]): CliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createAdUnitParseState();
  const positionals: string[] = [];
  const size: SulvoAdUnitSize = {};
  let type: SulvoAdUnitType | undefined;
  let placement: number | undefined;
  let custom: string | undefined;
  let focusedAd = false;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const nextIndex = parseAdUnitSharedOption(args, index, state);
    if (nextIndex !== undefined) {
      index = nextIndex;
      continue;
    }
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    switch (arg) {
      case "--domain":
        positionals.push(readValue(args, ++index, arg));
        break;
      case "--type":
        type = parseAdUnitType(readValue(args, ++index, arg));
        break;
      case "--width":
        size.width = parsePositiveNumber(readValue(args, ++index, arg), arg);
        break;
      case "--height":
        size.height = parsePositiveNumber(readValue(args, ++index, arg), arg);
        break;
      case "--responsive":
        size.responsive = readValue(args, ++index, arg);
        break;
      case "--placement":
        placement = parseUnitInterval(readValue(args, ++index, arg), arg);
        break;
      case "--custom":
        custom = readValue(args, ++index, arg);
        break;
      case "--focused-ad":
        focusedAd = true;
        break;
      default:
        throw new CliUsageError(`Unknown option: ${arg}`);
    }
  }

  if (positionals.length !== 1) {
    throw new CliUsageError(positionals.length === 0 ? "ad-unit create requires a publisher domain." : "Only one publisher domain is supported.");
  }
  if (!type) throw new CliUsageError("ad-unit create requires --type.");
  const apiKey = finalizeAdUnitApiKey(state);

  const input: CreateSulvoAdUnitInput = { domain: positionals[0]!, type };
  if (size.width !== undefined || size.height !== undefined || size.responsive !== undefined) input.size = size;
  if (placement !== undefined) input.placement = placement;
  if (custom !== undefined) input.custom = custom;
  if (focusedAd) input.focusedAd = true;

  return { kind: "ad-unit-create", apiKey, clientOptions: state.clientOptions, input, format: state.format, outputPath: state.outputPath };
}

const BATCH_AD_UNIT_TYPES: Record<"ad-unit-interstitial" | "ad-unit-auto-sticky", readonly SulvoAdUnitType[]> = {
  "ad-unit-interstitial": ["interstitial_desktop", "interstitial_mobile"],
  "ad-unit-auto-sticky": ["sticky_display", "sticky_mobile"],
};

/** Validate --ad-type against the narrower set the batch tool accepts (the hosted tool's zod
 *  enum is stricter than the full ad-unit type list), so an out-of-set type is a clear usage
 *  error here rather than an opaque server-side validation failure. */
function parseBatchAdUnitType(kind: "ad-unit-interstitial" | "ad-unit-auto-sticky", value: string): SulvoAdUnitType {
  const allowed = BATCH_AD_UNIT_TYPES[kind];
  if (!(allowed as readonly string[]).includes(value)) {
    const label = kind === "ad-unit-interstitial" ? "interstitial" : "auto-sticky";
    throw new CliUsageError(`Invalid --ad-type for ${label}: ${value}. Expected one of: ${allowed.join(", ")}.`);
  }
  return value as SulvoAdUnitType;
}

function parseAdUnitBatchCommand(kind: "ad-unit-interstitial" | "ad-unit-auto-sticky", args: string[]): CliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createAdUnitParseState();
  const positionals: string[] = [];
  const adTypes: SulvoAdUnitType[] = [];

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const nextIndex = parseAdUnitSharedOption(args, index, state);
    if (nextIndex !== undefined) {
      index = nextIndex;
      continue;
    }
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    switch (arg) {
      case "--domain":
        positionals.push(readValue(args, ++index, arg));
        break;
      case "--ad-type":
        adTypes.push(parseBatchAdUnitType(kind, readValue(args, ++index, arg)));
        break;
      default:
        throw new CliUsageError(`Unknown option: ${arg}`);
    }
  }

  if (positionals.length !== 1) {
    throw new CliUsageError(positionals.length === 0 ? "ad-unit requires a publisher domain." : "Only one publisher domain is supported.");
  }
  if (adTypes.length === 0) throw new CliUsageError("Specify at least one --ad-type.");
  const apiKey = finalizeAdUnitApiKey(state);

  return {
    kind,
    apiKey,
    clientOptions: state.clientOptions,
    input: { domain: positionals[0]!, adTypes },
    format: state.format,
    outputPath: state.outputPath,
  };
}

// Resolve an id that may be supplied as a single positional OR a flag. Rejects an
// over-specified pair (positional + differing flag) and the multi-positional case
// consistently, so the ad-unit and advanced-report delete commands behave identically.
function resolveIdOrFlag(positionals: string[], flagValue: string | undefined, label: string, flagName: string): string {
  if (positionals.length > 1) throw new CliUsageError(`Only one ${label} is supported.`);
  const positional = positionals[0];
  if (positional !== undefined && flagValue !== undefined && positional !== flagValue) {
    throw new CliUsageError(`Conflicting ${label}: "${positional}" (positional) vs "${flagValue}" (${flagName}).`);
  }
  const id = flagValue ?? positional;
  if (id === undefined) throw new CliUsageError(`Missing ${label} (pass it positionally or with ${flagName}).`);
  return id;
}

function parseAdUnitDeleteCommand(args: string[]): CliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createAdUnitParseState();
  const positionals: string[] = [];
  let adIdFlag: string | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const nextIndex = parseAdUnitSharedOption(args, index, state);
    if (nextIndex !== undefined) {
      index = nextIndex;
      continue;
    }
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    if (arg === "--ad-id") {
      adIdFlag = readValue(args, ++index, arg);
      continue;
    }
    throw new CliUsageError(`Unknown option: ${arg}`);
  }

  const adId = resolveIdOrFlag(positionals, adIdFlag, "ad unit id", "--ad-id");
  const apiKey = finalizeAdUnitApiKey(state);

  return {
    kind: "ad-unit-delete",
    apiKey,
    clientOptions: state.clientOptions,
    adId,
    format: state.format,
    outputPath: state.outputPath,
  };
}

/** --api-url / --api-timeout-ms configured the direct Sulvo API call; authenticated commands
 *  now run server-side via the hosted MCP, so these flags are rejected with guidance. */
function rejectHostedApiOverride(flag: string): never {
  throw new CliUsageError(
    `${flag} is not supported for authenticated commands (they run server-side via the hosted MCP); set SULVO_MCP_URL to target a non-production endpoint.`,
  );
}

function parseAdUnitSharedOption(args: string[], index: number, state: AdUnitParseState): number | undefined {
  const arg = args[index]!;
  switch (arg) {
    case "--api-key":
      warnApiKeyArgUsage();
      state.apiKey = readValue(args, index + 1, arg);
      return index + 1;
    case "--api-key-env": {
      const envName = readValue(args, index + 1, arg);
      const envValue = process.env[envName];
      if (!envValue) throw new CliUsageError(`${arg} references an empty or missing environment variable: ${envName}`);
      state.apiKey = envValue;
      return index + 1;
    }
    case "--api-url":
    case "--api-timeout-ms":
      rejectHostedApiOverride(arg);
      return index + 1;
    case "--json":
      state.format = "json";
      return index;
    case "--markdown":
      state.format = "markdown";
      return index;
    case "--out":
      state.outputPath = readValue(args, index + 1, arg);
      return index + 1;
    default:
      return undefined;
  }
}

function finalizeAdUnitApiKey(state: AdUnitParseState): string {
  return finalizeWriteApiKey(state.apiKey, "ad-unit");
}

// Resolve the write-scoped API key for a write command: an explicit --api-key /
// --api-key-env wins, otherwise SULVO_API_KEY from the environment. The key must
// carry the relevant write scope (inventory:write / reports:write); the backend
// enforces scope + ownership.
function finalizeWriteApiKey(apiKey: string | undefined, commandLabel: string): string {
  const key = resolveSulvoApiKey(apiKey);
  if (!key) {
    throw new CliUsageError(
      `${commandLabel} commands require a write-scoped API key: pass --api-key-env ENV (preferred) or --api-key, or set SULVO_API_KEY.`,
    );
  }
  return key;
}

function parseAdUnitType(value: string): SulvoAdUnitType {
  if (!(SULVO_AD_UNIT_TYPES as readonly string[]).includes(value)) {
    throw new CliUsageError(`Invalid ad unit type: ${value}. Expected one of: ${SULVO_AD_UNIT_TYPES.join(", ")}.`);
  }
  return value as SulvoAdUnitType;
}

function isAdUnitCliCommand(command: CliCommand): command is Extract<CliCommand, { kind: `ad-unit-${string}` }> {
  return command.kind.startsWith("ad-unit-");
}

// ---- Hosted brain (authenticated commands) ----------------------------------
//
// ad-unit* and report* commands run server-side: the CLI maps the parsed command to the
// matching MCP tool, sends the Sulvo key as a bearer to the hosted endpoint, and prints
// the tool's formatted output. (audit + signup stay client-side / keyless.)

const DEFAULT_MCP_URL = "https://publisher-revenue-audit.sulvo.com/mcp";

function hostedMcpUrl(): string {
  const raw = process.env.SULVO_MCP_URL?.trim() || DEFAULT_MCP_URL;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new CliUsageError(`Invalid SULVO_MCP_URL: ${raw}`);
  }
  // Never transmit the Sulvo key as a bearer over cleartext to an arbitrary host (mirrors
  // the Sulvo API base-URL guard): require https outside loopback.
  if (parsed.protocol !== "https:" && !isLoopbackHttp(parsed)) {
    throw new CliUsageError("SULVO_MCP_URL must use https:// (except http://localhost).");
  }
  return parsed.toString();
}

/** Drop undefined fields so optional args are omitted rather than sent as null/undefined. */
function compactArgs(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

interface MappedTool {
  toolName: string;
  apiKey: string;
  args: Record<string, unknown>;
}

/** Map a parsed authenticated command to its hosted MCP tool name + arguments + bearer key. */
export function mapCommandToTool(command: Extract<CliCommand, { kind: `ad-unit-${string}` | `report-${string}` }>): MappedTool {
  switch (command.kind) {
    case "ad-unit-create":
      return { toolName: "create_sulvo_ad_unit", apiKey: command.apiKey, args: compactArgs({ ...command.input, outputFormat: command.format }) };
    case "ad-unit-interstitial":
      return { toolName: "create_sulvo_interstitial_units", apiKey: command.apiKey, args: compactArgs({ ...command.input, outputFormat: command.format }) };
    case "ad-unit-auto-sticky":
      return { toolName: "create_sulvo_auto_sticky_units", apiKey: command.apiKey, args: compactArgs({ ...command.input, outputFormat: command.format }) };
    case "ad-unit-delete":
      return { toolName: "delete_sulvo_ad_unit", apiKey: command.apiKey, args: { adId: command.adId } };
    case "report-read":
      return {
        toolName: "get_sulvo_report",
        apiKey: resolveSulvoApiKey(command.readOptions.apiKey),
        args: compactArgs({
          reportType: command.reportType,
          ...command.query,
          directBidder: command.directBidder,
          outputFormat: command.format,
        }),
      };
    case "report-advanced-list":
      return { toolName: "list_sulvo_advanced_reports", apiKey: command.apiKey, args: { outputFormat: command.format } };
    case "report-advanced-create":
      return { toolName: "save_sulvo_advanced_report", apiKey: command.apiKey, args: compactArgs({ ...command.input, outputFormat: command.format }) };
    case "report-advanced-delete":
      return { toolName: "delete_sulvo_advanced_report", apiKey: command.apiKey, args: { reportId: command.reportId } };
  }
}

/** Connect to the hosted MCP brain with the Sulvo key as a bearer, call one tool, return its text. */
async function callHostedTool(
  toolName: string,
  args: Record<string, unknown>,
  apiKey: string,
): Promise<{ text: string; isError: boolean }> {
  const transport = new StreamableHTTPClientTransport(new URL(hostedMcpUrl()), {
    requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
  });
  const client = new Client({ name: "publisher-revenue-audit-cli", version: PACKAGE_VERSION }, { capabilities: {} });
  try {
    await client.connect(transport);
    const result = await client.callTool({ name: toolName, arguments: args });
    const content = Array.isArray(result.content) ? (result.content as Array<{ type: string; text?: string }>) : [];
    const text = content
      .filter((part) => part.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("\n");
    return { text, isError: result.isError === true };
  } finally {
    await client.close().catch(() => {});
  }
}

export type HostedToolCaller = (
  toolName: string,
  args: Record<string, unknown>,
  apiKey: string,
) => Promise<{ text: string; isError: boolean }>;

export async function runHostedCommand(
  command: Extract<CliCommand, { kind: `ad-unit-${string}` | `report-${string}` }>,
  call: HostedToolCaller = callHostedTool,
): Promise<number> {
  const mapped = mapCommandToTool(command);
  if (!mapped.apiKey) {
    await writeToStderr(
      "Error: this command requires an API key: pass --api-key-env ENV (preferred) or --api-key, or set SULVO_API_KEY.\n",
    );
    return CLI_EXIT.usage;
  }
  let result: { text: string; isError: boolean };
  try {
    result = await call(mapped.toolName, mapped.args, mapped.apiKey);
  } catch (error) {
    // A bad SULVO_MCP_URL is a usage error (64); a transport/protocol failure (e.g. 401 from
    // a bad/expired key, or the network) is a fetch failure (3).
    const message = error instanceof Error ? error.message : String(error);
    await writeToStderr(`Error: ${message}\n`);
    return error instanceof CliUsageError ? CLI_EXIT.usage : CLI_EXIT.failed;
  }
  if (result.isError) {
    await writeToStderr(`Error: ${result.text}\n`);
    // Preserve the old exit mapping as closely as the hosted error text allows:
    //  - the not-yet-approved gate -> partial (2)
    //  - input/usage problems (the SDK's zod "Input validation error" or a server-side
    //    usage validation) -> usage (64)
    //  - anything else -> failed (3)
    if (/upgrade|approv/i.test(result.text)) return CLI_EXIT.partial;
    if (/^input validation error|requires? at least|requires? a valid|expected one of|must be a valid/i.test(result.text)) {
      return CLI_EXIT.usage;
    }
    return CLI_EXIT.failed;
  }
  await writeOutput(result.text, command.outputPath);
  return CLI_EXIT.success;
}

const READ_REPORT_ALIASES: Record<string, SulvoReadReportType> = {
  "by-date": "by-date",
  "by-date-and-ad-unit": "by-date-and-ad-unit",
  "by-domain-and-ad-unit": "by-domain-and-ad-unit",
  "bot-filtering": "bot-filtering",
  "bot-scores": "bot-scores",
  "invalid-activity": "invalid-activity",
  "direct-bidder": "direct-bidder-analysis",
  "direct-bidder-analysis": "direct-bidder-analysis",
  "ad-units": "ad-units-by-domain",
  "ad-units-by-domain": "ad-units-by-domain",
};

interface ReportCredState {
  apiKey?: string;
  clientOptions: SulvoClientOptions;
  format: "markdown" | "json" | "csv";
  outputPath?: string;
}

function createReportCredState(): ReportCredState {
  return { clientOptions: {}, format: "markdown" };
}

function parseReportCommand(args: string[]): CliCommand {
  const step = args[0];
  const rest = args.slice(1);
  if (!step || step === "--help" || step === "-h") return { kind: "help" };
  if (step === "advanced") return parseReportAdvancedCommand(rest);
  const reportType = READ_REPORT_ALIASES[step];
  if (!reportType) {
    throw new CliUsageError(`Unknown report: ${step}. Expected one of: ${Object.keys(READ_REPORT_ALIASES).join(", ")}, or 'advanced'.`);
  }
  return parseReportReadCommand(reportType, rest);
}

function parseReportReadCommand(reportType: SulvoReadReportType, args: string[]): CliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const query: SulvoReportQuery = {};
  const readOptions: SulvoReportReadOptions = {};
  const adRoots: string[] = [];
  const domains: string[] = [];
  const positionals: string[] = [];
  let format: "markdown" | "json" | "csv" = "markdown";
  let outputPath: string | undefined;
  let directBidder: string | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    switch (arg) {
      case "--start":
        query.start = readValue(args, ++index, arg);
        break;
      case "--end":
        query.end = readValue(args, ++index, arg);
        break;
      case "--domain":
        domains.push(readValue(args, ++index, arg));
        break;
      case "--ad-root":
        adRoots.push(readValue(args, ++index, arg));
        break;
      case "--ad-provider":
        query.adProvider = readValue(args, ++index, arg);
        break;
      case "--direct-bidder":
        directBidder = readValue(args, ++index, arg);
        break;
      case "--api-key":
        warnApiKeyArgUsage();
        readOptions.apiKey = readValue(args, ++index, arg);
        break;
      case "--api-key-env": {
        const envName = readValue(args, ++index, arg);
        const envValue = process.env[envName];
        if (!envValue) throw new CliUsageError(`${arg} references an empty or missing environment variable: ${envName}`);
        readOptions.apiKey = envValue;
        break;
      }
      case "--api-url":
      case "--api-timeout-ms":
        rejectHostedApiOverride(arg);
        break;
      case "--json":
        format = "json";
        break;
      case "--markdown":
        format = "markdown";
        break;
      case "--csv":
        format = "csv";
        break;
      case "--out":
        outputPath = readValue(args, ++index, arg);
        break;
      default:
        throw new CliUsageError(`Unknown option: ${arg}`);
    }
  }
  if (adRoots.length) query.adRoots = adRoots;
  if (domains.length) query.domains = domains;

  if (reportType === "direct-bidder-analysis") {
    // The bidder comes from --direct-bidder OR a single positional, never both and
    // never with extras — match the strictness the other report types already apply
    // so a fat-fingered second bidder is rejected instead of silently dropped.
    const allowedPositionals = directBidder ? 0 : 1;
    if (positionals.length > allowedPositionals) {
      throw new CliUsageError(`Unexpected argument: ${positionals[allowedPositionals]}`);
    }
    directBidder = directBidder ?? positionals[0];
    if (!directBidder) throw new CliUsageError("report direct-bidder requires a bidder name (positional or --direct-bidder).");
  } else if (positionals.length > 0) {
    throw new CliUsageError(`Unexpected argument: ${positionals[0]}`);
  }

  return { kind: "report-read", reportType, query, directBidder, readOptions, format, outputPath };
}

function parseReportAdvancedCommand(args: string[]): CliCommand {
  const step = args[0];
  const rest = args.slice(1);
  if (!step || step === "--help" || step === "-h") return { kind: "help" };
  switch (step) {
    case "list":
      return parseAdvancedListCommand(rest);
    case "create":
      return parseAdvancedCreateCommand(rest);
    case "delete":
      return parseAdvancedDeleteCommand(rest);
    default:
      throw new CliUsageError(`Unknown report advanced command: ${step}. Expected list, create, or delete.`);
  }
}

function parseAdvancedListCommand(args: string[]): CliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createReportCredState();
  for (let index = 0; index < args.length; index += 1) {
    const nextIndex = parseReportCredOption(args, index, state);
    if (nextIndex === undefined) throw new CliUsageError(`Unknown option: ${args[index]}`);
    index = nextIndex;
  }
  return {
    kind: "report-advanced-list",
    apiKey: finalizeReportApiKey(state),
    clientOptions: state.clientOptions,
    format: state.format,
    outputPath: state.outputPath,
  };
}

function parseAdvancedCreateCommand(args: string[]): CliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createReportCredState();
  const input: Partial<SaveAdvancedReportInput> = {};
  const adRoots: string[] = [];
  const domains: string[] = [];
  const dimensions: SulvoReportDimension[] = [];
  const utms: string[] = [];
  let immediateSet = false;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const nextIndex = parseReportCredOption(args, index, state);
    if (nextIndex !== undefined) {
      index = nextIndex;
      continue;
    }
    switch (arg) {
      case "--report-type":
        input.reportType = parseAdvancedReportType(readValue(args, ++index, arg));
        break;
      case "--to-address":
        input.toAddress = readValue(args, ++index, arg);
        break;
      case "--immediate":
        input.immediateRun = true;
        immediateSet = true;
        break;
      case "--schedule":
        input.immediateRun = false;
        immediateSet = true;
        break;
      case "--start":
        input.start = readValue(args, ++index, arg);
        break;
      case "--end":
        input.end = readValue(args, ++index, arg);
        break;
      case "--domain":
        domains.push(readValue(args, ++index, arg));
        break;
      case "--ad-root":
        adRoots.push(readValue(args, ++index, arg));
        break;
      case "--dimension":
        dimensions.push(parseReportDimension(readValue(args, ++index, arg)));
        break;
      case "--utm":
        utms.push(readValue(args, ++index, arg));
        break;
      case "--utm-hourly":
        input.utmHourlyBreakdown = true;
        break;
      case "--frequency":
        input.frequency = parseReportFrequency(readValue(args, ++index, arg));
        break;
      case "--timezone":
        input.timeZone = readValue(args, ++index, arg);
        break;
      case "--name":
        input.name = readValue(args, ++index, arg);
        break;
      case "--report-id":
        input.reportId = readValue(args, ++index, arg);
        break;
      default:
        throw new CliUsageError(`Unknown option: ${arg}`);
    }
  }

  if (!input.reportType) throw new CliUsageError("report advanced create requires --report-type (adUnit, dimensions, or customData).");
  if (!input.toAddress) throw new CliUsageError("report advanced create requires --to-address (delivery email).");
  if (!immediateSet) throw new CliUsageError("report advanced create requires --immediate or --schedule.");
  const apiKey = finalizeReportApiKey(state);

  if (adRoots.length) input.adRoots = adRoots;
  if (domains.length) input.domains = domains;
  if (dimensions.length) input.dimensions = dimensions;
  if (utms.length) input.utms = utms;

  return {
    kind: "report-advanced-create",
    apiKey,
    clientOptions: state.clientOptions,
    input: input as SaveAdvancedReportInput,
    format: state.format,
    outputPath: state.outputPath,
  };
}

function parseAdvancedDeleteCommand(args: string[]): CliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createReportCredState();
  const positionals: string[] = [];
  let reportIdFlag: string | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const nextIndex = parseReportCredOption(args, index, state);
    if (nextIndex !== undefined) {
      index = nextIndex;
      continue;
    }
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    if (arg === "--report-id") reportIdFlag = readValue(args, ++index, arg);
    else throw new CliUsageError(`Unknown option: ${arg}`);
  }

  const reportId = resolveIdOrFlag(positionals, reportIdFlag, "report id", "--report-id");
  return {
    kind: "report-advanced-delete",
    apiKey: finalizeReportApiKey(state),
    clientOptions: state.clientOptions,
    reportId,
    format: state.format,
    outputPath: state.outputPath,
  };
}

function parseReportCredOption(args: string[], index: number, state: ReportCredState): number | undefined {
  const arg = args[index]!;
  switch (arg) {
    case "--api-key":
      warnApiKeyArgUsage();
      state.apiKey = readValue(args, index + 1, arg);
      return index + 1;
    case "--api-key-env": {
      const envName = readValue(args, index + 1, arg);
      const envValue = process.env[envName];
      if (!envValue) throw new CliUsageError(`${arg} references an empty or missing environment variable: ${envName}`);
      state.apiKey = envValue;
      return index + 1;
    }
    case "--api-url":
    case "--api-timeout-ms":
      rejectHostedApiOverride(arg);
      return index + 1;
    case "--json":
      state.format = "json";
      return index;
    case "--markdown":
      state.format = "markdown";
      return index;
    case "--csv":
      state.format = "csv";
      return index;
    case "--out":
      state.outputPath = readValue(args, index + 1, arg);
      return index + 1;
    default:
      return undefined;
  }
}

function finalizeReportApiKey(state: ReportCredState): string {
  return finalizeWriteApiKey(state.apiKey, "report advanced");
}

function parseAdvancedReportType(value: string): SulvoAdvancedReportType {
  if (!(SULVO_ADVANCED_REPORT_TYPES as readonly string[]).includes(value)) {
    throw new CliUsageError(`Invalid --report-type: ${value}. Expected one of: ${SULVO_ADVANCED_REPORT_TYPES.join(", ")}.`);
  }
  return value as SulvoAdvancedReportType;
}

function parseReportDimension(value: string): SulvoReportDimension {
  if (!(SULVO_REPORT_DIMENSIONS as readonly string[]).includes(value)) {
    throw new CliUsageError(`Invalid --dimension: ${value}. Expected one of: ${SULVO_REPORT_DIMENSIONS.join(", ")}.`);
  }
  return value as SulvoReportDimension;
}

function parseReportFrequency(value: string): SulvoReportFrequency {
  if (!(SULVO_REPORT_FREQUENCIES as readonly string[]).includes(value)) {
    throw new CliUsageError(`Invalid --frequency: ${value}. Expected one of: ${SULVO_REPORT_FREQUENCIES.join(", ")}.`);
  }
  return value as SulvoReportFrequency;
}

function isReportCliCommand(command: CliCommand): command is Extract<CliCommand, { kind: `report-${string}` }> {
  return command.kind.startsWith("report-");
}

function parseBenchmarksCommand(args: string[]): CliCommand {
  let vertical: PublisherVertical = "other";
  let format: "markdown" | "json" = "markdown";
  let outputPath: string | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    switch (arg) {
      case "--help":
      case "-h":
        return { kind: "help" };
      case "--vertical": {
        const value = readValue(args, ++index, arg);
        if (!isPublisherVertical(value)) throw new CliUsageError(`Invalid vertical: ${value}`);
        vertical = value;
        break;
      }
      case "--json":
        format = "json";
        break;
      case "--markdown":
        format = "markdown";
        break;
      case "--format": {
        const value = readValue(args, ++index, arg);
        if (value !== "markdown" && value !== "json") {
          throw new CliUsageError("Benchmarks support --format markdown or --format json.");
        }
        format = value;
        break;
      }
      case "--out":
        outputPath = readValue(args, ++index, arg);
        break;
      default:
        throw new CliUsageError(arg.startsWith("-") ? `Unknown option: ${arg}` : `Unexpected argument: ${arg}`);
    }
  }

  return { kind: "benchmarks", vertical, format, outputPath };
}

function parseSharedOutputFlags(args: string[]): { outputPath?: string; help?: boolean } {
  let outputPath: string | undefined;
  let wantsHelp = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    switch (arg) {
      case "--help":
      case "-h":
        wantsHelp = true;
        break;
      case "--out":
        outputPath = readValue(args, ++index, arg);
        break;
      default:
        throw new CliUsageError(arg.startsWith("-") ? `Unknown option: ${arg}` : `Unexpected argument: ${arg}`);
    }
  }
  if (wantsHelp) return { help: true };
  return { outputPath };
}

function hasHelpFlag(args: string[]): boolean {
  return args.some((arg) => arg === "--help" || arg === "-h");
}

function signupStepName(kind: "signup-ads-txt" | "signup-verify-ads-txt" | "signup-status"): string {
  if (kind === "signup-ads-txt") return "ads-txt";
  if (kind === "signup-verify-ads-txt") return "verify-ads-txt";
  return "status";
}

function expandEqualsArgs(argv: string[]): string[] {
  const expanded: string[] = [];
  for (const arg of argv) {
    if (/^--[^=]+=/.test(arg)) {
      const index = arg.indexOf("=");
      const flag = arg.slice(0, index);
      const value = arg.slice(index + 1);
      if (BOOLEAN_ASSIGNMENT_FLAGS.has(flag) && /^(true|false)$/i.test(value)) {
        expanded.push(`${flag}=${value.toLowerCase()}`);
      } else {
        expanded.push(flag, value);
      }
    } else {
      expanded.push(arg);
    }
  }
  return expanded;
}

const BOOLEAN_ASSIGNMENT_FLAGS = new Set([
  "--remote",
  "--local",
  "--browser",
  "--enable-browser",
  "--pagespeed",
  "--enable-pagespeed",
  "--screenshots",
  "--include-screenshots",
  "--include-evidence",
  "--no-evidence",
  "--white-label",
  "--compact",
]);

function parseBooleanAssignment(arg: string): { flag: string; value: boolean } | undefined {
  const match = arg.match(/^(--[a-z0-9-]+)=(true|false)$/i);
  if (!match || !BOOLEAN_ASSIGNMENT_FLAGS.has(match[1]!)) return undefined;
  return { flag: match[1]!, value: match[2]!.toLowerCase() === "true" };
}

function readValue(args: string[], index: number, flag: string): string {
  const value = args[index];
  // Treat the next token as "missing" only when it is itself a long-form option
  // (`--flag`); single-dash values such as a password "-secret" or a negative
  // number "-5" are accepted (and later range-validated where applicable).
  if (!value || value.startsWith("--")) throw new CliUsageError(`${flag} requires a value.`);
  return value;
}

function parseFormat(value: string): RevenueAuditFormat {
  if (value === "markdown" || value === "json" || value === "markdown_and_json") return value;
  if (value === "markdown-and-json") return "markdown_and_json";
  throw new CliUsageError(`Invalid format: ${value}`);
}

function parseEnum<T extends string>(value: string, flag: string, allowed: readonly T[]): T {
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new CliUsageError(`${flag} must be one of: ${allowed.join(", ")}.`);
}

function parseInteger(value: string, flag: string, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new CliUsageError(`${flag} must be an integer from ${min} to ${max}.`);
  }
  return parsed;
}

function parsePositiveNumber(value: string, flag: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new CliUsageError(`${flag} must be a positive number.`);
  return parsed;
}

function parseNonNegativeNumber(value: string, flag: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new CliUsageError(`${flag} must be a non-negative number.`);
  return parsed;
}

function parsePercentage(value: string, flag: string): number {
  const parsed = parseNonNegativeNumber(value, flag);
  if (parsed > 100) throw new CliUsageError(`${flag} must be between 0 and 100.`);
  return parsed;
}

// 0–1 weight. Matches the backend's create-ad schema (Joi.number().min(0).max(1))
// and the MCP placement bound, so the CLI no longer forwards out-of-range values.
function parseUnitInterval(value: string, flag: string): number {
  const parsed = parseNonNegativeNumber(value, flag);
  if (parsed > 1) throw new CliUsageError(`${flag} must be between 0 and 1.`);
  return parsed;
}

function parseCliBoolean(value: string, flag: string): boolean {
  const normalized = value.toLowerCase();
  if (["true", "yes", "1"].includes(normalized)) return true;
  if (["false", "no", "0"].includes(normalized)) return false;
  throw new CliUsageError(`${flag} must be true or false.`);
}

function parseVertical(value: string): PublisherVertical {
  if (!isPublisherVertical(value)) throw new CliUsageError(`Invalid vertical: ${value}`);
  return value;
}

async function writeOutput(value: string, outputPath?: string): Promise<void> {
  const text = value.endsWith("\n") ? value : `${value}\n`;
  if (!outputPath) {
    process.stdout.write(text);
    return;
  }
  const resolved = path.resolve(outputPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, text, "utf8");
}

async function writeToStderr(value: string): Promise<void> {
  process.stderr.write(value);
}

// A key passed as --api-key <value> is visible in the process table (ps,
// /proc/<pid>/cmdline, Task Manager) and persists in shell history. Warn once and
// steer the user to --api-key-env, which never puts the secret on the command line.
let warnedApiKeyArgUsage = false;
function warnApiKeyArgUsage(): void {
  if (warnedApiKeyArgUsage) return;
  warnedApiKeyArgUsage = true;
  process.stderr.write(
    "warning: --api-key exposes the key in the process table and shell history; prefer --api-key-env ENV (or SULVO_API_KEY).\n",
  );
}

export function usageText(): string {
  return [
    "Publisher Revenue Audit CLI",
    "",
    "Usage:",
    "  publisher-revenue-audit <domain> [options]",
    "  publisher-revenue-audit audit <domain> [options]",
    "  publisher-revenue-audit apply <domain> --email person@example.com [options]",
    "  publisher-revenue-audit signup start <domain> --email person@example.com [--monthly-pageviews 100000]",
    "  publisher-revenue-audit onboarding <start|status|connect-provider|import-units|save-plan|map-backup|installation|preflight|verify-ownership|submit|rollback|smoke> ...",
    "  publisher-revenue-audit signup create-account <domain> --email person@example.com --first-name Jane --last-name Doe --password-env SULVO_SIGNUP_PASSWORD --monthly-pageviews 100000",
    "  publisher-revenue-audit signup company --user-id value [company options]",
    "  publisher-revenue-audit signup ads-txt --user-id value",
    "  publisher-revenue-audit signup verify-ads-txt --user-id value",
    "  publisher-revenue-audit signup status --user-id value",
    "  publisher-revenue-audit signup documents --user-id value --adsense-file path --earnings-file path --create-tagless-unit true|false",
    "  publisher-revenue-audit ad-unit create <domain> --type display --width 300 --height 250 --api-key-env SULVO_API_KEY",
    "  publisher-revenue-audit issues https <domain> [--json|--csv|--markdown]",
    "  publisher-revenue-audit issues crawler <domain> [--json|--csv|--markdown]",
    "  publisher-revenue-audit issues agentic <domain> [--json|--csv|--markdown]",
    "  publisher-revenue-audit agentic <domain> [--json|--csv|--markdown]",
    "  publisher-revenue-audit checklist [--out path]",
    "  publisher-revenue-audit benchmarks [--vertical other] [--json]",
    "",
    "Output:",
    "  --format markdown|json|markdown_and_json",
    "  --json                 Alias for --format json",
    "  --markdown             Alias for --format markdown",
    "  --markdown-and-json    Alias for --format markdown_and_json",
    "  --compact              Compact JSON for agent use",
    "  --out path             Write output to a file instead of stdout",
    "",
    "Execution:",
    "  --remote               Force the hosted Sulvo backend",
    "  --local                Force the private local audit engine when present",
    "  --api-url url          Hosted Sulvo audit endpoint (or SULVO_AUDIT_API_URL)",
    "  --api-timeout-ms value Remote request timeout from 1000 to 600000",
    "",
    "Sulvo account application:",
    "  apply <domain> --email value",
    "  signup start <domain> --email value [--monthly-pageviews value]",
    "  signup create-account <domain> --email value --first-name value --last-name value --password-env ENV --monthly-pageviews value",
    "  signup company --user-id value [--website domain] [--country value] [--monthly-ad-revenue value]",
    "  signup ads-txt --user-id value",
    "  signup verify-ads-txt --user-id value",
    "  signup status --user-id value",
    "  signup documents --user-id value --adsense-file path --earnings-file path --create-tagless-unit true|false",
    "  --signup-api-url url   Signup API base URL for staging/testing",
    "  --signup-timeout-ms value",
    "",
    "Sulvo ad units (authenticated; for approved accounts):",
    "  ad-unit create <domain> --type <type> [--width N --height N | --responsive responsive_all] [--placement N] [--custom name] [--focused-ad]",
    "  ad-unit interstitial <domain> --ad-type interstitial_desktop --ad-type interstitial_mobile",
    "  ad-unit auto-sticky <domain> --ad-type sticky_display --ad-type sticky_mobile",
    "  ad-unit delete <adId>",
    "  --api-key-env ENV      Read a write-scoped API key (inventory:write) from this env var (preferred over --api-key)",
    "  --api-key value        Write-scoped API key (or set SULVO_API_KEY); owners mint it in the Sulvo dashboard",
    "  (authenticated commands run server-side via the hosted MCP; set SULVO_MCP_URL to target a non-production endpoint)",
    `  types: ${SULVO_AD_UNIT_TYPES.join(", ")}`,
    "",
    "Sulvo reports:",
    "  report <type> [--start YYYY-MM-DD --end YYYY-MM-DD] [--domain d]... [--ad-root r]... [--ad-provider p] [--json|--csv]",
    `  read report types: ${SULVO_READ_REPORT_TYPES.join(", ")}`,
    "  report direct-bidder <bidder> --start ... --end ...",
    "  all report access uses one API key: --api-key-env ENV (or SULVO_API_KEY), self-service from the Sulvo dashboard",
    "  report advanced list --api-key-env SULVO_API_KEY",
    "  report advanced create --report-type adUnit|dimensions|customData --to-address you@example.com (--immediate | --schedule --frequency daily) [--start --end] [--domain d]... [--ad-root r]... [--dimension country|device|os]... [--utm name]... [--name title] [--timezone tz] --api-key-env SULVO_API_KEY",
    "  report advanced delete <reportId> --api-key-env SULVO_API_KEY",
    "  (advanced-report writes need a key with reports:write; the list/read need reports:read)",
    "",
    "Audit options:",
    "  --vertical news|sports|entertainment|technology|education|gaming|other",
    "  --max-pages 1-5",
    "  --concurrency 1-5",
    "  --browser              Enable Playwright browser diagnostics",
    "  --pagespeed            Enable PageSpeed/Core Web Vitals diagnostics",
    "  --screenshots          Save screenshots when browser diagnostics run",
    "  --no-evidence          Redact structured evidence snippets",
    "  --white-label",
    "  --partner-id value",
    "",
    "Metrics:",
    "  --average-cpm value",
    "  --monthly-pageviews value",
    "  --monthly-sessions value",
    "  --pageviews-per-session value",
    "  --impressions-per-pageview value",
    "  --impressions-per-session value",
    "  --fill-rate 0-100",
    "  --viewability 0-100",
    "  --revenue-per-session value",
    "",
    "Exit codes:",
    "  0 completed, 2 partial, 3 failed target validation/fetch, 4 runtime error, 64 usage error",
  ].join("\n");
}

const isMain = process.argv[1] ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false;
if (isMain) {
  process.exitCode = await runCli();
}
