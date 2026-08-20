#!/usr/bin/env node
import { spawn } from "node:child_process";

const node = process.execPath;

const help = await run(["dist/publicCli.js", "--help"]);
assert(help.stdout.includes("signup create-account"), "help output should include normal Sulvo signup commands");
assert(help.stdout.includes("signup documents"), "help output should include Sulvo document upload command");
assert(!help.stdout.includes("ad-unit create"), "public help should not include private ad-unit commands");

const signupStartHelp = await run(["dist/publicCli.js", "signup", "start", "--help"]);
assert(signupStartHelp.stdout.includes("signup start"), "signup start help should exit cleanly with usage text");

const rejectedChecklist = await run(["dist/publicCli.js", "checklist"], [64]);
assert(rejectedChecklist.stderr.includes("not part of the public package"), "checklist should be rejected in public CLI");

const rejectedAdUnit = await run(["dist/publicCli.js", "ad-unit", "create", "example.com"], [64]);
assert(rejectedAdUnit.stderr.includes("not part of the public package"), "ad-unit should be rejected in public CLI");

const status = await run(["dist/publicCli.js", "signup", "status", "--user-id", "abc123", "--json"], [2]);
const parsedStatus = JSON.parse(status.stdout);
assert(parsedStatus.status === "status_unavailable", "signup status should be the documented public limitation");

console.log("Public CLI smoke passed. Commands: help, signup help/status, private command rejection.");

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