# CUP 1.1A — local acceptance record

**Not a production release.** The evidence is for a local macOS ARM64 checkout and disposable PostgreSQL and Chromium fixtures. The original [plan](mvp-01-1a.md) and [ADR 005](../decisions/005-execution-foundation.md) define the boundaries. No VPS or production changes are part of this work.

| Area | Evidence | Limits |
|---|---|---|
| Database | Independent version-1 upgrade probe, repeated migration, byte-identical historical execution, 256 fleet slot keys, no synthesized intent | No production restore or binary downgrade rehearsal |
| Scheduling | [Occurrence semantics](../architecture/scheduling.md), invalid/missing revision regression, fair interleaving, concurrent claims and bounded cleanup | No hard fairness bound; intent history needs a future archive policy |
| Ownership | [Lifecycle](../architecture/execution-lifecycle.md), stale result fencing, duplicate polls, cancellation and process death | No exactly-once external effects |
| Processes | [Execution plane](../architecture/execution-plane.md), [protocol](../architecture/worker-protocol.md), two execution processes plus auxiliary roles on real PostgreSQL | Native browser tests do not exercise container network isolation |
| Consumption | [Quotas](../architecture/quotas.md), [API contract](contracts.md), dashboard browser flow and isolation tests | Estimated rates are operator inputs, not invoices |
| Resilience | [Probe index](../testing/execution-resilience.md); interrupted PostgreSQL, unavailable delivery and artifact metadata, recovery and drain | Local faults, not regional outages |
| Performance | [Measured scheduling, browser and persistence results](../testing/execution-benchmarks.md) | Single-host samples; no sustained 1,000-browser test or VPS capacity guarantee |

Before rollout, validate the Compose demo with its pinned sandbox profile, smoke-test isolated concurrent sessions, measure total memory and CPU alongside Caddy and other workloads on an authorized staging host, and rehearse restore. Keep one slot by default until that evidence exists. Do not raise customer quotas to compensate for capacity limits.

The earlier native review requests did not produce approval: their four reviewer roles were unavailable. Independent verification of the transaction slice found and rechecked three issues (missing revision, coverage denominator, manual HTTP 400). The final independent review reproduced the baseline failure and verified the integrated execution, quota, isolation, reporting and process probes. It flagged the outstanding local commits, not a runtime blocker.

Integrated checks: 59 component tests, 8 integration tests, 20 capacity tests, 1 browser E2E, production build, typecheck and lint passed. The independent percentile and quota probes are retained in `tests/execution-lag.ts` and `tests/execution-quota.ts`. These supplement the original eight integration checks. The merged Compose configuration validated, but `compose-demo.sh check` stopped before starting anything because no local Docker socket was available.
