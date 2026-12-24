# CUP 1.1 · browser and database experiments

**The warm browser saved 131–133 ms of median acquisition time.** That is substantial for this sub-second fixture, but only about 1.3% of a hypothetical 10-second check. Peak RSS did not improve. Keep cold isolation for untrusted workloads. There is no measured case for replacing PostgreSQL here.

## Reproduce locally

With workspace dependencies and Playwright Chromium installed, run from the repository root:

```sh
node --import tsx tests/architecture-bench.ts
```

Progress goes to stderr and one JSON record to stdout. Repeat three times sequentially, not concurrently. The harness uses disposable embedded PostgreSQL, a loopback HTTP fixture and a local SMTP sink on ephemeral ports, without the live demo. The browser requests sandboxing explicitly, disables DNS resolution and serves only intercepted GET requests from the fixture origin via Node without redirects. This is not the Linux network namespace or IPC deployment. No live merchant, payment or provider is involved.

Recorded 2026-12-23, macOS arm64, eight logical CPUs, Node 26.15.1, Playwright 1.66.1. Only the three runs after fixing screenshot timing, explicit sandboxing and workspace contention are included. All assertions passed. Values below in **run order**, in milliseconds unless otherwise indicated. Percentiles use nearest rank; p95 is the maximum for these small samples, not an SLO.

## Browser comparison

Each strategy has a preflight, an untimed warm-up and six timed rounds per invocation. The same seven-step synthetic cart path and PNG are replayed using a new context and page each time. Cold launches a process per check; warm launches once outside the timed rounds. Acquisition includes page creation. Replay includes screenshot; total excludes teardown. Fixed order (cold first) may favor warm cache effects. This compares lifecycle strategies, not the complete policy engine.

| Metric | Cold | Warm, disposable context |
|---|---|---|
| Acquisition p50 | 169 / 169 / 169 | 36 / 36 / 38 |
| Replay p50 | 234 / 209 / 210 | 203 / 195 / 212 |
| Total p50 | 407 / 377 / 378 | 238 / 231 / 250 |
| Total p95 | 429 / 390 / 385 | 261 / 254 / 280 |
| Screenshot mean | 35 / 33 / 28 | 23 / 25 / 36 |
| PNG bytes each | 11,520 | 11,520 |
| Peak tree RSS KiB | 466,480 / 481,552 / 468,880 | 488,784 / 483,776 / 508,512 |
| Sampled mean CPU % | 48 / 43 / 42 | 54 / 56 / 56 |

The 80 ms `ps` sampler includes Node and Chromium descendants, can miss peaks and double-count shared memory. CPU percentages are not core-seconds. With only one active context per process these are **whole-slot** observations, not marginal RSS per additional context. Both strategies returned to baseline process counts. This does not prove absence of long-lived leaks or cross-tenant state. See the [earlier parallel test](benchmarks.md) for two independent processes, not two contexts in one shared process.

## Queue and storage

| Path | Samples per invocation | p50 | p95 |
|---|---:|---|---|
| Real `enqueue()` | 12 | 1 / 1 / 1 | 3 / 3 / 3 |
| Real `tick()` with two busy slots, due schedule to queued | 5 | 2 / 2 / 2 | 3 / 3 / 3 |
| SQL claim batch, eight contenders | 4 | 3 / 3 / 3 | 13 / 13 / 13 |
| Synthetic completion with 34,560-byte local object | 12 | 1 / 1 / 1 | 2 / 2 / 2 |
| Real `deliver()` to local SMTP, persisted SENT | 5 | 114 / 114 / 113 | 119 / 117 / 117 |

The dispatcher test excludes the worker's sleep and browser. The claim measurement times **all eight transactions together**, not an individual acquisition. It reproduces the advisory lock and candidate update with ten workspaces and two jobs each, checks two distinct winners per round and one per workspace, but omits expiry handling and usage insertion. Completion approximates private persistence with usage, object, artifact, attempt and status writes. It does not exercise the full cancellation, quota, incident or remote upload path. Neither SQL surrogate measures production throughput. SMTP excludes WAN, TLS and retries.

### History growth

Real `overview()` as owner, 30-day window, 15 calls per step. Synthetic rows span one day with 10% failures. The ~51 preexisting fixture rows include other workspaces. WAL is cluster LSN change over each **increment** plus associated usage and queries, not total WAL or full production bytes/run.

| Total executions | Added | Query p50 | Query p95 | WAL bytes (range) | Database bytes (range) |
|---:|---:|---|---|---:|---:|
| 1,051 | 1,000 | 4 / 4 / 4 | 11 / 9 / 9 | 870,800–897,544 | 10,065,599–10,098,367 |
| 5,051 | 4,000 | 12 / 12 / 12 | 13 / 13 / 13 | 3,543,264–3,569,096 | 12,310,207–12,334,783 |
| 20,051 | 15,000 | 58 / 57 / 57 | 62 / 59 / 61 | 13,231,848–13,252,520 | 20,412,095–20,436,671 |

Final increment: ~882–884 WAL bytes per appended execution including usage. Not a forecast for pulse writes, screenshots, replication, updates or vacuum. Sampled scratch state was 70,763,147–70,787,723 bytes, below the 350 MiB end-of-run check (not an enforced disk quota). The embedded port was released and teardown process counts dropped. A forced interruption can leave temporary directories or processes; inspect their ownership before cleanup.

## What would change the decision

Before procurement, replay an open-loop schedule at 0.5×, 1× and 2× projected arrivals on isolated Linux hosts matching production limits. Hold for a peak hour and a 24-hour soak, include heavy pages, retries, tenant skew, slow private storage and a killed worker. Alternate strategy order; record cgroup memory, CPU seconds, dropped intents, p99 queue age and valid completed checks per dollar. Require [decision gates](../architecture/scalability-roadmap.md) and recovery tests before switching. No sustained fleet limit, real provider cost, API throughput, million-row result, multi-host failover or VPS sizing has been established. Use the [calculator](../architecture/capacity-model.md) for hypotheses, not proof.
