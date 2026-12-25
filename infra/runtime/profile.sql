-- Operator only. Pair with execution.profile by execution; do not export IDs.
select e.id as execution,
       extract(epoch from e.queued_at - o.intended_at) * 1000 as scheduling_ms,
       extract(epoch from e.started_at - e.queued_at) * 1000 as queue_ms,
       extract(epoch from e.finished_at - e.started_at) * 1000 as execution_ms,
       extract(epoch from e.finished_at - coalesce(o.intended_at, e.queued_at)) * 1000 as end_to_end_ms
from executions e
left join occurrences o on o.execution_id = e.id
where e.queued_at >= now() - interval '1 hour' and e.finished_at is not null
order by e.queued_at, e.id;
