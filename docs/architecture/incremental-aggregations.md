# Share dashboard reads and persist only attempt step totals

## Closure decision

The direct dashboard at `ac26c00` remains the comparison oracle. The first
optimization used `GROUPING SETS` for store, journey and workspace, counted
actual usage separately from executions lacking usage, and looked up names
only after ranking. This cut owner reads from 22 queries to 19 but left
single-tenant 100k P95 at 429.93 ms. The second pass removed wide execution
snapshots from the metrics CTE and replaced repeated attempt JSON reads
with a per-run step total. Their individual effects were not isolated.

| History | Ten tenants P95 ms, before → after | One tenant P95 ms, before → after |
|---:|---:|---:|
| 10k | 15.00 → 12.11 | 47.60 → 31.04 |
| 50k | 66.53 → 47.07 | 275.32 → 121.64 |
| 100k | 105.42 → 65.04 | 553.15 → 276.25 |

[Raw summaries](../testing/11b-closure.json): `direct-*` is the first
pass; `summary-*` is the final pair. Each uses one warm-up then 20 pairs
in alternating order, nearest-rank P50/P95, arithmetic mean and population
SD in ms. Node CPU is per read; RSS is sampled in bytes. `backend` is
one PostgreSQL backend RSS (KiB) and cumulative CPU time, not total host
usage. Sizes report five original relations only. The SQL plans report
root buffer hits/reads and rows emitted by scans times loops, not physical
device I/O. No forced cold cache, HTTP, rendering or simultaneous load.

At 100k the four original consumption queries touched 53,751 / 407,340
shared buffers (hits, distributed / single), versus 4,681 / 6,721 in the
grouped query, with zero shared reads in those final warm plans. The
history bitmap scan returned 3,141 / 31,412 executions. Both usage and
step totals still scanned 100k rows. No evidence supports another partial
status index for an all-status report. Compare a tenant-first join plan
against these scans before adding composite indexes. In the concentrated
case lag, queue, metrics and grouped consumption took about 55, 34, 39
and 49 ms on average. Only 23.75 ms P95 headroom remained at 100k.
Do not extrapolate a million-row pass. The 500k gate required 5.1 GB
free at 100k, versus 2.98 / 2.85 GB available. Neither larger cell ran.

### Integrity and rollback

Migration 003 locks writes during the initial backfill. Schedule a quiet
window and budget for extra WAL, one keyed row per run with attempts and
trigger work. **Migrate before starting the new API.** In a disposable
upgrade probe, loading the new overview on schema 002 returned HTTP 500.
Starting from four attempts on 002, running the migrator twice and then
reading the API returned the expected seven steps, with no drift. This
does not qualify a live upgrade or establish write throughput.
The trigger applies deltas only to rows actually inserted, updated or
deleted in the same transaction. The execution FK cascades on retention.
Time, workspace, store and journey come from the scoped execution, never
from a caller-supplied summary key. Current and historical filters, exact
percentiles, coverage and quota windows stay on source data. No time
buckets or cross-request cache. A zero count may remain after deleting
the last attempt until rebuild or run deletion.

`SELECT * FROM dashboard_step_drift` must be empty. For repair, execute
`packages/database/rebuild-steps.sql` in one explicit READ COMMITTED
transaction using an authorized maintenance connection. Commit only on
success. This replaces derived rows, not attempts. Reconcile after bulk
imports; do not bypass row triggers or truncate attempts independently.
To roll back reads, restore `apps/api/monitoring.ts` and `overview.ts`
from the control together; leave the additive migration in place until
a separately approved removal. Never delete migration history to roll back.

### Reproduce

Use a disposable `.runtime-archive` without `.git`, with free remapped
fixture and embedded database ports. Copy the control `apps/api/monitoring.ts`
to `apps/api/control.ts` and its `overview.ts` to `apps/api/baseline.ts`,
changing only the latter's monitoring import to `./control.ts`. Keep the
candidate migration and dashboard in their normal locations. Run serially:

```sh
CUP_GROWTH=isolated CUP_LAYOUT=distributed node --import tsx --test --test-reporter=spec tests/dashboard-growth.ts
CUP_GROWTH=isolated CUP_LAYOUT=single node --import tsx --test --test-reporter=spec tests/dashboard-growth.ts
```

