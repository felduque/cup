# CUP 1.1B — partial, not cleared for a pilot

## Executive report

1. **Status.** Keep one isolated cold slot. Do not advance to 1.1C on
   these results. The strongest improvement is fewer SQL calls, not a
   demonstrated increase in sustainable browser capacity.
2. **Prior gaps.** Two clean source exports compiled but differed in bytes.
   Uncached images, the complete 2 vCPU / 3 GB profile, the long run and
   native sign-off remain open.
3. **Architecture.** [ADR 006](../decisions/006-measure-resource-occupancy.md)
   retains database fencing, role separation and per-run processes. The
   experimental governor runs only in the isolated overlay.
4. **Base consumption.** Historical idle / mean / peak / after: 728 / 747 /
   830 / 745 MiB. Fresh role import RSS fell 125.62 → 64.26 MiB (−48.8%).
   Whole-stack savings are unknown; 550 MiB idle is unverified.
5. **Throughput.** Historical worker × slot bursts: 1×1 25.40, 1×2 45.59,
   2×1 40.13 runs/min; 2×2 failed warm-up. No comparable new rate or
   evidence of 55/min. The 2.36 s historical client cycle included 1.344 s
   execution, 0.772 s in queue and about 0.246 s otherwise unassigned.
6. **Occupation and infrastructure.** Native backlog: 830.84 ms held,
   833.35 ms cycle. Non-engine time was 0.64%, or 26.32% with browser
   lifecycle. Neither is a universal platform tax.
7. **First exhausted resource.** Chromium hit 192 tasks with 11 limit
   events, not OOM. One slot fits the conservative budget per dedicated
   worker/sidecar pair. More slots per worker remain unqualified.
8. **Pool economics.** One retained tree sampled 192.31 MiB RSS and 69
   threads. Starting fresh took 147.31 ms in the native mix. Reuse reduced
   synthetic context work but has no proven net return or equivalent
   process isolation. Monetary costs for both are unknown.
9. **Adaptive mode.** Policy tests exercise deferral and recovery.
   No measured benefit under equivalent load. Leave it off.
10. **Scheduler.** At 5k admissions, 18% fewer application statements,
    2.51% lower median elapsed time with overlapping ranges. At 1k,
    median elapsed time rose 1.38%.
11. **PostgreSQL.** The first repeat at 100k used 179.0 MB across five
    relations; 30-day median 91.92 ms vs historical 95.39 ms. A later
    [500k repeat](../architecture/incremental-aggregations.md) reached
    884.5 MB and 725.04 ms median. Separate warm P95: 672.79 ms at 500k,
    not the required million. The 300 ms target remains unverified.
12. **Aggregates.** Direct queries remain authoritative. No summary table,
    rebuild job, partitioning or percentile approximation was deployed.
13. **Sustained load.** Historical 300 runs in 30 minutes, no new
    infrastructure errors. [Mixed hour](../testing/sustained-load.md)
    pending; no zero-leak or zero-contamination certification.
14. **Sustainable capacity.** Only 10/min was demonstrated for 30 minutes.
    At 10 s and 30 s, model ceilings are respectively 5.80 and 1.98
    attempts/min/slot, not sustained results. Server density is unknown.
15. **Costs.** 336 scenarios. Without rates there is no defensible cost
    per run or cheapest configuration. One cold slot is a safety choice.
16. **Corrections.** Clear stale capacity, separate telemetry failures,
    retain failed execution timings and avoid charging a client cycle as
    slot occupancy.
17. **Open risks.** PID spikes, cleanup tails, long-run drift, WAL and
    autovacuum under sustained writes. The private English/Spanish terminal
    display relies on OS permissions; it is not an in-app admin screen.
18. **Tests.** See build and review below. Nine measured native jobs gave
    six passes and three expected failures, one attempt each, with zero
    pending reservations in the fixture at exit.
19. **Local commits.** Plan `f05723b`, timing `6bed6da`, cost `6f07fcf`,
    browser `5f14ab7`, operator SQL `16258fb`, imports `70765a7`,
    governor `6b43961`, display `ae3be1f`, occupancy `06920ab`,
    scheduler `2904dab`. Baseline `5ea0e5e`; no push or merge.
20. **Independent review.** Profiling, resource policy and scheduler
    checks ran separately. No native approval; see limitations below.
21. **Next investment.** Prioritize Linux resource measurements and
    cleanup verification over more parallel launches. Keep lazy imports
    and fewer scheduler calls. Revisit summaries only with query-level
    evidence, and pooling only after containment and cost validation.

## Test environment

Initial host snapshot: macOS, Node 26.15.1, Docker Desktop reported 8 CPUs and
4,106,539,008 bytes, five active containers. This is not a dedicated Linux host.
No shared cache, volumes, images or existing `.local` data qualify for removal.
Only the fresh task scratch archives and detached worktrees are disposable.

At the second `df -k .` sample (2,367,934,464 bytes free), use these
**independent** minimum budgets, not predictions of actual consumption:

| Fresh test | Required free bytes | Additional bytes |
|---|---:|---:|
| Cold image build (6 GiB) | 6,442,450,944 | 4,074,516,480 |
| 10k growth | 2,370,000,000 | 2,065,536 |
| 100k growth | 3,000,000,000 | 632,065,536 |
| 500k growth | 5,800,000,000 | 3,432,065,536 |
| 1M growth | 9,300,000,000 | 6,932,065,536 |

