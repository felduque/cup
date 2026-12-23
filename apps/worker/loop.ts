import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { db, Problem, tx, type Tx } from "../../packages/database/index.ts";
import { enqueue, loadJob } from "../../packages/database/queue.ts";
import * as storage from "../../packages/database/storage.ts";
import type { Job, Result } from "../../packages/contracts/index.ts";
import { execute } from "../../packages/automation-engine/index.ts";
import { deliver, record } from "./alerts.ts";

const globalLimit = z.coerce
	.number()
	.int()
	.min(1)
	.max(8)
	.parse(process.env.CONCURRENCY ?? 1);
const history = z.coerce
	.number()
	.int()
	.positive()
	.parse(process.env.HISTORY_DAYS ?? 90);
const retention = (success: boolean) =>
	z.coerce
		.number()
		.int()
		.positive()
		.parse(
			success
				? (process.env.SUCCESS_DAYS ?? 3)
				: (process.env.ERROR_DAYS ?? 14),
		);
const worker = crypto.randomUUID();
export async function heartbeat() {
	await db.query(
		`insert into workers values($1,now(),$2) on conflict(id) do update set seen=now(),rss=excluded.rss`,
		[worker, process.memoryUsage().rss],
	);
}
async function dispatch() {
	await tx(async (c) => {
		const due = (
			await c.query(`select p.journey_id,j.workspace_id from schedules p join journeys j on j.id=p.journey_id
      join stores s on s.id=j.store_id join workspaces w on w.id=j.workspace_id
      where next_at<=now() and p.minutes>=w.min_minutes and j.active and s.active and not s.archived
      order by next_at limit 1 for update of p skip locked`)
		).rows[0];
		if (!due) return;
		await c.query(
			`update schedules set next_at=now()+make_interval(mins=>minutes) where journey_id=$1`,
			[due.journey_id],
		);
		try {
			await enqueue(c, due.workspace_id, due.journey_id, false);
		} catch (err) {
			if (!(err instanceof Problem)) throw err;
			console.warn(
				JSON.stringify({
					event: "schedule.skipped",
					journey: due.journey_id,
					reason: err.message,
				}),
			);
		}
	});
}
type Claim = {
	id: string;
	claim: string;
	workspace_id: string;
	started_at: Date;
};
async function claim(): Promise<Claim | undefined> {
	return tx(async (c) => {
		await c.query("select pg_advisory_xact_lock(71001)");
		const lost = (
			await c.query(`update executions set status=case when cancel then 'CANCELLED' else 'INFRA_ERROR' end,
      error=case when cancel then 'CANCELLED' else 'INFRASTRUCTURE_ERROR' end,message='Worker lease expired',finished_at=now(),
      duration_ms=greatest(0,extract(epoch from now()-started_at)*1000)::int,claim=null
      where status='RUNNING' and lease_until<now() returning id`)
		).rows;
		for (const r of lost) await record(c, r.id);
		const run = (
			await c.query(
				`with candidate as (
      select e.id from executions e join workspaces w on w.id=e.workspace_id where e.status='QUEUED'
      and (select count(*) from executions where status='RUNNING')<$1
      and (select count(*) from executions where status='RUNNING' and workspace_id=w.id)<w.concurrency
      order by e.queued_at-case when kind='SCHEDULED' then interval '0' else interval '1 minute' end limit 1 for update of e skip locked)
      update executions e set status='RUNNING',started_at=now(),lease_until=now()+interval '45 seconds',claim=gen_random_uuid()
      from candidate where e.id=candidate.id returning e.*`,
				[globalLimit],
			)
		).rows[0];
		if (run)
			await c.query(
				`insert into usage(run_id,workspace_id,queue_ms) values($1,$2,$3)`,
				[run.id, run.workspace_id, Math.max(0, run.started_at - run.queued_at)],
			);
		return run;
	});
}
const failure = (cancelled = false): Result => ({
	status: cancelled ? "CANCELLED" : "INFRA_ERROR",
	error: cancelled ? "CANCELLED" : "INFRASTRUCTURE_ERROR",
	steps: [],
	diagnostics: [],
	shots: [],
});
async function persist(
	c: Tx,
	r: Claim,
	n: number,
	result: Result,
	ms: number,
	final: boolean,
	objects: string[],
) {
	const current = (
		await c.query(
			"select cancel from executions where id=$1 and claim=$2 and status='RUNNING' for update",
			[r.id, r.claim],
		)
	).rows[0];
	if (!current) return true;
	if (current.cancel) {
		result = failure(true);
		final = true;
	}
	let bytes = 0;
	if (result.shots.length) {
		const budget = (
			await c.query(
				`select max_bytes-(select coalesce(sum(bytes),0) from artifacts a join executions e on e.id=a.run_id where e.workspace_id=w.id) remaining
      from workspaces w where id=$1 for update`,
				[r.workspace_id],
			)
		).rows[0].remaining;
		for (const shot of result.shots) {
			if (bytes + shot.png.length > Number(budget)) break;
			const id = crypto.randomUUID();
			await storage.put(id, shot.png);
			objects.push(id);
			bytes += shot.png.length;
			await c.query(
				`insert into artifacts values($1,$2,$3,$4,$5,now()+make_interval(days=>$6))`,
				[
					id,
					r.id,
					shot.stepId,
					n,
					shot.png.length,
					retention(result.status === "PASSED"),
				],
			);
		}
	}
	await c.query("insert into attempts values($1,$2,$3,$4,$5,$6,$7)", [
		r.id,
		n,
		result.status,
		ms,
		result.error,
		JSON.stringify(result.steps),
		JSON.stringify(result.diagnostics),
	]);
	await c.query(
		"update usage set browser_ms=browser_ms+$2,retries=$3,bytes=bytes+$4,captures=captures+$5 where run_id=$1",
		[r.id, ms, n - 1, bytes, objects.length],
	);
	await c.query("update executions set attempts=$2 where id=$1", [r.id, n]);
	if (final) {
		await c.query(
			`update executions set status=$2,finished_at=clock_timestamp(),duration_ms=$3,error=$4,step_id=$5,message=$6,claim=null,lease_until=null where id=$1`,
			[
				r.id,
				result.status,
				Math.max(0, Date.now() - r.started_at.getTime()),
				result.error,
				result.stepId,
				result.message ?? result.error,
			],
		);
		await record(c, r.id);
	}
	return final;
}
async function perform(r: Claim) {
	const control = new AbortController();
	const pulse = setInterval(async () => {
		try {
			const renewed = await db.query(
				`update executions set lease_until=now()+interval '45 seconds'
        where id=$1 and claim=$2 and not cancel and lease_until>now()`,
				[r.id, r.claim],
			);
			if (!renewed.rowCount) control.abort();
		} catch {
			control.abort();
		}
	}, 1000);
	try {
		let deadline = 0;
		for (let n = 1; ; n++) {
			let job: Job | undefined;
			let result: Result;
			let ms = 0;
			try {
				if (control.signal.aborted) throw Error("Lease ended");
				job = await tx((c) => loadJob(c, r.id));
				deadline ||= Date.now() + job.definition.timeoutMs;
				job.definition.timeoutMs = Math.max(1000, deadline - Date.now());
				const start = Date.now();
				result = await execute(job, control.signal);
				ms = Date.now() - start;
				if (
					[
						"INVALID_CONFIGURATION",
						"SECURITY_POLICY_VIOLATION",
						"BROWSER_CRASH",
						"INFRASTRUCTURE_ERROR",
					].includes(result.error ?? "")
				)
					result.status = "INFRA_ERROR";
			} catch (err) {
				result = failure();
				if (err instanceof Problem) result.error = "INVALID_CONFIGURATION";
			}
			const backoff = 500 * 2 ** (n - 1);
			const final =
				!job ||
				n > job.definition.retries ||
				!["FAILED", "TIMED_OUT"].includes(result.status) ||
				Date.now() + backoff + 1000 > deadline;
			const objects: string[] = [];
			try {
				if (await tx((c) => persist(c, r, n, result, ms, final, objects)))
					return;
			} catch (err) {
				for (const id of objects) {
					if (
						!(await db.query("select 1 from artifacts where id=$1", [id]))
							.rowCount
					)
						await storage.remove(id);
				}
				throw err;
			}
			await delay(backoff, undefined, { signal: control.signal }).catch(
				() => {},
			);
		}
	} finally {
		clearInterval(pulse);
	}
}
export async function clean() {
	await tx(async (c) => {
		const expired = await c.query(
			`select a.id from artifacts a join executions e on a.run_id=e.id
      where expires_at<now() or e.finished_at<now()-make_interval(days=>$1) limit 25 for update of a skip locked`,
			[history],
		);
		for (const row of expired.rows) {
			await storage.remove(row.id);
			await c.query("delete from artifacts where id=$1", [row.id]);
		}
		await c.query(
			`delete from executions e where finished_at<now()-make_interval(days=>$1)
      and not exists(select 1 from artifacts where run_id=e.id)`,
			[history],
		);
		await c.query("delete from workers where seen<now()-interval '1 day'");
	});
}
export async function tick() {
	await heartbeat();
	await dispatch();
	const run = await claim();
	if (run) {
		console.log(
			JSON.stringify({ event: "execute", worker, execution: run.id }),
		);
		await perform(run);
	}
	await deliver();
}
