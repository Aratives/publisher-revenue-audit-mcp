#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { formatRevenueAuditReport } from "./audit/output.js";
import { parseIssuesCommand, runIssuesCommand, type IssuesCommand } from "./issues/cli.js";
import { PACKAGE_VERSION } from "./version.js";
import { validateReceiver } from "./eip55.js";
import { executePublisherRevenueAudit } from "./client/auditExecutor.js";
import {
  createActivationWorkspace,
  getActivationWorkspace,
  invokeActivationWorkspaceAction,
  type ActivationWorkspaceStatus,
  type OnboardingClientOptions,
} from "./client/onboardingClient.js";
import { formatWorkspace } from "./mcp/onboardingTools.js";
import {
  beginConnectorDeviceAuthorization,
  loginWithConnectorBrowserAuthorization,
  pollConnectorDeviceAuthorization,
} from "./client/connectorAuth.js";
import {
  createStoredConnectorAccessTokenProvider,
  deleteConnectorCredentials,
  saveConnectorCredentials,
} from "./client/connectorCredentials.js";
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
import type {
  PublisherVertical,
  RevenueAuditFormat,
  RevenueAuditInput,
  RevenueAuditOptions,
  RevenueAuditReport,
} from "./publicTypes.js";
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

export type PublicCliCommand =
  | { kind: "help" }
  | { kind: "version" }
  | {
      kind: "audit";
      input: RevenueAuditInput;
      execution: AuditExecutionOptions;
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
      kind: "boost";
      cdn?: "cloudflare" | "aws" | "fastly";
      dir?: string;
      bundleBaseUrl?: string;
      receiver?: string;
      advancedSettings?: BoostAdvancedSettings;
      format: SignupFormat;
    }
  | {
      kind: "onboarding";
      operation: "login" | "logout" | "start" | "status" | "action";
      domain?: string;
      workspaceId?: string;
      action?: string;
      input: Record<string, unknown>;
      options: OnboardingClientOptions;
      authorizationServerUrl?: string;
      credentialPath?: string;
      headless?: boolean;
      format: SignupFormat;
      outputPath?: string;
    }
  | IssuesCommand;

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
    if (command.kind === "version") {
      await writeToStdout(`${PACKAGE_VERSION}\n`);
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

    if (command.kind === "boost") {
      return runBoostSetup(command);
    }

    if (command.kind === "issues") {
      const result = await runIssuesCommand(command);
      await writeOutput(result.text, command.outputPath);
      return result.failed ? PUBLIC_CLI_EXIT.failed : PUBLIC_CLI_EXIT.success;
    }

    if (command.kind === "onboarding") {
      if (command.operation === "login") {
        const tokens = command.headless
          ? await loginWithDeviceAuthorization(command.authorizationServerUrl)
          : await loginWithConnectorBrowserAuthorization({}, { authorizationServerUrl: command.authorizationServerUrl });
        const savedAt = await saveConnectorCredentials(tokens, command.credentialPath);
        await writeOutput(
          command.format === "json"
            ? JSON.stringify({ status: "connected", credentialPath: savedAt, scopes: tokens.scopes, expiresAt: tokens.expiresAt }, null, 2)
            : `Sulvo onboarding connected. Credentials saved to ${savedAt}.`,
          command.outputPath,
        );
        return PUBLIC_CLI_EXIT.success;
      }
      if (command.operation === "logout") {
        const removed = await deleteConnectorCredentials(command.credentialPath);
        await writeOutput(
          command.format === "json" ? JSON.stringify({ status: "disconnected", removed }, null, 2) : "Sulvo onboarding disconnected.",
          command.outputPath,
        );
        return PUBLIC_CLI_EXIT.success;
      }
      const requestOptions = await withStoredConnectorToken(
        command.options,
        command.credentialPath,
        command.authorizationServerUrl,
      );
      let result: ActivationWorkspaceStatus;
      if (command.operation === "start") {
        result = await createActivationWorkspace(
          {
            domain: command.domain!,
            auditArtifactId: stringValue(command.input.auditArtifactId),
            journey: {
              mode: "agent",
              ...(command.input.goal ? { goal: command.input.goal as "demand" | "adblock_recovery" } : {}),
              ...(command.input.retagTiming
                ? { retagTiming: command.input.retagTiming as "now" | "after_approval" }
                : {}),
            },
          },
          requestOptions,
        );
      } else if (command.operation === "status") {
        result = await getActivationWorkspace(command.workspaceId!, requestOptions);
      } else {
        result = await invokeActivationWorkspaceAction(
          command.workspaceId!,
          command.action!,
          command.input,
          requestOptions,
        );
      }
      const boostNote =
        command.operation === "start" && command.input.goal === "adblock_recovery"
          ? [
              "",
              "",
              "## Boost setup",
              "Your goal is recovering ad-blocked impressions — that is Sulvo Boost (first-party serving from your own CDN).",
              "Run `publisher-revenue-audit boost` (optionally --cdn cloudflare|aws|fastly) — it downloads the installer for your CDN and walks the deploy.",
              "The installer asks for your Sulvo account id (ai) shown in this workspace's dashboard.",
            ].join("\n")
          : "";
      await writeOutput(
        command.format === "json" ? JSON.stringify(result, null, 2) : formatWorkspace(result) + boostNote,
        command.outputPath,
      );
      return PUBLIC_CLI_EXIT.success;
    }

    const result = await runSignupCommand(command);
    const text =
      command.kind === "apply"
        ? formatSulvoAccountApplicationResult(result as SulvoAccountApplicationResult, command.format)
        : formatSulvoSignupResult(result as SulvoSignupResult, command.format);
    await writeOutput(text, command.outputPath);
    return exitForSignupResult(result as SulvoSignupResult);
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
    case "onboarding":
      return parseOnboardingCommand(rest);
    case "boost":
      return parseBoostCommand(rest);
    case "--version":
      return { kind: "version" };
    case "issues":
      return parseIssuesCommand(rest, CliUsageError);
    case "agentic":
      return parseIssuesCommand(["agentic", ...rest], CliUsageError);
    case "checklist":
    case "benchmarks":
    case "ad-unit":
    case "ad-units":
    case "report":
      throw new CliUsageError(`${command} is not part of the public package.`);
    default:
      // A bare domain is an audit. A leading flag is an audit option that still
      // needs that domain. Anything else is an unknown command, not a second domain.
      if (command?.startsWith("-") || (command !== undefined && looksLikeAuditTarget(command))) {
        return parseAuditCommand(argv);
      }
      throw new CliUsageError(`Unknown command: ${command}.`);
  }
}

