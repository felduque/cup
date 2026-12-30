# Dashboard query profile: 30 warm samples up to 500k executions

The 30-day owner dashboard spends most of its wall time in
`usage-dimensions` (20.35% at 500k), `queue-time` (17.63%),
`availability` (17.40%), `usage-budget` (12.89%) and `coverage`
(12.84%). All 19 SQL statements still scan source `executions`, `usage`,
`dashboard_steps` and `occurrences`; no aggregate is materialized.
Exact percentiles cost about 14.3% of `usage-dimensions` P50 and 16.5%
of its P95 at 500k, and 17.8% of `lag-percentiles` P95. Exact
percentiles in `availability` and `queue-time` are small relative to
noise. The existing disk guard stopped the run before 1M; this report
covers 10k, 50k, 100k and 500k. No production code or schema changed.

## Quick path

1. Profile is opt-in: `CUP_PROFILE=1` in an isolated port-remapped
   scratch copy, using the existing `tests/runtime-growth.ts` fixture
   and `overview` (no new seeding).
2. Each reached stage runs one warm-up plus 30 measured `overview` calls,
   one `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` per statement, and 30
   alternating baseline/neutralized pairs for every statement with
   `percentile_cont`.
3. Deterministic assertions check 19 query labels, 30 samples per label,
   25 history rows per call, exact `executions` count, equal row counts
   after percentile neutralization, and nearest-rank P50/P95 fixtures.

## Scope and method

- Dataset: ten synthetic tenants, one shop, journey and version each,
  96 days of history, every 31st execution failed with a resolved
  incident, one attempt with three steps, occurrence and usage per
  execution. Measured tenant lane 0, `days=30`, `page=1`, `OWNER`.
- Stages reached: 10k, 50k, 100k, 500k total executions. The
  `2.3 GB + 7,000 bytes/row` growth guard stopped before 1M; the seeding
  loop also asserts a 1.5 GiB free-space floor.
- 30 warm comparable samples per stage after one discarded warm-up.
  P50/P95 use nearest-rank (`sorted[ceil(n*p)-1]`); max is the largest
  sample. Time share is the sum of a query's samples divided by the sum
  of overview wall samples, not HTTP latency.
- Plans report execution ms, root shared buffer hits/reads/dirtied,
  relation-scan rows (`Actual Rows * Actual Loops`), sequential scans,
  index names, sort nodes/method/space, and nodes with loops greater
  than one. All observed sorts were in memory; `tempRead` and
  `tempWritten` were zero in every plan.
- Exact percentile impact replaces each
  `percentile_cont(...) within group(...) [filter(...)]` expression
  with `null::float`, preserving columns and row counts, then compares
  30 alternating paired samples and the resulting plan.

### Reproduce

Detached worktree:
`/private/var/folders/vp/0dhnc3657tn7thq2jqdly2wh0000gn/T/opencode/c6.O0N2sU/pg`

Scratch copy (created with `mktemp -d`, kept for inspection, not deleted):
`/private/var/folders/vp/0dhnc3657tn7thq2jqdly2wh0000gn/T/opencode/dashboard-profile.e2UPgP`

In the scratch copy only, `tests/support.ts` remapped SMTP `4321 -> 4421`,
API `4320 -> 4420`, and omitted the storefront fixture listener (growth
reads do not use it). Run from the scratch directory:

```sh
CUP_GROWTH=isolated CRP_TEST_PG_PORT=55491 CUP_PROFILE=1 node_modules/.bin/tsx --test tests/runtime-growth.ts
```

## Results

### Overview totals (ms)

| Executions | Samples | P50 | P95 | Max | Mean |
|---:|---:|---:|---:|---:|---:|
| 10,000 | 30 | 14.313 | 17.388 | 21.828 | 14.704 |
| 50,000 | 30 | 55.811 | 59.542 | 60.429 | 56.255 |
| 100,000 | 30 | 87.633 | 143.524 | 162.791 | 95.338 |
| 500,000 | 30 | 452.249 | 707.282 | 1647.078 | 518.211 |

### Per-query P50 / P95 / Max (ms) by history

Each cell is `P50 / P95 / Max`; each query ran once per overview call.