Use 2.3 GB + 7,000 bytes per **additional** row at each checkpoint.
Recheck actual space before every run; preserve the original 1.5 GiB stop floor.
Free space later recovered to 4,321,996 KiB at the growth preflight.
The original progressive gate stopped before 500k, not before 10k.
After scratch cleanup the unchanged harness reached 500k. It stopped before
1M. At 5,880,299,520 free bytes, a fresh 1M run needs 3,419,700,480 more
bytes and a cold build needs 562,151,424 more, independently. Recheck
before launch. The hour soak also remains pending.
The local engine sockets disappeared after the initial configuration check.
Do not start another engine or substitute a remote host.

## Evidence by boundary

| Scope | Local evidence | What it does not prove |
|---|---|---|
| Profiling | [Five measured checkouts](../testing/execution-profiling.md); direct SQL verified with an isolated 4 s lag, 1 s queue, 2 s execution and 7 s end-to-end fixture | Sustained Docker slot occupancy |
| Footprint | [Fresh-process imports](../testing/performance-comparison.md); independent repeat 126.29 → 64.13 MiB | Whole-stack idle target |
| Browser | [18 synthetic contexts](../architecture/browser-pool.md) | Tenant process containment, crash recovery or economic benefit |
| Governance | [Budget](../architecture/resource-governance.md) and [controller](../architecture/adaptive-concurrency.md) simulations, staging Compose configuration validated | Runtime pressure or safe multi-worker density |
| Economics | [336 cells](../architecture/cost-intelligence.md), 12 calculator tests | Real prices or SLA |
| Operations | [Private terminal display](../operations/capacity-tuning.md) and SQL validated with unknown and synthetic session rates | Administrative web console |
| History | [Direct reads retained](../architecture/incremental-aggregations.md) | Million-row P95 |

For the private SQL probe use a disposable archive with `.runtime-archive`
and remap the test ports in the archive only. Run
`node --import tsx --test tests/operational-profiles.ts`. Never use an
existing database. The local run used loopback 22319–22321 and 59384.

## Build and review

Two fresh source copies with the same installed dependencies passed the web
build, producing three pages each. Output hashes differed: build identifiers
and entry-chunk module IDs varied. This proves compilation, not byte-for-byte
reproducibility or a clean dependency install. At the governance snapshot
65 TS and 55 MJS tests passed with no skips, plus type checking and lint.
Earlier independent checks skipped three Compose assertions in a temporary
home; the ordinary local suite exercised them. Do not add overlapping counts.

The final isolated export used ports 24319–24321 and 59386. Web build,
typecheck and lint passed. All 132 tests passed (65 TypeScript, 56 MJS,
10 integration and one end-to-end). The scheduler implementation matched
the export. Its expanded standalone replay and quota test ran separately
on 59384 and passed. The native occupancy probe also passed separately.

Independent verification reproduced engine timing and import savings, tested
resource boundaries and inspected packaging. It did not certify Linux load.
Telemetry failures now log separately from execution failures, stale samples
clear displayed capacity, and rejected executions retain their duration.
The original 192-task budget with 11 idle tasks, 10% reserve and an 84-task
allowance admits one slot, not two. Do not tune the allowance down based on
the native Mac experiment. Native reviews were requested but not approved:
one continuation was lost to truncated output and the runtime lacks the
required reviewer roles. No review receipt or release approval exists.

## Operating decision

Stay with one worker, one slot, one sandboxed cold browser per execution.
This is the lowest-risk tested configuration, **not** a proven economic optimum.
The prior one-worker/two-slot cell achieved the best burst at 45.59/min,
below the experimental 55/min goal. No equivalent new Docker matrix exists.
The first observed hard ceiling was browser tasks (processes and threads),
not RAM. No new stack idle figure can be inferred from module-level RSS.

The [native one-slot series](../testing/execution-profiling.md) measured
830.84 ms occupied, 833.35 ms between busy jobs, 0.64% outside the engine,
26.32% including explicit browser lifecycle phases. Launch averaged 147.31 ms
in that mix, versus 124.42 ms on checkout-only. Neither is a monetary price.
The [reuse probe](../architecture/browser-pool.md) left about 192 MiB of
summed process RSS for one retained browser after context closure. It saved
startup work but did not establish sustained savings or equivalent isolation.
Do not enable a customer pool. The governance overlay and adaptive mode
are experimental; use `off` for rollback and retain the existing hard limits.

At the [calculator](../architecture/cost-intelligence.md) defaults and no
retries, 10/30 s scenarios give 5.8005/1.9773 attempts per minute per slot.
Allowing the hypothetical 2× peak and 1.3× headroom gives mean planning
rates of 2.23/0.76 per minute per slot before additional limits. These are
not measured densities. A worker manages slots; servers host workers.
Neither slots per server nor optimum cost per worker is established.
The monthly cost per thousand is 1,000 times total monthly infrastructure
cost divided by completed logical volume. Without host, storage, traffic
and database prices the monetary answer remains unknown. Do not infer a
price from wall time alone or use projections for commercial billing.

The [scheduler comparison](../testing/performance-comparison.md) supports
keeping fewer round trips, not claiming a speedup at every scale. Independent
current-vs-control probes found matching outcomes in 19 scenarios including
queue limits, quota contention, missed slots and preserved conflict winners.
Keep direct dashboard queries; defer partitioning and summaries until
aggregate plans and replay evidence justify the extra write path.

Before 1.1C: qualify an uncached build, test the isolated Linux overlay with
bounded PID sweeps, repeat cold fixed/adaptive cells and the mixed hour,
measure release and recovery tails, and verify dashboard P95 on the required
history. Keep the baseline scripts and prior measurements intact. Do not
advance product scope on these local results alone.
