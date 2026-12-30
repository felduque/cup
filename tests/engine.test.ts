import assert from "node:assert/strict";
import {createServer, type Server} from "node:http";
import type {Socket} from "node:net";
import test, {after, before} from "node:test";
import {chromium} from "playwright";
import {Definition, type Job, type Result} from "../packages/contracts/index.ts";
import {execute} from "../packages/automation-engine/index.ts";
import {
  decideRequest,
  isPublicAddress,
  normalizeExactOrigin,
  parseRuntime,
  redact,
  resolvePolicy,
  statusForFailure,
} from "../packages/automation-engine/policy.ts";

const ORIGIN = "http://127.0.0.1:4319";
const SECRET_ID = "3f0c1f5e-8a2b-4c3d-9e4f-5a6b7c8d9e0f";
const SECRET_VALUE = "fixture-secret-value-9d2b";
const FAILURES = [
  "ELEMENT_NOT_FOUND",
  "TIMEOUT",
  "ASSERTION_FAILED",
  "NAVIGATION_FAILED",
  "HTTP_ERROR",
  "NETWORK_ERROR",
  "JAVASCRIPT_ERROR",
  "BROWSER_CRASH",
  "INVALID_CONFIGURATION",
  "SECURITY_POLICY_VIOLATION",
  "INFRASTRUCTURE_ERROR",
  "CANCELLED",
] as const;

const APP_JS = `
const search = document.getElementById("search");
if (search) {
  search.addEventListener("keydown", (event) => {
    if (event.key === "Enter") document.getElementById("status").dataset.key = "enter";
  });
}
const hide = document.getElementById("hide");
if (hide) {
  hide.addEventListener("click", () => {
    const field = document.getElementById("password");
    if (field) field.remove();
  });
}
`;

const MAIN_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Fixture</title>
<link rel="stylesheet" href="/style.css"><script src="/app.js" defer></script></head>
<body>
<h1>Fixture store</h1>
<p id="status">Status: <span>ready</span></p>
<p id="note">Shipping ready</p>
<div data-testid="badge">stable</div>
<label>Password <input id="password" type="password" aria-label="Password"></label>
<label>Gift <input id="gift" type="checkbox"></label>
<label>Size <select id="size"><option value="s">S</option><option value="m">M</option></select></label>
<input id="search" placeholder="Search items" aria-label="Search">
<a id="product" href="/product">Product</a>
<button id="add" type="button">Add</button>
<button id="hide" type="button">Hide</button>
<div id="hidden" style="display:none">hidden</div>
<img src="/pixel.png" alt="pixel">
</body></html>`;

const PRODUCT_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Product</title></head>
<body><h1>Product details</h1><p id="note">Shipping ready</p></body></html>`;

const JS_ERROR_PAGE = `<!doctype html><html lang="en"><body><h1>Broken</h1>
<script>throw new Error("fixture-boom");</script></body></html>`;

const ASSET_FAIL_PAGE = `<!doctype html><html lang="en"><body><h1>Asset page</h1>
<img src="/broken.png" alt="broken"></body></html>`;

const SW_SCRIPT = `
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
`;

const POLICY_PAGE = `<!doctype html><html lang="en"><body>
<h1>Policy</h1>
<p id="note">Shipping ready</p>
<img src="https://example.com/track.png" alt="tracker">
<script>
fetch("https://example.com/api").then(() => {
  document.body.dataset.track = "allowed";
}).catch(() => {
  document.body.dataset.track = "blocked";
});
try {
  const socket = new WebSocket("ws://127.0.0.1:4319/ws");
  socket.onclose = () => { document.body.dataset.ws = "closed"; };
  socket.onerror = () => { document.body.dataset.ws = "error"; };
} catch {
  document.body.dataset.ws = "threw";
}
navigator.serviceWorker.register("/sw.js").then(() => {
  document.body.dataset.sw = "registered";
}).catch(() => {
  document.body.dataset.sw = "blocked";
});
document.body.dataset.controller = navigator.serviceWorker.controller ? "yes" : "no";
</script>
</body></html>`;

const COOKIE_PAGE = `<!doctype html><html lang="en"><body><p id="cookie">unset</p>
<script>document.getElementById("cookie").textContent = "cookie=" + document.cookie;</script>
</body></html>`;

