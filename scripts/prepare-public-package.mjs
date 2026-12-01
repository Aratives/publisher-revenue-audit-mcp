#!/usr/bin/env node
import { copyFile, mkdir, readFile, rm, stat, chmod, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

export const PUBLIC_PACKAGE_DIR = ".public-package";

const PUBLIC_RUNTIME_DEPENDENCIES = ["@modelcontextprotocol/sdk", "zod"];
const PUBLIC_OPTIONAL_DEPENDENCIES = ["keytar"];

export async function preparePublicPackage(options = {}) {
  const packageDir = options.packageDir ?? PUBLIC_PACKAGE_DIR;
  const packageJson = JSON.parse(await readFile("package.json", "utf8"));
  const files = packageJson.files ?? [];

  if (!Array.isArray(files) || files.length === 0) {
    throw new Error("package.json must define the public package file allowlist.");
  }

  await rm(packageDir, { recursive: true, force: true });
  await mkdir(packageDir, { recursive: true });

  for (const file of files) {
    await copyPublicFile(file, packageDir);
  }

  const publicPackageJson = buildPublicPackageJson(packageJson);
  await writeFile(join(packageDir, "package.json"), `${JSON.stringify(publicPackageJson, null, 2)}\n`);

  if (!options.quiet) {
    console.log(`Prepared ${packageJson.name}@${packageJson.version} public package in ${packageDir}.`);
  }

  return { packageDir, packageJson: publicPackageJson };
}

function buildPublicPackageJson(packageJson) {
  const dependencies = {};
  for (const name of PUBLIC_RUNTIME_DEPENDENCIES) {
    const version = packageJson.dependencies?.[name];
    if (!version) throw new Error(`Missing required public runtime dependency: ${name}`);
    dependencies[name] = version;
  }
  const optionalDependencies = {};
  for (const name of PUBLIC_OPTIONAL_DEPENDENCIES) {
    const version = packageJson.optionalDependencies?.[name];
    if (!version) throw new Error(`Missing required public optional dependency: ${name}`);
    optionalDependencies[name] = version;
  }

  return copyDefinedProperties({
    name: packageJson.name,
    version: packageJson.version,
    mcpName: packageJson.mcpName,
    description: packageJson.description,
    type: packageJson.type,
    main: packageJson.main,
    types: packageJson.types,
    exports: packageJson.exports,
    bin: packageJson.bin,
    files: packageJson.files,
    keywords: packageJson.keywords,
    author: packageJson.author,
    license: packageJson.license,
    homepage: packageJson.homepage,
    // npm trusted publishing validates the identity token against the
    // repository declared in the published package.json; it must match the
    // GitHub repository the workflow runs in (Aratives/publisher-revenue-audit-mcp).
    repository: packageJson.repository ?? {
      type: "git",
      url: "git+https://github.com/Aratives/publisher-revenue-audit-mcp.git",
    },
    engines: packageJson.engines,
    publishConfig: { access: "public" },
    dependencies,
    optionalDependencies,
  });
}

function copyDefinedProperties(value) {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}

async function copyPublicFile(file, packageDir) {
  const sourceStats = await stat(file);
  if (!sourceStats.isFile()) {
    throw new Error(`Public package file allowlist entry is not a file: ${file}`);
  }

  const target = join(packageDir, file);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(file, target);

  if (file === "dist/publicCli.js" || file === "dist/mcp/stdio.js") {
    await chmod(target, 0o755);
  }
}

const directRunUrl = process.argv[1] ? pathToFileURL(process.argv[1]).href : undefined;
if (import.meta.url === directRunUrl) {
  await preparePublicPackage();
}
