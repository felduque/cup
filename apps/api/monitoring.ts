import { z } from "zod";
import type { Tx } from "../../packages/database/index.ts";
import { forecast,networkBudget } from "../../packages/database/queue.ts";

export type Scope = { days: number; store?: string; journey?: string; engine?: string };

// Slot ranges clipped to the requested window on both edges. Shared by
// coverage, omissions and indicators so intent is counted once, the same way,
// in every read model. Engine attribution uses the immutable revision recorded
// on the occurrence, never the journey's current revision.
const intent = `intent as (
		select o.reason,e.status,
		greatest(0,least(o.slot_count-1,floor(extract(epoch from (now()-o.intended_at))/(60*o.minutes)))::int
			-greatest(0,ceil(extract(epoch from (now()-make_interval(days=>$2::int)-o.intended_at))/(60*o.minutes)))::int+1)::int slots
		from occurrences o join journeys j on j.id=o.journey_id
		left join versions v on v.journey_id=o.journey_id and v.revision=o.revision
		left join executions e on e.id=o.execution_id and e.kind not in ('PREVIEW','DERIVED')
		where o.workspace_id=$1 and ($3::uuid is null or j.store_id=$3)
			and ($4::uuid is null or j.id=$4)
			and ($5::text is null or coalesce(v.definition#>>'{task,engine}','BROWSER')=$5)
			and o.intended_at<=now()
			and o.intended_at+make_interval(mins=>(o.slot_count-1)*o.minutes)>=now()-make_interval(days=>$2::int))`;

const limits = z.object({
	coverage: z.coerce.number().min(0).max(100).default(95),
	lagP95: z.coerce.number().min(1).default(60_000),
	queueDepth: z.coerce.number().min(0).default(50),
	infrastructure: z.coerce.number().min(0).max(100).default(1),
	expiredLeases: z.coerce.number().min(0).default(0),
});
const rates = z.object({
	currency: z.string().trim().min(1).max(8).default("USD"),
	perRun: z.coerce.number().min(0).max(10_000).nullish(),
	perThousand: z.coerce.number().min(0).max(1_000_000).nullish(),
});

// Configuration is read per request so a local deployment can change it without
// touching the schedule or the stored runs. Invalid values fall back to defaults.
export function thresholds() {
	const parsed = limits.safeParse({
		coverage: process.env.CRP_THRESHOLD_COVERAGE,
		lagP95: process.env.CRP_THRESHOLD_LAG_P95_MS,
		queueDepth: process.env.CRP_THRESHOLD_QUEUE_DEPTH,
		infrastructure: process.env.CRP_THRESHOLD_INFRA_RATE,
		expiredLeases: process.env.CRP_THRESHOLD_EXPIRED_LEASES,
	});
	const value = parsed.success ? parsed.data : limits.parse({});
	return {
		coverage: value.coverage,
		lag_p95_ms: value.lagP95,
		queue_depth: value.queueDepth,
		infrastructure_rate: value.infrastructure,
		expired_leases: value.expiredLeases,
		basis: "indicator" as const,
	};
}

export function unitRates() {
	const parsed = rates.safeParse({
		currency: process.env.CRP_RATE_CURRENCY,
		perRun: process.env.CRP_RATE_RUN,
		perThousand: process.env.CRP_RATE_THOUSAND,
	});
	const value = parsed.success ? parsed.data : rates.parse({});
	return {
		currency: value.currency,
		per_run: value.perRun ?? null,
		per_thousand: value.perThousand ?? null,
		basis: "estimated" as const,
		invoiced: false as const,
	};
}

const number = (value: unknown) => Number(value);
const count = (value: unknown) => Number(value ?? 0);
const steps = `(select coalesce(sum(jsonb_array_length(a.steps)),0)::int from attempts a where a.run_id=e.id)`;

