import {
  chromium,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  type Route,
} from "playwright";
import { Definition, type Failure, type Job, type Result, type Step } from "../contracts/index.ts";
import {
  MAX_DIAGNOSTICS,
  MAX_RESPONSE_BYTES,
  MAX_RUN_BYTES,
  MAX_SHOTS,
  MAX_SHOT_BYTES,
  MAX_SHOT_TOTAL_BYTES,
  parseRuntime,
  redact,
  resolvePolicy,
  sanitizeUrl,
  statusForFailure,
  TEST_ORIGIN,
  decideRequest,
  type Policy,
  type RequestFacts,
  type Runtime,
} from "./policy.ts";
import { EgressError, fetchPinned, type HeaderMap } from "./egress.ts";

type RoleName = Parameters<Page["getByRole"]>[0];

const CONNECT_TIMEOUT_MS = 15_000;
const LAUNCH_TIMEOUT_MS = 20_000;
const MAX_RESOURCE_TEXT = 160;

/**
 * Hardening flags for the local launch path. The Chromium sandbox stays enabled: no
 * --no-sandbox flag is ever passed. DNS maps to NOTFOUND as a last-resort guard because every
 * http(s) request is fulfilled by the route handler before DNS is reached.
 */
const LAUNCH_ARGS = [
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-default-apps",
  "--disable-extensions",
  "--disable-sync",
  "--disable-notifications",
  "--mute-audio",
  "--no-first-run",
  "--host-resolver-rules=MAP * ~NOTFOUND",
];

const BROWSER_ENV = new Set(["PATH", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "SystemRoot"]);

class Stop extends Error {
  readonly failure: Failure;

  constructor(failure: Failure, message: string) {
    super(message);
    this.name = "Stop";
    this.failure = failure;
  }
}

interface RunState {
  diagnostics: string[];
  shots: Result["shots"];
  steps: Result["steps"];
  failure: Failure | undefined;
  message: string | undefined;
  stepId: string | undefined;
  cancelled: boolean;
  closing: boolean;
  pageErrors: string[];
  lastDocumentStatus: number | undefined;
  totalBytes: number;
  secrets: Set<string>;
}

interface Prepared {
  definition: Definition;
  policy: Policy;
  secrets: Map<string, string>;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function truncate(value: string, limit = MAX_RESOURCE_TEXT): string {
  return value.length > limit ? `${value.slice(0, limit - 3)}...` : value;
}

function pushDiagnostic(state: RunState, entry: string): void {
  if (state.diagnostics.length >= MAX_DIAGNOSTICS) return;
  state.diagnostics.push(redact(entry, state.secrets));
}

function recordFailure(state: RunState, failure: Failure, message: string, stepId?: string): void {
  if (state.failure !== undefined) return;
  state.failure = failure;
  state.message = message;
  if (stepId !== undefined) state.stepId = stepId;
}

function sanitizedBrowserEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const output: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (!BROWSER_ENV.has(key)) continue;
    output[key] = value;
  }
  return output;
}

function validateBrowserWs(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Stop("INVALID_CONFIGURATION", "BROWSER_WS must be an absolute websocket URL");
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    throw new Stop("INVALID_CONFIGURATION", "BROWSER_WS must use the ws or wss protocol");
  }
  if (url.username !== "" || url.password !== "") {
    throw new Stop("INVALID_CONFIGURATION", "BROWSER_WS must not contain credentials");
  }
  return value;
}

function prepare(job: Job, runtime: Runtime): Prepared {
  const parsed = Definition.safeParse(job.definition);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Stop("INVALID_CONFIGURATION", `definition rejected: ${issue?.message ?? "invalid definition"}`);
  }
  const outcome = resolvePolicy(job, runtime);
  if (!outcome.ok) throw new Stop(outcome.failure, outcome.message);
  const secrets = new Map<string, string>();
  for (const [key, value] of Object.entries(job.secrets ?? {})) {
    if (typeof value !== "string" || value === "") {
      throw new Stop("INVALID_CONFIGURATION", "secrets must map ids to non-empty strings");
    }
    secrets.set(key, value);
  }
  return { definition: parsed.data, policy: outcome.policy, secrets };
}

