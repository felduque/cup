# CUP 1.1B — separate local probes from equivalent stack comparisons

The [1.1A.1 matrix](runtime-benchmarks.md) remains the stack control:
728 MiB idle, 747 mean, 830 peak, 745 after; A/B/C burst 25.40,
45.59 and 40.13/min. D exhausted the 192-task limit. No new comparable
steady-state or burst number is available yet.

## Role import probe

Run `node tests/worker-imports.mjs` with the same dependencies, copying
only that probe to the baseline archive. Five fresh Node processes import
the worker runtime without connecting to a database. Median immediate RSS
fell from [125.62 MiB](imports-before.json) to [64.26 MiB](imports-after.json);
median import time from 395.85 to 174.41 ms. This is a module-load snapshot,
not an idle service. Do not subtract three such savings from the stack.

The common adapter previously loaded Playwright even for scheduler, retention
and notification. Execution still preloads before readiness. Restore its
static adapter import and remove the entrypoint preload to roll back.
Keep the separate retention heartbeat and existing heap, timers and pool
until steady-state profiles justify changing recovery or latency. No bundled
or compiled image has been qualified. The SDK for object storage remains
an eager import; measure before moving failures to the first evidence write.

Compare [cold lifetimes](execution-profiling.md) and the separate
[process reuse experiment](../architecture/browser-pool.md) only within
each fixture.

## Scheduler: fewer calls, overlapping time ranges

Same disposable embedded cluster harness and machine, separate runs, three
trials per cell. The [control](11b-database.json) and [candidate](11b-scheduler.json)
use the same source archive except for `apps/worker/scheduler.ts`. Ten tenants,
one dispatcher, batch 25. The historical numbers are not the paired control.

| Due | 1.1A.1 ms | Control median ms | Combined writes median ms |
|---:|---:|---:|---:|
| 100 | 192 | 146.58 | 146.45 |
| 500 | 781 | 783.11 | 690.63 |
| 1,000 | 1,808 | 1,565.94 | 1,587.60 |
| 5,000 | 11,330 | 9,988.75 | 9,737.69 |

At 5k, 55,600 application statements became 45,600 after removing observer
samples (−18.0%). Both used 5,200 transactions: 5,000 locked admissions
plus 200 candidate batches. The 2.51% median time improvement is inconclusive:
9,519–10,690 ms vs 9,356–10,806 ms. At 1k, the single-client median rose
1.38%; two clients took 831.71 vs 847.44 ms. All 54 trials queued exactly
the expected count. No locks were sampled, not proof of no contention.
Neither a larger default batch nor parallel tenant writes are justified.

Reproduce with [the original procedure](scheduler-runtime.md) and
`node --import tsx --test tests/scheduler-writes.ts` in the candidate
archive. Final updates touch separate rows after quota and occurrence
checks. They do not depend on one another's result, as required by
[PostgreSQL WITH semantics](https://www.postgresql.org/docs/18/queries-with.html#QUERIES-WITH-MODIFYING).
Rollback by restoring the three final statements; no schema or quota change.
