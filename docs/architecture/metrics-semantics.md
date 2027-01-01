# Metrics semantics

This document is the reference for what every dashboard metric counts, which
filters affect it, and how the API and frontend present it. It accompanies the
overview contract in [contracts](../planning/contracts.md) and the verification
plan in [dashboard consistency](../testing/dashboard-consistency.md).

## Scope classes

Every metric belongs to exactly one class. A filter is applied only when the
metric's class is `FILTERED`.

| Class | Meaning |
|---|---|
| `FILTERED` | Scoped by `days`, `store`, `journey` and `engine`; recomputed from the selected runs or occurrences. |
| `WORKSPACE_GLOBAL` | Current workspace inventory or open state. Ignores `days`, `store`, `journey`, `engine`, `status` and `page`. |
| `INFRASTRUCTURE_GLOBAL` | Workspace-wide reliability or infrastructure counters. Ignores logical filters. |
| `PERIOD_GLOBAL` | Workspace budget-period counters and quotas. Ignores logical filters because quotas are workspace-global for the period. |
| `NOT_APPLICABLE` | Not a measurement; configuration, threshold metadata or presentation input. |

`status` and `page` are presentation filters for the paginated run list. They
never change a metric, a denominator, monitoring, consumption or incidents.
`engine` selects logical runs by their recorded `executions.engine`; occurrences
use the engine of the immutable journey revision recorded on the occurrence
(`occurrences.revision` joined to `versions`), never the journey's current
revision.

## Time bounds

All rolling windows are explicit and use the same database clock:

- Runs and usage: `now() - days <= queued_at <= now()`.
- Current queue depth and oldest age include all still-queued runs with
  `queued_at <= now()`, even those older than the rolling window.
- Intent, coverage, omissions and lag: intended occurrence time inside
  `[now() - days, now()]`. Slot ranges are clipped on both edges; compact missed
  ranges never count slots outside the window.
- Incidents: open incidents are listed and counted regardless of the window.
  Resolved incidents are listed when `resolved_at >= now() - days` and
  `first_at <= now()`.
- Calendar buckets in `metrics.series` use UTC `date_trunc` (hour for `days=1`,
  day otherwise). Quotas and `consumption.runs/ms/network` are workspace-global
  for the current budget period. `date_bin` anchors `period_hours` to the
  Unix epoch. A 24-hour budget resets at UTC midnight; other periods reset at
  their own bin boundaries. Neither the store timezone nor the browser locale
  sets the workspace budget clock. The 1/7/30-day selections are rolling
  windows, not local calendar days, weeks or months.

## Metric matrix

### Headline and run metrics

