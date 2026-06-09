import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { RevenueAuditArtifact } from "./types.js";

export interface WriteArtifactInput {
  artifactsDir?: string;
  domain: string;
  name: string;
  extension: string;
  mimeType: string;
  description: string;
  type: RevenueAuditArtifact["type"];
  body: string | Uint8Array;
}

const DEFAULT_ARTIFACTS_DIR = "audit-artifacts";

export async function writeArtifact(input: WriteArtifactInput): Promise<RevenueAuditArtifact> {
  const artifactsDir = safeRelativeDir(input.artifactsDir || process.env.AUDIT_ARTIFACTS_DIR || DEFAULT_ARTIFACTS_DIR);
  const safeDomain = safeName(input.domain);
  const safeFile = `${safeName(input.name)}.${safeExtension(input.extension)}`;
  const relativePath = toPosixPath(path.join(artifactsDir, safeDomain, safeFile));
  const absolutePath = path.resolve(process.cwd(), relativePath);
  const absoluteRoot = path.resolve(process.cwd(), artifactsDir);

  if (!absolutePath.startsWith(`${absoluteRoot}${path.sep}`)) {
    throw new Error("Artifact path escaped the configured artifact directory.");
  }

  await mkdir(path.dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, input.body);

  return {
    type: input.type,
    name: input.name,
    relativePath,
    mimeType: input.mimeType,
    description: input.description,
  };
}

function safeExtension(value: string): string {
  const normalized = value.trim().replace(/^\.+/, "").toLowerCase();
  if (!/^[a-z0-9]{1,12}$/.test(normalized)) {
    throw new Error("artifact extension must be a simple alphanumeric file extension.");
  }
  return normalized;
}

function safeRelativeDir(value: string): string {
  const raw = value.trim();
  const rawParts = raw.split(/[\\/]+/).filter(Boolean);
  const normalized = path.normalize(raw);
  if (
    !raw ||
    rawParts.includes("..") ||
    !normalized ||
    normalized === "." ||
    normalized === ".." ||
    /^[a-zA-Z]:/.test(normalized) ||
    normalized.startsWith(`..${path.sep}`) ||
    path.isAbsolute(normalized) ||
    normalized.includes(`${path.sep}..${path.sep}`)
  ) {
    throw new Error("artifactsDir must be a relative directory inside the current workspace.");
  }
  return normalized;
}

function safeName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "artifact";
}

function toPosixPath(value: string): string {
  return value.replace(/[\\/]+/g, "/");
}
