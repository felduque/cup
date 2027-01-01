/// <reference path="./ipaddr.d.ts" />
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import type { Failure, Job, Result, Step } from "../contracts/index.ts";

/** The only plaintext origin the engine may reach, and only under the test gate. */
export const TEST_ORIGIN = "http://127.0.0.1:4319";
export const MAX_REDIRECTS = 5;
/** Per-response ceiling. Larger payloads fail closed instead of exhausting the worker. */
export const MAX_RESPONSE_BYTES = 15 * 1024 * 1024;
/** Aggregate ceiling for every response served during one run. */
export const MAX_RUN_BYTES = 64 * 1024 * 1024;
export const MAX_SHOT_BYTES = 4 * 1024 * 1024;
export const MAX_SHOT_TOTAL_BYTES = 16 * 1024 * 1024;
export const MAX_SHOTS = 8;
export const MAX_DIAGNOSTICS = 200;
export const MAX_DIAGNOSTIC_LENGTH = 400;

export type Mode = "readonly" | "full";

export interface Runtime {
  nodeEnv: string;
  testStore: boolean;
  stagingOrigins: ReadonlySet<string>;
  browserWs?: string;
}

export interface Policy {
  mode: Mode;
  baseUrl: string;
  primaryOrigin: string;
  interactionOrigins: ReadonlySet<string>;
  assetOrigins: ReadonlySet<string>;
  testFixture: boolean;
}

export type PolicyOutcome =
  | { ok: true; policy: Policy }
  | { ok: false; failure: Failure; message: string };

export interface RequestFacts {
  url: string;
  method: string;
  resourceType: string;
  navigation: boolean;
  mainFrame: boolean;
}

export interface Decision {
  allow: boolean;
  fatal: boolean;
  failure: Failure | undefined;
  reason: string;
}

const STATUS_BY_FAILURE: Readonly<Record<Failure, Result["status"]>> = {
  ELEMENT_NOT_FOUND: "FAILED",
  TIMEOUT: "TIMED_OUT",
  ASSERTION_FAILED: "FAILED",
  NAVIGATION_FAILED: "FAILED",
  HTTP_ERROR: "FAILED",
  NETWORK_ERROR: "FAILED",
  JAVASCRIPT_ERROR: "FAILED",
  BROWSER_CRASH: "INFRA_ERROR",
  INVALID_CONFIGURATION: "INFRA_ERROR",
  SECURITY_POLICY_VIOLATION: "INFRA_ERROR",
  INFRASTRUCTURE_ERROR: "INFRA_ERROR",
  CANCELLED: "CANCELLED",
};

/**
 * Infra and cancellation are excluded from site availability, so browser, configuration and
 * policy stops map to INFRA_ERROR while assertion, network and navigation defects stay site
 * failures. See docs/architecture/automation-engine.md for the rationale.
 */
export function statusForFailure(failure: Failure): Result["status"] {
  return STATUS_BY_FAILURE[failure];
}

const MUTATING_ACTIONS: ReadonlySet<Step["action"]> = new Set(["click", "fill", "select", "check", "uncheck", "press"]);

/** Transactional and irreversible intent that must never be triggered by monitoring. */
const FORBIDDEN_INTENT =
  /\b(?:pay|payment|purchase|place\s+order|complete\s+order|submit\s+order|confirm\s+(?:order|payment|purchase)|authori[sz]e|charge|donate|subscribe|upgrade\s+plan|delete|deactivate|destroy|close\s+account|cancel\s+subscription|revoke|unsubscribe)\b/i;

const STATIC_ASSET_TYPES: ReadonlySet<string> = new Set(["image", "stylesheet", "font", "script", "media", "texttrack"]);

/**
 * Parses an origin that must be scheme, host and port only. Paths, wildcards, credentials and
 * query strings are rejected so the allowlist cannot be widened accidentally.
 */
export function normalizeExactOrigin(value: string, protocol: "https" | "http" = "https"): string | null {
  const trimmed = value.trim();
  if (trimmed === "" || /\s/.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== `${protocol}:`) return null;
  if (url.username !== "" || url.password !== "") return null;
  if (url.hostname === "" || url.hostname.includes("*") || url.hostname.includes("_")) return null;
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") return null;
  return url.origin;
}

