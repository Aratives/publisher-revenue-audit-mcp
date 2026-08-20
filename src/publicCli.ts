#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildAdFixerLaunch,
  formatAdFixerAdsTxtVerification,
  formatAdFixerDeploymentPlan,
  formatAdFixerLaunch,
  planAdFixerDeployment,
  selectedUnitsFromJson,
  verifyAdFixerAdsTxt,
} from "./adFixer/workflow.js";
import { formatAgenticReadinessReport } from "./agentic/output.js";
import { runAgenticReadinessAudit } from "./agentic/runAgenticAudit.js";
import { formatRevenueAuditReport } from "./audit/output.js";
import { executePublisherRevenueAudit } from "./client/auditExecutor.js";
import {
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
import type { AuditExecutionOptions } from "./client/auditExecutor.js";
import type { AgenticReadinessOptions, AgenticReadinessReport } from "./agentic/types.js";
import type { RevenueAuditInput as RuntimeRevenueAuditInput, RevenueAuditReport } from "./audit/types.js";
import type { RevenueAuditFormat, RevenueAuditInput } from "./publicTypes.js";
import type {
  SulvoAccountApplicationInput,
  SulvoAccountApplicationOptions,
  SulvoAccountApplicationResult,
  SulvoSignupCompanyInput,
  SulvoSignupCreateAccountInput,
  SulvoSignupDocumentsInput,
  SulvoSignupResult,
  SulvoSignupStartInput,
} from "./signup/accountApplication.js";

export const PUBLIC_CLI_EXIT = {
  success: 0,
  partial: 2,
  failed: 3,
  runtimeError: 4,
  usage: 64,
} as const;

type SignupFormat = "markdown" | "json";

type PublicCliCommand =
  | { kind: "help" }
  | {
      kind: "audit";
      input: RevenueAuditInput;
      execution: AuditExecutionOptions;
      format: RevenueAuditFormat;
      compact: boolean;
      outputPath?: string;
    }
  | {
      kind: "agentic-readiness";
      domain: string;
      options: AgenticReadinessOptions;
      format: RevenueAuditFormat;
      compact: boolean;
      outputPath?: string;
    }
  | {
      kind: "apply";
      input: SulvoAccountApplicationInput;
      options: SulvoAccountApplicationOptions;
      format: SignupFormat;
      outputPath?: string;
    }
  | {
      kind: "signup-start";
      input: SulvoSignupStartInput;
      options: SulvoAccountApplicationOptions;
      format: SignupFormat;
      outputPath?: string;
    }
  | {
      kind: "signup-create-account";
      input: SulvoSignupCreateAccountInput;
      options: SulvoAccountApplicationOptions;
      format: SignupFormat;
      outputPath?: string;
    }
  | {
      kind: "signup-company";
      input: SulvoSignupCompanyInput;
      options: SulvoAccountApplicationOptions;
      format: SignupFormat;
      outputPath?: string;
    }
  | {
      kind: "signup-ads-txt" | "signup-verify-ads-txt" | "signup-status";
      userId: string;
      options: SulvoAccountApplicationOptions;
      format: SignupFormat;
      outputPath?: string;
    }
  | {
      kind: "signup-documents";
      input: SulvoSignupDocumentsInput;
      options: SulvoAccountApplicationOptions;
      format: SignupFormat;
      outputPath?: string;
    }
  | {
      kind: "ad-fixer-launch";
      domain: string;
      visualizerUrl?: string;
      viewport?: "desktop" | "wide" | "mobile";
      autoRender?: boolean;
      format: SignupFormat;
      outputPath?: string;
    }
  | {
      kind: "ad-fixer-plan";
      domain: string;
      selectionFile?: string;
      adsTxtFile?: string;
      customerId?: string;
      siteManagementConnected: boolean;
      visualizerUrl?: string;
      viewport?: "desktop" | "wide" | "mobile";
      autoRender?: boolean;
      format: SignupFormat;
      outputPath?: string;
    }
  | {
      kind: "ad-fixer-verify-ads-txt";
      adsTxtFile: string;
      customerId?: string;
      format: SignupFormat;
      outputPath?: string;
    };

class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

export async function runPublicCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  try {
    const command = parsePublicCliArgs(argv);
    if (command.kind === "help") {
      await writeToStdout(publicUsageText());
      return PUBLIC_CLI_EXIT.success;
    }
    if (command.kind === "audit") {
      const report = await executePublisherRevenueAudit(publicAuditInput(command.input), {
        ...command.execution,
        mode: "remote",
      });
      await writeOutput(formatRevenueAuditReport(report, command.format, { compact: command.compact }), command.outputPath);
      return exitForAuditReport(report);
    }
    if (isAdFixerCommand(command)) {
      await writeOutput(await renderAdFixerCommand(command), command.outputPath);
      return PUBLIC_CLI_EXIT.success;
    }

    const result = await runSignupCommand(command);
    const text =
      command.kind === "apply"
        ? formatSulvoAccountApplicationResult(result as SulvoAccountApplicationResult, command.format)
        : formatSulvoSignupResult(result as SulvoSignupResult, command.format);
    await writeOutput(text, command.outputPath);
    return exitForSignupResult(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof CliUsageError) {
      await writeToStderr(`Error: ${message}\n\n${publicUsageText()}`);
      return PUBLIC_CLI_EXIT.usage;
    }
    await writeToStderr(`Error: ${message}\n`);
    return PUBLIC_CLI_EXIT.runtimeError;
  }
}

