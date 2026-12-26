import { z } from "zod";
import { Problem, tx } from "../../packages/database/index.ts";
import { enqueue } from "../../packages/database/queue.ts";

const batchSize = z.coerce
	.number()
	.int()
	.min(1)
	.max(1000)
	.parse(process.env.SCHEDULE_BATCH ?? 25);

function reason(error: Problem) {
	if (error.message === "Invalid configuration") return "INVALID_CONFIGURATION";
	if (error.status === 429)
		return error.message === "Queue capacity reached"
			? "CAPACITY_EXCEEDED"
			: "QUOTA_EXCEEDED";
	if (error.message === "Verify all navigation domains")
		return "VERIFICATION_EXPIRED";
	if (error.message === "Journey already queued or running") return "OVERLAP";
	return "SKIPPED";
}

async function scheduleOne(journeyId: string) {
	return tx(async (c) => {
		const due = (
			await c.query(
				`
			select p.journey_id,j.workspace_id,j.revision,p.minutes,p.next_at::text first_at,
				(p.invalid_revision=j.revision or v.journey_id is null) quarantined, p.minutes<w.min_minutes restricted,
				now() between w.maintenance_start and w.maintenance_end maintenance,
				floor(extract(epoch from now()-p.next_at)/(60*p.minutes))::int missed
			from schedules p join journeys j on j.id=p.journey_id
			left join versions v on v.journey_id=j.id and v.revision=j.revision
			join stores s on s.id=j.store_id join workspaces w on w.id=j.workspace_id
			where p.journey_id=$1 and p.next_at<=now() and j.active and s.active and not s.archived
			for update of w,j,s,p skip locked`,
				[journeyId],
			)
		).rows[0];
		if (!due) return false;
		const { journey_id: id, workspace_id: workspace, minutes, missed } = due;
		const params = [workspace, id, due.revision, due.first_at, minutes, missed];
		if (missed)
			await c.query(
				`
			insert into occurrences(workspace_id,journey_id,revision,intended_at,minutes,slot_count,reason)
			values($1,$2,$3,$4,$5,$6,'MISSED') on conflict do nothing`,
				params,
			);
		const slot = (
			await c.query(
				`
			insert into occurrences(workspace_id,journey_id,revision,intended_at,minutes)
			values($1,$2,$3,$4::timestamptz+make_interval(mins=>$5::int*$6::int),$5)
			on conflict do nothing returning intended_at::text`,
				params,
			)
		).rows[0];
		let skip = due.quarantined
			? "INVALID_CONFIGURATION"
			: due.maintenance
				? "MAINTENANCE"
				: due.restricted
					? "SKIPPED"
					: null;
		let execution: string | null = null;
		if (slot && !skip) {
			try {
				execution = (await enqueue(c, workspace, id, false)).id;
			} catch (error) {
				if (!(error instanceof Problem)) throw error;
				skip = reason(error);
			}
		}
		// Independent writes to already locked rows. A conflicting occurrence
		// supplies a null timestamp so it can never overwrite the winner.
		await c.query(
			`with outcome as (
				update occurrences set execution_id=$3, reason=$4
				where journey_id=$1 and intended_at=$2
			), advance as (
				update schedules set next_at=next_at+make_interval(mins=>minutes*$5::int),
					invalid_revision=$6 where journey_id=$1
			)
			update workspaces set last_dispatch=clock_timestamp() where id=$7`,
			[
				id, slot?.intended_at ?? null, execution, skip, missed + 1,
				skip === "INVALID_CONFIGURATION" ? due.revision : null, workspace,
			],
		);
		return true;
	});
}

export async function dispatch(limit = batchSize) {
	// Rank once, not once per admission. These are hints only: another scheduler may
	// advance the cursor before scheduleOne takes the locks and rechecks eligibility.
	const candidates = await tx(
		async (c) =>
			(
				await c.query(
					`select p.journey_id
		from schedules p join journeys j on j.id=p.journey_id
		join stores s on s.id=j.store_id join workspaces w on w.id=j.workspace_id
		where p.next_at<=now() and j.active and s.active and not s.archived
		order by row_number() over(partition by w.id order by p.next_at,p.journey_id),
			w.last_dispatch nulls first,p.next_at,p.journey_id limit $1`,
					[limit * 2],
				)
			).rows,
	);
	let processed = 0;
	for (const row of candidates) {
		if (await scheduleOne(row.journey_id)) processed++;
		if (processed === limit) break;
	}
	return processed;
}