const ONBOARDING_ACTIONS: Record<string, string> = {
  "attach-audit": "attach_audit",
  "connect-provider": "request_provider_connection",
  "import-units": "import_provider_units",
  "save-plan": "save_placement_plan",
  "review-recommendations": "review_recommendations",
  "map-backup": "map_placement_backup",
  installation: "get_installation",
  "verify-installation": "verify_installation",
  lock: "lock_revision",
  preflight: "run_preflight",
  "verify-ownership": "verify_ownership",
  submit: "submit_for_approval",
  "submit-site": "submit_site_for_approval",
  "set-journey": "set_journey",
  rollback: "rollback",
  smoke: "get_smoke_status",
};

const BOOST_CDNS = ["cloudflare", "aws", "fastly"] as const;
const BOOST_CONTRIBUTION_OPTIONS = ["micropayment", "paid-subscription", "email-capture"] as const;
const BOOST_PRODUCT_NAME_MAX_LENGTH = 60;
const DEFAULT_BOOST_BUNDLE_BASE_URL = "https://publisher-revenue-audit.sulvo.com/boost/installers";

export type BoostContributionOption = (typeof BOOST_CONTRIBUTION_OPTIONS)[number];

/**
 * The settings the Boost mural is shaped by. They are stored per DOMAIN on the publisher's
 * Sulvo account and read by the worker at runtime — they are not installer/wrangler values,
 * so this CLI can validate them but cannot save them. See formatBoostAdvancedSettingsNote.
 */
export interface BoostAdvancedSettings {
  contributionOption?: BoostContributionOption;
  productName?: string;
  publisherRedirectUrl?: string;
}

