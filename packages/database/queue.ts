import type { Job } from "../contracts/index.ts";
import {
	MonitorDefinition,
	browserSteps,
	tasksOf,
} from "../contracts/monitor.ts";
import { ensure, type Tx, fixture, open } from "./index.ts";

export const verified = "verified_at > now()-interval '30 days'";
// Network reservations include retries and redirects. Subtract already
// settled hops from live reservations so a retry never charges twice.
export const networkBudget = `select w.id,w.http_limit,w.api_limit,
	coalesce(sum(u.http_requests) filter(where e.queued_at>=p.start_at),0) used_http,
	coalesce(sum(u.api_requests) filter(where e.queued_at>=p.start_at),0) used_api,
	coalesce(sum(greatest(0,e.reserved_http-coalesce(u.http_requests,0))) filter(where e.status in ('QUEUED','RUNNING')),0) pending_http,
	coalesce(sum(greatest(0,e.reserved_api-coalesce(u.api_requests,0))) filter(where e.status in ('QUEUED','RUNNING')),0) pending_api
	from workspaces w cross join lateral (select date_bin(make_interval(hours=>w.period_hours),now(),timestamptz '1970-01-01') start_at) p
	left join executions e on e.workspace_id=w.id and (e.status in ('QUEUED','RUNNING') or e.queued_at>=p.start_at)
	left join usage u on u.run_id=e.id where w.id=$1 group by w.id`;