| Query | 10k | 50k | 100k | 500k |
|---|---:|---:|---:|---:|
| workspace | 0.173 / 0.218 / 0.234 | 0.142 / 0.195 / 0.376 | 0.187 / 0.887 / 2.843 | 0.184 / 0.641 / 0.936 |
| stores | 0.224 / 0.292 / 0.305 | 0.195 / 0.236 / 0.338 | 0.239 / 0.865 / 0.986 | 0.236 / 0.353 / 0.660 |
| journeys | 0.303 / 0.401 / 0.413 | 0.283 / 0.424 / 0.498 | 0.348 / 1.124 / 1.369 | 0.320 / 0.473 / 0.753 |
| history | 0.361 / 0.449 / 0.621 | 0.331 / 0.455 / 0.499 | 0.411 / 1.175 / 1.483 | 0.383 / 0.545 / 1.592 |
| incidents | 0.306 / 0.513 / 2.443 | 0.656 / 0.712 / 0.726 | 0.972 / 1.475 / 3.351 | 1.135 / 34.678 / 76.923 |
| channels | 0.144 / 0.238 / 0.335 | 0.131 / 0.207 / 0.243 | 0.172 / 0.629 / 3.558 | 0.191 / 0.877 / 2.303 |
| deliveries | 0.177 / 0.300 / 0.483 | 0.150 / 0.212 / 0.241 | 0.190 / 0.594 / 0.826 | 0.197 / 0.549 / 0.664 |
| secrets | 0.131 / 0.190 / 0.222 | 0.107 / 0.187 / 0.231 | 0.139 / 0.432 / 1.004 | 0.127 / 0.239 / 0.325 |
| members | 0.164 / 0.222 / 0.257 | 0.131 / 0.167 / 0.185 | 0.171 / 0.507 / 1.223 | 0.171 / 0.312 / 1.033 |
| availability | 1.632 / 1.905 / 3.207 | 6.894 / 7.458 / 7.724 | 14.062 / 24.870 / 41.111 | 85.257 / 124.425 / 126.198 |
| lag-percentiles | 2.174 / 2.678 / 4.102 | 10.149 / 10.754 / 10.757 | 7.754 / 11.367 / 27.679 | 44.031 / 54.511 / 59.209 |
| queue-time | 0.681 / 0.944 / 1.846 | 3.551 / 4.206 / 4.279 | 7.623 / 9.817 / 14.950 | 64.557 / 116.933 / 716.892 |
| reliability | 0.332 / 0.425 / 0.464 | 0.988 / 1.258 / 1.733 | 2.231 / 3.620 / 6.514 | 20.174 / 33.226 / 82.110 |
| coverage | 2.020 / 2.698 / 3.245 | 10.551 / 11.542 / 13.311 | 9.279 / 14.129 / 30.834 | 53.625 / 118.456 / 322.586 |
| coverage-reasons | 0.516 / 0.697 / 0.776 | 1.308 / 1.873 / 1.940 | 2.277 / 3.026 / 3.049 | 12.745 / 15.882 / 37.577 |
| usage-budget | 0.757 / 0.866 / 0.898 | 6.453 / 7.074 / 7.287 | 13.151 / 14.170 / 14.882 | 61.515 / 80.379 / 160.306 |
| usage-dimensions | 2.746 / 3.473 / 3.547 | 12.184 / 12.766 / 12.849 | 24.927 / 39.700 / 58.036 | 89.434 / 173.404 / 271.272 |
| usage-runs | 0.534 / 0.771 / 0.921 | 0.672 / 0.855 / 1.090 | 0.752 / 5.340 / 24.842 | 1.023 / 26.899 / 67.768 |
| forecast | 0.495 / 0.666 / 0.705 | 0.481 / 0.640 / 0.733 | 0.550 / 1.458 / 6.162 | 0.635 / 3.040 / 4.168 |

### Top 5 time shares (% of summed overview wall time)

| Rank | 10k | 50k | 100k | 500k |
|---:|---|---|---|---|
| 1 | usage-dimensions 19.131 | usage-dimensions 21.729 | usage-dimensions 28.799 | usage-dimensions 20.351 |
| 2 | lag-percentiles 15.654 | coverage 19.100 | availability 16.709 | queue-time 17.633 |
| 3 | coverage 14.453 | lag-percentiles 18.200 | usage-budget 13.925 | availability 17.397 |
| 4 | availability 11.701 | availability 12.321 | coverage 11.007 | usage-budget 12.894 |
| 5 | usage-budget 5.116 | usage-budget 11.633 | lag-percentiles 9.100 | coverage 12.836 |