function parseBoostCommand(args: string[]): PublicCliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  let cdn: "cloudflare" | "aws" | "fastly" | undefined;
  let dir: string | undefined;
  let bundleBaseUrl: string | undefined;
  let receiver: string | undefined;
  let contributionOption: BoostContributionOption | undefined;
  let productName: string | undefined;
  let publisherRedirectUrl: string | undefined;
  let format: SignupFormat = "markdown";
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index]!;
    if (value === "--cdn") {
      const chosen = String(args[++index] || "").toLowerCase();
      if (!(BOOST_CDNS as readonly string[]).includes(chosen)) {
        throw new CliUsageError("--cdn must be cloudflare, aws, or fastly.");
      }
      cdn = chosen as typeof cdn;
    } else if (value === "--dir") dir = String(args[++index] || "");
    else if (value === "--bundle-url") bundleBaseUrl = String(args[++index] || "");
    else if (value === "--receiver") {
      const wallet = String(args[++index] || "");
      // Same EIP-55 check the installers apply, so a mistyped treasury fails here
      // instead of after downloading and running an installer.
      const check = validateReceiver(wallet);
      if (!check.ok) {
        throw new CliUsageError(
          `--receiver must be a 0x… EVM address (your USDC treasury for x402). ${check.reason}.` +
            (check.suggestion ? ` Did you mean: ${check.suggestion}` : ""),
        );
      }
      receiver = check.address;
    } else if (value === "--contribution") {
      const chosen = readValue(args, ++index, value).toLowerCase();
      if (!(BOOST_CONTRIBUTION_OPTIONS as readonly string[]).includes(chosen)) {
        throw new CliUsageError("--contribution must be micropayment, paid-subscription, or email-capture.");
      }
      contributionOption = chosen as BoostContributionOption;
    } else if (value === "--product-name") {
      const chosen = readValue(args, ++index, value);
      if (chosen.length > BOOST_PRODUCT_NAME_MAX_LENGTH) {
        throw new CliUsageError(`--product-name must be at most ${BOOST_PRODUCT_NAME_MAX_LENGTH} characters.`);
      }
      productName = chosen;
    } else if (value === "--publisher-redirect-url") {
      publisherRedirectUrl = parseBoostRedirectUrl(readValue(args, ++index, value));
    } else if (value === "--json") format = "json";
    else if ((BOOST_CDNS as readonly string[]).includes(value.toLowerCase())) {
      cdn = value.toLowerCase() as typeof cdn;
    } else throw new CliUsageError(`Unknown boost argument: ${value}`);
  }
  // Fail here rather than after an install: a paid-subscription mural with no redirect target
  // falls through to the pay button, so the setting pair is only ever valid together. The
  // dashboard rejects the same combination server-side.
  if (contributionOption === "paid-subscription" && !publisherRedirectUrl) {
    throw new CliUsageError(
      "--contribution paid-subscription requires --publisher-redirect-url: without a publisherRedirectUrl " +
        "the unblock mural silently falls through to the pay button instead of your subscribe page.",
    );
  }
  const advancedSettings: BoostAdvancedSettings = {
    ...(contributionOption ? { contributionOption } : {}),
    ...(productName ? { productName } : {}),
    ...(publisherRedirectUrl ? { publisherRedirectUrl } : {}),
  };
  return {
    kind: "boost",
    cdn,
    dir,
    bundleBaseUrl,
    receiver,
    ...(Object.keys(advancedSettings).length > 0 ? { advancedSettings } : {}),
    format,
  };
}

function parseBoostRedirectUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new CliUsageError(
      "--publisher-redirect-url must be a full http:// or https:// URL, for example https://example.com/subscribe.",
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new CliUsageError(
      "--publisher-redirect-url must be a full http:// or https:// URL, for example https://example.com/subscribe.",
    );
  }
  // Echoed back verbatim for the publisher to paste into the dashboard, so keep their text.
  return value;
}

/**
 * These three flags describe SERVER-side per-domain settings, and there is no path from this
 * package to write them: saving them needs a signed-in Sulvo dashboard session, and the only
 * authenticated client shipped here is the onboarding connector grant, which is scoped to the
 * activation-workspace API and cannot reach the Boost settings route. Rather than silently
 * dropping the values (or worse, implying they took effect), the CLI validates them and hands
 * the publisher the exact place and values to enter.
 */