const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function definition(steps: unknown[], overrides: Record<string, unknown> = {}) {
  return Definition.parse({version: 1, steps, ...overrides});
}

function job(definitionValue: Definition, overrides: Partial<Job> = {}): Job {
  return {
    definition: definitionValue,
    baseUrl: `${ORIGIN}/`,
    timezone: "UTC",
    environment: "staging",
    origins: [],
    assets: [],
    secrets: {},
    ...overrides,
  };
}

function mainSteps() {
  return [
    {id: "home", action: "navigate", value: "/"},
    {id: "wait-heading", action: "wait", locator: {by: "role", value: "heading", name: "Fixture store"}},
    {id: "note", action: "text", locator: {by: "text", value: "Shipping ready"}, value: "Shipping ready"},
    {id: "badge", action: "visible", locator: {by: "testId", value: "badge"}},
    {id: "secret", action: "fill", locator: {by: "label", value: "Password"}, secretId: SECRET_ID},
    {id: "add", action: "click", locator: {by: "role", value: "button", name: "Add"}},
    {id: "size", action: "select", locator: {by: "label", value: "Size"}, value: "m"},
    {id: "check", action: "check", locator: {by: "label", value: "Gift"}},
    {id: "uncheck", action: "uncheck", locator: {by: "label", value: "Gift"}},
    {id: "search", action: "press", locator: {by: "placeholder", value: "Search items"}, value: "Enter"},
    {id: "scroll", action: "scroll", value: "700"},
    {id: "condition", action: "condition", locator: {by: "css", value: "#status"}, value: "ready"},
    {id: "href", action: "attribute", locator: {by: "css", value: "#product"}, attribute: "href", value: "/product"},
    {id: "shot", action: "screenshot"},
    {id: "product", action: "click", locator: {by: "role", value: "link", name: "Product"}},
    {id: "wait-product", action: "wait", locator: {by: "text", value: "Product details"}},
    {id: "url", action: "url", value: "/product"},
    {id: "http", action: "http", value: "200"},
  ];
}

async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

interface RunOptions {
  signal?: AbortSignal;
  env?: Record<string, string | undefined>;
}

async function run(target: Job, options: RunOptions = {}): Promise<Result> {
  const signal = options.signal ?? new AbortController().signal;
  return withEnv({NODE_ENV: "test", CRP_TEST_STORE: "1", ...options.env}, () => execute(target, signal));
}

function assertPassed(result: Result) {
  assert.equal(result.status, "PASSED", JSON.stringify(result.diagnostics));
  assert.equal(result.error, undefined);
}

function assertFailed(result: Result, failure: (typeof FAILURES)[number], status: Result["status"]) {
  assert.equal(result.status, status, JSON.stringify({error: result.error, message: result.message, diagnostics: result.diagnostics}));
  assert.equal(result.error, failure);
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

async function magentaPixelCount(png: Buffer): Promise<number> {
  const browser = await chromium.launch({headless: true});
  try {
    const page = await browser.newPage();
    const script = `(async () => {
      const image = new Image();
      image.src = "data:image/png;base64,${png.toString("base64")}";
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d");
      if (!context) return -1;
      context.drawImage(image, 0, 0);
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let count = 0;
      for (let index = 0; index < data.length; index += 4) {
        if (data[index] === 255 && data[index + 1] === 0 && data[index + 2] === 255) count += 1;
      }
      return count;
    })()`;
    return (await page.evaluate(script)) as number;
  } finally {
    await browser.close();
  }
}

let server: Server;
const sockets = new Set<Socket>();

function send(response: import("node:http").ServerResponse, status: number, body: string | Buffer, type = "text/html; charset=utf-8", extra: Record<string, string | string[]> = {}) {
  response.writeHead(status, {"content-type": type, ...extra});
  response.end(body);
}

function handle(request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse) {
  const path = new URL(request.url ?? "/", ORIGIN).pathname;
  switch (path) {
    case "/":
      send(response, 200, MAIN_PAGE);
      return;
    case "/product":
      send(response, 200, PRODUCT_PAGE);
      return;
    case "/redirect":
      response.writeHead(302, {location: "/product"});
      response.end();
      return;
    case "/redirect-private":
      response.writeHead(302, {location: "http://169.254.169.254/latest/meta-data/"});
      response.end();
      return;
    case "/missing":
      send(response, 404, "not found", "text/plain");
      return;
    case "/js-error":
      send(response, 200, JS_ERROR_PAGE);
      return;
    case "/asset-fail":
      send(response, 200, ASSET_FAIL_PAGE);
      return;
    case "/broken.png":
      request.socket.destroy();
      return;
    case "/hard-fail":
      request.socket.destroy();
      return;
    case "/policy":
      send(response, 200, POLICY_PAGE);
      return;
    case "/sw.js":
      send(response, 200, SW_SCRIPT, "text/javascript; charset=utf-8");
      return;
    case "/set-cookie":
      send(response, 200, '<!doctype html><html lang="en"><body><a id="next" href="/cookie-check">check</a></body></html>', "text/html; charset=utf-8", {
        "set-cookie": ["session=abc; Path=/; SameSite=Lax"],
      });
      return;
    case "/cookie-check":
      send(response, 200, COOKIE_PAGE);
      return;
    case "/style.css":
      send(response, 200, "body{font-family:sans-serif}", "text/css; charset=utf-8");
      return;
    case "/app.js":
      send(response, 200, APP_JS, "text/javascript; charset=utf-8");
      return;
    case "/pixel.png":
      send(response, 200, PIXEL, "image/png");
      return;
    default:
      send(response, 404, "not found", "text/plain");
  }
}

before(async () => {
  server = createServer(handle);
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(4319, "127.0.0.1", () => resolve());
  });
});

