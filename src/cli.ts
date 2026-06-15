#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { getPublisherMonetizationBenchmarks, isPublisherVertical } from "./audit/benchmarks.js";
import { getAuditChecklist } from "./audit/checklist.js";
import { formatRevenueAuditReport } from "./audit/output.js";
import { runPublisherRevenueAudit } from "./audit/runAudit.js";
import { PACKAGE_VERSION } from "./version.js";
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

type CliCommand =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "checklist"; outputPath?: string }
  | { kind: "benchmarks"; vertical: PublisherVertical; format: "markdown" | "json"; outputPath?: string }
  | { kind: "audit"; input: RevenueAuditInput; format: RevenueAuditFormat; compact: boolean; outputPath?: string };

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

  const command = first === "audit" || first === "checklist" || first === "benchmarks" ? first : "audit";
  const rest = command === "audit" && first !== "audit" ? args : args.slice(1);

  if (command === "checklist") {
    const { outputPath, help } = parseSharedOutputFlags(rest);
    if (help) return { kind: "help" };
    return { kind: "checklist", outputPath };
  }

  if (command === "benchmarks") {
    return parseBenchmarksCommand(rest);
  }

  return parseAuditCommand(rest);
}

export function exitCodeForReport(report: RevenueAuditReport): number {
  if (report.status === "failed") return CLI_EXIT.failed;
  if (report.status === "partial") return CLI_EXIT.partial;
  return CLI_EXIT.success;
}

export function renderCommandOutput(command: Exclude<CliCommand, { kind: "help" | "version" }>, report?: RevenueAuditReport): string {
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

    const report = await runPublisherRevenueAudit(command.input);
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

  return { kind: "audit", input, format, compact, outputPath };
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
  if (!value || value.startsWith("-")) throw new CliUsageError(`${flag} requires a value.`);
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

export function usageText(): string {
  return [
    "Publisher Revenue Audit CLI",
    "",
    "Usage:",
    "  publisher-revenue-audit <domain> [options]",
    "  publisher-revenue-audit audit <domain> [options]",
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
