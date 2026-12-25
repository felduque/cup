# History growth: profile dashboard aggregates before changing pagination

The 30-day dashboard median grew 6.6× over a 10× increase in history. The isolated page query still took less than 0.2 ms. These are local warm reads, not HTTP response times or production estimates.

| Total executions | Heap + indexes, bytes | 1 day | 7 days | 30 days | 30 days, page 10 |
|---:|---:|---:|---:|---:|---:|
|10,000|18,219,008|10.27|13.48|14.38|15.13|
|50,000|89,997,312|21.81|40.15|62.08|58.38|
|100,000|179,642,368|28.55|62.20|95.39|94.49|

Milliseconds, one warm-up then median of three calls to `overview` as owner per cell. [Raw samples](runtime-growth.json) include table/index splits and abbreviated `EXPLAIN ANALYZE` plans. Ten equally sized tenants, one shop, journey and version each, 96 days of synthetic history, every 31st run failed with a resolved incident. One attempt with three abbreviated steps, occurrence and usage per execution. Not a replay: no screenshots, retries, delivery history or concurrent writes. Sizes cover these five growing relations including indexes, not WAL, backups, bloat or the entire cluster. The last 50k added 1,793 bytes/run. One real retention sweep after measurement removed 100 expired executions in 258 ms.

At 100k, the page proxy (offset 225, no date filter) used the history index and incremental sort, 255 buffer hits, 0.122 ms. The scoped 30-day duration P95 proxy used bitmap scans, 2,934 hits, 1.453 ms. Neither explains 95 ms alone. Profile the actual coverage, usage and aggregate statements individually, including joins and repeat scans. Test daily tenant rollups against exact percentiles before considering incremental aggregation. Revisit keyset pagination only at deep offsets; defer partitioning and archival until larger retention and write tests. No index change justified here.

## Reproduce

Use a fresh local archive with installed dependencies and unused test ports as in [the runtime plan](../planning/mvp-01-1a-runtime.md). Run `CUP_GROWTH=isolated node --import tsx --test --test-reporter=spec tests/runtime-growth.ts`. The harness creates its own embedded PostgreSQL cluster and runs migrations twice. This is **not** a container measurement. Host: macOS arm64, Node 26.15.1, concurrent Docker activity. The run remapped 4319/4320/4321/54389 to 22319/22320/22321/59382 in the disposable archive only.

The safety gate reserves 2.3 GB plus 7,000 bytes per additional row for tables, indexes, transient writes and WAL. With ~4.7 GB free, progression from 100k to 500k would require 5.1 GB. **500k and 1M pending**; repeat with more storage and recheck pressure between stages.
