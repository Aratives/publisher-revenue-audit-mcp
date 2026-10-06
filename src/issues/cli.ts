import { checkAgenticReadiness } from "./agenticReadiness.js";
import { checkCrawlerBlocks } from "./crawlerBlocks.js";
import { checkHttpsCertificate } from "./httpsCertificate.js";
import {
  formatAgenticReadinessReport,
  formatCrawlerBlockReport,
  formatHttpsCertificateReport,
  type IssueOutputFormat,
} from "./output.js";

export type IssuesKind = "https" | "crawler" | "agentic";

/** CLI backstop. A stuck fetch must exit with an error instead of Node's unsettled top-level await (exit 13). */
export const CLI_ISSUE_BUDGET_MS = 90_000;
export const CLI_ISSUE_BUDGET_MESSAGE =
  "The issue check timed out before the publisher response settled. Retry later. This is a timeout, not a finding about the site.";

/**
 * MCP clients drop a tool call at 60 seconds. Stop first and return this error
 * instead of a bare request timeout.
 */
export const MCP_ISSUE_BUDGET_MS = 50_000;
export const MCP_ISSUE_BUDGET_MESSAGE =
  "The issue check exceeded the 50 second MCP time budget. MCP clients drop the tool call at 60 seconds and replace the result with a bare timeout, so this tool stops first. Run publisher-revenue-audit issues, which waits 90 seconds. This is a timeout, not a finding about the site.";

export function withDeadline<T>(work: Promise<T>, budgetMs: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), budgetMs);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export interface IssuesCommand {
  kind: "issues";
  check: IssuesKind;
  domain: string;
  format: IssueOutputFormat;
  outputPath?: string;
}

export function parseIssuesCommand(args: string[], usageError: new (message: string) => Error): IssuesCommand {
  const check = args[0];
  if (!check || check === "--help" || check === "-h") {
    throw new usageError("issues requires https, crawler, or agentic, then a domain.");
  }
  if (check !== "https" && check !== "crawler" && check !== "certificate" && check !== "agentic") {
    throw new usageError(`Unknown issues check: ${check}. Use https, crawler, or agentic.`);
  }

  const positionals: string[] = [];
  let format: IssueOutputFormat = "markdown";
  let outputPath: string | undefined;
  const rest = args.slice(1);
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]!;
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    switch (arg) {
      case "--json":
        format = "json";
        break;
      case "--csv":
        format = "csv";
        break;
      case "--markdown":
        format = "markdown";
        break;
      case "--format": {
        const value = rest[++index];
        if (!value || value.startsWith("-")) throw new usageError("--format requires markdown, json, or csv.");
        if (value !== "markdown" && value !== "json" && value !== "csv") {
          throw new usageError("--format requires markdown, json, or csv.");
        }
        format = value;
        break;
      }
      case "--out": {
        const value = rest[++index];
        if (!value || value.startsWith("-")) throw new usageError("--out requires a path.");
        outputPath = value;
        break;
      }
      case "--domain": {
        const value = rest[++index];
        if (!value || value.startsWith("-")) throw new usageError("--domain requires a value.");
        positionals.push(value);
        break;
      }
      default:
        throw new usageError(`Unknown option: ${arg}`);
    }
  }

  if (positionals.length !== 1) {
    throw new usageError(positionals.length === 0 ? "issues requires a publisher domain." : "Only one publisher domain is supported.");
  }

  return {
    kind: "issues",
    check: check === "certificate" ? "https" : check,
    domain: positionals[0]!,
    format,
    outputPath,
  };
}

export async function runIssuesCommand(command: IssuesCommand): Promise<{ text: string; failed: boolean }> {
  return withDeadline(collectIssues(command), CLI_ISSUE_BUDGET_MS, CLI_ISSUE_BUDGET_MESSAGE);
}

async function collectIssues(command: IssuesCommand): Promise<{ text: string; failed: boolean }> {
  if (command.check === "https") {
    const report = await checkHttpsCertificate(command.domain);
    return {
      text: formatHttpsCertificateReport(report, command.format),
      failed: report.rows.some((row) => row.severity === "fail"),
    };
  }
  if (command.check === "agentic") {
    const report = await checkAgenticReadiness(command.domain);
    return {
      text: formatAgenticReadinessReport(report, command.format),
      failed: report.answer === "no",
    };
  }
  const report = await checkCrawlerBlocks(command.domain);
  return {
    text: formatCrawlerBlockReport(report, command.format),
    failed: report.rows.some((row) => row.layer === "robots"),
  };
}
