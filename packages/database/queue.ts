import { Definition, type Job } from "../contracts/index.ts";
import { ensure, type Tx, fixture, open } from "./index.ts";

export const verified = "verified_at > now()-interval '30 days'";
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
	const d = Definition.parse(j.definition);
	ensure(
		!until || d.steps.some((s) => s.id === until && s.enabled),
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
			d.steps.every(
				(s) =>
					s.action !== "navigate" ||
					origins.includes(new URL(s.value ?? "", j.url).origin),
			),
		409,
		"Verify all navigation domains",
	);
	const quota = (
		await c.query(
			`select count(*)::int runs, coalesce(sum(u.browser_ms),0)::int ms from executions e left join usage u on e.id=u.run_id
    where e.workspace_id=$1 and queued_at>=date_trunc('day',now())`,
			[w],
		)
	).rows[0];
	ensure(
		quota.runs < j.daily_runs && quota.ms < j.daily_seconds * 1000,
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
			`insert into executions(workspace_id,store_id,journey_id,revision,kind,device,until_id,snapshot,request_key)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict do nothing returning id`,
			[
				w,
				j.store_id,
				id,
				j.revision,
				until ? "PREVIEW" : manual ? "MANUAL" : "SCHEDULED",
				d.device,
				until,
				snapshot,
				key,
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
	return row;
}
export async function loadJob(c: Tx, id: string): Promise<Job> {
	const r = (
		await c.query(
			`select e.*,v.definition,s.url,s.environment,s.active,s.archived
    from executions e join versions v on e.journey_id=v.journey_id and e.revision=v.revision
    join stores s on s.id=e.store_id where e.id=$1`,
			[id],
		)
	).rows[0];
	const d = Definition.parse(r.definition);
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
	if (r.until_id)
		d.steps = d.steps.slice(
			0,
			d.steps.findIndex((x) => x.id === r.until_id) + 1,
		);
	const ids = d.steps.flatMap((s) => (s.secretId ? [s.secretId] : []));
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
				"select * from secrets where workspace_id=$1 and id=any($2::uuid[])",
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
	return { ...snap, definition: d, secrets };
}