### Feature coverage

| Dashboard feature | Profiled statement(s) |
|---|---|
| availability | `availability` (metrics/status), `reliability` |
| coverage | `coverage`, `coverage-reasons` |
| usage | `usage-budget`, `usage-dimensions`, `usage-runs`, `availability` |
| percentiles | `lag-percentiles`, `availability`, `queue-time`, `usage-dimensions` |
| engines | `usage-dimensions` engine grouping set |
| incidents | `incidents` |
| time | `availability` series, `queue-time` |
| stores | `stores` list, `usage-dimensions` store grouping set |
| journeys | `journeys` list, `usage-dimensions` journey grouping set |
| history | `history` page, `usage-runs` consumption rows |

### EXPLAIN (ANALYZE, BUFFERS) at 500k

| Query | Exec ms | Hits / Reads | Scan rows | Seq scans | Indexes | Sorts (method, space) | Repeated loops |
|---|---:|---:|---:|---|---|---|---|
| workspace | 0.011 | 1 / 0 | 1 | workspaces | — | — | — |
| stores | 0.024 | 1 / 0 | 1 | stores, domains | — | 1 quicksort 25 KB | — |
| journeys | 0.029 | 4 / 0 | 21 | stores, versions, journeys, schedules | — | 1 quicksort 25 KB | — |
| history | 0.048 | 29 / 0 | 26 | — | history | Incremental Sort | — |
| incidents | 0.753 | 9 / 245 | 250 | — | incident_history | — | — |
| channels | 0.009 | 0 / 0 | 0 | channels | — | — | — |
| deliveries | 0.011 | 0 / 0 | 0 | deliveries, channels | — | 1 quicksort 25 KB | — |
| secrets | 0.004 | 0 / 0 | 0 | secrets | — | — | — |
| members | 0.005 | 0 / 0 | 0 | members, user | — | — | — |
| availability | 95.583 | 84 / 22558 | 515640 | journeys, usage (500k) | history | 2 quicksort 27/25 KB | — |
| lag-percentiles | 43.297 | 45143 / 20022 | 31290 | journeys | executions_pkey, occurrence_history | — | 6 nodes, max 15630 |
| queue-time | 63.576 | 42 / 49126 | 50000 | — | executions_workspace_id_request_key_key | — | — |
| reliability | 19.101 | 400 / 15098 | 15630 | — | history | — | — |
| coverage | 51.958 | 44871 / 25019 | 31290 | journeys | executions_pkey, occurrence_history | — | 7 nodes, max 15630 |
| coverage-reasons | 12.077 | 2758 / 4607 | 0 | journeys | occurrence_history | 2 quicksort 25 KB | 1 node ×3 |
| usage-budget | 91.665 | 222 / 14244 | 1000172 | workspaces, usage (500k) ×2 | history, one_live | — | — |
| usage-dimensions | 101.348 | 143 / 25699 | 1015632 | dashboard_steps (500k), usage (500k), stores, journeys | history | 3 quicksort 25/25/1028 KB | 8 nodes, max 3 |
| usage-runs | 0.380 | 86 / 102 | 62 | — | attempts_pkey, history, usage_pkey | Incremental Sort | 3 nodes, max 21 |
| forecast | 0.091 | 3 / 2 | 22 | workspaces, versions, stores, journeys, schedules | — | — | — |

Plan notes:

- At 10k, 50k and 100k all plans reported `reads=0`; at 500k large
  scans read shared blocks (availability 22,558; queue-time 49,126;
  usage-dimensions 25,699; coverage 25,019; lag 20,022).
- `lag-percentiles` and `coverage` used a sequential scan of
  `executions` at 10k/50k, then `occurrence_history` plus repeated
  `executions_pkey` lookups: max loops 3,141 at 100k and 15,630 at 500k.
- `usage-dimensions` scans `usage` and `dashboard_steps` in full
  (500k rows each at 500k); the largest sort was 1,028 KB at 500k.