export function formatBoostAdvancedSettingsNote(settings: BoostAdvancedSettings): string {
  const rows: string[] = [];
  if (settings.contributionOption) rows.push(`  Contribution option      ${settings.contributionOption}`);
  if (settings.productName) rows.push(`  Product name             ${settings.productName}`);
  if (settings.publisherRedirectUrl) rows.push(`  Publisher redirect URL   ${settings.publisherRedirectUrl}`);
  return [
    "Advanced Boost settings: NOT applied by this command.",
    "",
    "--contribution, --product-name and --publisher-redirect-url are per-domain Sulvo settings,",
    "not installer or CDN values: the Boost worker reads them from your Sulvo account at runtime.",
    "Saving them requires a signed-in Sulvo dashboard session, which this CLI does not hold, so",
    "your values were checked for validity and nothing else. They have NOT been stored.",
    "",
    // Kept on ONE line: a wrapped path is harder to follow and impossible to grep for.
    "Set them yourself, per domain, in the Sulvo dashboard:",
    "  Recover > Boost > choose the domain > Advanced settings",
    "",
    "Enter exactly:",
    "",
    ...rows,
    "",
    "With paid-subscription the redirect URL is where the mural sends readers; leave it empty and",
    "the mural falls through to the pay button instead.",
  ].join("\n");
}

async function runBoostSetup(command: Extract<PublicCliCommand, { kind: "boost" }>): Promise<number> {
  const { spawnSync } = await import("node:child_process");
  const { mkdirSync, writeFileSync, existsSync, rmSync, copyFileSync } = await import("node:fs");
  const path = await import("node:path");
  const readline = await import("node:readline");

  let cdn = command.cdn;
  if (!cdn) {
    if (!process.stdin.isTTY) {
      process.stderr.write("No terminal available for the CDN prompt — pass --cdn cloudflare|aws|fastly.\n");
      return PUBLIC_CLI_EXIT.usage;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise<string>((resolve) =>
      rl.question(
        // The WordPress line is a pointer, not a fourth choice: WordPress is not a place DNS
        // runs, and the plugin does less than this installer (script path only, so no agent
        // gate). Publishers who reached this prompt already have a terminal, so it is phrased
        // as an aside rather than an option that could pull them to the lesser path.
        "Where does your site's DNS/CDN run?\n  1) Cloudflare\n  2) AWS\n  3) Fastly\nChoose 1-3: ",
        resolve,
      ),
    );
    rl.close();
    const byNumber: Record<string, (typeof BOOST_CDNS)[number]> = { 1: "cloudflare", 2: "aws", 3: "fastly" };
    const normalized = byNumber[answer.trim()] || (answer.trim().toLowerCase() as (typeof BOOST_CDNS)[number]);
    if (!(BOOST_CDNS as readonly string[]).includes(normalized)) {
      process.stderr.write("Unrecognized choice.\n");
      return PUBLIC_CLI_EXIT.usage;
    }
    cdn = normalized;
  }

  const baseUrl = (command.bundleBaseUrl || process.env.SULVO_BOOST_BUNDLE_URL || DEFAULT_BOOST_BUNDLE_BASE_URL).replace(/\/+$/, "");
  const bundleUrl = `${baseUrl}/${cdn}.tgz`;
  const workDir = path.resolve(command.dir || `sulvo-boost-${cdn}`);
  const run = (executable: string, runArgs: string[], extraEnv?: Record<string, string>) =>
    spawnSync(executable, runArgs, {
      cwd: workDir,
      stdio: "inherit",
      shell: process.platform === "win32",
      env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
    }).status === 0;

  if (existsSync(workDir)) {
    process.stdout.write(`Reusing existing ${workDir} (delete it for a fresh copy).\n`);
  } else {
    // Prefer the copy shipped inside this package: npm already integrity-checked it on
    // install, and it matches the CLI version. The remote download has no digest to pin
    // against, so it is a fallback (and the only path when a bundle was not shipped).
    const localBundle = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "assets",
      "boost",
      `${cdn}.tgz`,
    );
    const useLocal = !command.bundleBaseUrl && !process.env.SULVO_BOOST_BUNDLE_URL && existsSync(localBundle);

    mkdirSync(workDir, { recursive: true });
    const archivePath = path.join(workDir, "installer.tgz");

    if (useLocal) {
      process.stdout.write(`Using the ${cdn} Boost installer bundled with this package...\n`);
      copyFileSync(localBundle, archivePath);
    } else {
      process.stdout.write(`Downloading the ${cdn} Boost installer from ${bundleUrl}...\n`);
      const response = await fetch(bundleUrl);
      if (!response.ok) {
        process.stderr.write(`Could not download ${bundleUrl} (HTTP ${response.status}).\n`);
        return PUBLIC_CLI_EXIT.runtimeError;
      }
      writeFileSync(archivePath, Buffer.from(await response.arrayBuffer()));
    }
    // System tar ships with Windows 10+, macOS, and Linux.
    if (!run("tar", ["-xzf", "installer.tgz"])) {
      process.stderr.write("Could not extract the installer — is `tar` available on this machine?\n");
      return PUBLIC_CLI_EXIT.runtimeError;
    }
    rmSync(archivePath, { force: true });
    process.stdout.write(`Installer extracted to ${workDir}\n`);
  }

  process.stdout.write("Installing dependencies...\n");
  if (!run("npm", ["install", "--no-audit", "--no-fund"])) {
    process.stderr.write("npm install failed — fix the error above and rerun.\n");
    return PUBLIC_CLI_EXIT.runtimeError;
  }
  process.stdout.write("\nStarting the Boost installer (it asks for zone, host, and your Sulvo account id)...\n");
  // The installer reads STABLECOIN_RECEIVER from the environment (all CDN bundles:
  // enables x402 agent payments + wallet contributions to that treasury). The advanced
  // settings deliberately do NOT go here — they are account-side, not worker config.
  const installerEnv = command.receiver ? { STABLECOIN_RECEIVER: command.receiver } : undefined;
  const installed = run("node", ["install.mjs"], installerEnv);
  // Printed whether or not the install succeeded: the settings are independent of the deploy,
  // and a publisher who typed them must never be left thinking the CLI saved them.
  if (command.advancedSettings) {
    process.stdout.write(`\n${formatBoostAdvancedSettingsNote(command.advancedSettings)}\n`);
  }
  return installed ? PUBLIC_CLI_EXIT.success : PUBLIC_CLI_EXIT.failed;
}

