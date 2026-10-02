import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect as tlsConnect } from "node:tls";
import { isIP } from "node:net";

import { assertPublicHostname, isUnsafeLiteralHost, normalizeTarget, publicOnlyLookup, rejectPrivateTarget } from "./target.js";

export const HTTPS_ISSUE_CODES = [
  "CERT_EXPIRED",
  "CERT_HOSTNAME",
  "CERT_UNTRUSTED",
  "HTTPS_DOWN",
  "HTTP_NO_UPGRADE",
  "CERT_EXPIRES_SOON",
] as const;

export type HttpsIssueCode = (typeof HTTPS_ISSUE_CODES)[number];

export type IssueSeverity = "fail" | "warn";

export const HTTPS_FIX =
  "Install a valid certificate for the live hostname, 301 HTTP to HTTPS, and do not bounce back to http://.";

export const HTTPS_MEANING: Record<HttpsIssueCode, string> = {
  CERT_EXPIRED: "Cert valid_to is past",
  CERT_HOSTNAME: "Live host not in SAN",
  CERT_UNTRUSTED: "Self-signed / broken chain (SELF_SIGNED_CERT_IN_CHAIN, etc.)",
  HTTPS_DOWN: "Handshake or HTTPS never returns",
  HTTP_NO_UPGRADE: "HTTP 200 or redirects to http://",
  CERT_EXPIRES_SOON: "≤ 14 days left",
};

const CERT_EXPIRES_SOON_DAYS = 14;
const DEFAULT_TIMEOUT_MS = 12_000;

export interface HttpsIssueRow {
  domain: string;
  code: HttpsIssueCode;
  severity: IssueSeverity;
  cert_expiry: string;
  days_to_expiry: number | "";
  issuer: string;
  https_status: number | "";
  http_status: number | "";
  redirect_target: string;
  meaning: string;
  fix: string;
  lookback_earnings: number | "";
  checked_at: string;
}

export interface PeerCertificateInfo {
  validTo?: string;
  issuer?: string;
  subject?: string;
  subjectaltname?: string;
}

export interface TlsProbeResult {
  ok: boolean;
  authorized: boolean;
  authorizationError?: string;
  certificate?: PeerCertificateInfo;
  errorCode?: string;
  error?: string;
}

export interface HttpProbeResult {
  status: number;
  location: string;
  error?: string;
}

export interface HttpsCertificateDependencies {
  now?: () => Date;
  timeoutMs?: number;
  lookbackEarnings?: number | "";
  resolveHost?: (hostname: string) => Promise<boolean>;
  probeTls?: (hostname: string) => Promise<TlsProbeResult>;
  requestHttps?: (hostname: string) => Promise<HttpProbeResult>;
  requestHttp?: (hostname: string) => Promise<HttpProbeResult>;
}

export interface HttpsCertificateReport {
  domain: string;
  hosts: string[];
  rows: HttpsIssueRow[];
  skipped: boolean;
  checkedAt: string;
}

export async function checkHttpsCertificate(
  input: string,
  dependencies: HttpsCertificateDependencies = {},
): Promise<HttpsCertificateReport> {
  const now = dependencies.now ?? (() => new Date());
  const checkedAt = now().toISOString();
  const target = normalizeTarget(input);
  const apex = stripWww(target.hostname);
  await rejectPrivateTarget(apex);
  const hosts = await hostsThatServe(apex, dependencies);
  const rows: HttpsIssueRow[] = [];
  let reachable = 0;

  for (const host of hosts) {
    const observation = await observeHost(host, dependencies);
    if (observation.httpsReachable || observation.httpReachable) reachable += 1;
    if (!observation.httpsReachable && !observation.httpReachable) continue;
    rows.push(...classifyHttpsObservation(host, observation, checkedAt, dependencies.lookbackEarnings ?? ""));
  }

  return {
    domain: apex,
    hosts,
    rows,
    skipped: reachable === 0,
    checkedAt,
  };
}