function locate(target: Page, step: Step): Locator {
  const spec = step.locator;
  if (!spec) throw new Stop("INVALID_CONFIGURATION", `${step.action} requires a target`);
  switch (spec.by) {
    case "role":
      return target.getByRole(spec.value as RoleName, spec.name === undefined ? undefined : { name: spec.name });
    case "text":
      return target.getByText(spec.value);
    case "label":
      return target.getByLabel(spec.value);
    case "placeholder":
      return target.getByPlaceholder(spec.value);
    case "testId":
      return target.getByTestId(spec.value);
    case "css":
      return target.locator(spec.value);
  }
}

type CookieInput = Parameters<BrowserContext["addCookies"]>[0][number];

function parseSetCookie(value: string, origin: string): CookieInput | null {
  const [pair, ...attributes] = value.split(";");
  if (!pair) return null;
  const separator = pair.indexOf("=");
  if (separator <= 0) return null;
  const name = pair.slice(0, separator).trim();
  const cookieValue = pair.slice(separator + 1).trim();
  if (name === "") return null;
  let httpOnly = false;
  let secure = false;
  let sameSite: "Strict" | "Lax" | "None" | undefined;
  let expires: number | undefined;
  for (const attribute of attributes) {
    const [rawKey, ...rest] = attribute.split("=");
    const key = (rawKey ?? "").trim().toLowerCase();
    const attrValue = rest.join("=").trim();
    if (key === "httponly") httpOnly = true;
    else if (key === "secure") secure = true;
    else if (key === "samesite") {
      const normalized = attrValue.toLowerCase();
      if (normalized === "strict") sameSite = "Strict";
      else if (normalized === "lax") sameSite = "Lax";
      else if (normalized === "none") sameSite = "None";
    } else if (key === "max-age") {
      const seconds = Number(attrValue);
      if (Number.isFinite(seconds)) expires = Math.floor(Date.now() / 1000) + Math.trunc(seconds);
    } else if (key === "expires") {
      const parsed = Date.parse(attrValue);
      if (Number.isFinite(parsed)) expires = Math.floor(parsed / 1000);
    }
  }
  if (expires !== undefined && expires * 1000 <= Date.now()) return null;
  if (secure && !origin.startsWith("https:")) return null;
  return {
    name,
    value: cookieValue,
    url: `${origin}/`,
    httpOnly,
    secure,
    ...(sameSite === undefined ? {} : { sameSite }),
    ...(expires === undefined ? {} : { expires }),
  };
}

/**
 * Re-applies Set-Cookie values through the browser cookie store. Domain and Path attributes are
 * intentionally ignored: cookies stay host-only on the routed origin, which cannot widen scope.
 */
async function applySetCookies(context: BrowserContext, origin: string, headers: HeaderMap): Promise<void> {
  const values = headers["set-cookie"];
  if (!values || values.length === 0) return;
  const cookies: CookieInput[] = [];
  for (const value of values) {
    const parsed = parseSetCookie(value, origin);
    if (parsed) cookies.push(parsed);
  }
  if (cookies.length > 0) await context.addCookies(cookies);
}

const DROPPED_RESPONSE_HEADERS: ReadonlySet<string> = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-encoding",
  "content-length",
  "set-cookie",
]);

function responseHeadersForBrowser(headers: HeaderMap): Record<string, string> {
  const output: Record<string, string> = {};
  for (const [name, values] of Object.entries(headers)) {
    if (DROPPED_RESPONSE_HEADERS.has(name)) continue;
    const joined = values.filter((value) => value !== "").join(", ");
    if (joined !== "") output[name] = joined;
  }
  return output;
}

function resolveNavigation(value: string, job: Job, policy: Policy): string {
  let url: URL;
  try {
    url = value.startsWith("/") ? new URL(value, job.baseUrl) : new URL(value);
  } catch {
    throw new Stop("INVALID_CONFIGURATION", "navigate value is not a URL");
  }
  if (url.protocol !== "https:" && !(policy.testFixture && url.origin === TEST_ORIGIN)) {
    throw new Stop("SECURITY_POLICY_VIOLATION", "navigation must use a verified origin");
  }
  if (!policy.interactionOrigins.has(url.origin)) {
    throw new Stop("SECURITY_POLICY_VIOLATION", `navigation target ${url.origin} is not a verified origin`);
  }
  return url.toString();
}

