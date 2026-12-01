#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { preparePublicPackage } from "./prepare-public-package.mjs";

const forbiddenPatterns = [
  /^docs\//,
  /^dist\/cli\./,
  /^dist\/account\//,
  /^dist\/mcp\/server\./,
  /^dist\/mcp\/http\./,
  /^dist\/mcp\/chatgptServer\./,
  /^dist\/audit\/benchmarks\./,
  /^dist\/audit\/checklist\./,
  /^dist\/audit\/types\./,
  /^dist\/audit\/runAudit\./,
  /^dist\/audit\/artifacts\./,
  /^dist\/audit\/domain\./,
  /^dist\/audit\/http\./,
  /^dist\/audit\/limit\./,
  /^dist\/audit\/report\./,
  /^dist\/audit\/checks\//,
  /^dist\/http\./,
  /\.map$/,
  /\.test\./,
];
const forbiddenCommandPatterns = forbiddenPatterns.filter(
  (pattern) => String(pattern) !== String(/\.map$/) && String(pattern) !== String(/\.test\./),
);

const requiredFiles = [
  "dist/publicCli.js",
  "dist/publicTypes.js",
  "dist/index.js",
  "dist/version.js",
  "dist/client/auditExecutor.js",
  "dist/client/remote.js",
  "dist/client/responseBody.js",
  "dist/client/httpShared.js",
  "dist/client/onboardingClient.js",
  "dist/client/connectorAuth.js",
  "dist/client/connectorCredentials.js",
  "dist/contracts/onboardingV1.js",
  "dist/signup/accountApplication.js",
  "dist/mcp/publicServer.js",
  "dist/mcp/boostSetup.js",
  "dist/mcp/onboardingTools.js",
  "dist/mcp/stdio.js",
  "dist/mcp/mcpRunLogger.js",
  "dist/mcp/packagedInternalApiKey.js",
  "dist/audit/output.js",
  "dist/issues/httpsCertificate.js",
  "dist/issues/crawlerBlocks.js",
  "dist/issues/agenticReadiness.js",
  "dist/issues/output.js",
  "dist/issues/cli.js",
  "dist/issues/register.js",
  "README.md",
  "package.json",
];

// Relative runtime imports inside shipped modules that are allowed to resolve to a
// file NOT in the package, because the import is dynamic and try/catch-guarded
// (the private local audit engine, loaded only in private builds).
const allowedMissingImports = new Set(["dist/audit/runAudit.js"]);

// The remote/hosted MCP server (dev:mcp / start:mcp → src|dist/mcp/http.js) is the
// private "brain"; it is intentionally NOT shipped in the public package, so these
// server-run scripts are dev-only and exempt from the consumer-reference check.
const DEV_ONLY_SCRIPT_NAMES = new Set(["build", "check:public-package", "clean", "dev", "dev:mcp", "inspect", "prebuild", "prepare", "prepack", "smoke:cli", "smoke:mcp", "start:mcp", "test", "typecheck"]);

if (process.argv.includes("--self-test")) {
  runSelfTest();
  process.exit(0);
}

const { packageDir } = await preparePublicPackage({ quiet: true });
const pack = await runNpm(["pack", packageDir, "--dry-run", "--json"]);
const parsedPack = JSON.parse(pack.stdout);
// npm <= 11 prints an array of pack results; npm 12 prints an object keyed by package name.
const entries = Array.isArray(parsedPack)
  ? parsedPack
  : Array.isArray(parsedPack?.files)
    ? [parsedPack]
    : Object.values(parsedPack ?? {});
const files = entries[0]?.files?.map((file) => file.path) ?? [];
const packageJson = JSON.parse(await readFile(join(packageDir, "package.json"), "utf8"));

assertPublicPackageManifest(packageJson);

const forbidden = files.filter((file) => forbiddenPatterns.some((pattern) => pattern.test(file)));
if (forbidden.length > 0) {
  throw new Error(`Public package includes private or source-map files:\n${forbidden.join("\n")}`);
}