function parseOnboardingCommand(args: string[]): PublicCliCommand {
  if (args.length === 0 || hasHelpFlag(args)) return { kind: "help" };
  const operationName = args[0]!;
  const positionals: string[] = [];
  const input: Record<string, unknown> = {};
  const options: OnboardingClientOptions = {};
  let format: SignupFormat = "markdown";
  let outputPath: string | undefined;
  let authorizationServerUrl: string | undefined;
  let credentialPath: string | undefined;
  let headless = false;

  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index]!;
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    switch (arg) {
      case "--audit-artifact-id":
        input.auditArtifactId = readValue(args, ++index, arg);
        break;
      case "--goal": {
        const goal = readValue(args, ++index, arg);
        if (goal !== "demand" && goal !== "adblock-recovery") {
          throw new CliUsageError("--goal must be demand or adblock-recovery.");
        }
        input.goal = goal === "adblock-recovery" ? "adblock_recovery" : goal;
        break;
      }
      case "--retag": {
        const retag = readValue(args, ++index, arg);
        if (retag !== "now" && retag !== "after-approval") {
          throw new CliUsageError("--retag must be now or after-approval.");
        }
        input.retagTiming = retag === "after-approval" ? "after_approval" : retag;
        break;
      }
      case "--provider": {
        const provider = readValue(args, ++index, arg);
        if (provider !== "gam" && provider !== "adsense") throw new CliUsageError("--provider must be gam or adsense.");
        input.provider = provider;
        break;
      }
      case "--expected-version":
        input.expectedVersion = parseInteger(readValue(args, ++index, arg), arg, 1, Number.MAX_SAFE_INTEGER);
        break;
      case "--revision-id":
        input.revisionId = readValue(args, ++index, arg);
        break;
      case "--stable-placement-id":
        input.stablePlacementId = readValue(args, ++index, arg);
        break;
      case "--provider-id":
        input.providerId = readValue(args, ++index, arg);
        break;
      case "--reason":
        input.reason = readValue(args, ++index, arg);
        break;
      case "--data-json": {
        const value = readValue(args, ++index, arg);
        let parsed: unknown;
        try {
          parsed = JSON.parse(value);
        } catch {
          throw new CliUsageError("--data-json must contain a valid JSON object.");
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          throw new CliUsageError("--data-json must contain a JSON object.");
        }
        Object.assign(input, parsed);
        break;
      }
      case "--idempotency-key":
        options.idempotencyKey = readValue(args, ++index, arg);
        break;
      case "--onboarding-api-url":
        options.apiUrl = readValue(args, ++index, arg);
        break;
      case "--onboarding-timeout-ms":
        options.timeoutMs = parseInteger(readValue(args, ++index, arg), arg, 1_000, 120_000);
        break;
      case "--auth-url":
        authorizationServerUrl = readValue(args, ++index, arg);
        break;
      case "--credentials":
        credentialPath = readValue(args, ++index, arg);
        break;
      case "--credential-profile":
        credentialPath = readValue(args, ++index, arg);
        break;
      case "--headless":
        headless = true;
        break;
      case "--token-env": {
        const name = readValue(args, ++index, arg);
        const token = process.env[name]?.trim();
        if (!token) throw new CliUsageError(`Environment variable ${name} is not set.`);
        options.accessToken = token;
        break;
      }
      case "--json":
        format = "json";
        break;
      case "--markdown":
        format = "markdown";
        break;
      case "--out":
        outputPath = readValue(args, ++index, arg);
        break;
      default:
        throw new CliUsageError(`Unknown onboarding option: ${arg}`);
    }
  }

  if (operationName === "login" || operationName === "logout") {
    if (positionals.length !== 0) throw new CliUsageError(`onboarding ${operationName} does not accept a positional value.`);
    return {
      kind: "onboarding",
      operation: operationName,
      input,
      options,
      authorizationServerUrl,
      credentialPath,
      headless,
      format,
      outputPath,
    };
  }

  if (input.retagTiming !== undefined && input.goal !== "demand") {
    throw new CliUsageError("--retag requires --goal demand.");
  }
  if (operationName === "start") {
    if (positionals.length !== 1) throw new CliUsageError("onboarding start requires one publisher domain.");
    return { kind: "onboarding", operation: "start", domain: positionals[0], input, options, authorizationServerUrl, credentialPath, format, outputPath };
  }
  if (operationName === "status") {
    if (positionals.length !== 1) throw new CliUsageError("onboarding status requires one workspace id.");
    return { kind: "onboarding", operation: "status", workspaceId: positionals[0], input, options, authorizationServerUrl, credentialPath, format, outputPath };
  }
  const action = ONBOARDING_ACTIONS[operationName];
  if (!action) throw new CliUsageError(`Unknown onboarding step: ${operationName}`);
  if (positionals.length !== 1) throw new CliUsageError(`onboarding ${operationName} requires one workspace id.`);
  if (operationName === "attach-audit" && typeof input.auditArtifactId !== "string") {
    throw new CliUsageError("onboarding attach-audit requires --audit-artifact-id.");
  }
  if (operationName === "connect-provider" && typeof input.provider !== "string") {
    throw new CliUsageError("onboarding connect-provider requires --provider gam|adsense.");
  }
  if (["attach-audit", "import-units", "review-recommendations", "save-plan", "map-backup", "lock", "submit", "submit-site", "set-journey"].includes(operationName)) {
    if (!Number.isInteger(input.expectedVersion)) {
      throw new CliUsageError(`onboarding ${operationName} requires --expected-version.`);
    }
  }
  if (operationName === "import-units" && typeof input.provider !== "string") {
    throw new CliUsageError("onboarding import-units requires --provider gam|adsense.");
  }
  if (operationName === "save-plan" && (typeof input.payload !== "object" || input.payload === null)) {
    throw new CliUsageError("onboarding save-plan requires payload in --data-json.");
  }
  if (
    operationName === "map-backup" &&
    (typeof input.stablePlacementId !== "string" ||
      typeof input.provider !== "string" ||
      typeof input.providerId !== "string")
  ) {
    throw new CliUsageError(
      "onboarding map-backup requires --stable-placement-id, --provider, and --provider-id.",
    );
  }
  if (["lock", "submit"].includes(operationName) && typeof input.revisionId !== "string") {
    throw new CliUsageError(`onboarding ${operationName} requires --revision-id.`);
  }
  return {
    kind: "onboarding",
    operation: "action",
    workspaceId: positionals[0],
    action,
    input,
    options,
    authorizationServerUrl,
    credentialPath,
    headless,
    format,
    outputPath,
  };
}

