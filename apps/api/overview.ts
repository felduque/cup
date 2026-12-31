import { z } from "zod";
import type { Tx } from "../../packages/database/index.ts";
import { verified } from "../../packages/database/queue.ts";
import { readModels } from "./monitoring.ts";
const filters = z.object({
	days: z.coerce
		.number()
		.pipe(z.union([z.literal(1), z.literal(7), z.literal(30)]))
		.default(1),
	store: z.uuid().optional(),
	journey: z.uuid().optional(),
	engine:z.enum(["BROWSER","HTTP","API","HYBRID"]).optional(),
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
	"e.id,e.store_id,e.journey_id,e.revision,e.kind,e.status,e.queued_at,e.started_at,e.finished_at,e.duration_ms,e.error,e.step_id,e.message,e.attempts,e.device,e.browser,e.engine,e.parent_id,e.root_id,e.correlation,e.trigger_reason";
export async function overview(c: Tx, w: string, query: unknown, role: string) {
	const f = filters.parse(query);
	const params = [w, f.days, f.store, f.journey, f.status,f.engine];
	const metricParams = [w, f.days, f.store, f.journey, f.engine];
	const scoped = `from executions e where e.workspace_id=$1 and e.queued_at>=now()-make_interval(days=>$2::int)
    and e.queued_at<=now() and ($3::uuid is null or e.store_id=$3) and ($4::uuid is null or e.journey_id=$4) and ($5::text is null or e.status=$5) and ($6::text is null or e.engine=$6)`;
	// Status and page belong to the paginated list; logical filters scope
	// headline metrics, monitoring and physical actuals.
	const metricScoped = `from executions e where e.workspace_id=$1 and e.queued_at>=now()-make_interval(days=>$2::int)
    and e.queued_at<=now() and ($3::uuid is null or e.store_id=$3) and ($4::uuid is null or e.journey_id=$4) and ($5::text is null or e.engine=$5)`;
	const list = async (sql: string) => (await c.query(sql, [w])).rows;
	const workspace = (await list("select * from workspaces where id=$1"))[0];
	const stores =
		await list(`select s.*,coalesce((select json_agg(json_build_object('id',id,'origin',origin,'kind',kind,
    'token',token,'verified',coalesce(${verified},false))) from domains where store_id=s.id),'[]') domains
    from stores s where s.workspace_id=$1 and not archived order by name`);
	const journeys =
		await list(`select j.*,v.definition,v.confirmations,p.minutes,p.next_at from journeys j join stores s on s.id=j.store_id
    join versions v on v.journey_id=j.id and v.revision=j.revision left join schedules p on p.journey_id=j.id
    where j.workspace_id=$1 and not s.archived order by j.name`);
	const runs = (
		await c.query(
			`select ${runFields} ${scoped} order by queued_at desc,id limit 25 offset $7`,
			[...params, (f.page - 1) * 25],
		)
	).rows;
	// Open incidents ignore the time window and presentation limit. Resolved
	// incidents remain while their interval overlaps the requested window.
	// Engine scope follows the incident's originating (first) run.
	const incidentRow = (
		await c.query(
			`with origin as (
      select incidents.*,
        (select e.engine from events ev join executions e on e.id=ev.run_id
         where ev.incident_id=incidents.id and ev.run_id is not null
         order by ev.at,ev.id limit 1) engine
      from incidents where workspace_id=$1 and status not in ('SUSPECT','DISMISSED')
    ), scoped as (
      select * from origin where ($3::uuid is null or store_id=$3)
        and ($4::uuid is null or journey_id=$4) and ($5::text is null or engine=$5)
    ), listed as (
      select * from scoped
      where status in ('OPEN','RECOVERING')
        or (resolved_at is not null and resolved_at>=now()-make_interval(days=>$2::int) and first_at<=now())
      order by (status in ('OPEN','RECOVERING')) desc,first_at desc,id desc limit 250
    )
    select
      (select coalesce(json_agg(json_build_object(
        'id',id,'workspace_id',workspace_id,'store_id',store_id,'journey_id',journey_id,
        'status',status,'first_at',first_at,'last_at',last_at,'resolved_at',resolved_at,
        'occurrences',occurrences,'successes',successes,'step_id',step_id,'error',error,'ack_at',ack_at
      ) order by (status in ('OPEN','RECOVERING')) desc,first_at desc,id desc),'[]'::json) from listed) incidents,
      (select count(*)::int from scoped where status in ('OPEN','RECOVERING')) open_incidents,
      (select count(*)::int from origin where status in ('OPEN','RECOVERING')) workspace_open_incidents`,
			metricParams,
		)
	).rows[0];
	const incidents = incidentRow.incidents;
	const channels = await list(
		"select id,kind,target from channels where workspace_id=$1",
	);
	const deliveries =
		await list(`select d.id,d.kind,d.status,d.created_at,d.attempts,d.channel_id from deliveries d
    join channels c on c.id=d.channel_id where c.workspace_id=$1 order by d.created_at desc limit 100`);
	const secrets = await list(
		"select id,name,origin from secrets where workspace_id=$1",
	);
	const members =
		role === "OWNER"
			? await list(
					'select email,role from members m join "user" u on u.id=m.user_id where workspace_id=$1',
				)
			: [];
	const metrics = (
		await c.query(
			`with selected as (select e.id,e.journey_id,e.status,e.duration_ms,e.queued_at,e.kind,
    status in ('PASSED','FAILED','TIMED_OUT') and kind not in ('PREVIEW','DERIVED') measured,
    kind='SCHEDULED' scheduled ${metricScoped})
    select count(*)::int total,
    count(*) filter(where measured)::int measured,
    (100*avg((status='PASSED')::int) filter(where measured))::float success,
    (100*avg((status='PASSED')::int) filter(where measured and scheduled))::float availability,
    (avg(duration_ms) filter(where measured))::float average,
    percentile_cont(0.95) within group(order by duration_ms) filter(where measured) p95,
    coalesce(sum(browser_ms),0)::float/1000 browser_seconds,coalesce(avg(queue_ms),0)::float queue_ms,
    coalesce(sum(retries),0)::int retries,coalesce(sum(bytes),0)::float bytes,coalesce(sum(captures),0)::int captures,
    (select json_agg(t order by at) from (select date_trunc(case when $2::int=1 then 'hour' else 'day' end,queued_at,'UTC') as at,
     count(*) total,count(*) filter(where status<>'PASSED') failed from selected where measured group by 1) t) series,
    (select json_agg(x) from (select j.name,count(*) failed from selected e join journeys j on j.id=e.journey_id
     where measured and e.status<>'PASSED' group by j.id order by failed desc limit 5) x) worst
    from selected left join usage on run_id=id`,
			metricParams,
		)
	).rows[0];
	// Coverage follows intended time, not execution filters or queue admission.
	// The requested window clips compact missed ranges without expanding them.
	const { monitoring, consumption } = await readModels(c, w, {
		days: f.days,
		store: f.store,
		journey: f.journey,
		engine: f.engine,
	});
	metrics.coverage = monitoring.coverage;
	metrics.series ??= [];
	metrics.worst ??= [];
	metrics.active_stores = stores.filter((s) => s.active).length;
	metrics.active_journeys = journeys.filter(
		(j) => j.active && stores.some((s) => s.id === j.store_id && s.active),
	).length;
	metrics.open_incidents = incidentRow.open_incidents;
	metrics.workspace_open_incidents = incidentRow.workspace_open_incidents;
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
		monitoring,
		consumption,
	};
}
