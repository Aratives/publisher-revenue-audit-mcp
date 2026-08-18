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
