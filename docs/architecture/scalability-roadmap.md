# CUP 1.1: scale the execution path first

The current design is suitable for a controlled pilot, not a promise of continuous coverage. Keep the stack. **Measure missed schedules before selling uptime.** See [current and target diagrams](target-architecture.md), [decision matrix](technology-assessment.md), [debt and acceptance tests](technical-debt.md), [migration rehearsals](migration-strategy.md), [capacity calculator](capacity-model.md) and [measurement report](../testing/architecture-benchmarks.md).

## What to do in order

1. **Implement now, before customer SLOs:** quarantine invalid revisions; persist planned, skipped and missed slots; reserve quota atomically. Separate scheduling, delivery and expiry work from the browser loop. Add bounded cleanup, explicit notification expiry, stale-result rejection and restore tests. Keep expired stateful executions terminal. These are recommendations, not changes to the running platform.
2. **Prepare now:** agree on versioned contracts, tenant/region ownership, trace and dedupe IDs, private object locators, deletion policy, monitor capabilities and cost attribution. Build shadow decision and fault-injection fixtures before enabling a second host.
3. **Implement at a threshold:** below. Change one variable per experiment. Increase browser slots before replacing a healthy queue. Optimize queries before replication; partition history before adding an analytic store if retention is the problem.
4. **Discard for 1.1:** wholesale framework/language/ORM rewrite, per-module microservices, mandatory broker, cross-tenant browser pooling, active-active writers, autonomous self-healing and synchronous AI in the run path. None addresses the current scheduling failure safely.

## Why ten customers can overload a worker

At five journeys per store every 15 minutes, ten stores need 50 slots of work per 900 seconds. At 10 seconds each plus the current one-second sleep, that occupies at least 550 seconds (61%) of one worker. If synchronized, the last start is at least 539 seconds late, even with zero DB time. At 45 seconds each, demand is 2,300 seconds per 900 seconds: not feasible. Spread intended times deterministically across the period, not just a short jitter at creation. Do not count rescheduling from `now()` as catching up.

With no retries, alerts or cleanup, the idealized ceiling per worker is `86400/(duration + 1)` runs/day. At 10 seconds this is about 7,854, or 62,836 across eight globally permitted simultaneous runs with eight independent pairs and evenly distributed demand. One workspace is capped at four in the schema. These are **bounds, not measured capacity**. At 1,000 stores on this schedule, 480,000 runs/day need 55.6 mean active browsers before overhead. The most demanding requested grid point is 28.8M/day, 333.3 starts/s and 15,000 mean browsers at 45 seconds, before bursts. A broker cannot manufacture those slots.

### Admission can fail before hardware saturates

Even **one store** at five journeys every 15 minutes consumes 480 logical checks and 4,800 browser seconds/day at 10 seconds each. `packages/database/001.sql:1–10` defaults to 500 runs, 3,600 browser seconds and 100 MiB of artifacts **per workspace**. That is roughly 360 of 480 checks before the seconds limit, not a guarantee of 480. `queue.ts` locks the workspace but counts already recorded browser time, not outstanding reservations, so pending jobs can overshoot. At five 120,000-byte captures per attempt, only 174 complete sets fit before expiry, even ignoring retries. `loop.ts` stops adding images when the remaining budget is insufficient; passing a run does not imply complete evidence.

Model uncapped demand first. Then compare it with each plan's limits and display denied slots and truncated evidence explicitly. Do not increase quotas blindly: at the same cadence a single 1,000-store workspace would need 480,000 checks and 4.8M browser seconds per day. That exceeds the current `sum(browser_ms)::int` range (~2.147M seconds) if admitted, independently of hardware. Widen counters and test quota reconciliation before changing limits.

## Instrumentation and decision gates

Proposed initial budgets, not contractual targets or measured breach claims. Evaluate per region, monitor class and tenant tier over three consecutive 15-minute peak windows with at least 100 observations each, otherwise extend the window. Confirm on a matched replay before buying infrastructure. For storage use daily trends; for costs use a full billing period. Security violations, lost intents and duplicate side effects have zero tolerance; stop rollout immediately.

Record UTC intended, enqueued, claimed, browser-ready, finished, persisted and delivered times, plus monotonic local stage durations. Compare intended versus actual counts independently of the queue. Export histograms, oldest ages, pool wait, lock wait, bytes, exit cause, retries, CPU seconds, memory high-water marks and billed cost. Trace by opaque run ID; keep tenant IDs out of metric labels and secrets out of traces. Alert when no sample arrives despite scheduled demand.

| Gate | Testable signal | Action and success condition |
|---|---|---|
| HOST | Intended-to-start p95 >30 s or oldest due >60 s with >70% slot utilization, or predicted peak exceeds tested N−1 capacity | Drain optional work; add a runner/browser pair on private capacity. Rehearse loss of the largest host and return under both budgets. |
| BROWSER | Launch >20% of run time, CPU >75%, memory >80%, or cost/1,000 >120% of budget | Profile page weight, cap concurrency, compare same-tenant recycling. Require ≥20% cost reduction, no leakage, no coverage loss and stable RSS over 1,000 runs. |
| Q | Claim p95 >50 ms or queue work >25% DB CPU while slots idle | Measure lock wait and pool wait separately. Batch due rows, index candidates, trial scoped reservations. Only then compare pg-boss for maintenance or a broker for pressure. Require 2× peak at equal durability and no quota breaches. |
| ROUTE / EVENTS | Three independently paced consumers need routing or replay; lag >60 s at 2× peak after batching | Compare RabbitMQ routing vs JetStream retained streams. Recover from a 30-minute outage within one hour without replaying browser actions. |
| WF | At least two workflows need durable timers, compensation and human waits beyond 24 h | Trial Temporal on compatible persistence; recover from worker loss with no duplicated business effect. |
| DATA | Projected disk >70% within 30 days, cleanup >1 h behind, WAL budget exceeded or dead tuples rising through two vacuum cycles | Budget batch IO and tune vacuum, then test partition detach and restore. Verify uniqueness and FK invariants before cutover. |
| READ / OLAP | Dashboard p95 >500 ms after cursors/rollups and reads >30% primary CPU; analytical scans still >2 s or >100M retained events with growing lag | Try a replica for history with <5 s lag; test ClickHouse only for residual analytical pressure. Compare counts, freshness and deletion parity. |
| OBJECT | Before second execution host, or projected volume >70% within 30 days | Validate private S3-compatible reads across hosts and reconcile missing/orphan counts to zero. |
| API / CPU | API p95 >250 ms excluding external waits and >30% CPU in framework serialization, or isolated compute >50% process CPU | Replay authenticated traffic with identical validation and SQL. Require ≥25% cost/latency improvement to switch adapter or extract a native task. |
| TYPE | Two production row-shape defects in a quarter | Pilot typed reads on one module; compare generated SQL, type failures, transaction handling and maintenance effort. |
| ORCH | ≥5 hosts and >4 operator hours/week on placement, or two failed host recovery drills | Compare managed orchestration against automated per-host Compose; require recovery within agreed RTO and lower total on-call cost. |
| AI | At least 100 labeled failure cases per important class and explicit data rights | Shadow classification only; require held-out precision and false-repair limits agreed with customers before suggesting edits. |

## Decision records

[002: transactional authority](../decisions/002-scheduling.md) · [003: browser isolation](../decisions/003-browser-capacity.md) · [004: data lifecycle](../decisions/004-data-lifecycle.md)