- `availability` scans `usage` (500k rows) even though its core counts
  come from executions; `usage-budget` embeds the network-budget query
  and scans `usage` twice (two 500k scans).
- `usage-runs` performs 20 repeated attempts/usage primary-key lookups
  for the 20 returned rows; its absolute cost is 0.380 ms in the plan
  and 1.023 ms P50 sampled.
- `history` uses the `history` index and incremental sort for 25 rows;
  `incidents` uses `incident_history` (245 reads, 250 rows) and shows a
  tail: P50 1.135 ms, P95 34.678 ms, max 76.923 ms at 500k.

### Exact percentile impact (paired 30 samples)

Baseline P50/P95 versus neutralized P50/P95 in ms; saved percentages
are `(baseline - neutralized) / baseline`. Negative means the
neutralized variant was slower in that sample.

| Stage | Query | Baseline P50 / P95 | Neutral P50 / P95 | Saved P50 ms (%) | Saved P95 ms (%) | Sorts before→after |
|---:|---|---:|---:|---:|---:|---:|
| 10k | availability | 1.471 / 2.058 | 1.440 / 2.150 | 0.031 (2.107) | -0.092 (-4.471) | 3→3 |
| 10k | lag-percentiles | 1.512 / 2.537 | 1.380 / 2.183 | 0.132 (8.730) | 0.354 (13.953) | 0→0 |
| 10k | queue-time | 0.473 / 0.558 | 0.452 / 0.541 | 0.021 (4.440) | 0.017 (3.047) | 0→0 |
| 10k | usage-dimensions | 2.651 / 3.025 | 2.407 / 2.950 | 0.244 (9.204) | 0.075 (2.479) | 3→2 |
| 50k | availability | 7.156 / 7.908 | 7.083 / 7.757 | 0.073 (1.020) | 0.151 (1.909) | 2→2 |
| 50k | lag-percentiles | 10.482 / 11.263 | 9.800 / 10.872 | 0.682 (6.506) | 0.391 (3.472) | 0→0 |
| 50k | queue-time | 3.018 / 4.306 | 3.123 / 4.526 | -0.105 (-3.479) | -0.220 (-5.109) | 0→0 |
| 50k | usage-dimensions | 12.711 / 13.597 | 11.815 / 12.711 | 0.896 (7.049) | 0.886 (6.516) | 3→2 |
| 100k | availability | 14.093 / 14.927 | 13.961 / 14.796 | 0.132 (0.937) | 0.131 (0.878) | 2→2 |
| 100k | lag-percentiles | 6.763 / 7.918 | 6.400 / 7.480 | 0.363 (5.367) | 0.438 (5.532) | 0→0 |
| 100k | queue-time | 7.367 / 8.424 | 7.158 / 8.840 | 0.209 (2.837) | -0.416 (-4.938) | 0→0 |
| 100k | usage-dimensions | 26.714 / 57.316 | 27.317 / 41.101 | -0.603 (-2.257) | 16.215 (28.291) | 3→2 |
| 500k | availability | 70.084 / 75.843 | 69.121 / 73.870 | 0.963 (1.374) | 1.973 (2.601) | 2→2 |
| 500k | lag-percentiles | 40.681 / 61.742 | 38.635 / 50.733 | 2.046 (5.029) | 11.009 (17.831) | 0→0 |
| 500k | queue-time | 59.054 / 64.096 | 58.661 / 63.124 | 0.393 (0.665) | 0.972 (1.516) | 0→0 |
| 500k | usage-dimensions | 83.871 / 90.639 | 71.875 / 75.664 | 11.996 (14.303) | 14.975 (16.522) | 3→2 |

## Findings and 1.1D recommendations

Observations only; do not apply product, schema or index changes in 1.1C.

1. **Aggregations still depending on original data:** `availability`,
   `reliability`, `coverage`, `coverage-reasons`, `lag-percentiles`,
   `queue-time`, `usage-budget`, `usage-dimensions`, `usage-runs` and
   `forecast` all read live `executions`, `usage`, `dashboard_steps`,
   `occurrences`, `journeys`, `stores`, `versions` and `schedules`.
   At 500k the grouped usage query alone scans `usage` and
   `dashboard_steps` once each (500k rows per relation).
