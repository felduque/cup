import type { Result } from "../../packages/contracts/index.ts";
import {
	Confirmations,
	type Confirmation,
} from "../../packages/contracts/monitor.ts";
import { Problem, type Tx } from "../../packages/database/index.ts";
import { enqueue } from "../../packages/database/queue.ts";

export function matches(rule: Confirmation, result: Result) {
	switch (rule.when) {
		case "ON_SUCCESS":
			return result.status === "PASSED";
		case "ON_FAILURE":
			return result.status === "FAILED" || result.status === "TIMED_OUT";
		case "ON_TIMEOUT":
			return result.status === "TIMED_OUT";
		case "ON_ASSERTION_FAILED":
			return result.error === "ASSERTION_FAILED";
		case "ON_HTTP_STATUS":
			return result.steps.some((s) => s.http === rule.status);
		case "ON_RESPONSE_TIME_EXCEEDED":
			return (
				result.message === "PERFORMANCE" ||
				result.steps.some((s) => "reason" in s && s.reason === "PERFORMANCE")
			);
	}
}

// Completion and child admission commit together. A rejected child must not
// roll back a valid parent attempt or bypass normal queue admission.
export async function confirm(c: Tx, id: string, result: Result) {
	if (!["FAILED", "PASSED", "TIMED_OUT"].includes(result.status)) return;
	const row = (
		await c.query(
			`select e.*,v.confirmations,p.status parent_status,p.engine parent_engine
		from executions e join versions v on v.journey_id=e.journey_id and v.revision=e.revision
		left join executions p on p.id=e.parent_id and p.workspace_id=e.workspace_id
		where e.id=$1 and e.kind<>'PREVIEW'`,
			[id],
		)
	).rows[0];
	if (!row) return;
	if (row.parent_status) {
		const agree =
			(row.parent_status === "PASSED") === (row.status === "PASSED");
		await c.query("update executions set correlation=$2 where id=$1", [
			id,
			agree
				? row.status === "PASSED"
					? "CONFIRMED_SUCCESS"
					: "CONFIRMED_FAILURE"
				: row.parent_engine === row.engine
					? "RESULT_DISCREPANCY"
					: "ENGINE_DISCREPANCY",
		]);
	}
	const rules = Confirmations.parse(row.confirmations).filter(
		(r) =>
			matches(r, result) && row.depth < Math.min(row.depth_limit, r.maxDepth),
	);
	if (!rules.length) return;
	const active = await c.query(
		`select id from workspaces where id=$1 and
		(now() between maintenance_start and maintenance_end) is not true for update`,
		[row.workspace_id],
	);
	if (!active.rowCount) return;
	const root = row.root_id ?? id;
	for (const rule of rules) {
		const allowed = await c.query(
			`select 1 where coalesce($1::timestamptz,clock_timestamp()+interval '5 minutes')>clock_timestamp()
			and (select count(*) from executions where root_id=$2)<6
			and not exists(select from executions where journey_id=$3 and (id=$2 or root_id=$2 or
				(kind='DERIVED' and queued_at>clock_timestamp()-make_interval(secs=>$4))))`,
			[row.chain_deadline, root, rule.target, rule.cooldown],
		);
		if (!allowed.rowCount) continue;
		try {
			const child = await enqueue(c, row.workspace_id, rule.target, false);
			await c.query(
				`update executions set kind='DERIVED',parent_id=$2,root_id=$3,trigger_reason=$4,depth=$5,
				chain_deadline=coalesce($6::timestamptz,clock_timestamp()+interval '5 minutes'),depth_limit=$7 where id=$1`,
				[
					child.id,
					id,
					root,
					rule.when,
					row.depth + 1,
					row.chain_deadline,
					Math.min(row.depth_limit, rule.maxDepth),
				],
			);
		} catch (error) {
			if (!(error instanceof Problem)) throw error;
		}
	}
}
