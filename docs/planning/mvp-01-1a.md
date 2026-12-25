# MVP 1.1A — execution architecture and reliability

Preserve the TypeScript modular monolith and PostgreSQL authority. Change when work is admitted, owned, measured and retired; do not change storefront assertions or add a broker. Base `8b95900` on `architecture/cup-assessment`, implementation on `feat/mvp-1.1a-execution-architecture`.

## Assessment closure and baseline (2026-12-23)

Verified `5bbf0a5`, `1a66b24`, the [matrix](../architecture/technology-assessment.md), [target](../architecture/target-architecture.md), [roadmap](../architecture/scalability-roadmap.md), [migration strategy](../architecture/migration-strategy.md), [debt](../architecture/technical-debt.md), [capacity](../architecture/capacity-model.md), [measurements](../testing/architecture-benchmarks.md) and ADRs 002–004. Independent technical verification checked all 864 projections, 21 links, benchmark structure and repository constraints. The calculator passed 20/20 tests. The reviewer's suggested 240 successes in the 50% failure example is not supported: 120+60+30=210 expected successes, with 30 runs exhausting retries. The separate native four-role review of the original executable slice is **not approved**: its required agents were unavailable. Do not substitute the technical verification for that receipt.

At `1a66b24`, typecheck and lint passed. A temporary archive remapping the occupied test port 4319 to 14319 passed 52 component and four integration tests. Standalone `tests/legacy-dispatch.ts` failed with `ZodError` at `queue.ts:40`, rolling back the oldest cursor. The harness uses disposable PostgreSQL; never run fault injection on `.local`.

Local repeat of `node --import tsx tests/architecture-bench.ts`, macOS ARM64: cold/warm p50 509/267 ms (acquisition 235/49), enqueue 2, dispatch 3, synthetic claim batch 4, synthetic completion 1, local SMTP 104 ms. Overview p50 4/14/67 ms at 1,051/5,051/20,051 rows. Both browser trees and PostgreSQL released. These short samples are neither sustained capacity nor production estimates; never use the copied SQL as proof of the new worker.

## Delivery order and contracts

1. Expand schema 001 with a transactionally registered migration. Keep old executions, revisions, `one_live`, attempts, artifacts, usage and incident outbox. Use `(journey, intended UTC instant)` for an occurrence. Store missed ranges compactly; run only the latest eligible interval. Use bounded fair scheduler batches with short per-intent transactions. An invalid immutable revision is quarantined until an edit.
2. Reserve estimated browser budget at enqueue under tenant lock. Compare configured cadence with period limits (5 × 96 × 10 s = 4,800 s vs 3,600 s). Separate capacity denial from budget denial. Reconcile active reservations against actual run usage, even after cancellation, overrun and expiry. No billing.
3. Claim with independently locked fleet slots and scoped tenant/store limits. A running execution owns a worker ID, slot, generation token and expiring lease. Fence every attempt and final write. Preserve terminal infrastructure failure rather than replaying unknown storefront effects. Complete usage, incident and outbox transitions in one transaction.
4. In parallel after schema stabilization, separate process roles and implement tenant-scoped operational read models. Independent command lifetimes, bounded slots, health and drain; one cold Chromium session per isolated socket. Protocol v1 supports BROWSER only. No database or unrelated credentials to browsers.
5. Compare real execution paths, retain incident and delivery tests, then verify the full diff independently. Publish no changes. Rehearse migration twice, check existing history and rollback boundaries. Stop old writers before expansion; drain before any rollback. No destructive down migration.

## Acceptance matrix

| Probe group | Observable success |
|---|---|
| 1, 8, 13, 14, 16 | Competing schedulers advance once, invalid revisions cannot starve others, prolonged gaps remain countable, healthy tenants progress after outage. |
| 2–5, 9, 15 | Competing workers never exceed limits. Saturated work waits or has a reason. Expired or cancelled claims cannot write late results. Kill and restart a worker. |
| 6–7, 17–18 | Race final budget admission, replay a key and completion, inspect reservation release, attempts, usage, evidence, incident and delivery counts. |
| 10–12 | Interrupt disposable PostgreSQL, fail notification and retention independently; observe recovery and ongoing progress in unrelated roles. |
| Reporting | Separate observed availability, coverage, success, infrastructure and configuration. Empty measurements are not 100%. No tenant data leakage. |
| Performance | 10/100/500/1,000 due schedules; one and multiple workers and slots with actual checkout fixtures separately. Capture latency, RSS, backlog and coverage; compare like units only. |
| Compatibility | Typecheck, lint, build, component, integration and browser suites; Compose validation, demo, resource envelope and rollback evidence where available. Explicitly list gaps. |

Risks: lost intent on rollback, overlapping old and new claim policies, clock drift, tenant lock contention, unbounded historical scans, network partition during upload, leaked browser state and misleading liveness. Guard these with durable intent, database time, claim fencing, short transactions, resource limits and per-role progress. External delivery is not exactly once. No pooling, alternate engines, new infrastructure services, production changes or commercial features.