export function parseRuntime(source: NodeJS.ProcessEnv = process.env): Runtime {
  const nodeEnv = (source.NODE_ENV ?? "").trim().toLowerCase();
  const testStore = (source.CRP_TEST_STORE ?? "").trim() === "1";
  const stagingOrigins = new Set<string>();
  for (const raw of (source.CRP_STAGING_ORIGINS ?? "").split(",")) {
    const origin = normalizeExactOrigin(raw, "https");
    if (origin) stagingOrigins.add(origin);
  }
  const browserWs = (source.BROWSER_WS ?? "").trim();
  return { nodeEnv, testStore, stagingOrigins, ...(browserWs === "" ? {} : { browserWs }) };
}

/**
 * Only globally routable unicast addresses are reachable. Loopback, private, link-local,
 * metadata, carrier NAT, documentation and transition ranges fail closed to prevent SSRF.
 */
export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 0) return false;
  const parsed = ipaddr.parse(address);
  if (parsed.kind() === "ipv6" && "isIPv4MappedAddress" in parsed && parsed.isIPv4MappedAddress()) {
    return isPublicAddress(parsed.toIPv4Address().toString());
  }
  return parsed.range() === "unicast";
}

export function isLoopbackAddress(address: string): boolean {
  if (isIP(address) === 0) return false;
  const parsed = ipaddr.parse(address);
  if (parsed.kind() === "ipv6" && "isIPv4MappedAddress" in parsed && parsed.isIPv4MappedAddress()) {
    return isLoopbackAddress(parsed.toIPv4Address().toString());
  }
  return parsed.range() === "loopback";
}

function invalid(message: string): PolicyOutcome {
  return { ok: false, failure: "INVALID_CONFIGURATION", message };
}

function intentViolation(step: Step): string | undefined {
  if (!MUTATING_ACTIONS.has(step.action)) return undefined;
  const target = step.locator ? `${step.locator.value} ${step.locator.name ?? ""}` : "";
  return FORBIDDEN_INTENT.test(target) ? `Blocked ${step.action} with transactional or irreversible intent` : undefined;
}

function modeViolation(step: Step, mode: Mode): string | undefined {
  if (mode === "full" || !MUTATING_ACTIONS.has(step.action)) return undefined;
  return `Read-only policy blocks ${step.action} on this store`;
}

/**
 * Resolves the execution mode and every verified surface before any browser is acquired, so
 * blocked actions and unsafe configuration fail without touching a site.
 */
export function resolvePolicy(job: Job, runtime: Runtime): PolicyOutcome {
  if (job.environment !== "production" && job.environment !== "staging") {
    return invalid("environment must be production or staging");
  }
  let base: URL;
  try {
    base = new URL(job.baseUrl);
  } catch {
    return invalid("baseUrl must be an absolute URL");
  }
  if (base.username !== "" || base.password !== "") return invalid("baseUrl must not contain credentials");
  if (base.search !== "" || base.hash !== "") return invalid("baseUrl must not contain a query or fragment");
  const primary = base.origin;
  const testFixture = runtime.testStore && runtime.nodeEnv === "test";
  const isFixtureOrigin = primary === TEST_ORIGIN;
  if (isFixtureOrigin) {
    if (!testFixture || job.environment !== "staging") {
      return invalid("the loopback fixture origin requires CRP_TEST_STORE=1, NODE_ENV=test and staging");
    }
  } else if (base.protocol !== "https:") {
    return invalid("baseUrl must use HTTPS");
  }
  if (typeof job.timezone !== "string" || job.timezone.trim() === "") return invalid("timezone is required");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: job.timezone });
  } catch {
    return invalid("timezone must be a valid IANA zone");
  }

  const interactionOrigins = new Set<string>([primary]);
  for (const raw of job.origins ?? []) {
    if (isFixtureOrigin && raw === TEST_ORIGIN) continue;
    const origin = normalizeExactOrigin(raw, "https");
    if (!origin) return invalid("origins must list exact HTTPS origins");
    interactionOrigins.add(origin);
  }
  const assetOrigins = new Set<string>();
  for (const raw of job.assets ?? []) {
    const origin = normalizeExactOrigin(raw, "https");
    if (!origin) return invalid("assets must list exact HTTPS origins");
    assetOrigins.add(origin);
  }

  for (const step of job.definition.steps) {
    if (step.action === "fill" && (!step.secretId || !Object.hasOwn(job.secrets ?? {}, step.secretId))) {
      return invalid("fill references an unavailable secret");
    }
  }

  let mode: Mode = "readonly";
  const controlled = [...interactionOrigins].every(origin =>
    (isFixtureOrigin && origin === TEST_ORIGIN) || runtime.stagingOrigins.has(origin)
  );
  if (job.environment === "staging" && controlled) {
    mode = "full";
  }

  for (const step of job.definition.steps) {
    if (!step.enabled) continue;
    const violation = modeViolation(step, mode) ?? intentViolation(step);
    if (violation) return { ok: false, failure: "SECURITY_POLICY_VIOLATION", message: violation };
  }

  return {
    ok: true,
    policy: { mode, baseUrl: job.baseUrl, primaryOrigin: primary, interactionOrigins, assetOrigins, testFixture: testFixture && isFixtureOrigin },
  };
}

