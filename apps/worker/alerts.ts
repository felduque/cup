import { db, open, origin, type Tx } from "../../packages/database/index.ts";
import { mail } from "../../packages/database/mail.ts";
import { transition } from "./incidents.ts";

export async function record(c: Tx, id: string) {
	const r = (
		await c.query(
			`select e.*,s.name store,j.name journey,w.failures,w.recoveries,
    coalesce(w.mute_until>now(),false) or coalesce(now() between maintenance_start and maintenance_end,false) muted
    from executions e join stores s on s.id=e.store_id join journeys j on j.id=e.journey_id
    join workspaces w on w.id=e.workspace_id where e.id=$1`,
			[id],
		)
	).rows[0];
	if (r.kind === "PREVIEW" || r.status === "CANCELLED") return;
	if (r.kind === "DERIVED") {
		// Attach evidence to the exact triggering event, never to the most
		// recent incident for a store. A confirmation cannot close a target's
		// unrelated incident or issue a second alert for the same failure.
		const linked = await c.query(
			`insert into events(incident_id,kind,run_id)
			select ev.incident_id,$3,$1 from events ev join incidents i on i.id=ev.incident_id
			where ev.run_id=$2 and i.workspace_id=$4 and not exists
			(select from events seen where seen.run_id=$1 and seen.incident_id=i.id)
			order by ev.id limit 1`,
			[
				id,
				r.parent_id,
				r.correlation ?? "CONFIRMATION_UNAVAILABLE",
				r.workspace_id,
			],
		);
		if (linked.rowCount || r.status === "PASSED") return;
	}
	let kind: string | undefined;
	let incident: string | undefined;
	let duration = 0;
	if (r.status === "INFRA_ERROR") {
		const prior = (
			await c.query(
				`select status from executions where journey_id=$1 and id<>$2 and finished_at is not null
      and kind<>'PREVIEW' and status<>'CANCELLED' order by finished_at desc limit 1`,
				[r.journey_id, id],
			)
		).rows[0];
		if (prior?.status === "INFRA_ERROR") kind = "MONITOR_ERROR";
	} else {
		let old = (
			await c.query(
				`select *,error||':'||coalesce(step_id,'') cause from incidents
      where journey_id=$1 and status in ('OPEN','SUSPECT','RECOVERING') for update`,
				[r.journey_id],
			)
		).rows[0];
		const cause =
			r.status === "PASSED" ? null : `${r.error}:${r.step_id ?? ""}`;
		if (!old && !cause) return;
		if (old?.status === "SUSPECT" && cause && old.cause !== cause) {
			await c.query(
				"update incidents set status='DISMISSED',resolved_at=now() where id=$1",
				[old.id],
			);
			old = undefined;
		}
		const next = transition(old, cause, r.failures, r.recoveries);
		if (!old) {
			incident = (
				await c.query(
					`insert into incidents(workspace_id,store_id,journey_id,status,step_id,error)
        values($1,$2,$3,$4,$5,$6) returning id`,
					[
						r.workspace_id,
						r.store_id,
						r.journey_id,
						next.status,
						r.step_id,
						r.error,
					],
				)
			).rows[0].id;
		} else {
			incident = old.id;
			duration = Date.now() - old.first_at.getTime();
			await c.query(
				`update incidents set status=$2,occurrences=$3,successes=$4,last_at=case when $5 then now() else last_at end,
        resolved_at=case when $2 in ('RESOLVED','DISMISSED') then now() end where id=$1`,
				[incident, next.status, next.occurrences, next.successes, !!cause],
			);
			r.error ??= old.error;
			r.step_id ??= old.step_id;
		}
		await c.query(
			"insert into events(incident_id,kind,run_id) values($1,$2,$3)",
			[incident, next.status, id],
		);
		if (next.status === "OPEN" && (!old || old.status === "SUSPECT"))
			kind = "OPEN";
		if (next.status === "RESOLVED") kind = "RECOVERED";
	}
	if (!kind || r.muted) return;
	const body = [
		// Names and step identifiers are user input. Keep them behind the
		// authenticated run link, out of every notification transport.
		`${kind} · ${r.engine}`,
		r.error ?? "Monitor",
		new Date().toISOString(),
		`Duration: ${Math.round(duration / 1000)}s`,
		incident ? `${origin}/#incidents/${incident}` : "",
		`${origin}/#runs/${id}`,
	].join("\n");
	await c.query(
		`insert into deliveries(channel_id,kind,body,dedupe)
    select id,$2,$3,$4 from channels ch where ch.workspace_id=$1 and not exists(
      select 1 from deliveries d where d.channel_id=ch.id and d.kind=$2 and d.dedupe like $5 and d.created_at>now()-interval '5 minutes'
    ) on conflict do nothing`,
		[
			r.workspace_id,
			kind,
			body,
			`${r.journey_id}:${kind}:${incident ?? id}`,
			`${r.journey_id}:%`,
		],
	);
}
type Delivery = {
	target: string;
	kind: string;
	body: string;
	token: string;
	workspace_id: string;
};
const transports: Record<string, (d: Delivery) => Promise<void>> = {
	SMTP: async (d) => {
		await mail(d.target, `Commerce Reliability · ${d.kind}`, d.body);
	},
	DISCORD: async (d) => {
		if (
			process.env.NODE_ENV === "test" &&
			(d.kind !== "TEST" ||
				process.env.CRP_DISCORD_TEST_WEBHOOK_ID !== d.target)
		)
			throw Error("External delivery disabled in tests");
		if (!/^[1-9]\d{16,19}$/.test(d.target)) throw Error("Invalid webhook ID");
		const token = open(d.token, `${d.workspace_id}:discord:${d.target}`);
		if (!/^[\w-]{32,128}$/.test(token)) throw Error("Invalid webhook token");
		const response = await fetch(
			`https://discord.com/api/webhooks/${d.target}/${token}?wait=true`,
			{
				method: "POST",
				redirect: "error",
				signal: AbortSignal.timeout(8000),
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					content: d.body.slice(0, 2000),
					allowed_mentions: { parse: [] },
				}),
			},
		);
		if (!response.ok || !(await response.json()).id)
			throw Error("Delivery rejected");
	},
	TELEGRAM: async (d) => {
		if (process.env.NODE_ENV === "test")
			throw Error("External delivery disabled in tests");
		const token = open(d.token, `${d.workspace_id}:telegram`);
		const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
			method: "POST",
			signal: AbortSignal.timeout(8000),
			redirect: "error",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ chat_id: d.target, text: d.body }),
		});
		if (!r.ok || !(await r.json()).ok) throw Error("Delivery rejected");
	},
};
export async function deliver() {
	const d = (
		await db.query(`with candidate as (
    select id from deliveries where status='QUEUED' and next_at<=now() order by next_at limit 1 for update skip locked
    ) update deliveries d set next_at=now()+interval '2 minutes',claim=gen_random_uuid(),attempts=attempts+1
    from candidate,channels c where d.id=candidate.id and d.channel_id=c.id
    returning d.*,c.workspace_id,c.target,c.token,c.kind transport`)
	).rows[0];
	if (!d) return;
	let status = "SENT";
	try {
		await transports[d.transport](d);
	} catch {
		status = d.attempts >= 4 ? "FAILED" : "QUEUED";
		console.error(
			JSON.stringify({ event: "delivery.failure", delivery: d.id }),
		);
	}
	await db.query(
		`update deliveries set status=$3,next_at=now()+make_interval(secs=>power(5,attempts)) where id=$1 and claim=$2`,
		[d.id, d.claim, status],
	);
}