export async function forecast(c: Tx, workspace: string) {
	const row = (
		await c.query(
			`select w.daily_runs,w.daily_seconds,w.period_hours,w.estimate_ms,
		coalesce(sum(ceil(w.period_hours*60.0/p.minutes)) filter
		(where j.active and s.active and not s.archived),0)::bigint runs,
		coalesce(sum(ceil(w.period_hours*60.0/p.minutes)) filter
		(where j.active and s.active and not s.archived and
		(coalesce(v.definition#>>'{task,engine}','BROWSER')='BROWSER' or
		 exists(select from jsonb_array_elements(v.definition#>'{task,segments}') seg
		 where seg#>>'{task,engine}'='BROWSER' and seg->>'enabled' is distinct from 'false'))),0)::bigint browser_runs
		from workspaces w left join journeys j on j.workspace_id=w.id
		left join versions v on v.journey_id=j.id and v.revision=j.revision
		left join stores s on j.store_id=s.id left join schedules p on p.journey_id=j.id
		where w.id=$1 group by w.id`,
			[workspace],
		)
	).rows[0];
	const runs = Number(row.runs);
	const estimatedMs = Number(row.browser_runs) * row.estimate_ms;
	return {
		periodHours: row.period_hours,
		runs,
		estimatedMs,
		warning: runs > row.daily_runs || estimatedMs > row.daily_seconds * 1000,
	};
}
export async function enqueue(
	c: Tx,
	w: string,
	id: string,
	manual: boolean,
	until?: string,
	key?: string,
) {
	if (key) {
		const prev = (
			await c.query(
				"select id,journey_id from executions where workspace_id=$1 and request_key=$2",
				[w, key],
			)
		).rows[0];
		if (prev) {
			ensure(prev.journey_id === id, 409, "Key already in use");
			return { id: prev.id };
		}
	}
	const j = (
		await c.query(
			`select j.*,s.active as enabled,s.archived,s.url,s.timezone,s.environment,v.definition,
      w.daily_runs,w.daily_seconds from journeys j join stores s on s.id=j.store_id join workspaces w on w.id=j.workspace_id
      join versions v on v.journey_id=j.id and v.revision=j.revision
      where j.workspace_id=$1 and j.id=$2 for update of w,j,s`,
			[w, id],
		)
	).rows[0];
	ensure(j);
	ensure(
		j.enabled && !j.archived && (manual || j.active),
		409,
		"Monitoring paused",
	);
	const parsed = MonitorDefinition.safeParse(j.definition);
	ensure(parsed.success, 400, "Invalid configuration");
	const d = parsed.data;
	if (until && d.version === 2 && d.task.engine === "HYBRID") {
		ensure(
			/^[1-9]\d?$/.test(until) && Number(until) <= d.task.segments.length,
			400,
			"Unknown segment",
		);
		d.task.segments = d.task.segments.slice(0, Number(until));
	}
	const tasks =
		d.version === 2 && d.task.engine === "HYBRID"
			? d.task.segments.filter((s) => s.enabled).map((s) => s.task)
			: tasksOf(d);
	const engine = d.version === 1 ? "BROWSER" : d.task.engine;
	const steps = browserSteps(d);
	const browser = tasks.find((t) => t.engine === "BROWSER");
	ensure(
		!until ||
			engine === "HYBRID" ||
			(engine === "BROWSER" && steps.some((s) => s.id === until && s.enabled)),
		400,
		"Unknown step",
	);
	const domains = (
		await c.query(
			`select origin,kind from domains where store_id=$1 and (${verified} or kind='asset')`,
			[j.store_id],
		)
	).rows;
	const origins = domains
		.filter((x) => x.kind === "interaction")
		.map((x) => x.origin);
	const assets = domains.filter((x) => x.kind === "asset").map((x) => x.origin);
	ensure(
		origins.includes(j.url) &&
			steps.every(
				(s) =>
					s.action !== "navigate" ||
					origins.includes(new URL(s.value ?? "", j.url).origin),
			),
		409,
		"Verify all navigation domains",
	);
	// Re-check after acquiring the workspace lock: another client may have just committed.
	if (key) {
		const previous = (
			await c.query(
				"select id,journey_id from executions where workspace_id=$1 and request_key=$2",
				[w, key],
			)
		).rows[0];
		if (previous) {
			ensure(previous.journey_id === id, 409, "Key already in use");
			return { id: previous.id };
		}
	}
	const reservation = performance.now();
	const quota = (
		await c.query("select * from workspace_budget where workspace_id=$1", [w])
	).rows[0];
	const estimate = browser
		? Math.min(
				engine === "HYBRID" ? d.timeoutMs : quota.estimate_ms,
				d.timeoutMs,
			)
		: 0;
	const requests = (kind: "HTTP" | "API") =>
		(1 + d.retries) *
		tasks.reduce(
			(sum, t) => sum + (t.engine === kind ? 1 + t.redirects : 0),
			0,
		);
	const http = requests("HTTP");
	const api = requests("API");
	if (http || api) {
		const limits = (await c.query(networkBudget, [w])).rows[0];
		ensure(
			(!http ||
				Number(limits.used_http) + Number(limits.pending_http) + http <=
					limits.http_limit) &&
				(!api ||
					Number(limits.used_api) + Number(limits.pending_api) + api <=
						limits.api_limit),
			429,
			"Network request limit reached",
		);
	}
	ensure(
		Number(quota.queued) < quota.queue_limit,
		429,
		"Queue capacity reached",
	);
	ensure(
		Number(quota.used_runs) < quota.run_limit &&
			(!browser ||
				Number(quota.used_ms) + Number(quota.pending_ms) + estimate <=
					Number(quota.limit_ms)),
		429,
		"Daily limit reached",
	);
	const snapshot = {
		baseUrl: j.url,
		timezone: j.timezone,
		environment: j.environment,
		origins,
		assets,
	};
	const row = (
		await c.query(
			`insert into executions(workspace_id,store_id,journey_id,revision,kind,device,until_id,snapshot,request_key,reserved_ms,engine,browser,reserved_http,reserved_api)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) on conflict do nothing returning id`,
			[
				w,
				j.store_id,
				id,
				j.revision,
				until ? "PREVIEW" : manual ? "MANUAL" : "SCHEDULED",
				browser?.journey.device ?? "network",
				until,
				snapshot,
				key,
				estimate,
				engine,
				browser ? "Chromium" : "None",
				http,
				api,
			],
		)
	).rows[0];
	if (!row && key) {
		const prior = (
			await c.query(
				"select id from executions where workspace_id=$1 and journey_id=$2 and request_key=$3",
				[w, id, key],
			)
		).rows[0];
		if (prior) return prior;
	}
	ensure(row, 409, "Journey already queued or running");
	if (process.env.CRP_PROFILE === "1")
		console.log(
			JSON.stringify({
				event: "quota.profile",
				execution: row.id,
				reservationMs: performance.now() - reservation,
			}),
		);
	return row;
}
export type MonitorJob = Omit<Job, "definition"> & {
	chainDeadline?: number;
	definition: MonitorDefinition;
	credentials: Record<string, string>;
};
export async function loadJob(c: Tx, id: string): Promise<MonitorJob> {
	const r = (
		await c.query(
			`select e.*,v.definition,s.url,s.environment,s.active,s.archived,
    w.max_bytes, to_regclass('artifacts') is not null as storage_available
    from executions e join versions v on e.journey_id=v.journey_id and e.revision=v.revision
    join workspaces w on w.id=e.workspace_id
    join stores s on s.id=e.store_id where e.id=$1`,
			[id],
		)
	).rows[0];
	const d = MonitorDefinition.parse(r.definition);
	// Change only the parsed execution copy, never a stored revision. Each
	// confirmation inherits the strictest veto in its bounded ancestry.
	// PostgreSQL resolves table names even in an unused CASE branch.
	// Missing evidence metadata must disable capture, not the monitor.
	d.evidence &&= r.storage_available && r.max_bytes > 0 &&
		tasksOf(d).some((task) => task.engine === "BROWSER" && task.journey.evidence);
	if (d.evidence) {
		const storage = await c.query(
			`select $2::bigint > coalesce(sum(a.bytes),0) as available
			from artifacts a join executions x on x.id=a.run_id where x.workspace_id=$1`,
			[r.workspace_id, r.max_bytes],
		);
		d.evidence = storage.rows[0].available;
	}
	if (d.evidence && r.kind === "DERIVED") {
		let parent = r.parent_id;
		for (let depth = 0; depth < r.depth && depth < 3; depth++) {
			const ancestor = (await c.query(
				`select e.parent_id,v.definition from executions e join versions v
				on v.journey_id=e.journey_id and v.revision=e.revision
				where e.workspace_id=$1 and e.id=$2`, [r.workspace_id,parent]
			)).rows[0];
			const source = MonitorDefinition.safeParse(ancestor?.definition);
			// A confirmation belongs to the entire revision, not one specific
			// segment. Any embedded Browser veto therefore travels with it.
			if (!source.success || !source.data.evidence || tasksOf(source.data).some(
				(task) => task.engine === "BROWSER" && !task.journey.evidence,
			)) {
				d.evidence = false;
				break;
			}
			parent = ancestor.parent_id;
		}
		if (parent || !r.depth) d.evidence = false;
	}
	ensure(
		r.engine === (d.version === 1 ? "BROWSER" : d.task.engine),
		409,
		"Engine mismatch",
	);
	const snap = r.snapshot;
	ensure(
		r.active &&
			!r.archived &&
			r.url === snap.baseUrl &&
			r.environment === snap.environment,
		409,
		"Store changed",
	);
	const domains = (
		await c.query(
			`select origin,kind from domains where store_id=$1 and (${verified} or kind='asset')`,
			[r.store_id],
		)
	).rows;
	for (const [kind, list] of [
		["interaction", snap.origins],
		["asset", snap.assets],
	] as const) {
		for (const origin of list)
			ensure(
				domains.some((x) => x.origin === origin && x.kind === kind),
				409,
				"Domain changed",
			);
	}
	if (r.chain_deadline)
		ensure(
			r.chain_deadline.getTime() > Date.now(),
			409,
			"Confirmation expired",
		);
	if (r.until_id && d.version === 2 && d.task.engine === "HYBRID")
		d.task.segments = d.task.segments.slice(0, Number(r.until_id));
	const tasks = tasksOf(d);
	const journey = tasks.find((t) => t.engine === "BROWSER")?.journey;
	if (r.until_id && journey && r.engine === "BROWSER")
		journey.steps = journey.steps.slice(
			0,
			journey.steps.findIndex((x) => x.id === r.until_id) + 1,
		);
	const ids = browserSteps(d).flatMap((s) => (s.secretId ? [s.secretId] : []));
	const secrets: Record<string, string> = {};
	if (ids.length) {
		const controlled =
			r.url === fixture ||
			process.env.CRP_STAGING_ORIGINS?.split(",").includes(r.url);
		ensure(
			controlled &&
				r.environment === "staging" &&
				snap.origins.length === 1 &&
				!snap.assets.length,
			409,
			"Restricted secrets",
		);
		for (const x of (
			await c.query(
				"select * from secrets where workspace_id=$1 and id=any($2::uuid[]) and origin is null",
				[r.workspace_id, ids],
			)
		).rows) {
			secrets[x.id] = open(x.value, `${r.workspace_id}:secret`);
		}
		ensure(
			ids.every((i) => secrets[i]),
			409,
			"Secret not available",
		);
	}
	const credentials: Record<string, string> = {};
	for (const task of tasks) {
		if (task.engine !== "API" || !task.auth) continue;
		const row = (
			await c.query(
				"select value from secrets where workspace_id=$1 and id=$2 and origin=$3",
				[r.workspace_id, task.auth.secretId, r.url],
			)
		).rows[0];
		ensure(row, 409, "API credential unavailable");
		credentials[task.auth.secretId] = open(
			row.value,
			`${r.workspace_id}:api:${r.url}`,
		);
	}
	return {
		...snap,
		definition: d,
		secrets,
		credentials,
		chainDeadline: r.chain_deadline?.getTime(),
	};
}