export function parsePublicCliArgs(argv: string[]): PublicCliCommand {
  if (argv.length === 0 || hasHelpFlag(argv)) return { kind: "help" };
  const [command, ...rest] = argv;
  switch (command) {
    case "audit":
      return parseAuditCommand(rest);
    case "apply":
      return parseApplyCommand(rest);
    case "signup":
      return parseSignupCommand(rest);
    case "ad-fixer":
      return parseAdFixerCommand(rest);
    case "checklist":
    case "benchmarks":
    case "ad-unit":
    case "ad-units":
    case "report":
      throw new CliUsageError(`${command} is not part of the public package.`);
    default:
      if (command?.startsWith("-")) throw new CliUsageError(`Unknown option: ${command}`);
      return parseAuditCommand(argv);
  }
}

function parseAuditCommand(args: string[]): PublicCliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const positionals: string[] = [];
  const options: RevenueAuditInput["options"] = {};
  const execution: AuditExecutionOptions = {};
  let format: RevenueAuditFormat = "markdown";
  let compact = false;
  let outputPath: string | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    switch (arg) {
      case "--domain":
        positionals.push(readValue(args, ++index, arg));
        break;
      case "--json":
        format = "json";
        break;
      case "--markdown":
        format = "markdown";
        break;
      case "--markdown-and-json":
        format = "markdown_and_json";
        break;
      case "--format":
        format = parseAuditFormat(readValue(args, ++index, arg));
        break;
      case "--compact":
        compact = true;
        break;
      case "--max-pages":
        options.maxPages = parseInteger(readValue(args, ++index, arg), arg, 1, 5);
        break;
      case "--include-evidence":
        options.includeEvidence = true;
        break;
      case "--no-evidence":
        options.includeEvidence = false;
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
      default:
        throw new CliUsageError(`Unknown option: ${arg}`);
    }
  }

  if (positionals.length !== 1) {
    throw new CliUsageError(positionals.length === 0 ? "Missing publisher domain." : "Only one publisher domain is supported.");
  }
  options.format = format;
  if (compact) options.compact = true;
  return { kind: "audit", input: { domain: positionals[0]!, options }, execution, format, compact, outputPath };
}