| Metric | Definition | Source | Numerator | Denominator | Applicable filters | Intentionally excluded filters | Reason | Frontend representation |
|---|---|---|---|---|---|---|---|---|
| `metrics.total` | Scoped runs in the window, all kinds and statuses | `executions` | Count of scoped runs | — | `FILTERED` | `status`, `page` | Includes previews and confirmations | API only, not a measured count |
| `metrics.measured` | Terminal logical runs, excluding `PREVIEW` and `DERIVED` | `executions` | Count of `PASSED`/`FAILED`/`TIMED_OUT` and kind not `PREVIEW`/`DERIVED` | — | `FILTERED` | `status`, `page` | Secondary and preview runs must not inflate logical results | Runs measured stat |
| `metrics.success` | Pass rate of measured runs | `executions` | Measured `PASSED` | Measured runs | `FILTERED` | `status`, `page` | Status filter must not change denominators | Success stat |
| `metrics.availability` | Pass rate of measured scheduled runs | `executions` | Measured scheduled `PASSED` | Measured scheduled runs | `FILTERED` | `status`, `page`, cancellations, infra errors, preview, derived | Site availability excludes infrastructure and cancellations; filters shrink numerator and denominator together | Availability stat |
| `metrics.coverage` | Measured terminal occurrences over expected slots | `occurrences`, `executions`, `versions` | Occurrences with measured terminal execution | Clipped expected slots | `FILTERED` | `status`, `page` | Expected intent is independent of queue admission | Coverage stat |
| `metrics.average` | Mean duration of measured runs | `executions` | Sum `duration_ms` of measured runs | Count of measured runs | `FILTERED` | `status`, `page` | — | Average stat |
| `metrics.p95` | 95th percentile duration of measured runs | `executions` | `percentile_cont(0.95)` | — | `FILTERED` | `status`, `page` | Interpolated percentile, not nearest rank | Average stat detail |
| `metrics.series` | UTC buckets of measured runs and failures | `executions` | Count of measured runs; measured non-passed | — | `FILTERED` | `status`, `page` | Trend shows measured outcomes only | Runs over time chart |
| `metrics.worst` | Top five journeys by measured failures | `executions`, `journeys` | Count of measured non-passed | — | `FILTERED` | `status`, `page` | Ranking is by failed measured runs | Journeys needing attention card |
| `metrics.browser_seconds` | Physical browser time across all scoped runs | `usage.browser_ms` | Sum `browser_ms` / 1000 | — | `FILTERED` | `status`, `page` | Physical usage, includes preview and derived | Browser seconds stat |
| `metrics.queue_ms` | Mean physical queue time across all scoped runs | `usage.queue_ms` | Mean `queue_ms` | — | `FILTERED` | `status`, `page` | Physical usage, includes preview and derived | Queue time stat detail |
| `metrics.retries` | Retry count across all scoped runs | `usage.retries` | Sum `retries` | — | `FILTERED` | `status`, `page` | Physical usage | Not shown directly |
| `metrics.bytes` | Transfer bytes across all scoped runs | `usage.bytes` | Sum `bytes` | — | `FILTERED` | `status`, `page` | Physical usage | Run breakdown bytes |
| `metrics.captures` | Captures across all scoped runs | `usage.captures` | Sum `captures` | — | `FILTERED` | `status`, `page` | Physical usage | Not shown directly |
| `metrics.active_stores` | Active non-archived stores | `stores` | Count | — | `WORKSPACE_GLOBAL` | all filters | Workspace inventory | Active stores stat |
| `metrics.active_journeys` | Active journeys on active stores | `journeys`, `stores` | Count | — | `WORKSPACE_GLOBAL` | all filters | Workspace inventory | Active stores stat hint |
| `metrics.open_incidents` | Open (`OPEN`/`RECOVERING`) incidents in scope | `incidents` | Count | — | `FILTERED` (store, journey, engine) | `days`, `status`, `page`, 250-row list cap | Open state is current; filters select entities, not a window | Open incidents stat |
| `metrics.workspace_open_incidents` | Open incidents in the workspace | `incidents` | Count | — | `WORKSPACE_GLOBAL` | all filters | Global alert state must not be disguised as filtered | Incident navigation badge |

### Engine breakdown and dimensions

| Metric | Definition | Source | Numerator | Denominator | Applicable filters | Intentionally excluded filters | Reason | Frontend representation |
|---|---|---|---|---|---|---|---|---|
| `monitoring.dimensions.engines` | Grouped physical and logical counters per root `executions.engine` | `executions`, `usage`, `dashboard_steps` | Per-engine sums and counts | — | `FILTERED` (store, journey, engine, days) | `status`, `page` | A hybrid run is one logical run with root engine `HYBRID`; it is never counted as one run per segment | Engine breakdown table: runs, P95, HTTP/API requests, launches, transfer |
| `monitoring.dimensions.stores` | Same grouping by store | `executions`, `usage`, `dashboard_steps`, `stores` | Per-store sums and counts | — | `FILTERED` | `status`, `page` | — | Run breakdown group table |
| `monitoring.dimensions.journeys` | Same grouping by journey | `executions`, `usage`, `dashboard_steps`, `journeys` | Per-journey sums and counts | — | `FILTERED` | `status`, `page` | — | Run breakdown group table |
| `monitoring.dimensions.workspace` | Empty grouping-set totals | `executions`, `usage`, `dashboard_steps` | Workspace-scope sums and counts | — | `FILTERED` | `status`, `page` | — | Used for per-run and consumption actuals |
| `monitoring.dimensions.runs` | Recent 20 scoped run rows | `executions`, `usage`, `dashboard_steps` | Row values | — | `FILTERED` | `status`, `page` | Per-run detail is not the paginated history | Per-run details table |