2. **1.1D candidate: hourly/daily rollups for grouped counts and
   consumption.** `usage-dimensions` is consistently the largest share
   (19–29% across stages) and scans source usage/step totals; reconcile
   counts, durations and consumption by workspace/store/journey/engine
   against direct queries before exposing summaries. Keep exact
   percentiles on source rows unless a separate product decision accepts
   approximation; exact `percentile_cont` accounts for about 12 ms P50
   and 15 ms P95 of this query at 500k.
3. **1.1D candidate: share one ordered scan between `coverage` and
   `lag-percentiles`.** Both scan the same occurrence/execution scope
   (`occurrence_history` plus up to 15,630 `executions_pkey` loops at
   500k); together they are 21.8% of wall time at 500k. Validate filter
   and semantics equivalence first; coverage uses `o.intended_at` and
   lag joins executions, so do not merge blindly.
4. **1.1D candidate: split current queue from historical claims.**
   `queue-time` is 17.6% of wall time at 500k with 49,126 shared reads
   and a 716.892 ms max sample; it scans 500k execution rows to compute
   claims and claim_ms percentiles while only a few rows can be queued.
   Test a partial-status query for the live queue and a narrower
   historical predicate/partial index before adding any index. Preserve
   the `waiting` and `one_live` partial indexes.
5. **1.1D candidate: reduce `availability` usage join and repeated
   percentile/sort work.** It scans 500k `usage` rows and reports
   22,558 reads; it is 17.4% of wall time at 500k. A materialized hourly
   series/rollup for counts, success, availability and browser/queue
   sums can be reconciled with source; exact duration P95 cost is only
   about 2% at 500k, so keep it direct or isolate it in a separate
   measured query.
6. **Do not index small list reads yet.** `stores`, `journeys`,
   `history`, `incidents`, `channels`, `deliveries`, `secrets`,
   `members`, `workspace` and `forecast` are under 1.6 ms P50 and under
   2% share at 500k; their sequential scans read 0–10 rows. `history`
   already uses the `history` index and `incidents` uses
   `incident_history`; `incidents` has a tail (P95 34.678 ms) worth
   rechecking only after cache/read behavior is measured.
7. **Exact percentile decision belongs to 1.1D.** Removing
   `percentile_cont` changed no row counts and saved materially only for
   `usage-dimensions` (14.3% P50 / 16.5% P95, one sort removed) and
   `lag-percentiles` P95 (17.8%); it was within noise or reversed for
   `availability` and `queue-time`. Do not replace exact percentiles on
   this evidence alone.
8. **Repeated operations are query-planner loops, not repeated
   dashboard statements.** Every overview call issued each of the 19
   statements exactly once (30 samples = 570 invocations per stage).
   Plan repetition is concentrated in `usage-runs` (20 attempt/usage
   lookups for 20 rows) and in `lag-percentiles`/`coverage` nested-loop
   `executions_pkey` lookups; `usage-dimensions` loops its grouping-set
   branches up to 3 times. Test a hash/tenant-first join strategy in
   1.1D rather than adding more per-row indexes blindly.

## Deterministic checks and validation

- `node_modules/.bin/tsc --noEmit`: exit 0 in the detached worktree.
- `node_modules/.bin/biome lint tests/runtime-growth.ts tests/dashboard-profile.ts`:
  exit 0, `Checked 2 files`, no fixes.
- `CUP_GROWTH=isolated CRP_TEST_PG_PORT=55491 CUP_PROFILE=1 node_modules/.bin/tsx --test tests/runtime-growth.ts`
  in the scratch copy: tests 1, pass 1, fail 0, duration 126510.4925 ms;
  stages 10k, 50k, 100k, 500k; 100 rows removed by cleanup; no temp
  sort blocks.
- Profile assertions passed: 19 expected query labels, 30 samples per
  label, overview history rows `25`, `executions` count equals seeded
  count, neutralized percentile row counts equal baseline, and the
  deterministic stats fixture (`stats([4,1,3,2])` P50 2/P95 4/max 4;
  30-point P50 15/P95 29) passed.

## Next step

Use these measured shares to scope the 1.1D structural experiments:
first compare a single shared occurrence/execution scan for coverage and
lag, and a reconciled usage/step rollup against the direct
`usage-dimensions` query. Keep all changes out of 1.1C and out of
production until the 1.1D work unit defines its acceptance thresholds.
