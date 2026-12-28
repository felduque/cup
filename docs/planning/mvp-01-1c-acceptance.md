# CUP MVP 1.1C — interim acceptance, 2026-12-26

**Not ready for 1.1D or staging.** Network probes work in isolation, but
the worker still dispatches Browser jobs only (`apps/worker/loop.ts`).
The dashboard still labels runs as Browser (`apps/api/monitoring.ts`).
Deferring disk-intensive tests does not close these functional gaps.

## What was checked

The isolated regression archive combined `ee4ae95` with the FinOps files
and the storefront fixtures before their commits. These are archive results,
not a full rerun on the published branch. On December 28, the fixtures were
recovered from the retained Git index and checked for an exact match.
The combined workspace passed 9 fixture tests, 23 FinOps tests, focused
lint and typecheck. These reruns are not additional coverage in the totals.

| Combined archive check | Result |
| --- | --- |
| Biome lint | Passed, 128 files |
| TypeScript `--noEmit` | Passed before and after build |
| TypeScript unit tests | 79/79 |
| JavaScript regression tests | 67/67 |
| Next.js webpack build | Passed, 3/3 static pages |
| Serial integration with isolated PostgreSQL | 12/12, including the new schema and network checks |
| Browser E2E | 1/1, visual checkout, incident and recovery |

Total: **159 passed, 0 failed, 0 skipped** across the four test commands.
This count excludes the separate growth exercise and does not add the
previously reported Docker tests again. The test database used loopback
port 55489. No production database or live store was used.

| Local commit | Scope |
| --- | --- |
| `a7d15dc` | Implementation plan |
| `57fc68b` | Schema admission, controlled migration and readiness |
| `429f4f7` | Versioned definitions and engine selector, including v1 reads |
| `39e0723` | Declarative API assertions |
| `ee4ae95` | HTTP/API transport and normalized failure handling |
| `006ca74` | FinOps companion for mixed engine frequencies and conditional checks |
| `67e1aca` | Isolated storefront and API fixtures |

Independent checks covered schema admission, transport and fixture behavior.
The schema regression now denies all readiness route variants on drift.
The API adds one schema query per non-liveness request. Its aggregate cost
under production traffic has not been measured. Positive TLS expiry and
authenticated HTTPS delivery have not been demonstrated on controlled TLS.
The native review has no receipt; [the STATUS issue](https://github.com/Gentleman-Programming/gentle-ai/issues/6553#issuecomment-8084084771)
is separate from Docker availability. Native review of FinOps and fixtures
also remains pending: the requested reviewer agents were unavailable.

## PostgreSQL growth — passed through 100,000 executions

`CUP_GROWTH=isolated CRP_TEST_PG_PORT=55489 node_modules/.bin/tsx --test tests/runtime-growth.ts`
passed separately in 10.67 seconds. Ten synthetic tenants shared the
history. Each row below shows three warmed 30-day, first-page dashboard
reads for one tenant. This measures `overview` directly, not HTTP admission
or end-to-end latency. Three samples are not a P95 benchmark.

| Total executions | Dashboard reads (ms) | Five tables plus indexes (bytes) |
| ---: | --- | ---: |
| 10,000 | 12.27, 11.46, 12.72 | 18,194,432 |
| 50,000 | 52.67, 47.72, 44.63 | 89,997,312 |
| 100,000 | 63.21, 63.53, 61.40 | 179,576,832 |

Sizes cover executions, attempts, occurrences, incidents and usage only,
not all database storage or WAL. Retention removed 100 disposable rows
in 74.71 ms. The disk guard stopped before 500,000: the next 400,000 rows
required 5.10 GB free at that checkpoint. The million-row target was never
reached. The test database was torn down; 5.15 GiB was free afterward.

## Space-limited checks — deferred by request

Preflight: 4,873,344 KiB available (4.65 GiB). Apply the independent
[1.1B minimums](mvp-01-1b-acceptance.md) and retain the 1.5 GiB stop floor.
Recheck free space before resuming; no cleanup of user data is authorized.

| Check | Minimum free space for a fresh run | Decision |
| --- | ---: | --- |
| Cold Docker image build | 6 GiB | Deferred |
| 500,000 executions | 5.8 GB | Deferred after the incremental guard stopped the run |
| 1,000,000 executions | 9.3 GB | Deferred |

Docker Desktop responded locally. Both base and demo Compose configurations
validated with placeholder credentials; 10 Docker tests passed. These are
not container runtime results. The updated image matrix and its 60-minute
soak depend on a fresh build. Staging profile and real pricing remain open.

## Remaining acceptance gates

- Integrate monitor creation, immutable versions, manual and scheduled dispatch,
  workspace and destination scoped credentials, isolated engine capacity,
  reservations, reconciliation and actual usage.
- Verify Hybrid segment execution, conditional fan-out limits, correlation,
  recovery and notifications without counting derived checks as scheduled.
- Exercise the bilingual visual builders, activation, dashboard filters and
  engine-specific timelines from the UI. Existing Browser E2E is not equivalent.
- Benchmark equivalent coverage across four engines. No observed Browser
  occupancy reduction, monetary savings or cross-engine throughput is claimed.
- Integrate the outstanding work, rerun on committed bytes, and perform the
  full independent review before considering merge or staging.
