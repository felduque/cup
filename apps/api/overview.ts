import { z } from "zod";
import type { Tx } from "../../packages/database/index.ts";
import { verified } from "../../packages/database/queue.ts";
const filters = z.object({
	days: z.coerce
		.number()
		.pipe(z.union([z.literal(1), z.literal(7), z.literal(30)]))
		.default(1),
	store: z.uuid().optional(),
	journey: z.uuid().optional(),
	status: z
		.enum([
			"QUEUED",
			"RUNNING",
			"CANCELLED",
			"FAILED",
			"PASSED",
			"INFRA_ERROR",
			"TIMED_OUT",
		])
		.optional(),
	page: z.coerce.number().int().min(1).max(100000).default(1),
});
export const runFields =
	"e.id,e.store_id,e.journey_id,e.revision,e.kind,e.status,e.queued_at,e.started_at,e.finished_at,e.duration_ms,e.error,e.step_id,e.message,e.attempts,e.device,e.browser";
export async function overview(c: Tx, w: string, query: unknown, role: string) {
	const f = filters.parse(query);
	const params = [w, f.days, f.store, f.journey, f.status];
	const scoped = `from executions e where e.workspace_id=$1 and e.queued_at>=now()-make_interval(days=>$2::int)
    and ($3::uuid is null or e.store_id=$3) and ($4::uuid is null or e.journey_id=$4) and ($5::text is null or e.status=$5)`;
	const list = async (sql: string) => (await c.query(sql, [w])).rows;
	const workspace = (await list("select * from workspaces where id=$1"))[0];
	const stores =
		await list(`select s.*,coalesce((select json_agg(json_build_object('id',id,'origin',origin,'kind',kind,
    'token',token,'verified',coalesce(${verified},false))) from domains where store_id=s.id),'[]') domains
    from stores s where s.workspace_id=$1 and not archived order by name`);
	const journeys =
		await list(`select j.*,v.definition,p.minutes,p.next_at from journeys j join stores s on s.id=j.store_id
    join versions v on v.journey_id=j.id and v.revision=j.revision left join schedules p on p.journey_id=j.id
    where j.workspace_id=$1 and not s.archived order by j.name`);
	const runs = (
		await c.query(
			`select ${runFields} ${scoped} order by queued_at desc,id limit 25 offset $6`,
			[...params, (f.page - 1) * 25],
		)
	).rows;
	const incidents = await list(
		"select * from incidents where workspace_id=$1 and status not in ('SUSPECT','DISMISSED') order by first_at desc limit 250",
	);
	const channels = await list(
		"select id,kind,target from channels where workspace_id=$1",
	);
	const deliveries =
		await list(`select d.id,d.kind,d.status,d.created_at,d.attempts,d.channel_id from deliveries d
    join channels c on c.id=d.channel_id where c.workspace_id=$1 order by d.created_at desc limit 100`);
	const secrets = await list(
		"select id,name from secrets where workspace_id=$1",
	);
	const members =
		role === "OWNER"
			? await list(
					'select email,role from members m join "user" u on u.id=m.user_id where workspace_id=$1',
				)
			: [];
	const metrics = (
		await c.query(
			`with selected as (select e.*,
    status in ('PASSED','FAILED','TIMED_OUT') and kind<>'PREVIEW' measured,kind='SCHEDULED' scheduled ${scoped})
    select count(*)::int total,
    (100*avg((status='PASSED')::int) filter(where measured))::float success,
    (100*avg((status='PASSED')::int) filter(where measured and scheduled))::float availability,
    (avg(duration_ms) filter(where measured))::float average,
    percentile_cont(0.95) within group(order by duration_ms) filter(where measured) p95,
    coalesce(sum(browser_ms),0)::float/1000 browser_seconds,coalesce(avg(queue_ms),0)::float queue_ms,
    coalesce(sum(retries),0)::int retries,coalesce(sum(bytes),0)::float bytes,coalesce(sum(captures),0)::int captures,
    (select json_agg(t order by at) from (select date_trunc(case when $2::int=1 then 'hour' else 'day' end,queued_at) as at,
     count(*) total,count(*) filter(where status<>'PASSED') failed from selected where measured group by 1) t) series,
    (select json_agg(x) from (select j.name,count(*) failed from selected e join journeys j on j.id=e.journey_id
     where measured and e.status<>'PASSED' group by j.id order by failed desc limit 5) x) worst
    from selected left join usage on run_id=id`,
			params,
		)
	).rows[0];
	// Coverage follows intended time, not execution filters or queue admission.
	// Clip compact missed ranges to the requested window without expanding them.
	const coverage = (
		await c.query(
			`with intent as (
		select o.reason,e.status, o.slot_count-greatest(0,ceil(extract(epoch from
			(now()-make_interval(days=>$2::int)-o.intended_at))/(60*o.minutes))) slots
		from occurrences o join journeys j on j.id=o.journey_id
		left join executions e on e.id=o.execution_id
		where o.workspace_id=$1 and ($3::uuid is null or j.store_id=$3)
			and ($4::uuid is null or j.id=$4) and o.intended_at<=now()
			and o.intended_at+make_interval(mins=>(o.slot_count-1)*o.minutes)>=now()-make_interval(days=>$2::int))
		select (100.0*count(*) filter(where status in ('PASSED','FAILED','TIMED_OUT'))
			/nullif(sum(slots),0))::float coverage from intent`,
			params.slice(0, 4),
		)
	).rows[0];
	metrics.coverage = coverage.coverage;
	metrics.series ??= [];
	metrics.worst ??= [];
	metrics.active_stores = stores.filter((s) => s.active).length;
	metrics.active_journeys = journeys.filter(
		(j) => j.active && stores.some((s) => s.id === j.store_id && s.active),
	).length;
	metrics.open_incidents = incidents.filter((i) => !i.resolved_at).length;
	return {
		workspace,
		stores,
		journeys,
		runs,
		incidents,
		channels,
		deliveries,
		secrets,
		members,
		metrics,
	};
}
