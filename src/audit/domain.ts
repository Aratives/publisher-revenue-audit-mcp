import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { domainToASCII } from "node:url";

export interface NormalizedTarget {
  input: string;
  hostname: string;
  origin: string;
  homepageUrl: string;
  adsTxtUrl: string;
}

export interface PublicDnsRecord {
  address: string;
  family: 4 | 6;
}

export class UnsafeTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeTargetError";
  }
}

export function normalizeTarget(input: string): NormalizedTarget {
  const raw = input.trim();
  if (!raw) throw new UnsafeTargetError("Domain is required.");

  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  const url = new URL(withProtocol);

  if (!["http:", "https:"].includes(url.protocol)) {
    throw new UnsafeTargetError("Only HTTP and HTTPS targets are supported.");
  }
  if (url.username || url.password) {
    throw new UnsafeTargetError("User info in URLs is not supported.");
  }

  const hostname = domainToASCII(url.hostname.replace(/\.$/, "").toLowerCase());
  if (!hostname) throw new UnsafeTargetError("Target hostname is invalid.");
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new UnsafeTargetError("Localhost targets are not allowed.");
  }
  if (!hostname.includes(".") && !isIP(hostname)) {
    throw new UnsafeTargetError("Internal hostnames are not allowed. Use a public domain.");
  }
  if (isIP(hostname)) {
    throw new UnsafeTargetError("Raw IP targets are not allowed. Use a public publisher domain.");
  }

  const origin = `${url.protocol}//${hostname}${url.port ? `:${url.port}` : ""}`;
  return {
    input,
    hostname,
    origin,
    homepageUrl: `${origin}/`,
    adsTxtUrl: `${origin}/ads.txt`,
  };
}

export async function assertPublicHostname(hostname: string): Promise<string[]> {
  const records = await resolvePublicHostname(hostname);
  return records.map((record) => record.address);
}

export async function resolvePublicHostname(hostname: string): Promise<PublicDnsRecord[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return assertPublicResolvedAddresses(hostname, records);
}

export function assertPublicResolvedAddresses(
  hostname: string,
  records: Array<{ address: string; family: number }>,
): PublicDnsRecord[] {
  if (records.length === 0) {
    throw new UnsafeTargetError(`No DNS records found for ${hostname}.`);
  }

  const addresses = records.map((record) => record.address);
  const unsafe = addresses.find((address) => isPrivateOrReservedAddress(address));
  if (unsafe) {
    throw new UnsafeTargetError(`Target resolves to a private or reserved address (${unsafe}).`);
  }
  return records.map((record) => ({
    address: record.address,
    family: record.family === 6 ? 6 : 4,
  }));
}

export async function assertPublicUrl(url: URL): Promise<void> {
  const target = normalizeTarget(url.href);
  await assertPublicHostname(target.hostname);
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
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateOrReservedIpv6(address: string): boolean {
  const value = address.toLowerCase();
  return (
    value === "::" ||
    value === "::1" ||
    value.startsWith("fc") ||
    value.startsWith("fd") ||
    value.startsWith("fe8") ||
    value.startsWith("fe9") ||
    value.startsWith("fea") ||
    value.startsWith("feb") ||
    value.startsWith("ff")
  );
}
