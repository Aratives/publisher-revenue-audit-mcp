import test from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";

import { writeArtifact } from "./artifacts.js";

test("writeArtifact rejects artifact directories outside a named relative folder", async () => {
  const invalidDirs = ["../audit-artifacts", "foo/..", ".", "foo/../bar", "C:/tmp/out"];

  for (const artifactsDir of invalidDirs) {
    await assert.rejects(
      () =>
        writeArtifact({
          artifactsDir,
          domain: "example.com",
          name: "probe",
          extension: "txt",
          mimeType: "text/plain",
          description: "probe",
          type: "report",
          body: "probe",
        }),
      /artifactsDir must be a relative directory/,
      artifactsDir,
    );
  }
});

test("writeArtifact rejects unsafe artifact extensions", async () => {
  for (const extension of ["../txt", "png/../txt", ".tar.gz", "", "x".repeat(13)]) {
    await assert.rejects(
      () =>
        writeArtifact({
          artifactsDir: "audit-artifacts-test",
          domain: "example.com",
          name: "probe",
          extension,
          mimeType: "text/plain",
          description: "probe",
          type: "report",
          body: "probe",
        }),
      /artifact extension must be a simple alphanumeric file extension/,
      extension,
    );
  }
});

test("writeArtifact writes under a sanitized relative artifact directory", async () => {
  const artifactsDir = `audit-artifacts-test-${Date.now()}`;

  try {
    const artifact = await writeArtifact({
      artifactsDir,
      domain: "Example.COM",
      name: "homepage render",
      extension: ".txt",
      mimeType: "text/plain",
      description: "probe",
      type: "report",
      body: "probe",
    });

    assert.equal(artifact.relativePath, `${artifactsDir}/example.com/homepage-render.txt`);
  } finally {
    await rm(artifactsDir, { recursive: true, force: true });
  }
});
