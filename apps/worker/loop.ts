import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { db, Problem, tx, type Tx } from "../../packages/database/index.ts";
import { loadJob, type MonitorJob } from "../../packages/database/queue.ts";
import { dispatch } from "./scheduler.ts";
export { dispatch };
import { storage, usage } from "./adapters.ts";
import type { Result } from "../../packages/contracts/index.ts";
import type { EngineKind } from "../../packages/contracts/execution.ts";
import { executeMonitor, type MeasuredResult } from "./execute-monitor.ts";
import { confirm } from "./confirm.ts";
import { deliver, record } from "./alerts.ts";
import { span } from "../../packages/automation-engine/profile.ts";

const globalLimit = z.coerce
	.number()
	.int()
	.min(1)
	.max(256)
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
		`insert into workers(id,seen,rss) values($1,now(),$2) on conflict(id) do update set seen=now(),rss=excluded.rss`,
		[worker, process.memoryUsage().rss],
	);
}
export type Claim = {
	id: string;
	claim: string;
	workspace_id: string;
	started_at: Date;
};
export async function reconcile() {
	return tx(async (c) => {
		const lost = (
			await c.query(`with expired as (select id from executions where status='RUNNING'
      and lease_until<=clock_timestamp() order by lease_until limit 50 for update skip locked)
      update executions set status=case when cancel then 'CANCELLED' else 'INFRA_ERROR' end,
      error=case when cancel then 'CANCELLED' else 'INFRASTRUCTURE_ERROR' end,message='Worker lease expired',finished_at=now(),
      duration_ms=least(2147483647,greatest(0,extract(epoch from now()-started_at)*1000))::int,claim=null,lease_expired=true
      where id in (select id from expired) returning id`)
		).rows;
		for (const r of lost) await record(c, r.id);
		return lost.length;
	});
}

