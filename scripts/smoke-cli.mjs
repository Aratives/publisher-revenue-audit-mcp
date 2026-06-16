#!/usr/bin/env node
import { spawn } from "node:child_process";

const node = process.execPath;

const checklist = await run(["dist/cli.js", "checklist"]);
assert(checklist.stdout.includes("Publisher Public Revenue Screen Checklist"), "checklist output missing expected heading");

const benchmarks = await run(["dist/cli.js", "benchmarks", "--vertical", "technology", "--json"]);
const parsedBenchmarks = JSON.parse(benchmarks.stdout);
assert(parsedBenchmarks.vertical === "technology", "benchmark vertical should be technology");
assert(parsedBenchmarks.benchmark?.lift === "+216%", "technology benchmark lift should be +216%");

const rejected = await run(["dist/cli.js", "localhost", "--json", "--max-pages", "1"], [3]);
const rejectedReport = JSON.parse(rejected.stdout);
assert(rejectedReport.status === "failed", "localhost audit should fail safely");
assert(
  rejectedReport.findings?.[0]?.title === "Audit target failed validation or fetch",
  "localhost audit should return target validation finding",
);

const compact = await run(["dist/cli.js", "localhost", "--compact", "--max-pages", "1"], [3]);
const compactReport = JSON.parse(compact.stdout);
assert(compactReport.findingCounts?.fail === 1, "compact audit should include finding counts");
assert(!("markdown" in compactReport), "compact audit should omit full markdown");

const help = await run(["dist/cli.js", "--help"]);
assert(help.stdout.includes("signup create-account"), "help output should include normal Sulvo signup commands");
assert(help.stdout.includes("signup documents"), "help output should include Sulvo document upload command");
assert(help.stdout.includes("signup status"), "help output should include Sulvo status command");

const signupStartHelp = await run(["dist/cli.js", "signup", "start", "--help"]);
assert(signupStartHelp.stdout.includes("signup start"), "signup start help should exit cleanly with usage text");

const signupDocumentsHelp = await run(["dist/cli.js", "signup", "documents", "--help"]);
assert(signupDocumentsHelp.stdout.includes("signup documents"), "signup documents help should exit cleanly with usage text");

console.log("CLI smoke passed. Commands: checklist, benchmarks, audit json, audit compact, signup help.");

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