const missing = requiredFiles.filter((file) => !files.includes(file));
if (missing.length > 0) {
  throw new Error(`Public package is missing required adapter files:\n${missing.join("\n")}`);
}

const missingExports = exportedFiles(packageJson.exports).filter((file) => !files.includes(file));
if (missingExports.length > 0) {
  throw new Error(`Public package is missing exported files:\n${missingExports.join("\n")}`);
}

const forbiddenReferences = publicCommandReferences(packageJson)
  .filter((entry) => entry.requiredInPackage)
  .filter((entry) => forbiddenCommandPatterns.some((pattern) => pattern.test(entry.target)));
if (forbiddenReferences.length > 0) {
  throw new Error(
    `Public package scripts or bins reference private or omitted files:\n${forbiddenReferences
      .map((entry) => `${entry.name}: ${entry.target}`)
      .join("\n")}`,
  );
}

const missingRuntimeReferences = publicCommandReferences(packageJson)
  .filter((entry) => entry.requiredInPackage)
  .filter((entry) => !files.includes(entry.target));
if (missingRuntimeReferences.length > 0) {
  throw new Error(
    `Public package scripts or bins reference files omitted from the package:\n${missingRuntimeReferences
      .map((entry) => `${entry.name}: ${entry.target}`)
      .join("\n")}`,
  );
}

await assertImportGraphClosed(files, packageDir);
await assertNoSensitivePublicStrings(files, packageDir);
assertBoostBundlesPacked(files);

console.log(`Public package check passed. ${files.length} files included, private engine omitted.`);

/**
 * The CLI prefers the Boost installer bundled in this package because npm has already
 * integrity-checked it; the remote download is an unverified fallback. If a pack ships
 * without the tarballs that preference silently inverts and every publisher installs
 * from the network instead — which is exactly what a bare `tsc` prepack produced.
 */
function assertBoostBundlesPacked(packedFiles) {
  const required = ["cloudflare", "aws", "fastly"].map(cdn => `dist/assets/boost/${cdn}.tgz`);
  const missing = required.filter(target => !packedFiles.includes(target));
  if (!missing.length) return;
  throw new Error(
    `Boost installer bundles missing from the package:\n${missing.join("\n")}\n` +
      "The CLI would fall back to the unverified remote download. Run `npm run build` " +
      "(or ensure prepack copies runtime assets) before packing.",
  );
}

function assertPublicPackageManifest(packageJson) {
  const allowedDependencies = new Set(["@modelcontextprotocol/sdk", "zod"]);
  const dependencies = Object.keys(packageJson.dependencies ?? {});
  const forbiddenDependencies = dependencies.filter((dependency) => !allowedDependencies.has(dependency));
  if (forbiddenDependencies.length > 0) {
    throw new Error(`Public package declares non-adapter runtime dependencies:\n${forbiddenDependencies.join("\n")}`);
  }

  const allowedOptionalDependencies = new Set(["keytar"]);
  const optionalDependencies = Object.keys(packageJson.optionalDependencies ?? {});
  const forbiddenOptionalDependencies = optionalDependencies.filter((dependency) => !allowedOptionalDependencies.has(dependency));
  if (forbiddenOptionalDependencies.length > 0) {
    throw new Error(`Public package declares unsupported optional dependencies:\n${forbiddenOptionalDependencies.join("\n")}`);
  }
  const forbiddenTopLevelFields = ["devDependencies", "scripts"];
  const presentForbiddenFields = forbiddenTopLevelFields.filter((field) => packageJson[field] !== undefined);
  if (presentForbiddenFields.length > 0) {
    throw new Error(`Public package manifest includes consumer-unnecessary fields:\n${presentForbiddenFields.join("\n")}`);
  }
}