/**
 * Decides navigation and subresource requests. Fatal decisions (main-frame navigation or a
 * mutating method) stop the run; subresource blocks only degrade the page and are recorded.
 */
export function decideRequest(policy: Policy, facts: RequestFacts): Decision {
  const allowDecision: Decision = { allow: true, fatal: false, failure: undefined, reason: "" };
  const block = (fatal: boolean, reason: string): Decision => ({
    allow: false,
    fatal,
    failure: "SECURITY_POLICY_VIOLATION",
    reason,
  });

  let url: URL;
  try {
    url = new URL(facts.url);
  } catch {
    return block(facts.mainFrame, "invalid request URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return block(facts.mainFrame, `unsupported protocol ${url.protocol}`);
  }
  if (url.username !== "" || url.password !== "") return block(true, "credentials in request URL");

  const method = facts.method.toUpperCase();
  const safeMethod = method === "GET" || method === "HEAD";
  const methodAllowed = safeMethod || (policy.mode === "full" && method === "POST");
  const origin = url.origin;

  if (facts.navigation) {
    if (!policy.interactionOrigins.has(origin)) return block(facts.mainFrame, `unverified navigation origin ${origin}`);
    if (!methodAllowed) return block(true, `blocked ${method} navigation in ${policy.mode} mode`);
    return allowDecision;
  }

  if (policy.interactionOrigins.has(origin)) {
    if (!methodAllowed) return block(true, `blocked ${method} request in ${policy.mode} mode`);
    if (facts.resourceType === "eventsource" || facts.resourceType === "websocket") {
      return block(false, `blocked ${facts.resourceType} stream`);
    }
    return allowDecision;
  }

  if (policy.assetOrigins.has(origin)) {
    if (!safeMethod) return block(false, `blocked ${method} asset request`);
    if (!STATIC_ASSET_TYPES.has(facts.resourceType)) {
      return block(false, `asset origin only serves static resources (${facts.resourceType})`);
    }
    return allowDecision;
  }

  return block(false, `unverified origin ${origin}`);
}

/** Replaces control characters, except tab, newline and carriage return, with spaces. */
function stripControlCharacters(text: string): string {
  let output = "";
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    const control = code <= 0x08 || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f) || code === 0x7f;
    output += control ? " " : character;
  }
  return output;
}

/** Removes secrets, credential-shaped pairs and control characters from diagnostics. */
export function redact(value: string, secrets: Iterable<string> = []): string {
  let text = String(value ?? "");
  const ordered = [...secrets]
    .filter((secret) => typeof secret === "string" && secret.length > 0)
    .sort((left, right) => right.length - left.length);
  for (const secret of ordered) text = text.split(secret).join("[redacted]");
  text = text.replace(
    /(authorization|cookie|set-cookie|token|secret(?:id)?|password|passwd|api[-_]?key|card|cvv)["']?\s*[:=][^\r\n]*/gi,
    "$1=[redacted]",
  );
  text = stripControlCharacters(text)
    .replace(/\bBearer\s+\S+|\b(?:\d[ -]?){13,19}\b|\b[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\b/gi,"[redacted]");
  if (text.length > MAX_DIAGNOSTIC_LENGTH) text = `${text.slice(0, MAX_DIAGNOSTIC_LENGTH - 3)}...`;
  return text;
}

/** Strips query, fragment and credentials so logs never carry tokens. */
export function sanitizeUrl(value: string): string {
  try {
    const url = new URL(value);
    return redact(`${url.protocol}//${url.host}`);
  } catch {
    return "[invalid-url]";
  }
}