export async function claim(
	owner: string = worker,
	slot = 0,
	engine: EngineKind = "BROWSER",
): Promise<Claim | undefined> {
	const offset = { BROWSER: 0, HTTP: 256, API: 512, HYBRID: 768 }[engine];
	const limit =
		engine === "BROWSER"
			? globalLimit
			: z.coerce
					.number()
					.int()
					.min(1)
					.max(256)
					.parse(process.env[`${engine}_CONCURRENCY`] ?? 1);
	slot += offset;
	const started = performance.now();
	return tx(async (c) => {
		// Serialize duplicate polls for one local slot before taking a fleet slot.
		// A hash collision only defers a poll; the unique index remains authoritative.
		const poll = await c.query(
			"select pg_try_advisory_xact_lock(hashtext($1::uuid::text),$2::int) acquired",
			[owner, slot],
		);
		if (!poll.rows[0].acquired) return;
		// A busy owner must not lock the last free fleet slot while other
		// owners are polling with SKIP LOCKED. Keep the post-lock recheck.
		const busy = await c.query(
			`select 1 from executions where status='RUNNING'
				and owner_id=$1 and (owner_slot=$2 or segment_owner_slot=$2)`,
			[owner, slot],
		);
		if (busy.rowCount) return;
		const capacity = span("capacity");
		const fleet = (
			await c.query(
				`select f.slot from fleet_slots f where f.slot<=$1 and f.slot>$2
			and not exists(select 1 from executions where status='RUNNING' and f.slot in (fleet_slot,segment_slot))
			order by f.slot limit 1 for update skip locked`,
				[offset + limit, offset],
			)
		).rows[0];
		if (!fleet) return;
		// Re-read after locking the slot. A competing transaction may have just committed.
		const available = await c.query(
			`select 1 where
			(select count(*) from executions where status='RUNNING' and $5 in (engine,segment_engine))<$1 and
			not exists(select 1 from executions where status='RUNNING' and
				($2 in (fleet_slot,segment_slot) or (owner_id=$3 and $4 in (owner_slot,segment_owner_slot))))`,
			[limit, fleet.slot, owner, slot, engine],
		);
		if (!available.rowCount) return;
		const tenant = (
			await c.query(
				`select w.id from workspaces w
			where (select count(*) from executions r where r.workspace_id=w.id and r.status='RUNNING' and $1 in (r.engine,r.segment_engine))<w.concurrency
			and exists(select 1 from executions q join stores s on s.id=q.store_id
				where q.workspace_id=w.id and q.status='QUEUED' and q.engine=$1 and
				(select count(*) from executions r where r.store_id=s.id and r.status='RUNNING' and $1 in (r.engine,r.segment_engine))<s.slot_limit)
			order by w.last_claim nulls first,w.id limit 1 for update of w skip locked`,
				[engine],
			)
		).rows[0];
		if (!tenant) return;
		const run = (
			await c.query(
				`with candidate as (
      select e.id from executions e join workspaces w on w.id=e.workspace_id join stores s on s.id=e.store_id
      where e.status='QUEUED' and w.id=$1 and e.engine=$5
      and (select count(*) from executions where status='RUNNING' and $5 in (engine,segment_engine) and store_id=s.id)<s.slot_limit
      and (select count(*) from executions where status='RUNNING' and $5 in (engine,segment_engine) and workspace_id=w.id)<w.concurrency
      order by e.queued_at-case when kind='SCHEDULED' then interval '0' else interval '1 minute' end,e.id limit 1 for update of e skip locked)
      update executions e set status='RUNNING',started_at=clock_timestamp(),lease_until=clock_timestamp()+interval '45 seconds',
      claim=gen_random_uuid(),owner_id=$2,owner_slot=$3,fleet_slot=$4
      from candidate where e.id=candidate.id returning e.*`,
				[tenant.id, owner, slot, fleet.slot, engine],
			)
		).rows[0];
		if (run) {
			capacity();
			await c.query(
				"update workspaces set last_claim=clock_timestamp() where id=$1",
				[tenant.id],
			);
			await c.query("update executions set acquisition_ms=$2 where id=$1", [
				run.id,
				Math.round(performance.now() - started),
			]);
			await c.query(
				`insert into usage(run_id,workspace_id,queue_ms) values($1,$2,$3)`,
				[
					run.id,
					run.workspace_id,
					Math.min(2147483647, Math.max(0, run.started_at - run.queued_at)),
				],
			);
		}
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
	result: MeasuredResult,
	ms: number,
	final: boolean,
	objects: string[],
) {
	const current = (
		await c.query(
			"select cancel from executions where id=$1 and claim=$2 and status='RUNNING' and lease_until>clock_timestamp() and attempts=$3 for update",
			[r.id, r.claim, n - 1],
		)
	).rows[0];
	if (!current) return true;
	const meter = result.meter;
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
	const serialized = span("serialization");
	const steps = JSON.stringify(result.steps);
	const diagnostics = JSON.stringify(result.diagnostics);
	serialized();
	await c.query("insert into attempts values($1,$2,$3,$4,$5,$6,$7)", [
		r.id,
		n,
		result.status,
		ms,
		result.error,
		steps,
		diagnostics,
	]);
	await usage.record(c, {
		runId: r.id,
		attempt: n,
		browserMs: meter?.browserMs ?? 0,
		bytes,
		captures: objects.length,
	});
	if (meter)
		await c.query(
			`update usage set http_requests=http_requests+$2,api_requests=api_requests+$3,
		http_ms=http_ms+$4,api_ms=api_ms+$5,transfer_bytes=transfer_bytes+$6,browser_launches=browser_launches+$7
		where run_id=$1`,
			[
				r.id,
				meter.http,
				meter.api,
				meter.httpMs,
				meter.apiMs,
				meter.bytes,
				meter.launches,
			],
		);
	const accepted = await c.query(
		`update executions set attempts=$2 where id=$1 and claim=$3 and lease_until>clock_timestamp()`,
		[r.id, n, r.claim],
	);
	if (!accepted.rowCount) throw new Error("Lease expired during persistence");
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
		await confirm(c, r.id, result);
		await record(c, r.id);
	}
	return final;
}
export async function perform(r: Claim, onPersistence?: (ms: number) => void) {
	if (
		!(
			await db.query(
				"select 1 from executions where id=$1 and claim=$2 and status='RUNNING' and lease_until>clock_timestamp() and attempts=0",
				[r.id, r.claim],
			)
		).rowCount
	)
		return;
	const control = new AbortController();
	const pulse = setInterval(async () => {
		try {
			const renewed = await db.query(
				`update executions set lease_until=clock_timestamp()+interval '45 seconds'
        where id=$1 and claim=$2 and not cancel and lease_until>clock_timestamp()`,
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
			let job: MonitorJob | undefined;
			let result: MeasuredResult;
			let ms = 0;
			try {
				if (control.signal.aborted) throw Error("Lease ended");
				const prepared = span("preparation");
				job = await tx(async (c) => {
					const live = await c.query(
						`select cancel from executions where id=$1 and status='RUNNING'
						and claim=$2 and lease_until>clock_timestamp()`,
						[r.id, r.claim],
					);
					if (!live.rowCount)
						throw new Problem(409, "Execution no longer active");
					if (live.rows[0].cancel) {
						// No browser was started for this ordinal. Preserve previous attempts.
						await c.query(
							`update executions set status='CANCELLED',claim=null,
							error='CANCELLED',finished_at=clock_timestamp(),
							duration_ms=least(2147483647,greatest(0,extract(epoch from clock_timestamp()-started_at)*1000))::int
							where id=$1 and claim=$2 and status='RUNNING' and cancel and lease_until>clock_timestamp()`,
							[r.id, r.claim],
						);
						return;
					}
					return loadJob(c, r.id);
				});
				prepared();
				if (!job) return;
				deadline ||= Math.min(
					Date.now() + job.definition.timeoutMs,
					job.chainDeadline ?? Infinity,
				);
				job.definition.timeoutMs = Math.max(1000, deadline - Date.now());
				const start = Date.now();
				result = await executeMonitor(
					job,
					r.id,
					n,
					control.signal,
					deadline,
					r.claim,
				);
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
				const started = performance.now();
				const persisted = span("persistence");
				const done = await tx((c) =>
					persist(c, r, n, result, ms, final, objects),
				).finally(persisted);
				onPersistence?.(performance.now() - started);
				if (done) return;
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
			const waited = span("retryBackoff");
			await delay(backoff, undefined, { signal: control.signal }).catch(
				() => {},
			);
			waited();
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
			`with expired as (
				select e.id from executions e join workspaces w on w.id=e.workspace_id
				where e.finished_at<now()-make_interval(days=>$1)
				and e.queued_at<date_bin(make_interval(hours=>w.period_hours),now(),timestamptz '1970-01-01 00:00:00+00')
				and not exists(select 1 from artifacts where run_id=e.id)
				order by e.finished_at limit 100 for update of e skip locked
			) delete from executions where id in (select id from expired)`,
			[history],
		);
		await c.query("delete from workers where seen<now()-interval '1 day'");
	});
}
export async function tick() {
	await heartbeat();
	await dispatch();
	await reconcile();
	const run =
		(await claim()) ??
		(await claim(worker, 0, "HTTP")) ??
		(await claim(worker, 0, "API")) ??
		(await claim(worker, 0, "HYBRID"));
	if (run) {
		console.log(
			JSON.stringify({ event: "execute", worker, execution: run.id }),
		);
		await perform(run);
	}
	await deliver();
}
