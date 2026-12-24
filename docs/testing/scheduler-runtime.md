# No repeatable 1,000-admission regression established

The original 1,755 vs 1,844 ms difference was 89 ms. With three new trials each at 1,000 due, the old range was 1,611–2,126 ms and the new one 1,582–2,003 ms. The median difference changed sign. This does **not** establish equivalence. At 5,000 due the new median was 20% slower. Repeat interleaved on a quiet host before optimizing.

| Due | Old tick median ms | Current dispatch(25) median ms | Current admissions/s | Max lag ms in median trial |
|---:|---:|---:|---:|---:|
|10|30|24|409|1,022|
|100|160|192|520|1,193|
|500|779|781|640|1,791|
|1,000|1,886|1,808|553|2,812|
|5,000|9,453|11,330|441|12,363|

All runs checked the actual number queued. Lag is admission time minus the original due instant, including one second of initial backlog; it is not browser queue time. At 1,000 due:

| Concurrent loops | Batch | Tenants | Median ms | Rows/s | Spread of first admission ms |
|---:|---:|---|---:|---:|---:|
|1|25|10 equal|1,808|553|15.43|
|2|25|10 equal|900|1,111|7.21|
|1|100|10 equal|1,514|660|14.86|
|1|25|1|2,114|473|0|
|2|100|5, 80% on one|1,505|664|10.67|

Two loops use separate PostgreSQL transactions in one Node process, not two hosts. Skew and tenant count both change in the last row. The first-service spread is not a starvation bound. The median single-loop trial at 1,000 made 11,120 application SQL calls vs 15,000 before (subtract observer samples); mean BEGIN-to-pool-release was 1.73 vs 0.78 ms. No lock waits sampled in those two trials at 50 ms intervals; short waits and skipped locks are not measured. [Raw observations](runtime-scheduler.json) include per-backend `ps` snapshots `[CPU percent, RSS KiB]` at trial end, not peak or total PostgreSQL usage. Do not sum shared pages.

## Reproduce

Create separate fresh `git archive` directories for `8b95900` and current, with installed dependencies. Copy `tests/runtime-scheduler.ts` into the older archive. Use unused local test ports; here the [same remap](database-growth.md) ran sequentially. Run `CUP_SCHEDULE=isolated node --import tsx --test --test-reporter=spec tests/runtime-scheduler.ts` in each. It uses embedded PostgreSQL only and resets **its own harness tables** between cases. The old loop has two sentinel claims to prevent navigation; it includes heartbeat, empty claim and delivery checks without loop sleep. New code dispatches only. The host also ran a separate container validation; the benchmark itself launches no browsers. UUID ordering, OS caches, instrumentation and other workloads introduce noise. Three trials cannot support tail latency claims.
