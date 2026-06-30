#!/usr/bin/env node
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";

const node = process.execPath;

const help = await run(["dist/publicCli.js", "--help"]);
assert(help.stdout.includes("publisher-revenue-audit signup create-account"), "help output should include normal Sulvo signup commands");
assert(help.stdout.includes("signup documents"), "help output should include Sulvo document command");
assert(!help.stdout.includes("ad-unit create"), "public help must not expose ad-unit commands");
assert(!help.stdout.includes("report advanced"), "public help must not expose report commands");

const signupStartHelp = await run(["dist/publicCli.js", "signup", "start", "--help"]);
assert(signupStartHelp.stdout.includes("signup start"), "signup start help should exit cleanly with usage text");

const signupDocumentsHelp = await run(["dist/publicCli.js", "signup", "documents", "--help"]);
assert(signupDocumentsHelp.stdout.includes("signup documents"), "signup documents help should exit cleanly with usage text");

await assertBinSymlinkHelpWorks();

const privateCommand = await run(["dist/publicCli.js", "ad-unit"], [64]);
assert(privateCommand.stderr.includes("not part of the public package"), "private command should be rejected by the public CLI");

console.log("CLI smoke passed. Public commands: audit help, signup help, private command rejection.");

function run(args, allowedExitCodes = [0]) {
  return new Promise((resolve, reject) => {
    const child = spawn(node, args, { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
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
      if (!allowedExitCodes.includes(code ?? -1)) {
        reject(new Error(`Expected exit ${allowedExitCodes.join("/")} but got ${code}. stderr: ${stderr}`));
        return;
      }
      resolve({ stdout, stderr, code });
    });
  });
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function assertBinSymlinkHelpWorks() {
  const tempDir = await mkdtemp(join(tmpdir(), "publisher-revenue-audit-bin-"));
  const binPath = join(tempDir, "publisher-revenue-audit");
  try {
    const entrypoint = resolve("dist/publicCli.js");
    try {
      await symlink(entrypoint, binPath);
    } catch (error) {
      if (process.platform !== "win32" || error?.code !== "EPERM") throw error;
      console.warn("Skipping bin symlink smoke: Windows denied symlink creation.");
      return;
    }
    const binHelp = await run([binPath, "--help"]);
    assert(
      binHelp.stdout.includes("publisher-revenue-audit signup create-account"),
      "published bin symlink should execute the CLI entrypoint",
    );
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
