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
