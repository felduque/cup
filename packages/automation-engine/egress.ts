import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import type { Failure } from "../contracts/index.ts";
import {
  isLoopbackAddress,
  isPublicAddress,
  MAX_REDIRECTS,
  redact,
  sanitizeUrl,
} from "./policy.ts";

export type HeaderMap = Record<string, string[]>;

export class EgressError extends Error {
  readonly failure: Failure;

  constructor(failure: Failure, message: string) {
    super(message);
    this.name = "EgressError";
    this.failure = failure;
  }
}

export interface EgressRequest {
  method: string;
  headers: Record<string, string>;
  body?: Buffer;
}

export interface EgressOptions {
  signal: AbortSignal;
  /** Absolute epoch timestamp shared by every hop of this run. */
  deadline: number;
  maxBytes: number;
  /** Only the gated loopback fixture may use private addresses. */
  allowPrivate: boolean;
  maxRedirects?: number;
  isAllowed: (target: URL) => void;
  onRedirect?: (target: URL) => void;
}

export interface EgressResponse {
  status: number;
  headers: HeaderMap;
  body: Buffer;
  finalUrl: string;
  contentType: string;
}

const FORWARDED_HEADERS: ReadonlySet<string> = new Set([
  "accept",
  "accept-language",
  "content-type",
  "cookie",
  "origin",
  "referer",
  "user-agent",
  "x-requested-with",
  "if-none-match",
  "if-modified-since",
]);

function buildHeaders(input: Record<string, string>, includeCookie: boolean, method: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    const name = key.toLowerCase();
    if (!FORWARDED_HEADERS.has(name)) continue;
    if (name === "cookie" && !includeCookie) continue;
    if (typeof value !== "string") continue;
    headers[name] = value;
  }
  headers["accept-encoding"] = "identity";
  if (method === "GET" || method === "HEAD") delete headers["content-type"];
  return headers;
}

function normalizeHeaders(headers: http.IncomingHttpHeaders): HeaderMap {
  const output: HeaderMap = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    output[name.toLowerCase()] = Array.isArray(value) ? value : [value];
  }
  return output;
}

export function firstHeader(headers: HeaderMap, name: string): string | undefined {
  return headers[name.toLowerCase()]?.[0];
}

function classifyRequestError(error: unknown, target: URL): EgressError {
  if (error instanceof EgressError) return error;
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
  return new EgressError("NETWORK_ERROR", `request failed${code === "" ? "" : ` (${code})`} for ${sanitizeUrl(target.toString())}`);
}

interface AddressChoice {
  address: string;
  family: 4 | 6;
}

/**
 * Resolves the hostname once and pins the connection to a validated public address. The
 * browser never resolves or connects to site hosts itself.
 */
async function pinAddress(hostname: string, allowPrivate: boolean): Promise<AddressChoice> {
  const literal = isIP(hostname);
  let candidates: { address: string; family: number }[];
  if (literal !== 0) {
    candidates = [{ address: hostname, family: literal }];
  } else {
    try {
      candidates = await lookup(hostname, { all: true, verbatim: true });
    } catch {
      throw new EgressError("NETWORK_ERROR", `DNS lookup failed for ${redact(hostname)}`);
    }
  }
  const permitted = candidates.filter(
    (candidate) => isPublicAddress(candidate.address) || (allowPrivate && isLoopbackAddress(candidate.address)),
  );
  if (permitted.length === 0) {
    throw new EgressError("SECURITY_POLICY_VIOLATION", `host ${redact(hostname)} resolves to a non-public address`);
  }
  const chosen = permitted[0];
  return { address: chosen.address, family: chosen.family === 6 ? 6 : 4 };
}

interface SingleRequest {
  status: number;
  headers: HeaderMap;
  body: Buffer;
}