function parseApplyCommand(args: string[]): PublicCliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createSignupParseState();
  const positionals: string[] = [];
  let email = "";

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const next = parseSignupSharedOption(args, index, state);
    if (next !== undefined) {
      index = next;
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
      default:
        throw new CliUsageError(`Unknown option: ${arg}`);
    }
  }
  if (!email) throw new CliUsageError("apply requires --email.");
  if (positionals.length !== 1) {
    throw new CliUsageError(positionals.length === 0 ? "apply requires a publisher domain." : "Only one publisher domain is supported.");
  }
  return { kind: "apply", input: { email, domain: positionals[0]! }, options: state.options, format: state.format, outputPath: state.outputPath };
}

function parseSignupCommand(args: string[]): PublicCliCommand {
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

function parseAdFixerCommand(args: string[]): PublicCliCommand {
  const step = args[0];
  const rest = args.slice(1);
  if (!step || step === "--help" || step === "-h") return { kind: "help" };
  switch (step) {
    case "launch":
      return parseAdFixerLaunchCommand(rest);
    case "plan":
      return parseAdFixerPlanCommand(rest);
    case "verify-ads-txt":
    case "ads-txt":
      return parseAdFixerVerifyAdsTxtCommand(rest);
    default:
      throw new CliUsageError(`Unknown ad-fixer step: ${step}`);
  }
}

function parseAdFixerLaunchCommand(args: string[]): PublicCliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createSignupParseState();
  const positionals: string[] = [];
  const options: Partial<Extract<PublicCliCommand, { kind: "ad-fixer-launch" }>> = {};

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const next = parseSignupSharedOption(args, index, state);
    if (next !== undefined) {
      index = next;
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
      case "--visualizer-url":
        options.visualizerUrl = readValue(args, ++index, arg);
        break;
      case "--viewport":
        options.viewport = parseAdFixerViewport(readValue(args, ++index, arg));
        break;
      case "--auto-render":
        options.autoRender = true;
        break;
      default:
        throw new CliUsageError(`Unknown option: ${arg}`);
    }
  }
  if (positionals.length !== 1) throw new CliUsageError(positionals.length === 0 ? "ad-fixer launch requires a publisher domain." : "Only one publisher domain is supported.");
  return { kind: "ad-fixer-launch", domain: positionals[0]!, visualizerUrl: options.visualizerUrl, viewport: options.viewport, autoRender: options.autoRender, format: state.format, outputPath: state.outputPath };
}

function parseAdFixerPlanCommand(args: string[]): PublicCliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createSignupParseState();
  const positionals: string[] = [];
  const options: Partial<Extract<PublicCliCommand, { kind: "ad-fixer-plan" }>> = { siteManagementConnected: false };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const next = parseSignupSharedOption(args, index, state);
    if (next !== undefined) {
      index = next;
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
      case "--selection-file":
        options.selectionFile = readValue(args, ++index, arg);
        break;
      case "--ads-txt-file":
        options.adsTxtFile = readValue(args, ++index, arg);
        break;
      case "--customer-id":
        options.customerId = readValue(args, ++index, arg);
        break;
      case "--site-management-connected":
        options.siteManagementConnected = parseBoolean(readValue(args, ++index, arg), arg);
        break;
      case "--visualizer-url":
        options.visualizerUrl = readValue(args, ++index, arg);
        break;
      case "--viewport":
        options.viewport = parseAdFixerViewport(readValue(args, ++index, arg));
        break;
      case "--auto-render":
        options.autoRender = true;
        break;
      default:
        throw new CliUsageError(`Unknown option: ${arg}`);
    }
  }
  if (positionals.length !== 1) throw new CliUsageError(positionals.length === 0 ? "ad-fixer plan requires a publisher domain." : "Only one publisher domain is supported.");
  return {
    kind: "ad-fixer-plan",
    domain: positionals[0]!,
    selectionFile: options.selectionFile,
    adsTxtFile: options.adsTxtFile,
    customerId: options.customerId,
    siteManagementConnected: options.siteManagementConnected === true,
    visualizerUrl: options.visualizerUrl,
    viewport: options.viewport,
    autoRender: options.autoRender,
    format: state.format,
    outputPath: state.outputPath,
  };
}

