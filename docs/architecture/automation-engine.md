# Automation engine

`packages/automation-engine/index.ts` exports `execute(job, signal)`. It runs one versioned journey inside a fresh Chromium context and resolves with a `Result`; it never throws at the worker and never opens a database connection. The worker hands over a validated `Job` from `packages/contracts/index.ts` and receives the same `Result` shape stored per attempt, so the engine owns no scheduling, retry, incident or persistence behavior.

## Isolation and browser acquisition

In production the engine only dials an isolated browser server: `BROWSER_WS` must be a `ws`/`wss` endpoint and the run fails with `INFRASTRUCTURE_ERROR` when it is missing or unreachable. A local launch happens only outside production, with the Chromium sandbox enabled (no `--no-sandbox` is ever passed), background networking disabled and DNS mapped to `NOTFOUND` as a last-resort guard. The local launch environment passes only path, temporary-directory, locale and system-root variables.

Each run gets a new context, one page, `serviceWorkers: "block"`, no downloads, no permissions, no HTTPS error bypass and no CSP bypass. Extra pages are closed, dialogs are dismissed and downloads are cancelled as they appear. Cookies live in the browser context only: `Set-Cookie` values from routed responses are re-applied host-only (`url` only, path `/`) with `httpOnly`, `secure`, `sameSite` and expiry honoured, while `domain` and `path` are ignored so a cookie cannot widen its scope.

## Egress policy

Every http(s) request in the context is intercepted. The browser never resolves a site hostname and never opens a socket to it: the route handler fetches the request from Node, pins the connection to a validated address and fulfils the response. Only globally routable unicast addresses are reachable; loopback, private, link-local, metadata (`169.254.169.254`), carrier-NAT, documentation, multicast, IPv4-mapped IPv6 and transition ranges fail closed, so a hostile `A`/`AAAA` record cannot reach infrastructure.

Origins fall into two verified classes from the job: interaction origins (primary plus `origins`) may be navigated and exercised, asset origins (`assets`) may serve static resources only, and an HTML body from an asset origin is blocked. `GET`/`HEAD` are always allowed on verified origins; `POST` is allowed only in full mode. Any other method is blocked, and mutating methods on a navigation are fatal.

Redirects are handled in Node, never fulfilled to the browser, because a fulfilled `3xx` is followed by Chromium without re-entering the route handler and would bypass the origin policy. Each hop is re-validated against the same policy, the hostname is re-resolved and pinned, cross-origin hops lose cookies, `POST` becomes `GET` on `301`/`302`/`303`, and more than five hops fail closed. WebSocket upgrades are closed with code `1008`; `EventSource` is blocked at the route.

## Execution modes

| Job environment | Condition | Mode |
|---|---|---|
| production | always | readonly |
| staging | every interaction origin is the gated loopback fixture (`CRP_TEST_STORE=1` and `NODE_ENV=test`) or listed in `CRP_STAGING_ORIGINS` | full |
| staging | anything else | readonly |

Readonly mode blocks every mutating action (`click`, `fill`, `select`, `check`, `uncheck`, `press`) before a browser is acquired, which is what makes "no real purchases in production" a configuration gate rather than a runtime hope. Independently of mode, mutating steps aimed at transactional or irreversible intent (pay, purchase, place/complete/submit/confirm order, authorize, charge, donate, subscribe, upgrade plan, delete, deactivate, destroy, close account, cancel subscription, revoke, unsubscribe) are rejected with `SECURITY_POLICY_VIOLATION`.

Preflight runs before any browser: the definition is parsed with `Definition.safeParse`, timezone, base URL, origins, roles, scroll values and secret references are validated, policy gates are applied, production requires `BROWSER_WS`, and only then is a browser acquired. Invalid configuration, policy stops and missing browser infrastructure therefore cost no launch and no traffic.

## Limits

| Limit | Value |
|---|---|
| Run deadline (`definition.timeoutMs`) | 1–120 s, default 45 s |
| Step timeout (`step.timeoutMs`) | 250–30 s, default 6 s, capped by remaining deadline |
| Steps per definition | 50 |
| Navigation requests per run | 30 |
| Response body | 15 MiB per response |
| Run transfer | 64 MiB |
| Redirects | 5 |
| Scroll | 20 000 px per step |
| Screenshot | 4 MiB each, 8 per run, 16 MiB total |
| Diagnostics | 200 entries, 400 characters each |

The run deadline is a real wall-clock budget: each step's timeout is the smaller of its own value and the remaining deadline, and the deadline is also passed to routed egress as an absolute instant, so a slow origin cannot outlive the run.

