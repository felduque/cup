import type {
	ArtifactStorage,
	ExecutionEngine,
	QuotaPolicy,
	SchedulingPolicy,
	UsageRecorder,
} from "../../packages/contracts/execution.ts";
import type { Tx } from "../../packages/database/index.ts";
import { forecast } from "../../packages/database/queue.ts";
import { get, put, remove } from "../../packages/database/storage.ts";
import { dispatch } from "./scheduler.ts";

export const scheduling: SchedulingPolicy = { version: 1, dispatch };
export const quota: QuotaPolicy<Tx> = { version: 1, forecast };
export const storage: ArtifactStorage = { version: 1, get, put, remove };
export const browser: ExecutionEngine = {
	version: 1,
	async execute(job, signal) {
		if (job.version !== 1 || job.engine !== "BROWSER")
			throw Error("Unsupported execution protocol");
		const { execute } = await import("../../packages/automation-engine/index.ts");
		return {
			version: 1,
			runId: job.runId,
			attempt: job.attempt,
			result: await execute(job.payload, signal),
		};
	},
};
export const usage: UsageRecorder<Tx> = {
	version: 1,
	async record(c, event) {
		const updated = await c.query(
			"update usage set browser_ms=browser_ms+$2,retries=$3,bytes=bytes+$4,captures=captures+$5 where run_id=$1",
			[
				event.runId,
				event.browserMs,
				event.attempt - 1,
				event.bytes,
				event.captures,
			],
		);
		if (!updated.rowCount) throw Error("Missing usage record");
	},
};