function parseAdFixerVerifyAdsTxtCommand(args: string[]): PublicCliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createSignupParseState();
  const options: Partial<Extract<PublicCliCommand, { kind: "ad-fixer-verify-ads-txt" }>> = {};

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const next = parseSignupSharedOption(args, index, state);
    if (next !== undefined) {
      index = next;
      continue;
    }
    switch (arg) {
      case "--ads-txt-file":
        options.adsTxtFile = readValue(args, ++index, arg);
        break;
      case "--customer-id":
        options.customerId = readValue(args, ++index, arg);
        break;
      default:
        throw new CliUsageError(`Unknown option: ${arg}`);
    }
  }
  if (!options.adsTxtFile) throw new CliUsageError("ad-fixer verify-ads-txt requires --ads-txt-file.");
  return { kind: "ad-fixer-verify-ads-txt", adsTxtFile: options.adsTxtFile, customerId: options.customerId, format: state.format, outputPath: state.outputPath };
}

function parseAdFixerViewport(value: string): "desktop" | "wide" | "mobile" {
  if (value === "desktop" || value === "wide" || value === "mobile") return value;
  throw new CliUsageError("--viewport must be desktop, wide, or mobile.");
}
function parseSignupStartCommand(args: string[]): PublicCliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createSignupParseState();
  const positionals: string[] = [];
  let email = "";
  let monthlyPageviews: number | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const next = parseSignupSharedOption(args, index, state);
    if (next !== undefined) {
      index = next;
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

function parseSignupCreateAccountCommand(args: string[]): PublicCliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createSignupParseState();
  const positionals: string[] = [];
  const input: Partial<SulvoSignupCreateAccountInput> = {};

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const next = parseSignupSharedOption(args, index, state);
    if (next !== undefined) {
      index = next;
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
        const value = process.env[envName];
        if (!value) throw new CliUsageError(`${arg} references an empty or missing environment variable: ${envName}`);
        input.password = value;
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
    input: { ...(input as SulvoSignupCreateAccountInput), domain: positionals[0]! },
    options: state.options,
    format: state.format,
    outputPath: state.outputPath,
  };
}

function parseSignupCompanyCommand(args: string[]): PublicCliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createSignupParseState();
  const input: Partial<SulvoSignupCompanyInput> = {};

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const next = parseSignupSharedOption(args, index, state);
    if (next !== undefined) {
      index = next;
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
  return { kind: "signup-company", input: input as SulvoSignupCompanyInput, options: state.options, format: state.format, outputPath: state.outputPath };
}

function parseSignupUserIdCommand(
  kind: "signup-ads-txt" | "signup-verify-ads-txt" | "signup-status",
  args: string[],
): PublicCliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createSignupParseState();
  let userId = "";
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const next = parseSignupSharedOption(args, index, state);
    if (next !== undefined) {
      index = next;
      continue;
    }
    if (arg === "--user-id") userId = readValue(args, ++index, arg);
    else throw new CliUsageError(`Unknown option: ${arg}`);
  }
  if (!userId) throw new CliUsageError("signup command requires --user-id.");
  return { kind, userId, options: state.options, format: state.format, outputPath: state.outputPath };
}

function parseSignupDocumentsCommand(args: string[]): PublicCliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const state = createSignupParseState();
  const input: SulvoSignupDocumentsInput = { userId: "", adsenseFiles: [], earningsFiles: [], createTaglessUnit: false };
  let sawCreateTaglessUnit = false;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const next = parseSignupSharedOption(args, index, state);
    if (next !== undefined) {
      index = next;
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
        input.createTaglessUnit = parseBoolean(readValue(args, ++index, arg), arg);
        sawCreateTaglessUnit = true;
        break;
      default:
        throw new CliUsageError(`Unknown option: ${arg}`);
    }
  }
  if (!input.userId) throw new CliUsageError("signup documents requires --user-id.");
  if (input.adsenseFiles.length === 0) throw new CliUsageError("signup documents requires at least one --adsense-file.");
  if (input.earningsFiles.length === 0) throw new CliUsageError("signup documents requires at least one --earnings-file.");
  if (!sawCreateTaglessUnit) throw new CliUsageError("signup documents requires --create-tagless-unit true|false.");
  return { kind: "signup-documents", input, options: state.options, format: state.format, outputPath: state.outputPath };
}