function requestOnce(
  target: URL,
  address: AddressChoice,
  request: EgressRequest,
  timeoutMs: number,
  maxBytes: number,
  signal: AbortSignal,
): Promise<SingleRequest> {
  return new Promise<SingleRequest>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let requestHandle: http.ClientRequest | undefined;
    const onAbort = (): void => {
      requestHandle?.destroy(new EgressError("CANCELLED", "request cancelled"));
    };
    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      action();
    };

    const pinnedLookup: LookupFunction = (_hostname, _options, callback) => {
      callback(null, address.address, address.family);
    };
    const rawHost = stripBrackets(target.hostname);
    const hostHeader = isIP(rawHost) === 6 ? `[${rawHost}]` : rawHost;
    const portSuffix = target.port === "" ? "" : `:${target.port}`;
    const options: http.RequestOptions = {
      protocol: target.protocol,
      hostname: rawHost,
      port: target.port === "" ? undefined : target.port,
      path: `${target.pathname}${target.search}`,
      method: request.method,
      headers: { ...request.headers, host: `${hostHeader}${portSuffix}` },
      lookup: pinnedLookup,
      agent: false,
    };
    const onResponse = (response: http.IncomingMessage): void => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          response.destroy();
          requestHandle?.destroy(new EgressError("INFRASTRUCTURE_ERROR", `response exceeded ${maxBytes} bytes`));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => {
        finish(() => {
          resolve({
            status: response.statusCode ?? 0,
            headers: normalizeHeaders(response.headers),
            body: Buffer.concat(chunks),
          });
        });
      });
      response.on("error", (error) => finish(() => reject(classifyRequestError(error, target))));
    };

    try {
      requestHandle =
        target.protocol === "https:"
          ? https.request({ ...options, ...(isIP(rawHost) === 0 ? { servername: rawHost } : {}) }, onResponse)
          : http.request(options, onResponse);
    } catch (error) {
      finish(() => reject(classifyRequestError(error, target)));
      return;
    }

    requestHandle.on("error", (error) => finish(() => reject(classifyRequestError(error, target))));
    timer = setTimeout(() => {
      requestHandle?.destroy(new EgressError("TIMEOUT", `request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    if (request.body && request.method !== "GET" && request.method !== "HEAD") requestHandle.write(request.body);
    requestHandle.end();
  });
}

function stripBrackets(hostname: string): string {
  return hostname.replace(/^\[/, "").replace(/\]$/, "");
}

/**
 * Fetches a URL from Node with DNS pinning, manual redirect validation and hard size and time
 * bounds. Redirects are never fulfilled to the browser, because Playwright follows them without
 * calling the route handler, which would bypass the origin policy.
 */
export async function fetchPinned(startUrl: string, request: EgressRequest, options: EgressOptions): Promise<EgressResponse> {
  let current: URL;
  try {
    current = new URL(startUrl);
  } catch {
    throw new EgressError("SECURITY_POLICY_VIOLATION", "invalid request URL");
  }
  const cookieOrigin = current.origin;
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
  let method = request.method.toUpperCase();
  let body = request.body;

  for (let hop = 0; ; hop += 1) {
    options.isAllowed(current);
    if (current.protocol !== "https:" && current.protocol !== "http:") {
      throw new EgressError("SECURITY_POLICY_VIOLATION", `unsupported protocol ${current.protocol}`);
    }
    if (current.protocol === "http:" && !options.allowPrivate) {
      throw new EgressError("SECURITY_POLICY_VIOLATION", "plaintext HTTP is not allowed");
    }
    if (options.signal.aborted) throw new EgressError("CANCELLED", "request cancelled");
    const remaining = options.deadline - Date.now();
    if (remaining <= 0) throw new EgressError("TIMEOUT", "run deadline exceeded");

    const address = await pinAddress(stripBrackets(current.hostname), options.allowPrivate && current.origin === "http://127.0.0.1:4319");
    const headers = buildHeaders(request.headers, current.origin === cookieOrigin, method);
    const response = await requestOnce(
      current,
      address,
      { method, headers, ...(body === undefined ? {} : { body }) },
      Math.max(1, Math.min(remaining, options.deadline - Date.now())),
      options.maxBytes,
      options.signal,
    );

    const location = firstHeader(response.headers, "location");
    if (location !== undefined && [301, 302, 303, 307, 308].includes(response.status)) {
      if (hop >= maxRedirects) {
        throw new EgressError("SECURITY_POLICY_VIOLATION", "redirect limit exceeded");
      }
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        throw new EgressError("SECURITY_POLICY_VIOLATION", "invalid redirect location");
      }
      options.onRedirect?.(next);
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
      }
      current = next;
      continue;
    }

    return {
      status: response.status,
      headers: response.headers,
      body: response.body,
      finalUrl: current.toString(),
      contentType: firstHeader(response.headers, "content-type") ?? "",
    };
  }
}