export function classifyHttpsObservation(
  host: string,
  observation: HostObservation,
  checkedAt: string,
  lookbackEarnings: number | "" = "",
): HttpsIssueRow[] {
  if (!observation.httpsReachable && !observation.httpReachable) return [];

  const codes: HttpsIssueCode[] = [];
  if (!observation.httpsReachable) {
    codes.push("HTTPS_DOWN");
  } else {
    if (observation.certExpired) codes.push("CERT_EXPIRED");
    else if (observation.hostnameMismatch) codes.push("CERT_HOSTNAME");
    else if (observation.untrusted) codes.push("CERT_UNTRUSTED");
    if (
      observation.daysToExpiry !== "" &&
      observation.daysToExpiry >= 0 &&
      observation.daysToExpiry <= CERT_EXPIRES_SOON_DAYS &&
      !observation.certExpired
    ) {
      codes.push("CERT_EXPIRES_SOON");
    }
  }

  if (observation.httpReachable && !observation.httpUpgradesToHttps) {
    codes.push("HTTP_NO_UPGRADE");
  }

  return codes.map((code) =>
    rowFor(host, code, observation, checkedAt, lookbackEarnings),
  );
}

export interface HostObservation {
  httpsReachable: boolean;
  httpReachable: boolean;
  httpUpgradesToHttps: boolean;
  certExpired: boolean;
  hostnameMismatch: boolean;
  untrusted: boolean;
  daysToExpiry: number | "";
  certExpiry: string;
  issuer: string;
  httpsStatus: number | "";
  httpStatus: number | "";
  redirectTarget: string;
}

async function observeHost(
  host: string,
  dependencies: HttpsCertificateDependencies,
): Promise<HostObservation> {
  const now = dependencies.now ?? (() => new Date());
  const tls = await (dependencies.probeTls ?? defaultProbeTls(dependencies.timeoutMs))(host);
  const https = await (dependencies.requestHttps ?? defaultRequest("https:", true, dependencies.timeoutMs))(host);
  const http = await (dependencies.requestHttp ?? defaultRequest("http:", false, dependencies.timeoutMs))(host);

  const cert = tls.certificate;
  const expiry = parseCertDate(cert?.validTo);
  const daysToExpiry = expiry ? daysBetween(now(), expiry) : "";
  const certExpired = expiry ? expiry.getTime() < now().getTime() : tls.errorCode === "CERT_HAS_EXPIRED";
  const hostnameMismatch =
    tls.errorCode === "ERR_TLS_CERT_ALTNAME_INVALID" ||
    Boolean(cert && !certificateCoversHost(cert, host) && tls.ok === false);
  const untrusted =
    !certExpired &&
    !hostnameMismatch &&
    (tls.errorCode === "SELF_SIGNED_CERT_IN_CHAIN" ||
      tls.errorCode === "DEPTH_ZERO_SELF_SIGNED_CERT" ||
      tls.errorCode === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" ||
      tls.errorCode === "UNABLE_TO_GET_ISSUER_CERT" ||
      tls.errorCode === "UNABLE_TO_GET_ISSUER_CERT_LOCALLY" ||
      tls.errorCode === "CERT_UNTRUSTED" ||
      (tls.ok && tls.authorized === false));

  const httpsReachable = tls.ok || https.status > 0 || Boolean(cert);
  const httpReachable = http.status > 0 || Boolean(http.location);
  const httpUpgradesToHttps = /^https:\/\//i.test(http.location || "");

  return {
    httpsReachable,
    httpReachable,
    httpUpgradesToHttps,
    certExpired,
    hostnameMismatch: hostnameMismatch && !certExpired,
    untrusted,
    daysToExpiry,
    certExpiry: expiry ? expiry.toISOString().slice(0, 10) : "",
    issuer: issuerCommonName(cert?.issuer || ""),
    httpsStatus: https.status || "",
    httpStatus: http.status || "",
    redirectTarget: http.location || "",
  };
}