## Failures

Every failure maps to exactly one contract `Failure` and one `Result.status`. Infrastructure and cancellation are excluded from site availability, so browser, configuration and policy stops are `INFRA_ERROR` while site defects stay `FAILED`.

| Failure | Status | Raised when |
|---|---|---|
| `ELEMENT_NOT_FOUND` | FAILED | a locator matched nothing when its timeout expired |
| `TIMEOUT` | TIMED_OUT | a target existed but never became actionable, or the run deadline expired |
| `ASSERTION_FAILED` | FAILED | `text`, `url`, `attribute` or `http` did not match |
| `NAVIGATION_FAILED` | FAILED | the document request could not be completed |
| `HTTP_ERROR` | FAILED | the document answered 400 or above |
| `NETWORK_ERROR` | FAILED | a verified asset request failed in transport |
| `JAVASCRIPT_ERROR` | FAILED | an uncaught page error occurred during a step |
| `BROWSER_CRASH` | INFRA_ERROR | the page crashed or the browser closed mid-run |
| `INVALID_CONFIGURATION` | INFRA_ERROR | schema, roles, secrets, scroll, timezone or base URL rejected |
| `SECURITY_POLICY_VIOLATION` | INFRA_ERROR | blocked action, blocked method, unverified origin, private redirect, or redirect limit |
| `INFRASTRUCTURE_ERROR` | INFRA_ERROR | browser acquisition, context, oversized response, transfer budget or unknown engine fault |
| `CANCELLED` | CANCELLED | the abort signal fired before or during the run |

Fatal versus non-fatal blocking differs by request kind. A main-frame navigation or mutating request that violates policy stops the run; a blocked subresource (third-party image, tracker, socket, service worker) is recorded in diagnostics and the page keeps running. Redirect targets are re-validated, so a document that redirects to private infrastructure is a fatal `SECURITY_POLICY_VIOLATION`.

## Evidence and diagnostics

A screenshot is captured on an explicit `screenshot` step and on failure when `definition.evidence` is true, without exceeding the remaining deadline or the caps. Secret `fill` targets become mask locators; masked areas are painted `#FF00FF`. If any mask target has disappeared at capture time the screenshot is skipped with a diagnostic instead of risking secret exposure. Failed runs still report every executed step and mark the remaining ones `skipped`.

Diagnostics are plain strings for human support: they carry step ids, blocked origins and resource types, redirect hops, JavaScript errors and screenshot skips. Secrets supplied in the job, credential-shaped pairs (`authorization`, `cookie`, `token`, `password`, `api_key`, …) and control characters are removed, query strings and fragments are stripped from logged URLs, and entries are truncated; the `Result` never contains a secret value.

## Cancellation and cleanup

The abort signal closes the active context immediately, which interrupts in-flight Playwright calls and routed requests. The run then reports `CANCELLED` with the steps already completed, and `finally` closes the context and the browser (or disconnects from `BROWSER_WS`) so the worker, or a leased retry, starts from a clean context. A cancelled run is never converted into a site failure.

## Known limitations

- When a redirect is followed, the browser URL stays at the requested URL because the redirected document is fulfilled under it. Assertions on the post-redirect URL therefore see the pre-redirect path; `redirect` hops remain visible in diagnostics.
- Uncaught page errors are strict: an error thrown during a step fails that step even if the page still looks usable. Third-party script noise is avoided by the origin policy rather than by tolerance.
- Transactional intent is a keyword heuristic on the locator text. It blocks the obvious irreversible flows and can be narrowed or extended in `policy.ts`; it is not a semantic understanding of the page.
- `definition.retries` is not applied here. The scheduler owns attempts, budgets and retry policy.
- Service workers are blocked at the context, but `navigator.serviceWorker.register()` may still resolve; control is what is prevented, and the test asserts `navigator.serviceWorker.controller` stays empty.
- WebSockets are always closed, so journeys for stores that require a live socket (chat-only flows) are out of scope.
- The crash path is covered by classification logic, not by an end-to-end crash injection; the Linux Chromium sandbox cannot be proven on macOS and must be verified before shipping.
- Cookies are host-only: a checkout that depends on a `Domain` or non-root `Path` cookie is not modeled.

## Verification

`tests/engine.test.ts` exercises the complete action and locator sets, deadlines, redaction, cancellation and blocked egress against an in-process loopback fixture on `http://127.0.0.1:4319`, which only opens when `CRP_TEST_STORE=1` and `NODE_ENV=test` are set on a staging job. Policy, address classification, request decisions and redaction are also tested as pure functions, so browser-free failure paths stay cheap.
