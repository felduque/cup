-- Private operator connection only; never expose through a workspace endpoint.
-- One row per workspace with recent completions. Supply an actual marginal
-- browser-hour price as a session setting, or leave it unset for NULL cost.
with windowed as (
  select e.workspace_id, e.status, e.finished_at, u.browser_ms, u.bytes,
         extract(epoch from e.queued_at - o.intended_at) * 1000 as lag_ms,
         extract(epoch from e.finished_at - e.started_at) * 1000 as claim_ms
  from executions e
  left join usage u on u.run_id=e.id
  left join occurrences o on o.execution_id=e.id
  where e.finished_at >= now() - interval '15 minutes'
), totals as (
  select workspace_id, count(*) as finished,
         count(*) filter (where finished_at >= now() - interval '1 minute') as throughput_per_minute,
         count(*) filter (where status='INFRA_ERROR') as infrastructure_errors,
         percentile_cont(.95) within group (order by lag_ms) as scheduling_lag_p95_ms,
         percentile_cont(.95) within group (order by claim_ms) as claimed_p95_ms,
         sum(bytes) as evidence_bytes, sum(browser_ms) as browser_ms,
         count(*) filter (where browser_ms is null) as missing_usage
  from windowed group by workspace_id
)
select totals.*,
       case when missing_usage=0 then
         browser_ms / 3600000.0 * nullif(current_setting('cup.browser_hour_usd',true),'')::numeric
       end as estimated_browser_usd
from totals order by workspace_id;
