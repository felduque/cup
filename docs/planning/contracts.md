# HTTP contract (same origin, JSON, v1)

### Multi-engine extensions

Journey writes accept `definition` v1 or v2 and optional `confirmations` as
defined in `packages/contracts/monitor.ts`. `until` for Hybrid is a one-based
segment number encoded as a string. API credentials use `POST /secrets` with
an additional `storeId` for a verified HTTPS store. `GET /runs/:id` adds
`usage` and `related`. Confirmation outcomes annotate the originating incident
without counting as a new failure or recovery. Maintenance suppresses new
derived work. No derived run adds an intended schedule occurrence.

`GET /overview?engine=HTTP|API|BROWSER|HYBRID` filters paginated runs and
headline execution metrics. Coverage still measures schedule intent.
`monitoring.dimensions.engines` compares logical engine groups with separate
`p95_ms` values, ordered by descending run count then engine name. The
workspace `engine` is the sole engine, `MIXED` for several or `null` for no
runs. `consumption.actual` adds `http_requests`, `api_requests`,
`http_ms`, `api_ms`, `transfer_bytes` (network bodies, distinct from artifact
bytes) and `browser_launches` (successful local launches or isolated browser
connections, not failed startup attempts). Hybrid contributes one run and the
sum of its executed leaves. Historical rows pre-dating metering lack launch
observations. `consumption.network.HTTP` and `.API` expose `limit`, `used`,
`reserved`, `available` for the workspace billing period, not the rolling
dashboard window. Live reservations exclude hops already charged on retries.

Use camelCase input as below, snake_case rows as returned by PostgreSQL, UUID id strings, ISO dates, `{error:string}` on failure. POST returns `{id}` or `{ok:true}` unless noted. Use `packages/contracts/index.ts` as the definition contract (role value is role, name is accessible name; condition means wait for contained text; http is latest document status; url contains value; scroll by pixels; fill takes only secretId).

