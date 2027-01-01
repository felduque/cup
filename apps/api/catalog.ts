import { resolveTxt } from "node:dns/promises";
import { z } from "zod";
import { frequencies } from "../../packages/contracts/index.ts";
import {
	MonitorDefinition,
	Confirmations,
	browserSteps,
	tasksOf,
	networkFrequencies,
} from "../../packages/contracts/monitor.ts";
import { ensure, fixture, type Tx } from "../../packages/database/index.ts";
import { forecast } from "../../packages/database/queue.ts";

export const name = z.string().trim().min(1).max(100);
const address = z.url().transform((v, ctx) => {
	const u = new URL(v);
	if (
		(u.origin !== fixture &&
			(u.protocol !== "https:" ||
				u.port ||
				!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(u.hostname))) ||
		u.username ||
		u.password ||
		u.search ||
		u.hash ||
		u.pathname !== "/"
	) {
		ctx.addIssue({ code: "custom", message: "Use an HTTPS origin" });
		return z.NEVER;
	}
	return u.origin;
});
const store = z.object({
	name,
	url: address,
	timezone: name.refine((v) => {
		try {
			new Intl.DateTimeFormat("en", { timeZone: v });
			return true;
		} catch {
			return false;
		}
	}),
	active: z.boolean(),
	environment: z.enum(["production", "staging"]),
	origins: z.array(address).max(10).default([]),
	assets: z.array(address).max(20).default([]),
});

