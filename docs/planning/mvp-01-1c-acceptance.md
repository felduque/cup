# CUP MVP 1.1C — local acceptance, 2026-12-29

**Local evidence only.** No deployment or external notification was performed.
The [traceability matrix](mvp-01-1c.md#functional-closure-traceability-baseline-f90e045)
links each requirement to code, tests and observed results. The historical
159-test archive is a baseline, not part of the totals below.

## Acceptance decisions

| Question | Decision |
| --- | --- |
| A. Functionally complete? | **Yes for the local monitoring workflows**, not full operational acceptance. The v2 evidence caveat below remains. |
| B. Safe to prepare a PR? | **Yes, as a draft for review only.** Do not merge or publish on this evidence alone. |
| C. Safe to start 1.1D? | **No.** Close the runtime gates and resolve the evidence semantics first. |
| D. Safe for a staging pilot? | **No.** Verify current images, container isolation and sustained operation before handling staging credentials. |

## What operators can do

| Stage | Result | Evidence |
| --- | --- | --- |
| C1 | COMPLETED | Create, edit, schedule, pause and manually execute HTTP/API checks without Chromium. Network workers progressed with Browser capacity occupied and its budget exhausted. |
| C2 | COMPLETED | One Hybrid run, sequential segment results, bounded confirmations and immutable previews. An early stop requires no Browser slot. |
| C3 | COMPLETED | Independent network budgets, reconciliation, measured Browser use, discrepancy history and incident recovery. |
| C4 | COMPLETED | English and Spanish builders, filters, consumption, previews and timelines. Visual regression verified that string `10` is not coerced to a number. |
| C5 | COMPLETED | [12 process scenarios](../testing/engine-e2e.md), two visual journeys, regression and [55 measured runs](../testing/engine-benchmark.md). |
| C6 | PARTIAL | Independent technical assessment complete. Native receipts and current container runtime checks remain blocked. |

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

## Verification on the integrated tree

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
`main`. The prior draft boundary is `f90e045`. Local work units: `803c425`
(C1), `f80749e` (C2), `2357ffd` (C3), `0d58f5c` (C4), `6b690f8` (C5).
No push, PR edit, merge, staging or production action was performed.

Native review was granted for C1–C5 but the four requested reviewer roles
were unavailable. No approval receipt exists. Technical verification does
not substitute for those receipts.

### Independent technical review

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

**Known limitation:** the top-level v2 `evidence` boolean is accepted but
does not enable failure screenshots. Browser capture follows the embedded
Browser definition. Network probes retain bounded metrics, not full bodies.
Clarify the v2 flag before promising a global capture control. Live secret
provisioning, a staging resource profile and actual tariffs remain unverified.

Docker Desktop responded locally. At 8.7 GiB free the old 6 GiB build
threshold no longer explains the blocker. `node:24-bookworm-slim` was
absent locally and the clean Dockerfile requires package and browser
downloads. With local-only access the cold build, current container matrix
and dependent 60-minute soak are **BLOCKED**, not passed or deferred for
disk. Existing images were not treated as evidence for this revision.