export async function readModels(c: Tx, w: string, scope: Scope) {
	const p = [w, scope.days, scope.store ?? null, scope.journey ?? null, scope.engine ?? null];
	const onRuns = `e.workspace_id=$1 and e.queued_at>=now()-make_interval(days=>$2)
		and e.queued_at<=now()
		and ($3::uuid is null or e.store_id=$3) and ($4::uuid is null or e.journey_id=$4)
		and ($5::text is null or e.engine=$5)`;
	const onIntent = `o.workspace_id=$1 and o.intended_at>=now()-make_interval(days=>$2)
		and o.intended_at<=now()
		and ($3::uuid is null or j.store_id=$3) and ($4::uuid is null or j.id=$4)
		and ($5::text is null or coalesce(v.definition#>>'{task,engine}','BROWSER')=$5)`;
	const rows = async (sql: string) => (await c.query(sql, p)).rows;

	const lag = (
		await rows(`select count(*)::int samples,
		percentile_cont(0.5) within group(order by lag) p50,
		percentile_cont(0.95) within group(order by lag) p95,
		percentile_cont(0.99) within group(order by lag) p99
		from (select extract(epoch from (e.started_at-o.intended_at))::float8*1000 lag
			from occurrences o join journeys j on j.id=o.journey_id
			left join versions v on v.journey_id=o.journey_id and v.revision=o.revision
			join executions e on e.id=o.execution_id
			where ${onIntent} and e.started_at is not null
				and e.kind not in ('PREVIEW','DERIVED')) t`)
	)[0];
	const queue = (
		await rows(`select
		count(*) filter(where e.status='QUEUED' and e.queued_at<=now())::int depth,
		(max(extract(epoch from now()-e.queued_at)) filter(where e.status='QUEUED' and e.queued_at<=now()))::float8*1000 oldest,
		count(*) filter(where e.started_at>=now()-make_interval(days=>$2) and e.started_at<=now())::int claims,
		(percentile_cont(0.5) within group(order by e.acquisition_ms)
			filter(where e.acquisition_ms is not null and e.started_at>=now()-make_interval(days=>$2)
				and e.started_at<=now()))::float8 p50,
		(percentile_cont(0.95) within group(order by e.acquisition_ms)
			filter(where e.acquisition_ms is not null and e.started_at>=now()-make_interval(days=>$2)
				and e.started_at<=now()))::float8 p95,
		count(*) filter(where e.lease_expired and e.finished_at>=now()-make_interval(days=>$2)
			and e.finished_at<=now())::int expired
		from executions e where e.workspace_id=$1
			and ($3::uuid is null or e.store_id=$3) and ($4::uuid is null or e.journey_id=$4)
			and ($5::text is null or e.engine=$5)`)
	)[0];
	const reliability = (
		await rows(`select
		count(*) filter(where e.status in ('PASSED','FAILED','TIMED_OUT','INFRA_ERROR'))::int terminal,
		count(*) filter(where e.status='INFRA_ERROR')::int infrastructure,
		(100.0*count(*) filter(where e.status='PASSED' and e.kind='SCHEDULED'))
			/nullif(count(*) filter(where e.status in ('PASSED','FAILED','TIMED_OUT') and e.kind='SCHEDULED'),0) site
		from executions e where ${onRuns} and e.kind not in ('PREVIEW','DERIVED')`)
	)[0];
	const coverage = (
		await rows(`with ${intent}
		select (100.0*count(*) filter(where status in ('PASSED','FAILED','TIMED_OUT'))
			/nullif(sum(slots),0))::float coverage from intent`)
	)[0];
	const reasons = await rows(`with ${intent}
		select reason,count(*)::int occurrences,sum(slots)::int slots from intent
		where reason is not null and slots>0 group by reason order by slots desc,reason limit 8`);
	const reservations = (
		await c.query(`select b.*,n.* from workspace_budget b join (${networkBudget}) n on b.workspace_id=n.id where b.workspace_id=$1`, [w])
	).rows[0];
	const requestBalance=(key:"http"|"api")=>{
		const limit=count(reservations[`${key}_limit`]);
		const used=count(reservations[`used_${key}`]);
		const reserved=count(reservations[`pending_${key}`]);
		return {limit,used,reserved,available:Math.max(0,limit-used-reserved)};
	};

	// One scoped scan. The empty grouping set includes runs without usage;
	// actual consumption counts only usage rows. Resolve names after ranking.
	const totals = await rows(`with grouped as (
		select e.store_id,e.journey_id,e.engine engine_group,count(*)::int runs,
			case when min(e.engine)=max(e.engine) then min(e.engine) when count(*)>0 then 'MIXED' end engine,
			percentile_cont(0.95) within group(order by e.duration_ms) p95_ms,
			coalesce(sum(u.http_requests),0)::float http_requests,coalesce(sum(u.api_requests),0)::float api_requests,
			coalesce(sum(u.http_ms),0)::float http_ms,coalesce(sum(u.api_ms),0)::float api_ms,
			coalesce(sum(u.transfer_bytes),0)::float transfer_bytes,coalesce(sum(u.browser_launches),0)::float browser_launches,
			coalesce(sum(u.browser_ms),0)::float consumed_ms,
			coalesce(sum(e.reserved_ms),0)::float reserved_ms,coalesce(avg(u.queue_ms),0)::float queue_ms,
			coalesce(avg(e.duration_ms),0)::float duration_ms,coalesce(sum(d.total),0)::int steps,
			coalesce(sum(e.attempts),0)::int attempts,coalesce(sum(u.bytes),0)::float bytes,
			coalesce(avg(e.acquisition_ms),0)::float acquisition_ms,coalesce(max(e.browser),'Chromium') browser,
			count(u.run_id)::int used_runs,coalesce(sum(u.queue_ms),0)::float queued_ms,
			coalesce(sum(u.retries),0)::int retries,coalesce(sum(u.captures),0)::int captures
		from executions e left join usage u on u.run_id=e.id
		left join dashboard_steps d on d.run_id=e.id where ${onRuns}
		group by grouping sets ((e.store_id),(e.journey_id),(e.engine),())
	), ranked as (
		select *,row_number() over (partition by store_id is null,journey_id is null,engine_group is null
			order by runs desc,store_id,journey_id,engine_group) position from grouped
	)
	select r.*,coalesce(s.name,j.name) name from ranked r
	left join stores s on s.id=r.store_id and s.workspace_id=$1
	left join journeys j on j.id=r.journey_id and j.workspace_id=$1
	where position<=10 order by position`);
	const stores = [];
	const engines=[];
	const journeys = [];
	let workspace: Record<string, unknown> | undefined;
	let actual: Record<string, unknown> | undefined;
	for (const row of totals) {
		const { store_id, journey_id,engine_group, name, position: _position,
			used_runs, queued_ms, retries, captures, ...metrics } = row;
		if(engine_group) engines.push(metrics);
		else if (store_id) stores.push({ id: store_id, name, ...metrics });
		else if (journey_id) journeys.push({ id: journey_id, name, ...metrics });
		else {
			workspace = metrics;
			actual = { runs: used_runs, browser_ms: metrics.consumed_ms,
				queue_ms: queued_ms, retries, bytes: metrics.bytes, captures };
		}
	}
	if (!workspace || !actual) throw Error("Missing workspace aggregate");
	const runs = await rows(`select e.id,e.store_id,e.journey_id,e.kind,e.status,e.browser,e.engine,e.queued_at,
		u.http_requests,u.api_requests,u.transfer_bytes,u.browser_launches,u.http_ms,u.api_ms,
		e.duration_ms,e.attempts,e.acquisition_ms,e.reserved_ms,coalesce(u.browser_ms,0)::int consumed_ms,
		coalesce(u.queue_ms,0)::int queue_ms,coalesce(u.bytes,0)::int bytes,${steps} steps
		from executions e left join usage u on u.run_id=e.id where ${onRuns}
		order by e.queued_at desc,e.id limit 20`);

	const expected = await forecast(c, w);
	const rate = unitRates();
	const estimatedCost =
		rate.per_run === null && rate.per_thousand === null
			? null
			: (rate.per_run ?? 0) * expected.runs +
				(rate.per_thousand ?? 0) * (expected.runs / 1000);

	const infrastructureRate =
		count(reliability.terminal) === 0
			? null
			: (100 * count(reliability.infrastructure)) / count(reliability.terminal);
	const internal = infrastructureRate === null ? null : 100 - infrastructureRate;
	const site = reliability.site === null ? null : number(reliability.site);
	const limit = thresholds();
	const byReason = (keys: string[]) =>
		reasons
			.filter((row) => keys.includes(row.reason))
			.reduce((total, row) => total + count(row.slots), 0);
	const coverageValue =
		coverage.coverage === null ? null : number(coverage.coverage);

	return {
		monitoring: {
			coverage: coverageValue,
			lag: {
				samples: count(lag.samples),
				p50: lag.p50 === null ? null : number(lag.p50),
				p95: lag.p95 === null ? null : number(lag.p95),
				p99: lag.p99 === null ? null : number(lag.p99),
			},
			queue: {
				depth: count(queue.depth),
				oldest_ms: queue.oldest === null ? null : number(queue.oldest),
				claims: count(queue.claims),
				claimed_per_hour: count(queue.claims) / (scope.days * 24),
				claim_ms: {
					p50: queue.p50 === null ? null : number(queue.p50),
					p95: queue.p95 === null ? null : number(queue.p95),
				},
			},
			leases: { expired: count(queue.expired) },
			omissions: {
				missed: byReason(["MISSED"]),
				denied: byReason(["QUOTA_EXCEEDED", "CAPACITY_EXCEEDED", "OVERLAP"]),
				invalid_configuration: byReason(["INVALID_CONFIGURATION"]),
				other: byReason(["MAINTENANCE", "VERIFICATION_EXPIRED", "SKIPPED"]),
				reasons: reasons.map((row) => ({
					reason: row.reason,
					occurrences: count(row.occurrences),
					slots: count(row.slots),
				})),
			},
			reservations: {
				pending: count(reservations.pending_count),
				reserved_ms: count(reservations.pending_ms),
				consumed_ms: count(reservations.used_ms),
			},
			reliability: {
				terminal: count(reliability.terminal),
				infrastructure: count(reliability.infrastructure),
				internal,
				site,
			},
			thresholds: limit,
			indicators: [
				{
					key: "coverage",
					value: coverageValue,
					threshold: limit.coverage,
					ok: coverageValue === null ? null : coverageValue >= limit.coverage,
				},
				{
					key: "lag_p95",
					value: lag.p95 === null ? null : number(lag.p95),
					threshold: limit.lag_p95_ms,
					ok: lag.p95 === null ? null : number(lag.p95) <= limit.lag_p95_ms,
				},
				{
					key: "queue_depth",
					value: count(queue.depth),
					threshold: limit.queue_depth,
					ok: count(queue.depth) <= limit.queue_depth,
				},
				{
					key: "infrastructure",
					value: infrastructureRate,
					threshold: limit.infrastructure_rate,
					ok:
						infrastructureRate === null
							? null
							: infrastructureRate <= limit.infrastructure_rate,
				},
				{
					key: "expired_leases",
					value: count(queue.expired),
					threshold: limit.expired_leases,
					ok: count(queue.expired) <= limit.expired_leases,
				},
			],
			dimensions: {
				runs,engines,
				stores,
				journeys,
				workspace,
			},
		},
		consumption: {
			network:{HTTP:requestBalance("http"),API:requestBalance("api")},
			period_hours: count(reservations.period_hours),
			warning: expected.warning,
			forecast: {
				runs: expected.runs,
				estimated_ms: expected.estimatedMs,
				period_hours: expected.periodHours,
			},
			runs: {
				limit: count(reservations.run_limit),
				used: count(reservations.used_runs),
				available: Math.max(
					0,
					count(reservations.run_limit) - count(reservations.used_runs),
				),
			},
			ms: {
				limit: count(reservations.limit_ms),
				used: count(reservations.used_ms),
				reserved: count(reservations.pending_ms),
				available: Math.max(
					0,
					count(reservations.limit_ms) -
						count(reservations.used_ms) -
						count(reservations.pending_ms),
				),
			},
			actual: {
				http_requests:count(workspace.http_requests),api_requests:count(workspace.api_requests),
				http_ms:count(workspace.http_ms),api_ms:count(workspace.api_ms),
				transfer_bytes:count(workspace.transfer_bytes),browser_launches:count(workspace.browser_launches),
				runs: count(actual.runs),
				browser_ms: count(actual.browser_ms),
				queue_ms: count(actual.queue_ms),
				retries: count(actual.retries),
				bytes: count(actual.bytes),
				captures: count(actual.captures),
			},
			rates: rate,
			estimated: {
				runs: expected.runs,
				browser_ms: expected.estimatedMs,
				cost: estimatedCost,
			},
		},
	};
}