after(async () => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("policy: classifies public and non-public addresses", () => {
  for (const address of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111", "2001:4860:4860::8888"]) {
    assert.equal(isPublicAddress(address), true, address);
  }
  for (const address of [
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "::1",
    "::",
    "fd00:ec2::254",
    "fe80::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "2001:db8::1",
    "2002::1",
  ]) {
    assert.equal(isPublicAddress(address), false, address);
  }
});

test("policy: maps every failure code to a result status", () => {
  const timings = new Set<string>();
  for (const failure of FAILURES) {
    const status = statusForFailure(failure);
    timings.add(status);
    assert.ok(["FAILED", "TIMED_OUT", "INFRA_ERROR", "CANCELLED"].includes(status), failure);
  }
  assert.deepEqual([...timings].sort(), ["CANCELLED", "FAILED", "INFRA_ERROR", "TIMED_OUT"]);
  assert.equal(statusForFailure("TIMEOUT"), "TIMED_OUT");
  assert.equal(statusForFailure("CANCELLED"), "CANCELLED");
  assert.equal(statusForFailure("BROWSER_CRASH"), "INFRA_ERROR");
});

test("policy: request gate blocks unsafe methods and unverified origins", async () => {
  const readonlyDefinition = definition([
    {id: "home", action: "navigate", value: "/"},
    {id: "note", action: "text", locator: {by: "css", value: "#note"}, value: "Shipping ready"},
  ]);
  const readonlyJob = job(readonlyDefinition, {baseUrl: "https://shop.example/", environment: "staging"});
  const readonlyOutcome = resolvePolicy(readonlyJob, parseRuntime({NODE_ENV: "test"}));
  assert.equal(readonlyOutcome.ok, true);
  if (!readonlyOutcome.ok) return;
  assert.equal(readonlyOutcome.policy.mode, "readonly");
  assert.equal(decideRequest(readonlyOutcome.policy, {url: "https://shop.example/", method: "GET", resourceType: "document", navigation: true, mainFrame: true}).allow, true);
  const post = decideRequest(readonlyOutcome.policy, {url: "https://shop.example/cart", method: "POST", resourceType: "document", navigation: true, mainFrame: true});
  assert.equal(post.allow, false);
  assert.equal(post.fatal, true);
  assert.equal(post.failure, "SECURITY_POLICY_VIOLATION");

  const fullJob = job(definition([{id: "home", action: "navigate", value: "/"}]), {environment: "staging"});
  const fullOutcome = resolvePolicy(fullJob, parseRuntime({NODE_ENV: "test", CRP_TEST_STORE: "1"}));
  assert.equal(fullOutcome.ok, true);
  if (!fullOutcome.ok) return;
  assert.equal(fullOutcome.policy.mode, "full");
  const thirdParty = decideRequest(fullOutcome.policy, {url: "https://cdn.example.net/a.png", method: "GET", resourceType: "image", navigation: false, mainFrame: false});
  assert.equal(thirdParty.allow, false);
  assert.equal(thirdParty.fatal, false);
  const assetJob = job(definition([{id: "home", action: "navigate", value: "/"}]), {assets: ["https://cdn.example.net"], environment: "staging"});
  const assetOutcome = resolvePolicy(assetJob, parseRuntime({NODE_ENV: "test", CRP_TEST_STORE: "1"}));
  assert.equal(assetOutcome.ok, true);
  if (!assetOutcome.ok) return;
  assert.equal(decideRequest(assetOutcome.policy, {url: "https://cdn.example.net/a.png", method: "GET", resourceType: "image", navigation: false, mainFrame: false}).allow, true);
  const assetDocument = decideRequest(assetOutcome.policy, {url: "https://cdn.example.net/a.png", method: "GET", resourceType: "document", navigation: false, mainFrame: false});
  assert.equal(assetDocument.allow, false);
});

test("policy: reads runtime gates and allowlists from the environment", () => {
  const runtime = parseRuntime({
    NODE_ENV: "test",
    CRP_TEST_STORE: "1",
    CRP_STAGING_ORIGINS: "https://staging.example, https://two.example:8443, not a url, https://staging.example/path",
  });
  assert.equal(runtime.testStore, true);
  assert.deepEqual([...runtime.stagingOrigins].sort(), ["https://staging.example", "https://two.example:8443"]);
  assert.equal(parseRuntime({NODE_ENV: "production", CRP_TEST_STORE: "1"}).nodeEnv, "production");
});

test("policy: normalizes exact origins only", () => {
  assert.equal(normalizeExactOrigin("https://shop.example", "https"), "https://shop.example");
  assert.equal(normalizeExactOrigin("https://shop.example:8443/", "https"), "https://shop.example:8443");
  for (const value of ["http://shop.example", "https://*.example.com", "https://shop.example/path", "https://user:pass@shop.example", "https://shop.example?x=1", "https://shop.example#x", "javascript:alert(1)", ""]) {
    assert.equal(normalizeExactOrigin(value, "https"), null, value);
  }
});

test("policy: redacts secrets and credential-shaped diagnostics", () => {
  const sensitive=redact("Authorization: Bearer hidden-value; Cookie: a=first; b=second; card=4111111111111111");
  assert.doesNotMatch(sensitive,/hidden-value|first|second|4111111111111111/);
  const text = redact(`fill ${SECRET_VALUE} token=abc123 authorization: Bearer xyz ${"a".repeat(600)}`, new Set([SECRET_VALUE]));
  assert.equal(text.includes(SECRET_VALUE), false);
  assert.equal(text.includes("abc123"), false);
  assert.equal(text.includes("Bearer xyz"), false);
  assert.ok(text.length <= 400);
});

test("additional screenshot masks and default field masks apply before serialization",async()=>{
  const steps=[{id:"home",action:"navigate",value:"/"},{id:"shot",action:"screenshot"}];
  const result=await run(job(definition(steps)),{env:{CRP_EVIDENCE_MASKS:'["h1"]'}});
  assertPassed(result);
  assert.ok((await magentaPixelCount(result.shots[0].png))>100);
  const unmasked=await run(job(definition(steps)),{env:{CRP_EVIDENCE_MASKS:'["invalid["]'}});
  assert.equal(unmasked.shots.length,0);
});

test("executes every action and locator against the controlled storefront", {timeout: 60_000}, async () => {
  const result = await run(job(definition(mainSteps()), {secrets: {[SECRET_ID]: SECRET_VALUE}}));
  assertPassed(result);
  assert.equal(result.steps.length, 18);
  for (const step of result.steps) assert.equal(step.status, "passed", step.id);
  const shot = result.shots.find((entry) => entry.stepId === "shot");
  assert.ok(shot, "explicit screenshot captured");
  assert.deepEqual(shot.png.subarray(0, 4), PNG_MAGIC);
  assert.ok((await magentaPixelCount(shot.png)) > 100, "secret input is masked in the screenshot");
  assert.equal(JSON.stringify(result).includes(SECRET_VALUE), false);
  assert.ok(result.diagnostics.some((entry) => entry.includes("step=home")));
  assert.ok(result.diagnostics.every((entry) => entry.length <= 400));
});

test("fails with ELEMENT_NOT_FOUND and captures failure evidence", {timeout: 60_000}, async () => {
  const target = definition([
    {id: "home", action: "navigate", value: "/"},
    {id: "missing", action: "text", locator: {by: "css", value: "#absent"}, value: "never", timeoutMs: 400},
    {id: "after", action: "text", locator: {by: "css", value: "#note"}, value: "Shipping ready"},
  ]);
  const result = await run(job(target));
  assertFailed(result, "ELEMENT_NOT_FOUND", "FAILED");
  assert.equal(result.stepId, "missing");
  assert.equal(result.steps.filter((step) => step.status === "failed").length, 1);
  assert.equal(result.steps[1]?.id, "missing");
  assert.equal(result.steps[1]?.status, "failed");
  assert.equal(result.steps[2]?.status, "skipped", "later steps are reported as skipped");
  const shot = result.shots.find((entry) => entry.stepId === "missing");
  assert.ok(shot, "failure screenshot captured");
  assert.deepEqual(shot.png.subarray(0, 4), PNG_MAGIC);
});

test("times out on an existing but hidden target", {timeout: 60_000}, async () => {
  const target = definition([
    {id: "home", action: "navigate", value: "/"},
    {id: "hidden", action: "wait", locator: {by: "css", value: "#hidden"}, timeoutMs: 400},
  ]);
  const result = await run(job(target));
  assertFailed(result, "TIMEOUT", "TIMED_OUT");
  assert.equal(result.stepId, "hidden");
});

test("honours the run deadline across steps", {timeout: 60_000}, async () => {
  const target = definition(
    [
      {id: "home", action: "navigate", value: "/"},
      {id: "hidden", action: "wait", locator: {by: "css", value: "#hidden"}, timeoutMs: 6000},
    ],
    {timeoutMs: 1200},
  );
  const started = Date.now();
  const result = await run(job(target));
  assertFailed(result, "TIMEOUT", "TIMED_OUT");
  assert.ok(Date.now() - started < 4000, "deadline bounded the step");
});

test("fails assertions with ASSERTION_FAILED", {timeout: 60_000}, async () => {
  const target = definition([
    {id: "home", action: "navigate", value: "/"},
    {id: "copy", action: "text", locator: {by: "css", value: "#note"}, value: "Out of stock", timeoutMs: 2000},
  ]);
  const result = await run(job(target));
  assertFailed(result, "ASSERTION_FAILED", "FAILED");
  assert.equal(result.stepId, "copy");
});

test("fails navigation on an HTTP error page", {timeout: 60_000}, async () => {
  const result = await run(job(definition([{id: "home", action: "navigate", value: "/missing"}])));
  assertFailed(result, "HTTP_ERROR", "FAILED");
  assert.equal(result.stepId, "home");
});

test("fails navigation when the document connection breaks", {timeout: 60_000}, async () => {
  const result = await run(job(definition([{id: "home", action: "navigate", value: "/hard-fail"}])));
  assertFailed(result, "NAVIGATION_FAILED", "FAILED");
  assert.equal(result.stepId, "home");
});

test("fails the run when a verified asset request breaks", {timeout: 60_000}, async () => {
  const result = await run(job(definition([{id: "home", action: "navigate", value: "/asset-fail"}])));
  assertFailed(result, "NETWORK_ERROR", "FAILED");
});

test("fails on uncaught page JavaScript errors", {timeout: 60_000}, async () => {
  const result = await run(job(definition([{id: "home", action: "navigate", value: "/js-error"}])));
  assertFailed(result, "JAVASCRIPT_ERROR", "FAILED");
  assert.ok(result.diagnostics.some((entry) => entry.includes("javascript error")));
  assert.doesNotMatch(JSON.stringify(result.diagnostics), /fixture-boom/);
  assert.doesNotMatch(result.message ?? "", /fixture-boom/);
});

test("blocks redirects to private infrastructure", {timeout: 60_000}, async () => {
  const result = await run(job(definition([{id: "home", action: "navigate", value: "/redirect-private"}])));
  assertFailed(result, "SECURITY_POLICY_VIOLATION", "INFRA_ERROR");
  assert.equal(result.stepId, "home");
});

test("follows redirects inside verified origins without exposing them to the browser", {timeout: 60_000}, async () => {
  const target = definition([
    {id: "home", action: "navigate", value: "/redirect"},
    {id: "copy", action: "text", locator: {by: "text", value: "Product details"}, value: "Product details"},
  ]);
  const result = await run(job(target));
  assertPassed(result);
  assert.ok(result.diagnostics.some((entry) => entry.includes("redirect")), "redirect hop recorded");
});

test("blocks third-party origins, websockets and service workers", {timeout: 60_000}, async () => {
  const target = definition([
    {id: "policy", action: "navigate", value: "/policy"},
    {id: "reload", action: "navigate", value: "/policy"},
    {id: "tracker", action: "visible", locator: {by: "css", value: 'body[data-track="blocked"]'}},
    {id: "socket", action: "visible", locator: {by: "css", value: 'body[data-ws="closed"]'}},
    {id: "worker", action: "visible", locator: {by: "css", value: 'body[data-controller="no"]'}},
    {id: "copy", action: "text", locator: {by: "css", value: "#note"}, value: "Shipping ready"},
  ]);
  const result = await run(job(target));
  assertPassed(result);
  assert.ok(result.diagnostics.some((entry) => entry.includes("example.com")), "third-party request blocked");
  assert.ok(result.diagnostics.some((entry) => entry.includes("websocket")), "websocket blocked");
});

test("propagates cookie sessions through routed responses", {timeout: 60_000}, async () => {
  const target = definition([
    {id: "home", action: "navigate", value: "/set-cookie"},
    {id: "next", action: "click", locator: {by: "role", value: "link", name: "check"}},
    {id: "cookie", action: "text", locator: {by: "css", value: "#cookie"}, value: "session=abc"},
  ]);
  const result = await run(job(target));
  assertPassed(result);
});

test("disables screenshots when secret masking cannot be guaranteed", {timeout: 60_000}, async () => {
  const target = definition([
    {id: "home", action: "navigate", value: "/"},
    {id: "secret", action: "fill", locator: {by: "label", value: "Password"}, secretId: SECRET_ID},
    {id: "hide", action: "click", locator: {by: "role", value: "button", name: "Hide"}},
    {id: "shot", action: "screenshot"},
    {id: "missing", action: "click", locator: {by: "role", value: "button", name: "Absent"}, timeoutMs: 400},
  ]);
  const result = await run(job(target, {secrets: {[SECRET_ID]: SECRET_VALUE}}));
  assertFailed(result, "ELEMENT_NOT_FOUND", "FAILED");
  assert.equal(result.shots.length, 0);
  assert.ok(result.diagnostics.some((entry) => entry.includes("screenshot skipped")));
  assert.equal(JSON.stringify(result).includes(SECRET_VALUE), false);
});

test("rejects invalid definitions before launching a browser", {timeout: 30_000}, async () => {
  const first = {id: "home", action: "navigate", value: "/"};
  const invalid = job(definition([first]) as Definition);
  invalid.definition = {version: 1, steps: [first, first]} as unknown as Definition;
  const result = await run(invalid);
  assertFailed(result, "INVALID_CONFIGURATION", "INFRA_ERROR");
  assert.deepEqual(result.steps, []);
});

test("rejects unsupported locators and unsafe scroll values", {timeout: 30_000}, async () => {
  // Supply untrusted serialized input, not an already validated definition.
  const role = await run(job({version:1,steps:[
    {id: "home", action: "navigate", value: "/"},
    {id: "wizard", action: "visible", locator: {by: "role", value: "wizard"}},
  ]} as Definition));
  assertFailed(role, "INVALID_CONFIGURATION", "INFRA_ERROR");
  const scroll = await run(job({version:1,steps:[
    {id: "home", action: "navigate", value: "/"},
    {id: "scroll", action: "scroll", value: "99999999"},
  ]} as Definition));
  assertFailed(scroll, "INVALID_CONFIGURATION", "INFRA_ERROR");
});

test("blocks mutating actions on a production store", {timeout: 30_000}, async () => {
  const target = job(
    definition([
      {id: "home", action: "navigate", value: "/"},
      {id: "buy", action: "click", locator: {by: "role", value: "button", name: "Buy"}},
    ]),
    {baseUrl: "https://shop.example/", environment: "production"},
  );
  const result = await run(target, {env: {NODE_ENV: "production", CRP_TEST_STORE: undefined, BROWSER_WS: undefined}});
  assertFailed(result, "SECURITY_POLICY_VIOLATION", "INFRA_ERROR");
  assert.deepEqual(result.steps, []);
});

test("blocks mutating actions on a staging store without an allowlist", {timeout: 30_000}, async () => {
  const target = job(
    definition([
      {id: "home", action: "navigate", value: "/"},
      {id: "add", action: "click", locator: {by: "role", value: "button", name: "Add to cart"}},
    ]),
    {baseUrl: "https://staging.example/"},
  );
  const result = await run(target, {env: {CRP_TEST_STORE: undefined, CRP_STAGING_ORIGINS: undefined}});
  assertFailed(result, "SECURITY_POLICY_VIOLATION", "INFRA_ERROR");
});

test("blocks transactional actions in staging", {timeout: 30_000}, async () => {
  const target = job(definition([
    {id: "home", action: "navigate", value: "/"},
    {id: "pay", action: "click", locator: {by: "role", value: "button", name: "Pay now"}},
  ]));
  const result = await run(target);
  assertFailed(result, "SECURITY_POLICY_VIOLATION", "INFRA_ERROR");
});

test("requires BROWSER_WS in production and never launches a local browser", {timeout: 30_000}, async () => {
  const target = job(
    definition([
      {id: "home", action: "navigate", value: "/"},
      {id: "copy", action: "text", locator: {by: "css", value: "h1"}, value: "Shop"},
    ]),
    {baseUrl: "https://shop.example/", environment: "production"},
  );
  const result = await run(target, {env: {NODE_ENV: "production", CRP_TEST_STORE: undefined, BROWSER_WS: undefined}});
  assertFailed(result, "INFRASTRUCTURE_ERROR", "INFRA_ERROR");
  assert.match(result.message ?? "", /BROWSER_WS/);
  assert.equal(result.browserAcquired, false);
});

test("reports infrastructure failure when the browser server is unreachable", {timeout: 30_000}, async () => {
  const target = job(definition([
    {id: "home", action: "navigate", value: "/"},
    {id: "copy", action: "text", locator: {by: "css", value: "h1"}, value: "Shop"},
  ]), {baseUrl: "https://shop.example/", environment: "production"});
  const result = await run(target, {env: {NODE_ENV: "production", CRP_TEST_STORE: undefined, BROWSER_WS: "ws://127.0.0.1:1"}});
  assertFailed(result, "INFRASTRUCTURE_ERROR", "INFRA_ERROR");
  assert.match(result.message ?? "", /browser/i);
});

test("cancels a run and cleans up the browser context", {timeout: 60_000}, async () => {
  const browserServer = await chromium.launchServer({headless: true});
  try {
    const endpoint = browserServer.wsEndpoint();
    const env = {NODE_ENV: "test", CRP_TEST_STORE: "1", BROWSER_WS: endpoint};
    const controller = new AbortController();
    const target = job(definition([
      {id: "home", action: "navigate", value: "/"},
      {id: "hidden", action: "wait", locator: {by: "css", value: "#hidden"}, timeoutMs: 6000},
    ]));
    const started = Date.now();
    const pending = run(target, {signal: controller.signal, env});
    setTimeout(() => controller.abort(), 250);
    const result = await pending;
    assertFailed(result, "CANCELLED", "CANCELLED");
    assert.ok(Date.now() - started < 4000, "cancellation interrupts the step");
    const again = await run(job(definition([
      {id: "home", action: "navigate", value: "/"},
      {id: "copy", action: "text", locator: {by: "css", value: "#note"}, value: "Shipping ready"},
    ])), {env});
    assertPassed(again);
  } finally {
    await browserServer.close();
  }
});

test("connects to an isolated browser server through BROWSER_WS", {timeout: 60_000}, async () => {
  const browserServer = await chromium.launchServer({headless: true});
  try {
    const env = {NODE_ENV: "test", CRP_TEST_STORE: "1", BROWSER_WS: browserServer.wsEndpoint()};
    const target = job(definition([
      {id: "home", action: "navigate", value: "/"},
      {id: "copy", action: "text", locator: {by: "text", value: "Shipping ready"}, value: "Shipping ready"},
    ]));
    assertPassed(await run(target, {env}));
    assertPassed(await run(target, {env}));
  } finally {
    await browserServer.close();
  }
});