The harness uses 120 stores and journeys, retries, incidents, failures
and usage. It compares complete responses on a repeatable-read snapshot,
including day, week, store, journey, empty and status filters. A passing
test with `stoppedBefore` does not validate the skipped scale.

## Historical investigation before closure

The [growth study](../testing/database-growth.md) measured 95.39 ms **median**
at 100k rows, not P95 at one million. The page proxy took 0.122 ms and
duration percentile 1.453 ms. Neither proves an index or partition change
will fix total overview time. Keep live uniqueness and claims unpartitioned.

Before changing storage, run `tests/runtime-growth.ts` in a fresh isolated
archive at each disk gate. Collect at least 20 post-warmup timings for the
same page before reporting a tail estimate. Inspect aggregate query plans,
index writes, WAL growth, dead tuples and retention throughput. Compare
workspace/time and partial status indexes against the existing history index.

If justified, rebuild affected UTC hour buckets from source rows keyed by
workspace, store and journey. Replace, never increment blindly on retry.
Invalidate both old and new buckets for late changes, deletion and retention.
Keep occurrence coverage separate from completed outcomes; sum numerators
and denominators before division. Use raw boundary intervals for local days
and DST, and direct ordered values for global percentiles, never averaged
partial percentiles. Reconcile counts, durations, incidents, usage and costs
against direct queries on the same snapshot before exposing summaries.
Rollback is direct reads. No materialization, rebuild job or schema change
is enabled in this stage.

## 1.1B repeat

The [isolated rerun](../testing/11b-database.json) reached 10k, 50k and
100k total executions. Median 30-day overview times were 14.26, 57.17 and
91.92 ms (three warm reads per cell); 100k used 179,003,392 bytes across
five relations. The offset page proxy took 0.136 ms and the percentile
aggregate 1.481 ms. One sweep removed 100 rows in 55.06 ms. These are not
P95 service latencies. The 500k checkpoint required 5.1 GB free; the host
had about 4.42 GB. Neither 500k nor 1M ran on that attempt.

## 500k changes the priority

With 5.88 GB available, the [unchanged growth harness](../testing/11b-growth.json)
reached 500k executions spread across ten tenants. The five relations used
884,514,816 bytes. The dashboard for one tenant took 718.89, 792.00 and
725.04 ms for 30 days. A sweep removed 100 rows in 293.43 ms. The separate
offset and duration-percentile plans took 0.429 and 20.007 ms respectively.
Neither represents the complete request.

A separate [warm diagnostic](../testing/11b-dashboard.csv) measured the
in-process overview, not the HTTP path. Nearest-rank P95 was 672.792 ms
(19th of 20 sorted observations). Do not merge it with the three reads
above. Query numbers follow `overview` and `readModels` at `2904dab`.
Q10 (metrics) averaged 120 ms. Q17–19 (store, journey, workspace) consumed
37.76% of total wall time. Each joins usage and counts attempt steps.
Test sharing this work within one read before maintaining new tables.
Even eliminating these three queries alone would leave substantial work.
Coverage, queue and usage have different scopes; combining them naively
would change the results. No million-row result or write-path validation
exists. Do not deploy incremental storage on this evidence alone.

To reproduce the diagnostic, **only in a disposable port-remapped copy**
of `tests/runtime-growth.ts`, insert this block before `const plans = []`.
Run with the same disk gates and `CUP_GROWTH=isolated`. The first read
warms the path. Each subsequent line contains total and ordered SQL times
in milliseconds, without query text, arguments or row contents.

```ts
if (count === 500000) {
  for (let n = 0; n <= 20; n++) {
    const timings: number[] = [];
    const proxy = {
      async query(sql, params) {
        const start = performance.now();
        const result = await c.query(sql, params);
        timings.push(+(performance.now() - start).toFixed(3));
        return result;
      },
    };
    const start = performance.now();
    const result = await overview(proxy, w, { days: 30, page: 1 }, "OWNER");
    assert.equal(result.runs.length, 25);
    if (n) console.log([n, +(performance.now() - start).toFixed(3), ...timings].join(","));
  }
}
```