interface SignupParseState {
  options: SulvoAccountApplicationOptions;
  format: SignupFormat;
  outputPath?: string;
}

function createSignupParseState(): SignupParseState {
  return { options: {}, format: "markdown" };
}

function parseSignupSharedOption(args: string[], index: number, state: SignupParseState): number | undefined {
  const arg = args[index]!;
  switch (arg) {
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

function isAdFixerCommand(command: PublicCliCommand): command is Extract<PublicCliCommand, { kind: `ad-fixer-${string}` }> {
  return command.kind.startsWith("ad-fixer-");
}

async function renderAdFixerCommand(command: Extract<PublicCliCommand, { kind: `ad-fixer-${string}` }>): Promise<string> {
  switch (command.kind) {
    case "ad-fixer-launch":
      return formatAdFixerLaunch(
        buildAdFixerLaunch({
          domain: command.domain,
          visualizerUrl: command.visualizerUrl,
          viewport: command.viewport,
          autoRender: command.autoRender,
        }),
        command.format,
      );
    case "ad-fixer-plan": {
      const selectedUnits = command.selectionFile
        ? selectedUnitsFromJson(JSON.parse(await readFile(command.selectionFile, "utf8")))
        : [];
      const adsTxtContent = command.adsTxtFile ? await readFile(command.adsTxtFile, "utf8") : undefined;
      return formatAdFixerDeploymentPlan(
        planAdFixerDeployment({
          domain: command.domain,
          selectedUnits,
          adsTxtContent,
          customerId: command.customerId,
          siteManagementConnected: command.siteManagementConnected,
          visualizerUrl: command.visualizerUrl,
          viewport: command.viewport,
          autoRender: command.autoRender,
        }),
        command.format,
      );
    }
    case "ad-fixer-verify-ads-txt":
      return formatAdFixerAdsTxtVerification(
        verifyAdFixerAdsTxt({ adsTxtContent: await readFile(command.adsTxtFile, "utf8"), customerId: command.customerId }),
        command.format,
      );
  }
}
function runSignupCommand(command: Exclude<PublicCliCommand, { kind: "help" | "audit" | `ad-fixer-${string}` }>): Promise<SulvoAccountApplicationResult | SulvoSignupResult> {
  switch (command.kind) {
    case "apply":
      return applyForSulvoAccount(command.input, command.options);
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

function publicAuditInput(input: RevenueAuditInput): RuntimeRevenueAuditInput {
  return {
    ...input,
    options: { ...(input.options ?? {}), publicAdapter: true } as RuntimeRevenueAuditInput["options"] & {
      publicAdapter: true;
    },
  };
}

function exitForAuditReport(report: RevenueAuditReport): number {
  if (report.status === "completed") return PUBLIC_CLI_EXIT.success;
  if (report.status === "partial") return PUBLIC_CLI_EXIT.partial;
  return PUBLIC_CLI_EXIT.failed;
}

function exitForSignupResult(result: SulvoAccountApplicationResult | SulvoSignupResult): number {
  if (
    result.status === "domain_unavailable" ||
    result.status === "ads_txt_not_verified" ||
    result.status === "auto_denied" ||
    result.status === "status_unavailable"
  ) {
    return PUBLIC_CLI_EXIT.partial;
  }
  return PUBLIC_CLI_EXIT.success;
}

function parseAuditFormat(value: string): RevenueAuditFormat {
  if (value === "markdown" || value === "json" || value === "markdown_and_json") return value;
  throw new CliUsageError("Audit format must be markdown, json, or markdown_and_json.");
}

function parseBoolean(value: string, flag: string): boolean {
  if (value === "true") return true;
  if (value === "false") return false;
  throw new CliUsageError(`${flag} must be true or false.`);
}

function parsePositiveNumber(value: string, flag: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new CliUsageError(`${flag} must be a positive number.`);
  return parsed;
}

function parseInteger(value: string, flag: string, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new CliUsageError(`${flag} must be an integer from ${min} to ${max}.`);
  }
  return parsed;
}

function readValue(args: string[], index: number, flag: string): string {
  const value = args[index];
  if (!value || value.startsWith("-")) throw new CliUsageError(`${flag} requires a value.`);
  return value;
}

function hasHelpFlag(args: string[]): boolean {
  return args.includes("--help") || args.includes("-h");
}

async function writeOutput(text: string, outputPath?: string): Promise<void> {
  if (!outputPath) {
    await writeToStdout(`${text.trimEnd()}\n`);
    return;
  }
  await mkdir(path.dirname(path.resolve(outputPath)), { recursive: true });
  await writeFile(outputPath, `${text.trimEnd()}\n`, "utf8");
}

function writeToStdout(text: string): Promise<void> {
  return new Promise((resolve, reject) =>
    process.stdout.write(text, (error) => {
      if (error) reject(error);
      else resolve();
    }),
  );
}

function writeToStderr(text: string): Promise<void> {
  return new Promise((resolve, reject) =>
    process.stderr.write(text, (error) => {
      if (error) reject(error);
      else resolve();
    }),
  );
}

export function publicUsageText(): string {
  return [
    "Publisher Revenue Audit",
    "",
    "Usage:",
    "  publisher-revenue-audit <domain> [options]",
    "  publisher-revenue-audit audit <domain> [options]",
    "  publisher-revenue-audit apply <domain> --email person@example.com [options]",
    "  publisher-revenue-audit signup start <domain> --email person@example.com [--monthly-pageviews 100000]",
    "  publisher-revenue-audit signup create-account <domain> --email person@example.com --first-name Jane --last-name Doe --password-env ENV --monthly-pageviews 100000",
    "  publisher-revenue-audit signup company --user-id value [--website domain] [--country value]",
    "  publisher-revenue-audit signup ads-txt --user-id value",
    "  publisher-revenue-audit signup verify-ads-txt --user-id value",
    "  publisher-revenue-audit signup status --user-id value",
    "  publisher-revenue-audit signup documents --user-id value --adsense-file path --earnings-file path --create-tagless-unit true|false",
    "  publisher-revenue-audit ad-fixer launch <domain> [--auto-render]",
    "  publisher-revenue-audit ad-fixer plan <domain> [--selection-file proposal.json] [--ads-txt-file ads.txt] [--customer-id ID] [--site-management-connected true|false]",
    "  publisher-revenue-audit ad-fixer verify-ads-txt --ads-txt-file ads.txt [--customer-id ID]",
    "",
    "Audit options:",
    "  --json | --markdown | --markdown-and-json",
    "  --compact",
    "  --max-pages 1..5",
    "  --include-evidence | --no-evidence",
    "  --api-url URL",
    "  --api-timeout-ms MS",
    "  --out path",
    "",
    "Signup and Ad Fixer options:",
    "  --json | --markdown",
    "  --signup-api-url URL",
    "  --signup-timeout-ms MS",
    "  --visualizer-url URL",
    "  --viewport desktop|wide|mobile",
    "  --out path",
  ].join("\n");
}

function isMainModule(argvPath = process.argv[1], modulePath = fileURLToPath(import.meta.url)): boolean {
  if (!argvPath) return false;
  const resolvedArgvPath = path.resolve(argvPath);
  const resolvedModulePath = path.resolve(modulePath);
  try {
    return realpathSync(resolvedArgvPath) === realpathSync(resolvedModulePath);
  } catch {
    return resolvedArgvPath === resolvedModulePath;
  }
}

if (isMainModule()) {
  process.exitCode = await runPublicCli();
}
