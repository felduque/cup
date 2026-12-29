import { setTimeout as delay } from "node:timers/promises";
import { db, tx } from "../../packages/database/index.ts";

type Leaf = "HTTP" | "API" | "BROWSER";

// Use the same advisory key, fleet row and workspace locks as standalone claims.
export async function reserveSegment(
	id: string,
	claim: string,
	engine: Leaf,
	deadline: number,
	signal: AbortSignal,
) {
	const offset = { HTTP: 256, API: 512, BROWSER: 0 }[engine];
	const limit = Number(
		process.env[
			engine === "BROWSER" ? "CONCURRENCY" : `${engine}_CONCURRENCY`
		] ?? 1,
	);
	const slots = Number(
		process.env[engine === "BROWSER" ? "WORKER_SLOTS" : `${engine}_SLOTS`] ?? 1,
	);
	while (!signal.aborted && Date.now() < deadline) {
		const acquired = await tx(async (c) => {
			const run = (
				await c.query(
					`select * from executions where id=$1 and claim=$2 and not cancel
				and status='RUNNING' and lease_until>clock_timestamp() and segment_slot is null for update`,
					[id, claim],
				)
			).rows[0];
			if (!run) return "lost";
			for (let i = offset; i < offset + slots; i++) {
				if (
					!(
						await c.query(
							"select pg_try_advisory_xact_lock(hashtext($1::uuid::text),$2::int) ok",
							[run.owner_id, i],
						)
					).rows[0].ok
				)
					continue;
				if (
					(
						await c.query(
							`select 1 from executions where status='RUNNING' and owner_id=$1 and $2 in (owner_slot,segment_owner_slot)`,
							[run.owner_id, i],
						)
					).rowCount
				)
					continue;
				const fleet = (
					await c.query(
						`select f.slot from fleet_slots f where slot>$1 and slot<=$2
					and not exists(select from executions where status='RUNNING' and f.slot in (fleet_slot,segment_slot))
					order by slot limit 1 for update skip locked`,
						[offset, offset + limit],
					)
				).rows[0];
				if (!fleet) return;
				if (
					!(
						await c.query(
							"select id from workspaces where id=$1 for update skip locked",
							[run.workspace_id],
						)
					).rowCount
				)
					return;
				return (
					await c.query(
						`update executions e set segment_engine=$3,segment_owner_slot=$4,segment_slot=$5
					from workspaces w,stores s where e.id=$1 and e.claim=$2 and e.workspace_id=w.id and e.store_id=s.id
					and e.lease_until>clock_timestamp()
					and not exists(select from executions where status='RUNNING' and $5 in (fleet_slot,segment_slot))
					and (select count(*) from executions where status='RUNNING' and $3 in (engine,segment_engine) and workspace_id=w.id)<w.concurrency
					and (select count(*) from executions where status='RUNNING' and $3 in (engine,segment_engine) and store_id=s.id)<s.slot_limit`,
						[id, claim, engine, i, fleet.slot],
					)
				).rowCount;
			}
		});
		if (acquired === "lost") return;
		if (acquired)
			return () =>
				db.query(
					`update executions set segment_engine=null,segment_slot=null,segment_owner_slot=null
			where id=$1 and claim=$2 and status='RUNNING'`,
					[id, claim],
				);
		await delay(75, undefined, { signal }).catch(() => {});
	}
}