function requestFacts(route: Route): RequestFacts {
  const request = route.request();
  let mainFrame = false;
  try {
    mainFrame = request.frame().parentFrame() === null;
  } catch {
    mainFrame = false;
  }
  return {
    url: request.url(),
    method: request.method(),
    resourceType: request.resourceType(),
    navigation: request.isNavigationRequest(),
    mainFrame,
  };
}

/**
 * Executes a validated job inside an isolated browser context. Every failure is classified and
 * returned as a Result; the function never throws to the worker.
 */
import { span } from "./profile.ts";

export async function execute(job: Job, signal: AbortSignal): Promise<Result> {
  const state: RunState = {
    diagnostics: [],
    shots: [],
    steps: [],
    failure: undefined,
    message: undefined,
    stepId: undefined,
    cancelled: false,
    closing: false,
    pageErrors: [],
    lastDocumentStatus: undefined,
    totalBytes: 0,
    secrets: new Set<string>(),
  };
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  let removeAbort: (() => void) | undefined;
  let deadline = 0;
  let routeDeadline = 0;
  const masks: Locator[] = [];

  const activePage = (): Page => {
    if (!page) throw new Stop("INFRASTRUCTURE_ERROR", "browser page is unavailable");
    return page;
  };

  const translate = async (error: unknown, locator: Locator | undefined, step: Step): Promise<Stop> => {
    if (error instanceof Stop) return error;
    if (state.cancelled || signal.aborted) return new Stop("CANCELLED", "run cancelled");
    const message = messageOf(error);
    if (/target (page, context or browser )?(has been )?closed|targetclosederror|browser has been closed/i.test(message)) {
      return new Stop("BROWSER_CRASH", "browser or page closed unexpectedly");
    }
    if (/strict mode violation/i.test(message)) {
      return new Stop("INVALID_CONFIGURATION", `locator for step ${step.id} matched multiple elements`);
    }
    if (/timeout .*exceeded|timeouterror|waiting for locator/i.test(message)) {
      let count = -1;
      if (locator) {
        try {
          count = await locator.count();
        } catch {
          count = -1;
        }
      }
      if (count === 0) return new Stop("ELEMENT_NOT_FOUND", `no element matched step ${step.id}`);
      return new Stop("TIMEOUT", `step ${step.id} exceeded its timeout`);
    }
    if (/net::err|ns_error/i.test(message)) {
      return new Stop("NAVIGATION_FAILED", `navigation failed for step ${step.id}`);
    }
    return new Stop("INFRASTRUCTURE_ERROR", `step ${step.id} failed: ${truncate(message)}`);
  };

  try {
    if (job === null || typeof job !== "object") throw new Stop("INVALID_CONFIGURATION", "job is required");
    if (signal.aborted) {
      state.cancelled = true;
      throw new Stop("CANCELLED", "run cancelled before start");
    }
    const runtime = parseRuntime(process.env);
    const ready = prepare(job, runtime);
    for (const secret of ready.secrets.values()) state.secrets.add(secret);
    const policy = ready.policy;
    const definition = ready.definition;

    if (runtime.nodeEnv === "production" && runtime.browserWs === undefined) {
      throw new Stop("INFRASTRUCTURE_ERROR", "BROWSER_WS is required in production");
    }

    try {
      if (runtime.browserWs !== undefined) {
        const connected = span("ipcConnect");
        browser = await chromium.connect(validateBrowserWs(runtime.browserWs), { timeout: CONNECT_TIMEOUT_MS }).finally(connected);
      } else {
        if (runtime.nodeEnv === "production") {
          throw new Stop("INFRASTRUCTURE_ERROR", "local browser launch is disabled in production");
        }
        const launched = span("launch");
        browser = await chromium.launch({
          headless: true,
          args: LAUNCH_ARGS,
          env: sanitizedBrowserEnv(process.env),
          timeout: LAUNCH_TIMEOUT_MS,
          handleSIGINT: false,
          handleSIGTERM: false,
          handleSIGHUP: false,
        }).finally(launched);
      }
    } catch (error) {
      if (error instanceof Stop) throw error;
      throw new Stop("INFRASTRUCTURE_ERROR", `browser connection failed: ${truncate(messageOf(error))}`);
    }

    browser.on("disconnected", () => {
      if (!state.closing && !state.cancelled) {
        recordFailure(state, "INFRASTRUCTURE_ERROR", "browser disconnected unexpectedly");
      }
    });

    const mobile = definition.device === "mobile";
    try {
      const created = span("context");
      context = await browser.newContext({
        viewport: {
          width: definition.width ?? (mobile ? 390 : 1280),
          height: definition.height ?? (mobile ? 844 : 720),
        },
        locale: definition.locale,
        timezoneId: job.timezone,
        deviceScaleFactor: 1,
        isMobile: mobile,
        hasTouch: mobile,
        javaScriptEnabled: true,
        acceptDownloads: false,
        serviceWorkers: "block",
        ignoreHTTPSErrors: false,
        bypassCSP: false,
        colorScheme: "light",
        reducedMotion: "reduce",
        permissions: [],
      }).finally(created);
    } catch (error) {
      throw new Stop("INFRASTRUCTURE_ERROR", `browser context failed: ${truncate(messageOf(error))}`);
    }
    context.setDefaultTimeout(definition.timeoutMs);
    context.setDefaultNavigationTimeout(definition.timeoutMs);
    const activeContext = context;

    const pageReady = span("page");
    page = await activeContext.newPage().finally(pageReady);
    const active = page;
    active.on("pageerror", (error) => {
      state.pageErrors.push(error.message);
      pushDiagnostic(state, `javascript error: ${error.message}`);
    });
    active.on("crash", () => recordFailure(state, "BROWSER_CRASH", "browser page crashed"));
    active.on("dialog", (dialog) => {
      pushDiagnostic(state, "dismissed dialog");
      void dialog.dismiss().catch(() => {});
    });
    active.on("download", (download) => {
      pushDiagnostic(state, "blocked download");
      void download.cancel().catch(() => {});
    });
    active.on("response", (response) => {
      try {
        const request = response.request();
        if (request.isNavigationRequest() && request.frame().parentFrame() === null) {
          state.lastDocumentStatus = response.status();
        }
      } catch {
        // Detached frames are ignored.
      }
    });
    activeContext.on("page", (extra) => {
      if (extra !== active) {
        pushDiagnostic(state, "closed popup page");
        void extra.close().catch(() => {});
      }
    });

    const onAbort = (): void => {
      state.cancelled = true;
      void activeContext.close().catch(() => {});
    };
    signal.addEventListener("abort", onAbort, { once: true });
    removeAbort = () => signal.removeEventListener("abort", onAbort);

    const capture = async (stepId: string, step: Step | undefined): Promise<void> => {
      if (state.shots.length >= MAX_SHOTS) {
        pushDiagnostic(state, "screenshot skipped: count limit");
        return;
      }
      if (masks.length > 0) {
        for (const mask of masks) {
          let count = 0;
          try {
            count = await mask.count();
          } catch {
            count = 0;
          }
          if (count === 0) {
            pushDiagnostic(state, "screenshot skipped: secret target is unavailable for masking");
            return;
          }
        }
      }
      const budget = Math.max(1, Math.min(step?.timeoutMs ?? 6000, deadline - Date.now()));
      let png: Buffer;
      try {
        const target = activePage();
        const options = {
          type: "png" as const,
          animations: "disabled" as const,
          caret: "hide" as const,
          mask: masks,
          maskColor: "#FF00FF",
          timeout: budget,
        };
        const captured = span("capture");
        png = await (step?.locator ? locate(target, step).screenshot(options) : target.screenshot(options)).finally(captured);
      } catch (error) {
        pushDiagnostic(state, `screenshot failed: ${messageOf(error)}`);
        return;
      }
      if (png.length > MAX_SHOT_BYTES) {
        pushDiagnostic(state, "screenshot skipped: size limit");
        return;
      }
      const total = state.shots.reduce((sum, shot) => sum + shot.png.length, 0);
      if (total + png.length > MAX_SHOT_TOTAL_BYTES) {
        pushDiagnostic(state, "screenshot skipped: total size limit");
        return;
      }
      state.shots.push({ stepId, png });
    };

    const executeStep = async (step: Step, timeout: number): Promise<void> => {
      const target = activePage();
      const withTargetValue = async <T>(action: (element: Locator) => Promise<T>): Promise<T> => {
        const element = locate(target, step);
        try {
          return await action(element);
        } catch (error) {
          throw await translate(error, element, step);
        }
      };
      const withTarget = async (action: (element: Locator) => Promise<void>): Promise<void> => {
        await withTargetValue(action);
      };

      switch (step.action) {
        case "navigate": {
          const destination = resolveNavigation(step.value ?? "", job, policy);
          routeDeadline = Math.min(deadline, Date.now() + timeout);
          let status: number | undefined;
          try {
            const response = await target.goto(destination, { waitUntil: "load", timeout, signal });
            status = response?.status();
          } catch (error) {
            if (state.failure) throw new Stop(state.failure, state.message ?? "navigation failed");
            throw await translate(error, undefined, step);
          }
          if (status !== undefined) state.lastDocumentStatus = status;
          let finalOrigin = "";
          try {
            finalOrigin = new URL(target.url()).origin;
          } catch {
            finalOrigin = "";
          }
          if (!policy.interactionOrigins.has(finalOrigin)) {
            throw new Stop("SECURITY_POLICY_VIOLATION", "navigation left the verified origins");
          }
          if (status !== undefined && status >= 400) {
            throw new Stop("HTTP_ERROR", `document responded ${status}`);
          }
          return;
        }
        case "click":
          await withTarget((element) => element.click({ timeout, signal }));
          return;
        case "fill": {
          if (!step.secretId) throw new Stop("INVALID_CONFIGURATION", "fill requires a secret reference");
          const secret = ready.secrets.get(step.secretId);
          if (secret === undefined) throw new Stop("INVALID_CONFIGURATION", "fill references an unavailable secret");
          await withTarget(async (element) => {
            await element.fill(secret, { timeout, signal });
            masks.push(element);
          });
          return;
        }
        case "select":
          await withTarget(async (element) => {
            await element.selectOption(step.value ?? "", { timeout, signal });
          });
          return;
        case "check":
          await withTarget((element) => element.check({ timeout, signal }));
          return;
        case "uncheck":
          await withTarget((element) => element.uncheck({ timeout, signal }));
          return;
        case "press":
          await withTarget((element) => element.press(step.value ?? "", { timeout, signal }));
          return;
        case "scroll": {
          const pixels = step.value === undefined ? 600 : Number(step.value);
          await target.mouse.wheel(0, pixels);
          return;
        }
        case "wait":
          await withTarget((element) => element.waitFor({ state: "visible", timeout, signal }));
          return;
        case "condition": {
          const expected = step.value ?? "";
          const until = Date.now() + timeout;
          const element = locate(target, step);
          for (;;) {
            if (state.cancelled || signal.aborted) throw new Stop("CANCELLED", "run cancelled");
            try {
              const count = await element.count();
              if (count > 0) {
                const text =
                  (await element.textContent({ timeout: Math.max(1, Math.min(500, until - Date.now())), signal })) ?? "";
                if (text.includes(expected)) return;
              }
            } catch (error) {
              if (error instanceof Stop) throw error;
            }
            if (Date.now() >= until) {
              const count = await element.count().catch(() => 0);
              if (count === 0) throw new Stop("ELEMENT_NOT_FOUND", `no element matched step ${step.id}`);
              throw new Stop("TIMEOUT", `condition was not met in step ${step.id}`);
            }
            await new Promise<void>((resolve) => setTimeout(resolve, Math.min(100, Math.max(1, until - Date.now()))));
          }
        }
        case "text": {
          const actual = await withTargetValue((element) => element.textContent({ timeout, signal }));
          if (!(actual ?? "").includes(step.value ?? "")) {
            throw new Stop("ASSERTION_FAILED", `text did not contain expected copy in step ${step.id}`);
          }
          return;
        }
        case "visible": {
          const expectVisible = step.value !== "false";
          await withTarget((element) => element.waitFor({ state: expectVisible ? "visible" : "hidden", timeout, signal }));
          return;
        }
        case "url": {
          if (!target.url().includes(step.value ?? "")) {
            throw new Stop("ASSERTION_FAILED", `url did not contain expected value in step ${step.id}`);
          }
          return;
        }
        case "attribute": {
          if (!step.attribute) throw new Stop("INVALID_CONFIGURATION", "attribute step requires an attribute");
          const actual = await withTargetValue((element) =>
            element.getAttribute(step.attribute ?? "", { timeout, signal }),
          );
          if (!(actual ?? "").includes(step.value ?? "")) {
            throw new Stop("ASSERTION_FAILED", `attribute did not contain expected value in step ${step.id}`);
          }
          return;
        }
        case "http": {
          if (state.lastDocumentStatus === undefined) {
            throw new Stop("ASSERTION_FAILED", "no document status was recorded");
          }
          if (String(state.lastDocumentStatus) !== (step.value ?? "")) {
            throw new Stop("ASSERTION_FAILED", `document status was ${state.lastDocumentStatus} in step ${step.id}`);
          }
          return;
        }
        case "screenshot":
          await capture(step.id, step);
          return;
      }
    };

    let navigations = 0;
    const handleRoute = async (route: Route): Promise<void> => {
      const facts = requestFacts(route);
      if (facts.navigation && ++navigations > 30) {
        recordFailure(state,"SECURITY_POLICY_VIOLATION","Navigation budget exceeded");
        await route.abort("blockedbyclient").catch(()=>{});
        return;
      }
      const decision = decideRequest(policy, facts);
      if (!decision.allow) {
        pushDiagnostic(state, `blocked ${sanitizeUrl(facts.url)} (${facts.resourceType}): ${decision.reason}`);
        if (decision.fatal) recordFailure(state, "SECURITY_POLICY_VIOLATION", decision.reason);
        await route.abort("blockedbyclient").catch(() => {});
        return;
      }
      let interactionOrigin = false;
      try {
        interactionOrigin = policy.interactionOrigins.has(new URL(facts.url).origin);
      } catch {
        interactionOrigin = false;
      }
      try {
        const request = route.request();
        const body = request.postDataBuffer() ?? undefined;
        const response = await fetchPinned(
          facts.url,
          { method: facts.method, headers: request.headers(), ...(body === undefined ? {} : { body }) },
          {
            signal,
            deadline: routeDeadline,
            maxBytes: MAX_RESPONSE_BYTES,
            allowPrivate: policy.testFixture,
            isAllowed: (candidate) => {
              const candidateDecision = decideRequest(policy, {
                url: candidate.toString(),
                method: facts.method,
                resourceType: facts.resourceType,
                navigation: facts.navigation,
                mainFrame: facts.mainFrame,
              });
              if (!candidateDecision.allow) {
                throw new EgressError(candidateDecision.failure ?? "SECURITY_POLICY_VIOLATION", candidateDecision.reason);
              }
            },
            onRedirect: (next) => pushDiagnostic(state, `redirect ${sanitizeUrl(next.toString())}`),
          },
        );
        state.totalBytes += response.body.length;
        if (state.totalBytes > MAX_RUN_BYTES) {
          throw new EgressError("INFRASTRUCTURE_ERROR", "run response budget exceeded");
        }
        if (!interactionOrigin && response.contentType.toLowerCase().includes("text/html")) {
          pushDiagnostic(state, `blocked html from asset origin ${sanitizeUrl(facts.url)}`);
          await route.abort("blockedbyclient").catch(() => {});
          return;
        }
        if (interactionOrigin) {
          await applySetCookies(activeContext, new URL(facts.url).origin, response.headers).catch((error: unknown) => {
            pushDiagnostic(state, `cookie store rejected a value: ${messageOf(error)}`);
          });
        }
        await route
          .fulfill({ status: response.status, headers: responseHeadersForBrowser(response.headers), body: response.body })
          .catch(() => {});
      } catch (error) {
        const egress = error instanceof EgressError ? error : undefined;
        const failure = egress?.failure ?? "INFRASTRUCTURE_ERROR";
        const mapped = facts.navigation && facts.mainFrame && failure === "NETWORK_ERROR" ? "NAVIGATION_FAILED" : failure;
        pushDiagnostic(state, `request failed ${sanitizeUrl(facts.url)} (${mapped})`);
        if (mapped === "CANCELLED" || state.cancelled || signal.aborted) {
          recordFailure(state, "CANCELLED", "run cancelled");
        } else {
          recordFailure(state, mapped, egress?.message ?? "egress request failed", state.stepId);
        }
        await route.abort(mapped === "TIMEOUT" ? "timedout" : "failed").catch(() => {});
      }
    };

    await activeContext.route("**/*", (route) => handleRoute(route));
    await activeContext.routeWebSocket(/.*/, (socket) => {
      pushDiagnostic(state, `blocked websocket ${sanitizeUrl(socket.url())}`);
      void socket.close({ code: 1008, reason: "blocked by policy" }).catch(() => {});
    });

    deadline = Date.now() + definition.timeoutMs;
    routeDeadline = deadline;
    const enabled = definition.steps.filter((step) => step.enabled);
    let executed = 0;

    for (const step of enabled) {
      if (state.failure !== undefined) break;
      if (signal.aborted) {
        state.cancelled = true;
        recordFailure(state, "CANCELLED", "run cancelled", step.id);
        break;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        recordFailure(state, "TIMEOUT", "run deadline exceeded", step.id);
        break;
      }
      const timeout = Math.max(1, Math.min(step.timeoutMs, remaining));
      routeDeadline = Math.min(deadline, Date.now() + timeout);
      const startedAt = performance.now();
      const errorsBefore = state.pageErrors.length;
      try {
        const finished = span("steps");
        const detail = step.action === "navigate" ? span("navigation")
          : ["wait", "condition", "visible"].includes(step.action) ? span("functionalWait") : undefined;
        try {
          await executeStep(step, timeout);
        } finally {
          detail?.();
          finished();
        }
        if (state.failure === undefined && state.pageErrors.length > errorsBefore) {
          recordFailure(state, "JAVASCRIPT_ERROR", `uncaught page error: ${state.pageErrors.at(-1) ?? ""}`, step.id);
        }
      } catch (error) {
        const stop = await translate(error, undefined, step);
        recordFailure(state, stop.failure, stop.message, step.id);
        if (stop.failure !== "CANCELLED") pushDiagnostic(state, `step=${step.id} failed ${stop.failure}`);
      }
      if (state.failure !== undefined && state.stepId === undefined) state.stepId = step.id;
      executed += 1;
      const failed = state.failure !== undefined && state.stepId === step.id;
      let stepUrl: string | undefined;
      try {
        stepUrl = sanitizeUrl(active.url());
      } catch {
        stepUrl = undefined;
      }
      state.steps.push({
        id: step.id,
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        status: failed ? "failed" : "passed",
        ...(failed && state.failure !== undefined ? { error: state.failure } : {}),
        ...(stepUrl === undefined ? {} : { url: stepUrl }),
        ...(state.lastDocumentStatus === undefined ? {} : { http: state.lastDocumentStatus }),
      });
      pushDiagnostic(state, `step=${step.id} status=${failed ? "failed" : "passed"}`);
      if (state.failure !== undefined) break;
    }

    if (state.failure !== undefined) {
      for (const step of enabled.slice(executed)) {
        state.steps.push({ id: step.id, durationMs: 0, status: "skipped" });
      }
    }

    if (state.failure !== undefined && state.failure !== "CANCELLED" && definition.evidence) {
      await capture(state.stepId ?? "run", undefined);
    }
  } catch (error) {
    if (state.cancelled || signal.aborted) {
      recordFailure(state, "CANCELLED", "run cancelled");
    } else if (error instanceof Stop) {
      recordFailure(state, error.failure, error.message);
    } else {
      recordFailure(state, "INFRASTRUCTURE_ERROR", `unexpected engine failure: ${truncate(messageOf(error))}`);
    }
    pushDiagnostic(state, `run failed: ${state.failure ?? "INFRASTRUCTURE_ERROR"}`);
  } finally {
    state.closing = true;
    if (removeAbort) removeAbort();
    if (context) {
      const closed = span("contextClose");
      await context.close().catch(() => {});
      closed();
    }
    if (browser) {
      const closed = span("browserClose");
      await browser.close().catch(() => {});
      closed();
    }
  }

  const failure = state.failure;
  return {
    browserAcquired: browser !== undefined,
    status: failure === undefined ? "PASSED" : statusForFailure(failure),
    ...(failure === undefined ? {} : { error: failure }),
    ...(state.message === undefined ? {} : { message: redact(state.message, state.secrets) }),
    ...(state.stepId === undefined ? {} : { stepId: state.stepId }),
    steps: state.steps,
    diagnostics: state.diagnostics,
    shots: state.shots,
  };
}
