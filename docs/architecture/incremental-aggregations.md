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