function rowFor(
  host: string,
  code: HttpsIssueCode,
  observation: HostObservation,
  checkedAt: string,
  lookbackEarnings: number | "",
): HttpsIssueRow {
  return {
    domain: host,
    code,
    severity: code === "CERT_EXPIRES_SOON" ? "warn" : "fail",
    cert_expiry: observation.certExpiry,
    days_to_expiry: observation.daysToExpiry,
    issuer: observation.issuer,
    https_status: observation.httpsStatus,
    http_status: observation.httpStatus,
    redirect_target: observation.redirectTarget,
    meaning: HTTPS_MEANING[code],
    fix: HTTPS_FIX,
    lookback_earnings: lookbackEarnings,
    checked_at: checkedAt,
  };
}

export function certificateCoversHost(certificate: PeerCertificateInfo, host: string): boolean {
  const names = collectCertificateNames(certificate);
  const needle = host.toLowerCase();
  return names.some((name) => name === needle || (name.startsWith("*.") && wildcardMatches(name, needle)));
}

function collectCertificateNames(certificate: PeerCertificateInfo): string[] {
  const names = new Set<string>();
  const cn = certificate.subject?.match(/CN=([^,\n]+)/i)?.[1];
  if (cn) names.add(cn.trim().toLowerCase());
  for (const match of (certificate.subjectaltname || "").matchAll(/DNS:([^,]+)/gi)) {
    names.add(match[1]!.trim().toLowerCase());
  }
  return [...names];
}

function wildcardMatches(pattern: string, host: string): boolean {
  const suffix = pattern.slice(1);
  if (!host.endsWith(suffix)) return false;
  const prefix = host.slice(0, host.length - suffix.length);
  return prefix.length > 0 && !prefix.includes(".");
}

async function hostsThatServe(apex: string, dependencies: HttpsCertificateDependencies): Promise<string[]> {
  const resolve = dependencies.resolveHost ?? defaultResolveHost;
  const hosts = [apex];
  if (await resolve(`www.${apex}`)) hosts.push(`www.${apex}`);
  return hosts;
}

async function defaultResolveHost(hostname: string): Promise<boolean> {
  if (isIP(hostname)) return false;
  try {
    await assertPublicHostname(hostname);
    return true;
  } catch {
    return false;
  }
}

function defaultProbeTls(timeoutMs = DEFAULT_TIMEOUT_MS): (hostname: string) => Promise<TlsProbeResult> {
  return (hostname) =>
    new Promise<TlsProbeResult>((resolve) => {
      const socket = tlsConnect({
        host: hostname,
        servername: hostname,
        port: 443,
        rejectUnauthorized: true,
        timeout: timeoutMs,
        lookup: publicOnlyLookup,
      });
      const finish = (result: TlsProbeResult) => {
        socket.removeAllListeners();
        if (!socket.destroyed) socket.destroy();
        resolve(result);
      };
      socket.once("secureConnect", () => {
        const peer = socket.getPeerCertificate();
        finish({
          ok: true,
          authorized: socket.authorized,
          authorizationError: socket.authorizationError ? String(socket.authorizationError) : undefined,
          certificate: peerCertificateInfo(peer),
        });
      });
      socket.once("timeout", () => finish({ ok: false, authorized: false, error: "timeout", errorCode: "TIMEOUT" }));
      socket.once("error", (error: NodeJS.ErrnoException) => {
        finish({
          ok: false,
          authorized: false,
          error: error.message,
          errorCode: error.code,
          certificate: undefined,
        });
      });
    }).then(async (strict) => {
      if (strict.ok && strict.certificate) return strict;
      const insecure = await probeTlsInsecure(hostname, timeoutMs);
      return {
        ...strict,
        certificate: strict.certificate ?? insecure.certificate,
      };
    });
}

