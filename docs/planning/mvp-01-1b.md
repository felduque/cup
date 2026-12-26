# CUP 1.1B — measure before increasing capacity

Start at `test/mvp-1.1a-runtime-validation` (`5ea0e5e`). Work locally on
`perf/mvp-1.1b-resource-optimization`. Preserve the [matrix](../testing/runtime-benchmarks.md),
[soak](../testing/soak-test.md), [scheduler](../testing/scheduler-runtime.md)
and [growth](../testing/database-growth.md) harnesses and records. Cold isolated
browsers, direct SQL, independent roles, existing quotas and fencing remain the controls.

| Stage | Acceptance evidence | Rollback |
|---|---|---|
| 0 | Check scratch headroom, clean builds, baseline tests, isolated 2 CPU / 3 GB instrumentation; record blocked runs | Stop only the scratch project; retain originals |
| 1 | Trace monotonic local spans and database timestamps separately; reconcile client cycle and slot occupancy | Disable profiling |
| 2 | Reject before work on exhausted budgets; prove simultaneous admissions, recovery and missing metrics | Restore one cold slot, no raised limits |
| 3 | Compare idle RSS, startup and readiness at equal work; target ≤550 MiB | Restore original entrypoints |
| 4 | Time cold launch through teardown first. Compare disposable contexts and bounded tenant-specific reuse only under equivalent isolation, residual-state and crash probes | Cold per execution; never share customer profiles |
| 5 | Simulate pressure, recovery and hysteresis; load-test before enabling | Fixed limit under the same safety checks |
| 6 | Repeat 5k admissions, inspect ranking, transaction time and fairness; preserve locked revalidation | Original dispatch and batch size |
| 7 | Compare direct 30-day P95 at 10k, 100k, 500k, 1M; target ≤300 ms at 1M. Require exact replay and retention parity before summaries | Direct queries, unpartitioned live rows |
| 8 | Reproduce 336 demand cells with explicit resource ceilings, price inputs and no billing writes | Original calculator and fixture |
| 9 | Inspect operator-only pressure and cost data; verify tenant boundary | Original fleet view |
| Final | Match A/B/C and safe D with fixed/adaptive and cold/reuse variants; ≥55/min at B is experimental. Check no leaked state, tasks, reservations or duplicate charges and no admitted PID failures | Stop escalation; retain last verified profile |

Run the 60-minute mixed local soak between idle periods only after preflight
and short cells pass. Keep intentional failures, slow paths, timeout, cancellation,
worker recovery, evidence, persistence, local notification and pressure probes.
Stop on pressure, cleanup failure, stalled queue or unexpected status. No
external targets, deployment, shared cleanup or release. Record outcomes in
[acceptance](mvp-01-1b-acceptance.md); missing evidence is not a pass.