Hybrid consumption is physical: a hybrid run reports its browser, HTTP and API
requests, time and bytes in the same single row. Logical counts (total,
measured, success, availability, coverage, lag, reliability) count the hybrid
run once.

### Latency and attention

| Metric | Definition | Source | Numerator | Denominator | Applicable filters | Intentionally excluded filters | Reason | Frontend representation |
|---|---|---|---|---|---|---|---|---|
| `monitoring.lag.samples` | Scheduled occurrences whose intended time is in the window and whose execution is not `PREVIEW`/`DERIVED` | `occurrences`, `executions`, `versions` | Count with `started_at` | — | `FILTERED` | `status`, `page` | Lag is measured only when the run started; secondary runs do not represent schedule latency | Lag stat hint |
| `monitoring.lag.p50/p95/p99` | Interpolated lag percentiles in ms | `occurrences`, `executions` | `percentile_cont` over `started_at - intended_at` | — | `FILTERED` | `status`, `page` | Percentiles are computed from the filtered sample | Lag stat value (P95) and detail (P50/P99) |
| `metrics.worst` | Journeys needing attention: top five by measured failures | `executions`, `journeys` | Measured non-passed count | — | `FILTERED` | `status`, `page` | Attention follows measured failures, not status filter | Journeys needing attention card |

### Operational metrics

| Metric | Definition | Source | Numerator | Denominator | Applicable filters | Intentionally excluded filters | Reason | Frontend representation |
|---|---|---|---|---|---|---|---|---|
| `monitoring.queue.depth` | Current queued executions in scope | `executions` | Count `status='QUEUED'` | — | `FILTERED` | `days`, `status`, `page` | Current queue state is a snapshot; filters select entities | Queue depth stat |
| `monitoring.queue.oldest_ms` | Age of oldest queued execution in scope | `executions` | `now() - queued_at` | — | `FILTERED` | `days`, `status`, `page` | Snapshot | Queue depth detail |
| `monitoring.queue.claims` | Claims started in the window | `executions` | Count started in `[now()-days, now]` | — | `FILTERED` | `status`, `page` | — | Claims stat |
| `monitoring.queue.claim_ms.p50/p95` | Acquisition time percentiles | `executions` | `percentile_cont` of `acquisition_ms` | — | `FILTERED` | `status`, `page` | — | Claims stat detail (P50) |
| `monitoring.leases.expired` | Expired worker leases finished in the window | `executions` | Count `lease_expired` | — | `FILTERED` | `status`, `page` | — | Leases stat |
| `monitoring.omissions.*` | Slots omitted by reason | `occurrences`, `versions` | Clipped slots per reason group | — | `FILTERED` | `status`, `page` | Intent is independent of execution filters | Missed stat, denied detail, reasons list |
| `monitoring.reliability.terminal` | Terminal runs excluding preview and derived | `executions` | Count terminal | — | `FILTERED` | `status`, `page` | Logical reliability | Reliability stat hint |
| `monitoring.reliability.infrastructure` | Infrastructure failures excluding preview and derived | `executions` | Count `INFRA_ERROR` | — | `FILTERED` | `status`, `page` | — | Internal reliability stat |
| `monitoring.reliability.internal` | Terminal runs without infrastructure failure | `executions` | `100 * (terminal - infrastructure)` | Terminal | `FILTERED` | `status`, `page` | Internal health is distinct from site availability | Internal stat |
| `monitoring.reliability.site` | Passed scheduled runs over measured scheduled runs | `executions` | Passed scheduled terminal | Measured scheduled terminal | `FILTERED` | `status`, `page`, cancellations, preview, derived | Site availability | Internal stat detail |
| `monitoring.reservations` | Workspace pending reservations and consumed time | `workspace_budget` | Pending count, pending ms, used ms | — | `PERIOD_GLOBAL` | all filters | Reservations are workspace budget state | Pending/reserved/consumed hint |
| `monitoring.queue.claimed_per_hour` | Average starts per hour | `executions` | Claims | `days * 24` | `FILTERED` | `status`, `page` | Normalized over the selected window | Claims detail |
| `monitoring.indicators` | Threshold comparisons for coverage, lag P95, queue depth, infrastructure rate, expired leases | Read models and thresholds | Metric value | — | `FILTERED` like each input | `status`, `page`; `days` for current depth | Threshold settings are independent of filters; values are not | Indicator list with ok/breach/no data |

