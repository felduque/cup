# Dashboard consistency verification

This document describes how dashboard semantics are verified against real
PostgreSQL and how the deterministic scenarios map to the acceptance items in
CUP 1.1D D1.

## Deterministic harness

`tests/dashboard-consistency.ts` uses the shared `harness` helper to create a
real PostgreSQL database, run migrations and start the API. It installs a
controlled database clock before the API handles requests:

- `public.test_clock(id int primary key, at timestamptz)` stores the fixed
  instant.
- `public.now()` returns the stored instant when present, otherwise
  `pg_catalog.now()`. The database `search_path` puts `public` before
  `pg_catalog`, so SQL calls to `now()` resolve to the controlled function.
- Tests set the clock with an upsert before every request. Worker lease and
  worker timing paths use `clock_timestamp()` and are not exercised under the
  fixed clock; the test inserts executions, usage, occurrences, incidents and
  events directly so every value is exact.

The main fixture creates one workspace with two stores, six journeys (browser,
HTTP, API, hybrid, and two in the second store) and ten runs covering `PASSED`,
`FAILED`, `MANUAL`, `PREVIEW` and `DERIVED` kinds, plus usage rows, occurrences
with measured and missed/denied reasons, and incidents in `OPEN`, `RESOLVED`,
`SUSPECT` and `DISMISSED` states. Expected values are computed by hand from that
fixture and asserted through the public HTTP API.

All assertions use `assertMetric` for interpolated percentages and timings
(`assertMetric` tolerates only floating-point noise and rejects NaN, infinities
and material differences); integer counts and identifiers are compared exactly.

## Scenario coverage

| S9 item | Scenario in `tests/dashboard-consistency.ts` | What it proves |
|---|---|---|
| 03 | `S9-03/04/05/06` | `engine=BROWSER` scopes runs, total/measured/success/availability/coverage, lag, omissions, reliability, dimensions and actuals; global fields stay workspace-wide. |
| 04 | `S9-03/04/05/06` | `engine=HTTP` selects HTTP logical runs and physical HTTP consumption only. |
| 05 | `S9-03/04/05/06` | `engine=API` excludes the derived API confirmation from logical results while keeping it in total and physical actuals. |
| 06 | `S9-03/04/05/06` | `engine=HYBRID` counts one logical run and its combined browser/HTTP/API physical consumption; it is not counted as four runs. |
| 07 | `S9-07/08` | `store` filters runs, metrics, monitoring, incidents and actuals; workspace fields and period quotas stay global. |
| 08 | `S9-07/08` | `journey` filters the same read models; a mismatched store/journey pair yields empty scoped results with null percentages. |
| 09 | `S9-09` | `status` and `page` change only the run list; metrics, monitoring, consumption and incidents are byte-identical to the unfiltered request. |
| 10 | `S9-07/08`, `S9-11/12` | `active_stores`, `active_journeys`, `workspace_open_incidents`, reservations, period quotas, network balances and forecast ignore filters and are asserted equal across views. |
| 11 | `S9-11/12` | 260 resolved incidents fill the 250-row list; two old open incidents are still counted and listed first, for the workspace and for store/engine scopes. |
| 12 | `S9-11/12` | Open incidents with `first_at` far outside the window are counted; a resolved incident overlapping the window is listed, an older resolved one is not. |
| 13 | `S9-13` | A second workspace with its own runs, usage, occurrences and open incident does not leak into any scoped or global field; cross-workspace filters return empty and cross-workspace requests return 403. |
| 14 | `S9-14` | Crossing UTC midnight changes series buckets and quota usage independently of the rolling 24h window. Checks include both edges, compact slots, a future run, seven days and a 30-day window across March/April with a New York store. |
| 15 | `S9-15` | `PREVIEW` and `DERIVED` runs stay in `total`, dimensions and physical usage but are excluded from `measured`, success, availability, series, worst, reliability and lag; one derived failure is not double counted. |
| 16 | `S9-03/04/05/06` | The hybrid run's browser, HTTP and API physical counters appear in actuals and the engine dimension while logical metrics count it once. |
| 20 | `S9-20` | An empty workspace returns zero counts, null percentages/percentiles/reliability, empty series/worst/dimensions and null indicators with `ok: null`; no fabricated availability or 100%. |

Existing suites also pin related behavior:

- `tests/monitoring.ts` checks the operational read models, the 19-query bound
  and exact coverage/lag/reliability values.
- `tests/accounting-filter.ts` checks engine filtering and hybrid accounting.
- `tests/execution-lag.ts` checks lag percentiles and coverage boundaries.
- `tests/legacy-dispatch.ts` checks invalid stored revisions still contribute
  expected intent without stalling other journeys.
- `tests/metric-assertion.test.ts` covers 01–02. `tests/schedule.test.ts`,
  `tests/e2e.ts` and `tests/monitor-console.ts` cover 17–19 in both editors.

For the optional isolated growth benchmark against a pre-D1 control,
compare shared fields only: incident lists changed scope and the new
measured and workspace incident counts have no historical counterpart.
For status queries, compare history with the filtered control and all
other shared fields with its unfiltered response. The API fixture above
checks the new fields independently.

## Verification commands

```sh
CRP_TEST_PG_PORT=55491 node_modules/.bin/tsx --test --test-concurrency=1 \
  tests/dashboard-consistency.ts tests/monitoring.ts tests/accounting-filter.ts \
  tests/execution-lag.ts tests/legacy-dispatch.ts
node_modules/.bin/tsc --noEmit
node_modules/.bin/biome lint apps/api tests
```

The tests use real PostgreSQL started by the harness on the configured port.
No long growth-profile run is required for this verification; the dashboard
profile module still asserts the expected 19 query labels and query count.

## Performance comparison

When a read query changes, run the before/after comparison on the same indexed
fixture and keep the scratch copy of the original statements. The comparison
records `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` for the affected overview and
monitoring statements and confirms index usage, bounded row counts and no N+1
pattern. Scratch directories live outside the worktree and are reported to the
transaction owner rather than deleted.

The D1 comparison used a 20,000-execution, 20,000-usage, ~16,000-occurrence and
302-incident fixture on one workspace and ran all 19 overview statements for the
original (`HEAD` before D1) and the changed implementation against the same
database:

| Query label | Before (ms) | After (ms) | Notes |
|---|---:|---:|---|
| `availability` | 28.1 | 30.9 | Index scan on `history`; measured filter adds no scan. |
| `coverage` | 14.4 | 16.9 | `occurrence_history` index; clipped slot arithmetic on the same rows. |
| `lag-percentiles` | 11.1 | 15.3 | `occurrence_history`; occurrence revision selects the logical engine. |
| `queue-time` | 7.5 | 7.4 | `history` index; scoped by engine and bounded above by database time. |
| `reliability` | 4.5 | 4.7 | `history` index. |
| `usage-budget` | 6.8 | 6.9 | `history`, `usage_pkey`, `workspaces_pkey`. |
| `usage-dimensions` | 58.1 | 55.9 | Grouping sets over 20k runs; unchanged plan shape. |
| `incidents` | 0.076 | 1.764 | Single statement for list plus scoped/global open counts; `incident_history` and `timeline` index lookups. |
| `history` | 6.43 | 0.028 | Same `history` index; individual measurements are cache-sensitive. |

Final statement time was 138.7 ms before and 141.5 ms after (+2.0%).
An earlier run before the queue boundary correction measured 147.2 and
145.5 ms respectively. Every changed
statement uses existing indexes; no sequential scan was introduced on the large
tables and the incident change remains one query (19 total labels). This single
local comparison is not a throughput benchmark or proof of a speedup.