export async function saveStore(
	c: Tx,
	w: string,
	id: string | undefined,
	body: unknown,
) {
	const s = store.parse(body);
	const origins = [...new Set([s.url, ...s.origins])];
	ensure(
		!s.assets.some((a) => origins.includes(a)),
		400,
		"Conflicting origin types",
	);
	const all = [...origins, ...s.assets];
	ensure(
		!fixture ||
			(s.environment === "staging" && all.length === 1 && s.url === fixture),
		400,
		"Local demo only accepts the isolated test origin",
	);
	const params = [w, s.name, s.url, s.timezone, s.environment, s.active];
	const row = (
		id
			? await c.query(
					"update stores set name=$2,url=$3,timezone=$4,environment=$5,active=$6 where workspace_id=$1 and id=$7 and not archived returning id",
					[...params, id],
				)
			: await c.query(
					"insert into stores(workspace_id,name,url,timezone,environment,active) values($1,$2,$3,$4,$5,$6) returning id",
					params,
				)
	).rows[0];
	ensure(row);
	await c.query(
		`delete from domains where store_id=$1 and not ((kind='interaction' and origin=any($2)) or (kind='asset' and origin=any($3)))`,
		[row.id, origins, s.assets],
	);
	await c.query(
		`insert into domains(store_id,origin,kind) select $1,o,case when o=any($2::text[]) then 'interaction' else 'asset' end
    from unnest($3::text[]) o on conflict do nothing`,
		[row.id, origins, all],
	);
	if (id) await stopStore(c, id);
	return row;
}
export async function stopStore(c: Tx, id: string) {
	await c.query(
		`update executions set cancel=true,status=case when status='QUEUED' then 'CANCELLED' else status end,
    finished_at=case when status='QUEUED' then now() else finished_at end where store_id=$1 and status in ('QUEUED','RUNNING')`,
		[id],
	);
}
export async function verify(c: Tx, w: string, id: string) {
	const domain = (
		await c.query(
			`select d.* from domains d join stores s on s.id=d.store_id where s.workspace_id=$1 and d.id=$2
    and not s.archived and d.kind='interaction'`,
			[w, id],
		)
	).rows[0];
	ensure(domain);
	const valid =
		domain.origin === fixture
			? await fetch(`${fixture}/.well-known/crp.txt`, {
					redirect: "error",
					signal: AbortSignal.timeout(2000),
				})
					.then(async (r) => r.ok && (await r.text()).trim() === domain.token)
					.catch(() => false)
			: await resolveTxt(`_crp.${new URL(domain.origin).hostname}`)
					.then((records) =>
						records.some((record) => record.join("") === domain.token),
					)
					.catch(() => false);
	ensure(valid, 409, "Verification token not found");
	ensure(
		(
			await c.query(
				"update domains set verified_at=now() where id=$1 and token=$2",
				[id, domain.token],
			)
		).rowCount,
	);
	return { ok: true };
}
const journey = z.object({
	storeId: z.uuid(),
	name,
	description: z.string().max(1000).default(""),
	active: z.boolean(),
	minutes: z
		.int()
		.refine((n) => networkFrequencies.includes(n))
		.nullable(),
	definition: MonitorDefinition,
	confirmations: Confirmations.optional(),
});
export async function saveJourney(
	c: Tx,
	w: string,
	id: string | undefined,
	body: unknown,
) {
	const j = journey.parse(body);
	const d = j.definition;
	const network =
		d.version === 2 && (d.task.engine === "HTTP" || d.task.engine === "API");
	ensure(
		network || !j.minutes || frequencies.includes(j.minutes),
		400,
		"Invalid configuration",
	);
	// Serialize graph edits so two concurrent changes cannot introduce a cycle.
	await c.query("select id from workspaces where id=$1 for update", [w]);
	const rules =
		j.confirmations ??
		(id
			? (
					await c.query(
						`select v.confirmations from journeys j
		join versions v on v.journey_id=j.id and v.revision=j.revision where j.workspace_id=$1 and j.id=$2`,
						[w, id],
					)
				).rows[0]?.confirmations
			: undefined) ??
		[];
	for (const rule of Confirmations.parse(rules)) {
		const graph = await c.query(
			`with recursive reachable(id) as (
			select id from journeys where workspace_id=$1 and id=$2
			union
			select (edge->>'target')::uuid from reachable r join journeys j on j.id=r.id and j.workspace_id=$1
			join versions v on v.journey_id=j.id and v.revision=j.revision
			cross join lateral jsonb_array_elements(v.confirmations) edge
		) select 1 from reachable having count(*)>0 and not coalesce(bool_or(id=$3::uuid),false)`,
			[w, rule.target, id],
		);
		ensure(graph.rowCount, 400, "Invalid confirmation target or cycle");
	}
	const s = (
		await c.query(
			`select s.url,w.min_minutes from stores s join workspaces w on s.workspace_id=w.id
    where s.id=$1 and s.workspace_id=$2 and not archived`,
			[j.storeId, w],
		)
	).rows[0];
	ensure(s);
	ensure(
		!j.minutes || j.minutes >= s.min_minutes,
		400,
		"Frequency below workspace minimum",
	);
	const origins = (
		await c.query(
			"select origin from domains where store_id=$1 and kind='interaction'",
			[j.storeId],
		)
	).rows.map((x) => x.origin);
	const steps = browserSteps(d);
	for (const step of steps)
		if (step.action === "navigate")
			ensure(
				origins.includes(new URL(step.value ?? "", s.url).origin),
				400,
				"Unknown origin",
			);
	const secrets = new Set(
		steps.flatMap((step) => (step.secretId ? [step.secretId] : [])),
	);
	if (secrets.size)
		ensure(
			(
				await c.query(
					"select id from secrets where workspace_id=$1 and id=any($2::uuid[]) and origin is null",
					[w, [...secrets]],
				)
			).rowCount === secrets.size,
		);
	for (const task of tasksOf(d)) {
		if (task.engine === "API" && task.auth)
			ensure(
				(
					await c.query(
						"select 1 from secrets where workspace_id=$1 and id=$2 and origin=$3",
						[w, task.auth.secretId, s.url],
					)
				).rowCount,
				400,
				"Invalid API credential",
			);
	}
	const params = [w, j.storeId, j.name, j.description, j.active];
	const row = (
		id
			? await c.query(
					`update journeys set name=$3,description=$4,active=$5,revision=revision+1
    where workspace_id=$1 and store_id=$2 and id=$6 returning id,revision`,
					[...params, id],
				)
			: await c.query(
					"insert into journeys(workspace_id,store_id,name,description,active) values($1,$2,$3,$4,$5) returning id,revision",
					params,
				)
	).rows[0];
	ensure(row);
	await c.query(
		"insert into versions(journey_id,revision,definition,confirmations) values($1,$2,$3,$4)",
		[row.id, row.revision, j.definition, JSON.stringify(rules)],
	);
	if (j.minutes)
		await c.query(
			`insert into schedules(journey_id,minutes,next_at) values($1,$2,now()+make_interval(secs=>1+mod(abs(hashtext($1::uuid::text)::bigint),$2::int*60)))
    on conflict(journey_id) do update set minutes=excluded.minutes,next_at=excluded.next_at,invalid_revision=null`,
			[row.id, j.minutes],
		);
	else await c.query("delete from schedules where journey_id=$1", [row.id]);
	return { id: row.id, budget: await forecast(c, w) };
}