async function assertImportGraphClosed(packedFiles, packageDir) {
  const packed = new Set(packedFiles);
  const jsFiles = packedFiles.filter((file) => file.startsWith("dist/") && file.endsWith(".js"));
  const problems = [];
  for (const file of jsFiles) {
    const source = await readFile(join(packageDir, file), "utf8");
    for (const specifier of extractRelativeSpecifiers(source)) {
      const resolved = resolveSpecifier(file, specifier);
      if (!resolved || packed.has(resolved) || allowedMissingImports.has(resolved)) continue;
      problems.push(`${file} -> ${specifier} (resolves to ${resolved}, not in package)`);
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `Public package has runtime imports to files omitted from the package:\n${problems.join("\n")}`,
    );
  }
}

async function assertNoSensitivePublicStrings(packedFiles, packageDir) {
  const sensitivePatterns = [
    /Sulvo Premium/i,
    /Premium Ad Unit/i,
    /premium\\s\+ad\\s\+unit/i,
    /partner-onboard/i,
    /partner[.]onboard/i,
    /js\.sulvo\.com/i,
    /js\[.\]sulvo\[.\]com/i,
    /create_sulvo_ad_unit/i,
    /create_sulvo_interstitial_units/i,
    /create_sulvo_auto_sticky_units/i,
    /delete_sulvo_ad_unit/i,
    /get_sulvo_report/i,
    /save_sulvo_advanced_report/i,
    /list_sulvo_advanced_reports/i,
    /delete_sulvo_advanced_report/i,
    /get_publisher_monetization_benchmarks/i,
    /get_publisher_revenue_audit_checklist/i,
    /yield simulator/i,
    /conversion benchmark/i,
    /wrapper conversion/i,
    /adsense\\s\+conversion/i,
    /wrapper\\s\+yield\\s\+leak/i,
    /unblocked\\s\+revenue/i,
    /ad-unit generation/i,
    /whiteLabel/i,
    /partnerId/i,
    /enableBrowser/i,
    /enablePageSpeed/i,
    /includeScreenshots/i,
    /artifactsDir/i,
    /railway/i,
    /up\.railway\.app/i,
    /publisher-revenue-audit-mcp-production/i,
    /SULVO_API_KEY/i,
    /SULVO_API_URL/i,
    /github\.com\/Aratives\/publisher-revenue-audit-mcp/i,
    /arative\.ghe\.com\/Aratives\/publisher-revenue-audit-mcp/i,
  ];
  const textFiles = packedFiles.filter((file) => /\.(?:js|d\.ts|json|md|txt)$/i.test(file));
  const problems = [];
  for (const file of textFiles) {
    const source = await readFile(join(packageDir, file), "utf8");
    for (const pattern of sensitivePatterns) {
      // package.json metadata is the one place the public repository URL must
      // appear: npm trusted publishing validates the publish identity against
      // the repository field, so the repo-URL scrub does not apply to it.
      if (file === "package.json" && /publisher-revenue-audit-mcp/i.test(String(pattern))) continue;
      if (pattern.test(source)) problems.push(`${file}: ${pattern}`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`Public package includes sensitive Sulvo/ad-unit implementation strings:\n${problems.join("\n")}`);
  }
}

function extractRelativeSpecifiers(source) {
  const specifiers = new Set();
  const patterns = [
    /\bfrom\s*["'](\.[^"']+)["']/g,
    /\bimport\s*\(\s*["'](\.[^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(source)) !== null) specifiers.add(match[1]);
  }
  return [...specifiers];
}

function resolveSpecifier(fromFile, specifier) {
  // Only emitted ESM .js specifiers participate in the runtime graph; type-only
  // imports are erased by tsc and never appear in the compiled .js.
  if (!specifier.endsWith(".js")) return undefined;
  const stack = fromFile.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.join("/");
}

function exportedFiles(exportsMap) {
  const targets = new Set();
  collectExportTargets(exportsMap, targets);
  return [...targets].map((target) => target.replace(/^\.\//, "")).filter((target) => target.startsWith("dist/"));
}

function collectExportTargets(value, targets) {
  if (typeof value === "string") {
    targets.add(value);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const entry of Object.values(value)) collectExportTargets(entry, targets);
}

function publicCommandReferences(packageJson) {
  const entries = [];
  for (const [name, target] of Object.entries(packageJson.bin ?? {})) {
    if (typeof target === "string") entries.push({ name: `bin.${name}`, target, requiredInPackage: true });
  }
  for (const [name, command] of Object.entries(packageJson.scripts ?? {})) {
    if (typeof command !== "string") continue;
    const matches = command.matchAll(/(?:^|\s)(?:node|tsx)\s+([^\s]+)/g);
    for (const match of matches) {
      if (match[1]) {
        entries.push({
          name: `scripts.${name}`,
          target: match[1].replace(/^\.\//, ""),
          requiredInPackage: !DEV_ONLY_SCRIPT_NAMES.has(name),
        });
      }
    }
  }
  return entries;
}

function runSelfTest() {
  assertPublicPackageManifest({
    dependencies: {
      "@modelcontextprotocol/sdk": "^1.0.0",
      zod: "^3.25.0",
    },
  });
  let rejectedManifest = false;
  try {
    assertPublicPackageManifest({
      dependencies: {
        "@modelcontextprotocol/sdk": "^1.0.0",
        express: "^5.2.1",
        zod: "^3.25.0",
      },
      optionalDependencies: {
        playwright: "^1.60.0",
      },
      scripts: {
        prepare: "tsc -p tsconfig.json",
      },
    });
  } catch {
    rejectedManifest = true;
  }
  if (!rejectedManifest) {
    throw new Error("Self-test failed: unsafe public package manifest was not rejected.");
  }

  const references = publicCommandReferences({
    bin: { good: "dist/publicCli.js" },
    scripts: {
      start: "node dist/missing.js",
      test: "node dist/test-runner.test.js",
    },
  });
  const missing = references.filter((entry) => entry.requiredInPackage).filter((entry) => !["dist/publicCli.js"].includes(entry.target));
  if (missing.length !== 1 || missing[0]?.target !== "dist/missing.js") {
    throw new Error("Self-test failed: omitted runtime script target was not detected.");
  }
  console.log("Public package check self-test passed.");
}

async function runNpm(args) {
  const npmCli = process.env.npm_execpath;
  if (npmCli && /(?:^|[\\/])npm-cli\.js$/i.test(npmCli)) {
    if (/\.(?:cmd|bat|ps1)$/i.test(npmCli)) return run(npmCli, args, true);
    return run(process.execPath, [npmCli, ...args], false);
  }
  // `pnpm run` sets npm_execpath to pnpm itself. Its pack command interleaves
  // lifecycle output with --json, so prefer Node's colocated npm CLI when present.
  const bundledNpmCli = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  if (existsSync(bundledNpmCli)) return run(process.execPath, [bundledNpmCli, ...args], false);
  const pathNpmCli = (process.env.PATH ?? "")
    .split(delimiter)
    .map((entry) => join(entry, "node_modules", "npm", "bin", "npm-cli.js"))
    .find(existsSync);
  if (pathNpmCli) return run(process.execPath, [pathNpmCli, ...args], false);
  try {
    return await run("npm", args, true);
  } catch (error) {
    const fallback = process.env.PNPM_EXECUTABLE;
    if (!fallback || !isMissingPackageManagerError(error)) throw error;
    return run(fallback, args, true);
  }
}

function isMissingPackageManagerError(error) {
  return error instanceof Error && /not recognized|ENOENT|spawn npm/i.test(error.message);
}

function run(command, args, shell) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: process.cwd(),
      shell,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`,
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`npm pack failed with exit ${code}.\n${stderr}`));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}