const PUBLIC_VERTICALS = new Set<PublisherVertical>([
  "news",
  "sports",
  "entertainment",
  "technology",
  "education",
  "gaming",
  "other",
]);

function looksLikeAuditTarget(value: string): boolean {
  return value === "localhost" || value.includes(".");
}

function parseAuditCommand(args: string[]): PublicCliCommand {
  if (hasHelpFlag(args)) return { kind: "help" };
  const positionals: string[] = [];
  const options: RevenueAuditOptions = {};
  const execution: AuditExecutionOptions = {};
  let format: RevenueAuditFormat = "markdown";
  let compact = false;
  let outputPath: string | undefined;
  let vertical: PublisherVertical | undefined;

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
      case "--vertical": {
        const value = readValue(args, ++index, arg);
        if (!PUBLIC_VERTICALS.has(value as PublisherVertical)) {
          throw new CliUsageError("--vertical must be news, sports, entertainment, technology, education, gaming, or other.");
        }
        vertical = value as PublisherVertical;
        break;
      }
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
  return {
    kind: "audit",
    input: { domain: positionals[0]!, vertical, options },
    execution,
    format,
    compact,
    outputPath,
  };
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
  return {
    kind: "apply",
    input: { email, domain: positionals[0]! },
    options: state.options,
    format: state.format,
    outputPath: state.outputPath,
  };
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
    input: { ...input, domain: positionals[0]! } as SulvoSignupCreateAccountInput,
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
  return {
    kind: "signup-company",
    input: input as SulvoSignupCompanyInput,
    options: state.options,
    format: state.format,
    outputPath: state.outputPath,
  };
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

async function runSignupCommand(
  command: Exclude<
    PublicCliCommand,
    { kind: "help" } | { kind: "version" } | { kind: "audit" } | { kind: "onboarding" } | { kind: "boost" } | { kind: "issues" }
  >,
): Promise<SulvoSignupResult> {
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

function publicAuditInput(input: RevenueAuditInput): RevenueAuditInput {
  const options = { ...(input.options ?? {}), publicAdapter: true } as RevenueAuditInput["options"] & {
    publicAdapter: true;
  };
  return { ...input, options };
}

function exitForAuditReport(report: RevenueAuditReport): number {
  if (report.status === "completed") return PUBLIC_CLI_EXIT.success;
  if (report.status === "partial") return PUBLIC_CLI_EXIT.partial;
  return PUBLIC_CLI_EXIT.failed;
}

function exitForSignupResult(result: SulvoSignupResult): number {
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

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

async function withStoredConnectorToken(
  options: OnboardingClientOptions,
  credentialPath?: string,
  authorizationServerUrl?: string,
): Promise<OnboardingClientOptions> {
  if (options.accessToken || process.env.SULVO_CONNECTOR_TOKEN?.trim()) return options;
  return {
    ...options,
    accessTokenProvider: createStoredConnectorAccessTokenProvider(credentialPath, { authorizationServerUrl }),
  };
}

async function loginWithDeviceAuthorization(authorizationServerUrl?: string) {
  const grant = await beginConnectorDeviceAuthorization({}, { authorizationServerUrl });
  await writeToStderr(
    `Open ${grant.verificationUriComplete ?? grant.verificationUri} and confirm code ${grant.userCode}. Waiting for approval...\n`,
  );
  return pollConnectorDeviceAuthorization(grant);
}

function readValue(args: string[], index: number, flag: string): string {
  const value = args[index];
  if (!value || value.startsWith("-")) throw new CliUsageError(`${flag} requires a value.`);
  return value;
}

function hasHelpFlag(args: string[]): boolean {
  return args.includes("--help") || args.includes("-h");
}

async function writeOutput(text: string, outputPath: string | undefined): Promise<void> {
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
    "  publisher-revenue-audit --version",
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
    "  publisher-revenue-audit onboarding login | logout",
    "  publisher-revenue-audit onboarding start <domain> [--audit-artifact-id value] [--goal demand|adblock-recovery] [--retag now|after-approval]",
    "  publisher-revenue-audit onboarding status <workspace-id>",
    "  publisher-revenue-audit onboarding connect-provider <workspace-id> --provider gam|adsense",
    "  publisher-revenue-audit onboarding import-units|review-recommendations|save-plan|map-backup|installation|verify-installation|preflight|verify-ownership|lock|submit|rollback|smoke <workspace-id>",
    "  publisher-revenue-audit onboarding submit-site <workspace-id> --expected-version value   (retag-after-approval journeys)",
    "  publisher-revenue-audit onboarding set-journey <workspace-id> --expected-version value [--goal ...] [--retag ...]",
    "  publisher-revenue-audit issues https <domain> [--json|--csv|--markdown]",
    "  publisher-revenue-audit issues crawler <domain> [--json|--csv|--markdown]",
    "  publisher-revenue-audit issues agentic <domain> [--json|--csv|--markdown]",
    "  publisher-revenue-audit agentic <domain> [--json|--csv|--markdown]",
    "  publisher-revenue-audit boost [--cdn cloudflare|aws|fastly] [--dir path]   (set up Sulvo Boost first-party serving; x402 agent payments are on by default and settle to the Treasury, automatically paid out with your earnings at no fee)",
    "    On WordPress and would rather not use a terminal? A plugin deploys the worker to Cloudflare from WP Admin:",
    "    https://publisher-revenue-audit.sulvo.com/boost/installers/wordpress.zip",
    "    It recovers ad-blocked impressions but does not enable x402 agent payments — this command does both.",
    "",
    "Boost options:",
    "  --cdn cloudflare|aws|fastly",
    "  --dir path",
    "  --bundle-url URL",
    "  --receiver 0x… (your USDC treasury for x402 agent payments and wallet contributions)",
    "  --contribution micropayment|paid-subscription|email-capture (what the unblock mural asks a reader for)",
    "  --product-name NAME (max 60 characters; named in the paid-subscription sign-in prompt)",
    "  --publisher-redirect-url URL (http/https subscribe page; REQUIRED with --contribution paid-subscription)",
    "  The last three are per-domain Sulvo account settings, not installer values. This command",
    "  validates them and then prints exactly where to enter them — Sulvo dashboard: Recover >",
    "  Boost > choose the domain > Advanced settings. It cannot and does not save them for you.",
    "",
    "Issues options:",
    "  issues https     Certificate expiry, hostname, trust, HTTPS down, HTTP upgrade, 14-day warn",
    "  issues crawler   robots.txt + live AmazonAdBot/Googlebot probe (WAF rows need verification)",
    "  issues agentic   Could a buyer agent find and buy you? adagents.json, taxonomy, audiences, catalog",
    "  agentic          Same as issues agentic",
    "  --json | --csv | --markdown",
    "  --out path",
    "",
    "Audit options:",
    "  --json | --markdown | --markdown-and-json",
    "  --compact",
    "  --vertical news|sports|entertainment|technology|education|gaming|other",
    "  --max-pages 1..5",
    "  --include-evidence | --no-evidence",
    "  --api-url URL",
    "  --api-timeout-ms MS",
    "  --out path",
    "",
    "Signup options:",
    "  --json | --markdown",
    "  --signup-api-url URL",
    "  --signup-timeout-ms MS",
    "  --out path",
    "",
    "Onboarding options:",
    "  --token-env ENV (defaults to SULVO_CONNECTOR_TOKEN)",
    "  --expected-version N",
    "  --revision-id value",
    "  --stable-placement-id value",
    "  --provider gam|adsense",
    "  --provider-id value",
    "  --reason value",
    "  --data-json '{...}'",
    "  --idempotency-key value",
    "  --onboarding-api-url URL",
    "  --onboarding-timeout-ms MS",
    "  --auth-url URL | --credential-profile NAME",
    "  --headless (use device authorization instead of the default loopback browser login)",
    "  --json | --markdown | --out path",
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
