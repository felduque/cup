# CUP MVP 1.1C — local acceptance, 2026-12-30

**Local evidence only.** No deployment or external notification was performed.
The [traceability matrix](mvp-01-1c.md#functional-closure-traceability-baseline-f90e045)
links each requirement to code, tests and observed results. The historical
159-test archive is a baseline, not part of the totals below.

## Acceptance decisions

| Question | Decision |
| --- | --- |
| A. Functionally complete? | **APROBADO** — local functional scope only. All 220 runner entries passed. This is not runtime certification. |
| B. Safe to publish to Draft PR #6? | **APROBADO CON CONDICIONES** — require separate authorization, confirm the remote head and review the accumulated diff and CI triggers. Keep Draft; do not merge. |
| C. Safe to start 1.1D? | **APROBADO CON CONDICIONES** — isolate development, preserve the 1.1C baseline and keep the runtime gates open. No 1.1D work was started. |
| D. Safe for a staging pilot? | **NO APROBADO** — verify current images, container isolation, recovery, concurrency and sustained operation before handling staging credentials. |
| Production | **NO APROBADO** — no staging evidence, production capacity validation or live backup and restore exercise. |

## What operators can do

| Stage | Result | Evidence |
| --- | --- | --- |
| C1 | COMPLETED | Create, edit, schedule, pause and manually execute HTTP/API checks without Chromium. Network workers progressed with Browser capacity occupied and its budget exhausted. |
| C2 | COMPLETED | One Hybrid run, sequential segment results, bounded confirmations and immutable previews. An early stop requires no Browser slot. |
| C3 | COMPLETED | Independent network budgets, reconciliation, measured Browser use, discrepancy history and incident recovery. |
| C4 | COMPLETED | English and Spanish builders, filters, consumption, previews and timelines. Visual regression verified that string `10` is not coerced to a number. |
| C5 | COMPLETED | [12 process scenarios](../testing/engine-e2e.md), two visual journeys, regression and [55 measured runs](../testing/engine-benchmark.md). |
| C6 | FUNCTIONAL PASS | Evidence, regression, visual checks and independent assessment complete. Native receipts and current container runtime checks remain blocked. |

The [operator guide](../testing/monitor-console.md) walks through the
[Hybrid editor](../testing/cup-11c/hybrid-editor.png), [timeline](../testing/cup-11c/hybrid-timeline.png),
[dashboard](../testing/cup-11c/engine-dashboard.png) and [Spanish mobile view](../testing/cup-11c/hybrid-mobile-es.png).
The checkout checks HTTP availability, API stock field existence and a
positive price before opening the product, adding it, checking the cart and
opening the fixture checkout form. No order is submitted. A Browser segment
copies steps from a same-store journey, not a mutable link to its latest revision.

## Architecture and safeguards

Journey identity, immutable Browser v1 snapshots, the scheduler and the
PostgreSQL queue remain authoritative. Version 2 adds typed leaf tasks and
bounded Hybrid segments. Use the explicit migrator: the startup schema
gate rejects incompatible states rather than silently upgrading them.
`004.sql` adds resource lanes, network counters and secret scope;
`005.sql` adds segment capacity and causal relationships. Validate on a
restorable database before rollout; no production migration was run.

- Browser defaults to one slot and isolated Chromium, without pooling or
  adaptive concurrency. HTTP, API and Hybrid each default to one additional
  lane. Fleet free slots are **not** interchangeable Browser slots.
- Admission reserves resources transactionally. HTTP and API each start
  with a separate 10,000-request limit. Retry and cancellation tests check
  reconciliation. Usage belongs to one Hybrid run; a Browser segment
  acquires capacity only while needed. Engine filters do not redefine
  workspace-wide quotas.
- Rules cover `ON_SUCCESS`, `ON_FAILURE`, `ON_TIMEOUT`, `ON_ASSERTION_FAILED`,
  `ON_HTTP_STATUS` and `ON_RESPONSE_TIME_EXCEEDED`. The limits are three
  targets per revision, depth up to three, six descendants and a five-minute
  root deadline. Cycle, tenant, cooldown and replay checks precede dispatch.
  A confirmation annotates the source incident without replacing its result
  or adding scheduled coverage. SMTP used a local sink; Telegram and Discord
  were checked at queue level only.
- Only verified destinations and bounded GET/HEAD probes are supported.
  POST remains out of scope without a verified staging-only policy.
  Redirect and private-address checks, encrypted destination-scoped secrets,
  bounded evidence and TLS lifetime checks have separate local tests. The
  TLS fixture substitutes routing, not certificate verification. It does
  not demonstrate public DNS or live credential provisioning.

## Baseline verification through `a1f77ef`

Use Node 26.15.1, local Chromium and `CRP_TEST_PG_PORT=55489`. Run the
database suites serially after the web export. `npm run` uses the local
project binaries. No live store, production database or external alert
destination is needed.

| Command | Result |
| --- | --- |
| `npm run lint` | 148 files checked |
| `npm run typecheck` | Passed |
| `pnpm install --offline --frozen-lockfile` | Clean archive of `6b690f8`, pnpm 10.34.10, four workspace projects, 182 packages reused, zero downloads |
| `NEXT_TELEMETRY_DISABLED=1 node_modules/.bin/next build apps/web --webpack` | Clean archive after offline install: 3/3 pages; `node_modules/.bin/tsc --noEmit` also passed |
| `node_modules/.bin/tsx --test tests/*.test.ts` | 83/83, including Docker checks |
| `node --test tests/*.test.mjs` | 67/67 |
| `npm run integration` | 28/28 in 76.64 s after correcting a stale Browser-only fleet assertion; two workers still leave the third Browser job queued |
| `npm run e2e` | 15/15 in 33.49 s: two visual tests, one enclosing test and twelve process cases |
| `npm run test:tls` | 1/1, scoped bearer, validity thresholds, cross-origin redirect denied |
| `docker compose -f compose.yaml config -q` and with `-f compose.demo.yaml` | Both passed with disposable values |

The four regression commands reported **193 passes**, zero failures and
zero skips on their successful runs. Adding TLS gives 194 runner entries,
not 194 independent scenarios. Growth and comparison tests are separate.

## Measured tradeoffs

On the same HTTP 200 check, HTTP used zero launches versus ten for Browser
and avoided 2.146 measured Browser seconds. API and network-only Hybrid
also launched none. Five successful Hybrid checkouts still used five
launches, exactly as Browser did. Five intentional early failures avoided
the Browser but provided **no checkout coverage**. The [benchmark tables](../testing/engine-benchmark.md)
include sample sizes, latency, throughput, memory, CPU, bytes and database
row sizes. Node-only CPU/RSS exclude Chromium and PostgreSQL. The
[FinOps model](../testing/engine-costs.md) is not a measured monetary saving.

A second `CRP_TEST_PG_PORT=55489 npm run bench:engines` on `6b690f8`
confirmed the launch counts across all 55 runs. Browser status consumed
2.154 s. Full Hybrid used 1.950 Browser seconds versus 1.867 for plain
checkout, reversing the small first-run difference. No consistent speedup
was observed for complete checkouts.

### PostgreSQL history

`CUP_GROWTH=isolated CRP_TEST_PG_PORT=55489 node_modules/.bin/tsx --test tests/runtime-growth.ts`
passed in 186.57 s in a disposable archive of `0d58f5c`. C5 changed
neither application code nor this measurement script. Ten synthetic tenants
shared the history. These are three warm 30-day first-page calls to
`overview` for one tenant, not HTTP latency or P95.

| Executions | Reads (ms) |
| ---: | --- |
| 10,000 | 14.30, 14.34, 14.30 |
| 50,000 | 55.86, 54.51, 54.95 |
| 100,000 | 79.21, 79.28, 84.29 |
| 500,000 | 430.84, 417.18, 555.02 |
| 1,000,000 | 879.90, 852.81, 847.52 |

At one million, the executions heap alone was 1,024,311,296 bytes plus
99,557,376 bytes of indexes. Retention removed 100 rows in 598.39 ms.
The growth guard did not stop the run. The near-second dashboard reads
warrant a latency budget before scaling; these samples do not prove an SLO.

## Delivery boundary

Local branch `feat/mvp-1.1c-hybrid-monitoring` started at `a086fa4`, not
`main`. The draft was updated separately through `a1f77ef` before the
closure directive. Previously published work units: `803c425`
(C1), `f80749e` (C2), `2357ffd` (C3), `0d58f5c` (C4), `6b690f8` (C5).
No push, PR edit, merge, staging or production action was performed during
closure. See the [local proposed PR description](mvp-01-1c-pr.md).

Native review was granted for C1–C5 but the four requested reviewer roles
were unavailable. No approval receipt exists. Technical verification does
not substitute for those receipts.

### Independent technical review

For the closure from `a1f77ef` through `a084199`, independent inspection
found the inherited Browser veto gap described below and confirmed its
correction. A second reviewer checked CI, product interactions and the
visual and database reports, ran all seven CI contract tests and checked
shell syntax. The review flagged missing final verdicts and test accounting.
It did not rerun the database profile, Docker or the full suite.

The first integrated rerun failed one of 46 integration entries. With
`artifacts` renamed, PostgreSQL still resolved the relation inside an
unused `CASE`, so three scheduled checks could not finish. The regression
reproduced in isolation. Job loading now tests for the relation before
querying capacity and disables capture when absent. The combined real
worker outage and evidence tests then passed 19/19.
Independent inspection of `6247e59` confirmed that absent metadata blocks
capture without bypassing quota or ancestor restrictions.

### Final integrated regression through `6247e59`

| Serial command | Baseline | Final passed |
| --- | ---: | ---: |
| `npm test` | 83 | 84 |
| `node --test tests/*.test.mjs` | 67 | 74 |
| `npm run integration` | 28 | 46 |
| `npm run test:tls` | 1 | 1 |
| `npm run e2e` | 15 | 15 |
| Total runner entries | 194 | 220 |

Zero failures and zero skips in the final run. The 26 additional entries
are one TypeScript test, seven CI checks and 17 evidence scenarios plus
their enclosing test. Totals include harnesses, not just unique scenarios.
Lint (152 files), typecheck and the web build passed. No remote credentials,
external load or staging services were involved.

#### Earlier review

The independent reviewer inspected `a086fa4..6b690f8` (14 commits, 79 files),
found no product-level blocker and passed typecheck plus five focused
TLS/editor tests. The reviewer relied on the suite results above for the
remaining checks. S16 was contingent on finalizing this report and the
matrix. A separate probe incorrectly expected plaintext bearer delivery;
the refusal was the required behavior, not a product failure.

Two accounting concerns were not borne out by inspection. In
`apps/worker/loop.ts`, `persist` saves the meter before replacing a
cancelled result and uses that meter for usage. This does not guarantee
measurement when an attempt returns no meter. In `apps/worker/adapters.ts`
the SQL assigns `retries=$3` to the current attempt minus one; it does not
add successive ordinals.

## Closure delta

**Evidence.** Eleven of fifteen new cases failed before the correction.
`6187ac3` applies the global veto before invoking Playwright and preserves
v1 defaults. All fifteen cases passed with real local storage and SQL.
Independent review then found a nested veto gap. Both new descendant
probes reproduced a forbidden capture for outer `true`, Browser leaf
`false`. Checking all ancestor leaves before dispatch fixed both cases;
the focused suite passed 17 scenarios plus its enclosing test.
Additional negative probes reproduced leaked secret handles, untrusted
notification labels, raw page exceptions and incomplete bearer redaction
before the fixes. See [operator controls](../testing/evidence-governance.md)
for scope, retention and limitations. Credential provisioning with live
stores, external deliveries and production object storage were not used.

**Product.** The two visual tests passed after rebuilding the console.
The [15-image guide](../testing/console-review.md) covers the twelve
requested surfaces, an empty state, invalid HTTP input and Spanish mobile
layout. The history check targets the visible link by execution ID rather
than a hidden option with the same name. `7676148` contains those checks.

**Dashboard.** `4439152` instruments 19 statements without changing production
queries. [Detailed plans and paired measurements](../testing/dashboard-profile.md)
cover 30 warm calls per scale. At 500k, P50/P95/max were
452.249/707.282/1,647.078 ms. Usage dimensions, queue time, availability,
budget and coverage represented 20.35%, 17.63%, 17.40%, 12.89% and 12.84%.
Removing exact percentile expressions experimentally reduced the usage
dimensions query P95 by 16.52%, not the entire dashboard P95. Results do
not justify trading precision for speed. The guard stopped before the
million-row repeat. The earlier three samples are not a P95 estimate.

**CI.** `01b994a` separates routine checks from [seven manual modes](../testing/ci-validation.md).
Local contract checks passed 7/7. YAML was parsed; `actionlint` was not
installed. No remote workflow was triggered. The workflow is not a release
gate or proof that the Linux environment has run successfully.

**Review status.** The privacy commit's granted native review lacked
reviewer roles. The profiling/CI preflight returned `invalid_request`
before consent. An [authorized sanitized occurrence](https://github.com/Gentleman-Programming/gentle-ai/issues/6553#issuecomment-8211323050)
was recorded separately. The granted `a084199` review also lacked the
risk and reliability roles. The granted `6247e59` review lacked the risk,
resilience and reliability roles. None has an approval receipt.

### Docker: cold Browser build passed, application build blocked

Local Docker Desktop 29.10.2 on macOS arm64 responded on the local Unix
socket. Anonymous `docker pull --platform linux/arm64 docker.io/library/node:24-bookworm-slim`
succeeded (digest `sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202`).
The image is the approved base of `infra/docker/Dockerfile`; no version
or sandbox changes were needed. PostgreSQL 18 Alpine and Mailpit v1.35.1
were present. Base, demo and runtime Compose validation passed.

An archive of `01b994a` used a unique project and checksum-verified
seccomp profile. From 6,604,288 KiB available, the uncached `browser`
target built in 88 s (image `035c4a932c3b`, 1,789,794,614 bytes). The
`demo` build stopped after 29 s during dependency installation:

```text
GUARD_ABORT disk avail_kb=1834604 below floor=1835008
ERROR: failed to build: failed to solve: Canceled: context canceled
```

The minimum observed free space was 1,749,040 KiB, above the hard
1.5 GiB reserve. No app image was created. No containers, volumes or
networks remained in this project. No shared cache was pruned. Clean
container startup, migrations, health, isolation, worker crash recovery,
multi-engine runtime, concurrency and the continuous hour are **unverified**.
Local process and embedded PostgreSQL results do not replace these.

Retry in a disposable Linux or Docker Desktop environment with substantially
more than 6 GiB free (plan for at least 12 GiB). Use the frozen install,
then `sh infra/scripts/validate-ci.sh docker-smoke` from a clean checkout.
Keep the free-space guard active. Run `full-validation` only after the
smoke passes and capacity limits are checked. See the manual guide. Do
not prune unrelated data or bypass sandbox validation to obtain a pass.