function probeTlsInsecure(hostname: string, timeoutMs: number): Promise<TlsProbeResult> {
  return new Promise((resolve) => {
    const socket = tlsConnect({
      host: hostname,
      servername: hostname,
      port: 443,
      rejectUnauthorized: false,
      timeout: timeoutMs,
      lookup: publicOnlyLookup,
    });
    const finish = (result: TlsProbeResult) => {
      socket.removeAllListeners();
      if (!socket.destroyed) socket.destroy();
      resolve(result);
    };
    socket.once("secureConnect", () => {
      finish({
        ok: socket.authorized,
        authorized: socket.authorized,
        authorizationError: socket.authorizationError ? String(socket.authorizationError) : undefined,
        certificate: peerCertificateInfo(socket.getPeerCertificate()),
      });
    });
    socket.once("timeout", () => finish({ ok: false, authorized: false, error: "timeout", errorCode: "TIMEOUT" }));
    socket.once("error", (error: NodeJS.ErrnoException) => {
      finish({ ok: false, authorized: false, error: error.message, errorCode: error.code });
    });
  });
}

function defaultRequest(
  protocol: "http:" | "https:",
  followRedirects: boolean,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): (hostname: string) => Promise<HttpProbeResult> {
  return (hostname) =>
    requestOnce(`${protocol}//${hostname}/`, {
      method: "HEAD",
      followRedirects,
      stayOnHttps: protocol === "https:",
      timeoutMs,
    });
}

async function requestOnce(
  url: string,
  options: { method: string; followRedirects: boolean; stayOnHttps: boolean; timeoutMs: number; redirectsLeft?: number },
): Promise<HttpProbeResult> {
  const redirectsLeft = options.redirectsLeft ?? 5;
  return new Promise((resolve) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch (error) {
      resolve({ status: 0, location: "", error: error instanceof Error ? error.message : String(error) });
      return;
    }
    if (isUnsafeLiteralHost(parsed.hostname)) {
      resolve({ status: 0, location: "", error: "Refusing to contact a private or reserved address." });
      return;
    }
    const requestFn = parsed.protocol === "https:" ? httpsRequest : httpRequest;
    const req = requestFn(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || undefined,
        path: `${parsed.pathname}${parsed.search}`,
        method: options.method,
        timeout: options.timeoutMs,
        lookup: publicOnlyLookup,
        headers: {
          "user-agent": "Mozilla/5.0 (compatible; SulvoHTTPSIntegrity/1.0)",
          accept: "text/html,*/*;q=0.8",
        },
      },
      (res) => {
        res.resume();
        const status = res.statusCode || 0;
        const location = res.headers.location ? String(res.headers.location) : "";
        if (options.followRedirects && status >= 300 && status < 400 && location && redirectsLeft > 0) {
          const next = new URL(location, parsed);
          if (options.stayOnHttps && next.protocol !== "https:") {
            resolve({ status, location: next.href });
            return;
          }
          void requestOnce(next.href, { ...options, redirectsLeft: redirectsLeft - 1 }).then(resolve);
          return;
        }
        resolve({ status, location });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({ status: 0, location: "", error: "timeout" });
    });
    req.on("error", (error) => resolve({ status: 0, location: "", error: error.message }));
    req.end();
  });
}

function peerCertificateInfo(peer: { valid_to?: string; issuer?: unknown; subject?: unknown; subjectaltname?: string } | undefined): PeerCertificateInfo | undefined {
  if (!peer) return undefined;
  return {
    validTo: peer.valid_to,
    issuer: stringifyName(peer.issuer),
    subject: stringifyName(peer.subject),
    subjectaltname: peer.subjectaltname,
  };
}

function stringifyName(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object") {
    return Object.entries(value as Record<string, string>)
      .map(([key, entry]) => `${key}=${entry}`)
      .join(", ");
  }
  return String(value);
}

function issuerCommonName(issuer: string): string {
  return issuer.match(/CN=([^,\n]+)/i)?.[1]?.trim() || issuer;
}

function parseCertDate(value?: string): Date | undefined {
  if (!value) return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function daysBetween(from: Date, to: Date): number {
  return Math.floor((to.getTime() - from.getTime()) / 86_400_000);
}

function stripWww(hostname: string): string {
  return hostname.replace(/^www\./i, "");
}