- Better Auth `/api/auth/` endpoints `sign-up/email` (name,email,password), `sign-in/email`, `sign-out`, `request-password-reset` (email,redirectTo), `reset-password` (token,newPassword), `update-user` (name). Reset link redirects to `/?token=...`.
- GET `/api/me` → `{user:{id,name,email},workspaces:[{id,name,role}]}` or 401. POST `/api/workspaces` `{name}`. Everything below relative to `/api/w/:workspaceId`. OWNER manages settings/members, ADMIN and OWNER write, VIEWER reads.
- GET `/overview?days=1|7|30&store=UUID&journey=UUID&engine=BROWSER|HTTP|API|HYBRID&status=PASSED&page=1` (filters optional; 25 runs/page). `days`, `store`, `journey` and `engine` scope the run list, headline metrics, monitoring and physical `consumption.actual`; `status` and `page` apply to the run list only. Window bounds are explicit: runs use `now()-days <= queued_at <= now()`, intent uses intended times inside the same rolling window. Returns `{workspace,stores,journeys,runs,incidents,channels,deliveries,secrets,members,metrics,monitoring,consumption}`. Workspace: id,name,failures,recoveries,concurrency,min_minutes,mute_until,maintenance_start,maintenance_end. POST `/settings` `{name,failures,recoveries,concurrency,minMinutes,muteUntil,maintenanceStart,maintenanceEnd}` (ISO or null). POST `/members` `{email,role:'ADMIN'|'VIEWER'}`. Members: email,role.
- Stores: id,name,url,timezone,environment,active,domains:[{id,origin,kind,token,verified}]. POST `/stores` or `/stores/:id` `{name,url,timezone,environment:'production'|'staging',active,origins:string[],assets:string[]}` (additional exact HTTPS origins; primary automatic). POST `/stores/:id/archive`, `/domains/:id/verify` (DNS TXT `_crp.<hostname>` = token). Local test fixture only `http://127.0.0.1:4319` in staging; local verification via file.
- Journeys: id,store_id,name,description,active,minutes,revision,definition,next_at. POST `/journeys` or `/journeys/:id` `{storeId,name,description,active,minutes:number|null,definition}`. POST `/journeys/:id/run` `{until?:stepId}` → `{id}`. POST `/secrets` `{name,value}`; list id,name.
- Runs: id,store_id,journey_id,revision,kind,status,queued_at,started_at,finished_at,duration_ms,error,step_id,message,attempts (count),device. POST `/runs/:id/cancel`. GET `/runs/:id` → `{run,definition,attempts:[{number,status,duration_ms,error,steps,diagnostics}],artifacts:[{id,step_id,bytes}]}`. GET `/artifacts/:id` image/png. Step shape as Result.steps. Deep link `/#runs/:id`.
- Incidents: id,store_id,journey_id,status,first_at,last_at,resolved_at,occurrences,step_id,error,ack_at. GET `/incidents/:id` → `{incident,events:[{kind,at,run_id}]}`. POST `/incidents/:id/ack`. Deep link `/#incidents/:id`. The overview `incidents` list is scoped by `store`, `journey`, `engine` (engine follows the incident's originating run) and contains every open (`OPEN`/`RECOVERING`) incident plus resolved incidents whose interval overlaps the requested window, ordered open first then newest first, capped at 250. `SUSPECT` and `DISMISSED` are never listed.
- POST `/channels` `{kind:'SMTP'|'TELEGRAM'|'DISCORD',target,token?}`; list id,kind,target. SMTP takes an email; Telegram takes a chat ID and bot token. Discord takes the complete HTTPS `discord.com/api/webhooks/{id}/{token}` URL in `target` (also accepts `/api/v10/webhooks/`). No query, fragment, alternate host or redirect. Only the ID is returned for Discord; the secret is encrypted. POST `/channels/:id/test`. Deliveries: id,kind,status,created_at,attempts,channel_id.
- Metrics: total,measured,success,availability,coverage,average,p95,active_stores,active_journeys,open_incidents,workspace_open_incidents,series:[{at,total,failed}],worst:[{name,failed}],browser_seconds,queue_ms,retries,bytes,captures. Numbers; percentages 0–100 or null, timings ms. `total` counts every scoped run; `measured` counts terminal runs (`PASSED`/`FAILED`/`TIMED_OUT`) excluding `PREVIEW` and `DERIVED` kinds. Success = passed / measured runs, availability = passed / measured scheduled runs, coverage = measured terminal occurrences / clipped expected slots (both from the same `days` window). Exclude infra and cancellations from site results. `open_incidents` counts scoped `OPEN`/`RECOVERING` incidents regardless of the window or the 250-row list cap; `workspace_open_incidents`, `active_stores` and `active_journeys` are workspace-wide and ignore filters. Usage totals (`browser_seconds`, `queue_ms`, `retries`, `bytes`, `captures`) sum physical usage over every scoped run, including `PREVIEW` and `DERIVED`, independent of `status`. The run list and `incidents` list reflect `status`/`page` or the incident window respectively without altering metrics.

## Additive overview read models (MVP 1.1A)

`GET /overview` keeps every existing field and adds `monitoring` and `consumption` for the authenticated tenant. They reuse `days`, `store`, `journey` and `engine`; `status` and `page` still apply to the run list only. Logical execution scope (store, journey, engine) filters runs, monitoring, coverage occurrences and `consumption.actual`; engine attribution on occurrences uses the immutable journey revision recorded on the occurrence. Workspace-level fields (`metrics.active_stores`, `metrics.active_journeys`, `metrics.workspace_open_incidents`, `monitoring.reservations`, period quotas, network budgets and forecast) stay workspace-global. All amounts are per workspace, timings in milliseconds, percentages 0–100. A value with no measurements is `null`, never `100`. The metric-by-metric scope and exclusion matrix lives in `docs/architecture/metrics-semantics.md`.

| Field | Meaning |
|---|---|
| `monitoring.lag` | `samples`, `p50`, `p95`, `p99` of intended occurrence time to actual start, from recorded occurrences whose intended time lies in the window and whose execution is not `PREVIEW`/`DERIVED`. |
| `monitoring.queue` | `depth` (QUEUED), `oldest_ms`, `claims` started in range, `claimed_per_hour`, `claim_ms.{p50,p95}` from measured acquisition. |
| `monitoring.leases.expired` | Executions whose worker lease expired in range. |
| `monitoring.omissions` | `missed`, `denied` (quota, capacity, overlap), `invalid_configuration`, `other` (maintenance, verification, skipped) slots, plus `reasons:[{reason,occurrences,slots}]`. Slot ranges are clipped to the window like coverage. |
| `monitoring.reservations` | `pending`, `reserved_ms`, `consumed_ms` from `workspace_budget`. |
| `monitoring.reliability` | `terminal`, `infrastructure`, `internal` (terminal runs without infrastructure failure) and `site` (passed scheduled checks). `PREVIEW` and `DERIVED` runs are excluded from terminal and infrastructure counts. Internal reliability is distinct from site availability. |
| `monitoring.indicators` | `[{key,value,threshold,ok}]` for coverage, lag P95, queue depth, infrastructure rate and expired leases. `ok` is `null` while unmeasured. `thresholds.basis` is `indicator`: local guidance, not a service level agreement. |
| `monitoring.dimensions` | Per-run rows (20) and grouped `stores`, `journeys`, `engines`, `workspace` with `runs,browser,engine,queue_ms,duration_ms,attempts,steps,bytes,acquisition_ms,reserved_ms,consumed_ms`. Estimates (`reserved_ms`) stay separate from measured consumption (`consumed_ms`). |
| `consumption` | `period_hours`, `warning` from the schedule forecast, `forecast.{runs,estimated_ms,period_hours}`, `runs.{limit,used,available}`, `ms.{limit,used,reserved,available}`, `actual.{runs,browser_ms,queue_ms,retries,bytes,captures,http_requests,api_requests,http_ms,api_ms,transfer_bytes,browser_launches}`, `rates`, `estimated.{runs,browser_ms,cost}`. `actual` is physical usage over every scoped run (including `PREVIEW`/`DERIVED`); quota limits, `used` counters and forecasts remain workspace-global for the budget period. |

Configuration is environment-scoped and read per request; invalid values fall back to the documented defaults.

| Variable | Default | Effect |
|---|---|---|
| `CRP_THRESHOLD_COVERAGE` | `95` | Minimum coverage percentage indicator. |
| `CRP_THRESHOLD_LAG_P95_MS` | `60000` | Maximum lag P95 indicator. |
| `CRP_THRESHOLD_QUEUE_DEPTH` | `50` | Maximum queued executions indicator. |
| `CRP_THRESHOLD_INFRA_RATE` | `1` | Maximum infrastructure failure percentage indicator. |
| `CRP_THRESHOLD_EXPIRED_LEASES` | `0` | Maximum expired leases indicator. |
| `CRP_RATE_CURRENCY` | `USD` | Currency label for estimated unit rates. |
| `CRP_RATE_RUN` | unset | Estimated rate per run. |
| `CRP_RATE_THOUSAND` | unset | Estimated rate per 1,000 runs. |

`consumption.rates` always reports `basis:'estimated'` and `invoiced:false`. Estimates never stand in for billed costs, and raising a limit is not a capacity fix. Worker, fleet-slot and claim identity stay out of the payload: only the tenant's own runs and aggregates are returned.
