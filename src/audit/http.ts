import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupAddress } from "node:dns";

import { normalizeTarget, resolvePublicHostname, type PublicDnsRecord } from "./domain.js";
import { linkAbortSignal, throwIfAborted } from "../client/responseBody.js";

export interface FetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  userAgent?: string;
  signal?: AbortSignal;
  /** Per-host DNS resolution cache. Shared across calls to avoid redundant lookups within a session. */
  dnsCache?: Map<string, PublicDnsRecord[]>;
}

export interface FetchedPage {
  url: string;
  status: number;
  contentType: string;
  body: string;
  bytesRead: number;
  redirectedFrom: string[];
}

export interface FetchedResource {
  url: string;
  status: number;
  headers: Record<string, string>;
  contentType: string;
  body: Uint8Array;
  bytesRead: number;
  redirectedFrom: string[];
}

const DEFAULT_TIMEOUT_MS = Number(process.env.AUDIT_TIMEOUT_MS || 60000);
const DEFAULT_MAX_BYTES = Number(process.env.AUDIT_MAX_HTML_BYTES || 2_000_000);

export async function fetchPublicText(inputUrl: string, options: FetchOptions = {}): Promise<FetchedPage> {
  const resource = await fetchPublicResource(inputUrl, options);
  const body = new TextDecoder("utf-8", { fatal: false }).decode(resource.body);
  return {
    url: resource.url,
    status: resource.status,
    contentType: resource.contentType,
    body,
    bytesRead: resource.bytesRead,
    redirectedFrom: resource.redirectedFrom,
  };
}

export async function fetchPublicResource(inputUrl: string, options: FetchOptions = {}): Promise<FetchedResource> {
  const maxRedirects = options.maxRedirects ?? 3;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const userAgent = options.userAgent ?? "publisher-public-revenue-screen-mcp/0.1";
  const redirectedFrom: string[] = [];

  let current = new URL(inputUrl);

  for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount++) {
    throwIfAborted(options.signal);
    const target = normalizeTarget(current.href);
    let records: PublicDnsRecord[];
    if (options.dnsCache?.has(target.hostname)) {
      records = options.dnsCache.get(target.hostname)!;
    } else {
      records = await resolvePublicHostname(target.hostname);
      options.dnsCache?.set(target.hostname, records);
    }
    const response = await requestPinnedPublicResource(current, records, {
      timeoutMs,
      maxBytes,
      userAgent,
      signal: options.signal,
    });

    const location = response.headers.location;
    if (isRedirect(response.status) && location) {
      const next = new URL(location, current);
      if (current.protocol === "https:" && next.protocol === "http:") {
        throw new Error(`Refusing to follow an https-to-http redirect from ${current.href} to ${next.href}.`);
      }
      redirectedFrom.push(current.href);
      current = next;
      // No standalone assertPublicUrl here: the next loop iteration re-validates via
      // normalizeTarget + resolvePublicHostname (which rejects private/reserved
      // addresses), so a second lookup would only widen the DNS-rebind window.
      continue;
    }

    return {
      url: current.href,
      status: response.status,
      headers: response.headers,
      contentType: response.headers["content-type"] || "",
      body: response.body,
      bytesRead: response.body.byteLength,
      redirectedFrom,
    };
  }

  throw new Error(`Too many redirects while fetching ${inputUrl}.`);
}

async function requestPinnedPublicResource(
  url: URL,
  addresses: PublicDnsRecord[],
  options: Required<Pick<FetchOptions, "timeoutMs" | "maxBytes" | "userAgent">> & Pick<FetchOptions, "signal">,
): Promise<{ status: number; headers: Record<string, string>; body: Uint8Array }> {
  if (addresses.length === 0) {
    throw new Error(`No public DNS records found for ${url.hostname}.`);
  }

  let lastError: Error | undefined;
  for (const address of addresses) {
    try {
      return await requestPinnedPublicResourceAddress(url, address, options);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
    }
  }
  throw lastError ?? new Error(`Unable to fetch ${url.href} from any public DNS record.`);
}

function requestPinnedPublicResourceAddress(
  url: URL,
  address: PublicDnsRecord,
  options: Required<Pick<FetchOptions, "timeoutMs" | "maxBytes" | "userAgent">> & Pick<FetchOptions, "signal">,
): Promise<{ status: number; headers: Record<string, string>; body: Uint8Array }> {
  return new Promise((resolve, reject) => {
    throwIfAborted(options.signal);
    const requestFn = url.protocol === "https:" ? httpsRequest : httpRequest;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs);
    const removeAbortListener = linkAbortSignal(options.signal, () => controller.abort());
    let settled = false;

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      removeAbortListener?.();
      reject(error);
    };

    const req = requestFn(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: {
          Host: url.host,
          "User-Agent": options.userAgent,
          Accept: "text/html,text/plain,application/xhtml+xml,image/avif,image/webp,*/*;q=0.7",
        },
        lookup: (_hostname, lookupOptions, callback) => {
          if (typeof lookupOptions === "object" && lookupOptions?.all) {
            (callback as (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void)(null, [
              { address: address.address, family: address.family },
            ]);
            return;
          }
          callback(null, address.address, address.family);
        },
        servername: url.hostname,
        signal: controller.signal,
      },
      async (response) => {
        try {
          // Fast-path rejection only. An absent or unparseable Content-Length yields
          // 0/NaN and is allowed through here; the authoritative limit is the streaming
          // cap in readLimitedBytes below, which must not be removed.
          const contentLength = Number(response.headers["content-length"] || 0);
          if (Number.isFinite(contentLength) && contentLength > options.maxBytes) {
            response.destroy();
            throw new Error(`Response exceeded maximum size of ${options.maxBytes} bytes.`);
          }
          const body = await readLimitedBytes(response, options.maxBytes, controller.signal);
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          removeAbortListener?.();
          resolve({
            status: response.statusCode || 0,
            headers: normalizeHeaders(response.headers),
            body,
          });
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)));
        }
      },
    );

    req.on("error", fail);
    req.end();
  });
}

function isRedirect(status: number): boolean {
  return [301, 302, 303, 307, 308].includes(status);
}

async function readLimitedBytes(response: IncomingMessage, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;

  for await (const rawChunk of response) {
    throwIfAborted(signal);
    const chunk = typeof rawChunk === "string" ? Buffer.from(rawChunk) : rawChunk;
    bytesRead += chunk.byteLength;
    if (bytesRead > maxBytes) {
      response.destroy();
      throw new Error(`Response exceeded maximum size of ${maxBytes} bytes.`);
    }
    chunks.push(chunk);
  }

  return concatChunks(chunks, bytesRead);
}

function concatChunks(chunks: Uint8Array[], length: number): Uint8Array {
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function normalizeHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (Array.isArray(value)) out[key] = value.join(", ");
    else if (value !== undefined) out[key] = String(value);
  }
  return out;
}
