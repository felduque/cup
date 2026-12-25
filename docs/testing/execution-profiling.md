# A client cycle is not a slot lease

The [single-lane burst](runtime-benchmarks.md) took 60,000 / 25.40 =
2,362.2 ms per result. Of that, the same nine observations averaged
1,344 ms execution and 772 ms queued, leaving approximately 246 ms for
client submission, synchronization, polling and other unmeasured boundaries.
The client checks every 250 ms. The worker waits up to its configured poll
interval after an empty or failed claim, **not** after every success.
The calculator's 6,173 / 6 = 1,028.83 ms is browser time per attempt from
another sample, not the service time of these nine jobs. Neither the 56.4%
gap nor the queue can be assigned wholesale to infrastructure.

## Native busy-slot measurement

Run `node --import tsx --test --test-reporter=spec tests/slot-occupancy.ts`
in a disposable `.runtime-archive` with the test ports remapped (here:
23319–23321 and 59385). The worker child uses `CRP_PROFILE=1`, the native
browser and embedded PostgreSQL, not Compose. One warm-up plus nine jobs
were prequeued to remove client pacing: three each of dynamic checkout,
checkout with capture and an intentional missing element. One attempt each,
six passes, three expected failures, no remaining reservation at exit.

| Mean over nine runs | ms |
|---|---:|
| Successful claim including capacity selection | 2.47 |
| Idle between jobs, excluding successful acquisition | 0.04 |
| Slot held from claim return through release | 830.84 |
| Execution inside slot | 830.15 |
| Engine inside execution | 825.49 |
| Launch / context / page | 147.31 / 5.19 / 39.77 |
| Steps including functional waits | 597.38 |
| Context / browser close | 2.70 / 18.34 |
| Job preparation / persistence | 1.14 / 3.29 |

[Sanitized samples](11b-occupancy.json). Non-engine time was 5.35 ms
(0.64% of occupied time). Counting launch, context, page and both closes
as infrastructure as well gives 26.32%. All time outside steps was 28.10%;
the remainder includes policy setup and error evidence, not just overhead.
These are ratios of totals, not added nested intervals. The full busy
cycle was 833.35 ms. Do not compare its reciprocal with the paced Docker
matrix or use it as an SLA. For this native **engine-time** definition,
use `--infrastructure-seconds 0.007864` (non-engine + successful acquisition
+ measured handoff) with the [cost calculator](../architecture/cost-intelligence.md).
Do not add launch again to an engine-time input.

The client wait is outside the lease. With backlog, worker idle time was
negligible; shortening idle polling cannot remove the intentional 1.4 s
missing-element timeout. Preserve the one-second lease pulse and retry
backoff. Do not parallelize ordered journey steps, fencing or storage writes
inside a transaction. Independent final scheduler writes can share one
round trip; measure it separately from browser throughput.

## Reproduce

With loopback 4319 free, run `node --import tsx tests/profile-cold.ts`.
The [local sample](profile-cold.json) excludes one warm-up from its five
measured checkouts with capture. Mean engine time 400.04 ms; launch
124.42 ms (31.1%), context 11.72, page 40.87, steps 197.55, context close
3.22 and browser close 16.68 ms. Navigation 7.92, explicit functional waits
34.01 and capture 26.75 are **inside** steps. This native macOS fixture
does not measure Docker IPC, slot occupancy or a sustainable rate.

For an isolated stack, set `CRP_PROFILE=1` on execution, scheduler, API
and browser containers; remove it to roll back. Read `execution.profile`
and `quota.profile` from local logs. Join privately with
`infra/runtime/profile.sql` using execution ID. Publish aggregates only.
SQL uses persisted timestamps (queue creation is transaction time);
manual runs have no scheduling interval. A reservation log measures budget
lookup through insert, not commit. Failed/incomplete spans may be absent.

Worker durations use a monotonic clock per slot. `idle` includes prior
unsuccessful polls; `nextAcquisition` adds the successful claim, which
contains capacity selection. The first observation starts at loop entry.
`occupancy` runs from claim return through final heartbeat and slot release;
`execution` wraps perform. `nonBrowser` is occupancy minus engine intervals,
including preparation, persistence and retry backoff, not a pure CPU metric.
Serialization is inside persistence. For saturation sizing include acquisition
and any measured unavoidable handoff gap, not demand starvation.
Browser time includes all attempts and teardown. IPC connect includes remote
launch. The sidecar reports separate launch and kill/release distributions,
not joinable per-run spans. Do not add them to worker elapsed time.
