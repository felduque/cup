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
