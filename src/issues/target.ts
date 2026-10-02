import { lookup as lookupWithCallback, type LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { isIP, type LookupFunction } from "node:net";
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

/**
 * Rejects a target whose DNS answer includes a private or reserved address, with a clear error.
 * A failed lookup is left to the checks themselves, which report the site as unreachable.
 */
export async function rejectPrivateTarget(hostname: string): Promise<void> {
  let records: LookupAddress[];
  try {
    records = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    return;
  }
  const unsafe = records.find((record) => isPrivateOrReservedAddress(record.address));
  if (unsafe) {
    throw new UnsafeIssueTargetError(`Target resolves to a private or reserved address (${unsafe.address}).`);
  }
}

/**
 * DNS lookup for outbound check requests. It resolves like dns.lookup but refuses private and
 * reserved addresses. Node calls it at connect time for every request and redirect hop, so a host
 * that resolves, or re-resolves, to an internal address is never contacted.
 */
export const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  lookupWithCallback(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      callback(error, "");
      return;
    }
    const unsafe = addresses.find((entry) => isPrivateOrReservedAddress(entry.address));
    if (unsafe) {
      const refusal: NodeJS.ErrnoException = new UnsafeIssueTargetError(
        `Refusing to contact a private or reserved address (${unsafe.address}).`,
      );
      refusal.code = "EUNSAFEADDRESS";
      callback(refusal, "");
      return;
    }
    if (addresses.length === 0) {
      const missing: NodeJS.ErrnoException = new Error(`No DNS records found for ${hostname}.`);
      missing.code = "ENOTFOUND";
      callback(missing, "");
      return;
    }
    if (options.all) {
      callback(null, addresses);
      return;
    }
    const [first] = addresses;
    callback(null, first.address, first.family);
  });
};

/** Node skips the lookup function for IP-literal hosts, so redirects to one are checked here. */
export function isUnsafeLiteralHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "");
  return isIP(host) !== 0 && isPrivateOrReservedAddress(host);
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

// Mirrors src/audit/domain.ts, which is not in the public npm package that ships these checks.
function isPrivateOrReservedIpv6(address: string): boolean {
  const value = address.toLowerCase();
  const mappedIpv4 = extractMappedIpv4(value);
  if (mappedIpv4) return isPrivateOrReservedIpv4(mappedIpv4);

  return (
    value === "::" ||
    value === "::1" ||
    isIpv6InCidr(value, "::", 96) ||
    isIpv6InCidr(value, "64:ff9b::", 96) ||
    isIpv6InCidr(value, "64:ff9b:1::", 48) ||
    isIpv6InCidr(value, "100::", 64) ||
    isIpv6InCidr(value, "2001:2::", 48) ||
    isIpv6InCidr(value, "2001:10::", 28) ||
    isIpv6InCidr(value, "2001:db8::", 32) ||
    isIpv6InCidr(value, "2002::", 16) ||
    isIpv6InCidr(value, "fc00::", 7) ||
    isIpv6InCidr(value, "fec0::", 10) ||
    isIpv6InCidr(value, "fe80::", 10) ||
    isIpv6InCidr(value, "ff00::", 8)
  );
}

function extractMappedIpv4(address: string): string | undefined {
  const dotted = address.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted) return dotted[1];

  const mapped = ipv6ToBigInt(address);
  if (mapped === undefined || !isIpv6InCidr(address, "::ffff:0:0", 96)) return undefined;
  const ipv4 = Number(mapped & 0xffffffffn);
  return [(ipv4 >>> 24) & 255, (ipv4 >>> 16) & 255, (ipv4 >>> 8) & 255, ipv4 & 255].join(".");
}

function isIpv6InCidr(address: string, range: string, prefixBits: number): boolean {
  const value = ipv6ToBigInt(address);
  const base = ipv6ToBigInt(range);
  if (value === undefined || base === undefined) return true;
  const mask = ((1n << BigInt(prefixBits)) - 1n) << BigInt(128 - prefixBits);
  return (value & mask) === (base & mask);
}

function ipv6ToBigInt(address: string): bigint | undefined {
  const parts = address.split("::");
  if (parts.length > 2) return undefined;

  const left = parseIpv6Pieces(parts[0]);
  const right = parts.length === 2 ? parseIpv6Pieces(parts[1]) : [];
  if (!left || !right) return undefined;

  const missing = parts.length === 2 ? 8 - left.length - right.length : 0;
  if (missing < 0) return undefined;

  const hextets = parts.length === 2 ? [...left, ...Array<number>(missing).fill(0), ...right] : left;
  if (hextets.length !== 8) return undefined;

  return hextets.reduce((acc, hextet) => (acc << 16n) + BigInt(hextet), 0n);
}

function parseIpv6Pieces(value: string): number[] | undefined {
  if (!value) return [];
  const pieces = value.split(":");
  const hextets: number[] = [];
  for (const piece of pieces) {
    if (!piece) return undefined;
    if (piece.includes(".")) {
      const octets = piece.split(".").map((part) => Number(part));
      if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
        return undefined;
      }
      hextets.push((octets[0] << 8) + octets[1], (octets[2] << 8) + octets[3]);
      continue;
    }
    if (!/^[0-9a-f]{1,4}$/i.test(piece)) return undefined;
    hextets.push(Number.parseInt(piece, 16));
  }
  return hextets;
}

function isDefaultPort(protocol: string, port: string): boolean {
  return (protocol === "http:" && port === "80") || (protocol === "https:" && port === "443");
}