### Incidents and consumption

| Metric | Definition | Source | Numerator | Denominator | Applicable filters | Intentionally excluded filters | Reason | Frontend representation |
|---|---|---|---|---|---|---|---|---|
| `incidents` list | Open incidents plus resolved incidents overlapping the window | `incidents`, `events`, `executions` | Listed rows | — | `FILTERED` (store, journey, engine) | `days` for open rows; `status`, `page` | Presentation cap and window must not hide open state | Recent incidents card (first six) and incidents view |
| `consumption.actual` | Physical usage across all scoped runs, all kinds | `usage`, `executions` | Sums of requests, ms, bytes, launches, runs, retries, captures | — | `FILTERED` | `status`, `page` | Actual consumption is physical and includes preview/derived | Consumption card actual time; network balance separately |
| `consumption.network` | Workspace HTTP/API request quota balance | `workspace_budget`, queue network budget | Used and pending requests | Limit | `PERIOD_GLOBAL` | all filters | Quotas are workspace-global for the period | Network balance card (HTTP/API) |
| `consumption.runs` | Workspace run quota used and limit | `workspace_budget` | Used runs | Limit | `PERIOD_GLOBAL` | all filters | Quotas must not appear exclusive to a filtered monitor | Run budget line |
| `consumption.ms` | Workspace time budget used, reserved, available | `workspace_budget` | Used and pending ms | Limit | `PERIOD_GLOBAL` | all filters | Same | Time budget lines |
| `consumption.forecast` | Forecast from the current schedule | Schedule forecast | Estimated runs and ms | — | `PERIOD_GLOBAL` | all filters | Forecast is workspace schedule-wide | Forecast time line |
| `consumption.estimated.cost` | Estimated cost from configured rates and forecast runs | `consumption.forecast`, rates | `per_run * runs + per_thousand * runs / 1000` | — | `NOT_APPLICABLE` | all filters | Estimates are not invoiced and not a measurement | Estimated cost line with "not invoiced" hint |

## Frontend semantics

- The headline grid shows `success`, `availability`, `coverage`, `average`
  with `p95`, `measured`, active stores with active
  journeys, open incidents and physical browser seconds with mean queue time.
  `total` includes every scoped kind; success divides by `measured`, while
  availability uses only the scheduled subset of those measurements.
- When a store, journey or engine filter is active, all `FILTERED` metrics
  recompute over that selection. `WORKSPACE_GLOBAL`, `PERIOD_GLOBAL` and
  `INFRASTRUCTURE_GLOBAL` values keep their workspace meaning. Quotas and
  network balances are always labeled as workspace budgets, never as the
  selected monitor's usage.
- Selecting `BROWSER`, `HTTP`, `API` or `HYBRID` selects logical runs by their
  own execution engine. A hybrid run appears once under `HYBRID` and contributes its
  physical browser, HTTP and API consumption to the engine row and actuals.
- The monitoring panels show lag percentiles (P50/P95/P99), queue snapshot and
  claims, leases, omissions, internal and site reliability, indicators,
  reservations and per-engine dimensions. Run breakdown tables show physical
  consumed time separate from reserved estimates.
- The incidents card and list show open incidents first, then recent resolved
  incidents. Open counts come from scoped/global counts, not from the 250-row
  list, so presentation limits never change totals.
- All percentages and timings render "no data" when the API returns `null`.
  The frontend never substitutes 100 or 0 for an unmeasured value.
