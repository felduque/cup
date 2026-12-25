# Keep the direct dashboard as the reference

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
had about 4.42 GB. Neither 500k nor 1M ran. No evidence yet justifies
adding a second write path. Use the original growth harness unchanged.
