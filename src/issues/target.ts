import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { domainToASCII } from "node:url";

export interface NormalizedIssueTarget {
  input: string;
  hostname: string;
  origin: string;
}

export class UnsafeIssueTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeIssueTargetError";
  }
}

export function normalizeTarget(input: string): NormalizedIssueTarget {
  const raw = input.trim();
  if (!raw) throw new UnsafeIssueTargetError("Domain is required.");

  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(withProtocol);
  } catch {
    throw new UnsafeIssueTargetError("Target URL is invalid.");
  }

  if (!["http:", "https:"].includes(url.protocol)) {
    throw new UnsafeIssueTargetError("Only HTTP and HTTPS targets are supported.");
  }
  if (url.username || url.password) {
    throw new UnsafeIssueTargetError("User info in URLs is not supported.");
  }
  if (url.port && !isDefaultPort(url.protocol, url.port)) {
    throw new UnsafeIssueTargetError("Only standard HTTP and HTTPS ports are supported.");
  }

  const hostname = domainToASCII(url.hostname.replace(/\.$/, "").toLowerCase());
  if (!hostname) throw new UnsafeIssueTargetError("Target hostname is invalid.");
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new UnsafeIssueTargetError("Localhost targets are not allowed.");
  }
  if (!hostname.includes(".") && !isIP(hostname)) {
    throw new UnsafeIssueTargetError("Internal hostnames are not allowed. Use a public domain.");
  }
  if (isIP(hostname)) {
    throw new UnsafeIssueTargetError("Raw IP targets are not allowed. Use a public publisher domain.");
  }

  const origin = `${url.protocol}//${hostname}${url.port ? `:${url.port}` : ""}`;
  return { input, hostname, origin };
}

export async function assertPublicHostname(hostname: string): Promise<string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  if (records.length === 0) {
    throw new UnsafeIssueTargetError(`No DNS records found for ${hostname}.`);
  }
  const unsafe = records.map((record) => record.address).find((address) => isPrivateOrReservedAddress(address));
  if (unsafe) {
    throw new UnsafeIssueTargetError(`Target resolves to a private or reserved address (${unsafe}).`);
  }
  return records.slice(0, 3).map((record) => record.address);
}

export function isPrivateOrReservedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPrivateOrReservedIpv4(address);
  if (family === 6) return isPrivateOrReservedIpv6(address);
  return true;
}

function isPrivateOrReservedIpv4(address: string): boolean {
  const octets = address.split(".").map((part) => Number(part));
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b] = octets;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && octets[2] === 0) ||
    (a === 192 && b === 0 && octets[2] === 2) ||
    (a === 192 && b === 88 && octets[2] === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && octets[2] === 100) ||
    (a === 203 && b === 0 && octets[2] === 113) ||
    a >= 224
  );
}

function isPrivateOrReservedIpv6(address: string): boolean {
  const value = address.toLowerCase();
  return value === "::" || value === "::1" || value.startsWith("fe80:") || value.startsWith("fc") || value.startsWith("fd");
}

function isDefaultPort(protocol: string, port: string): boolean {
  return (protocol === "http:" && port === "80") || (protocol === "https:" && port === "443");
}
