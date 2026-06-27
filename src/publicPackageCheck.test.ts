import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";

test("public package check catches omitted runtime script targets", async () => {
  const result = await runNode(["scripts/check-public-package.mjs", "--self-test"]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /self-test passed/);
});

test("live audit endpoint check self-test covers bounded response reads", async () => {
  const result = await runNode(["scripts/check-live-audit-endpoint.mjs", "--self-test"]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /self-test passed/);
});

function runNode(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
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
      resolve({ code, stdout, stderr });
    });
  });
}
