import type { MonitorJob } from "../../packages/database/queue.ts";
import type { Result } from "../../packages/contracts/index.ts";
import { tasksOf } from "../../packages/contracts/monitor.ts";
import { executeNetwork } from "../../packages/automation-engine/network.ts";
import { span } from "../../packages/automation-engine/profile.ts";
import { browser } from "./adapters.ts";

function meter() {
	return {
		http: 0,
		api: 0,
		httpMs: 0,
		apiMs: 0,
		bytes: 0,
		browserMs: 0,
		launches: 0,
	};
}
export type MeasuredResult = Result & { meter?: ReturnType<typeof meter> };

export async function executeMonitor(
	job: MonitorJob,
	runId: string,
	attempt: number,
	signal: AbortSignal,
	deadline: number,
): Promise<MeasuredResult> {
	const { credentials, definition, ...payload } = job;
	const task = tasksOf(definition)[0];
	const usage = meter();
	if (task.engine === "BROWSER") {
		const started = Date.now();
		const finished = span("browser");
		const response = await browser
			.execute(
				{
					version: 1,
					engine: "BROWSER",
					runId,
					attempt,
					payload: { ...payload, definition: task.journey },
				},
				signal,
			)
			.finally(finished);
		if (
			response.version !== 1 ||
			response.runId !== runId ||
			response.attempt !== attempt
		)
			throw Error("Mismatched engine result");
		usage.browserMs = Date.now() - started;
		usage.launches = response.result.error === "INVALID_CONFIGURATION" ? 0 : 1;
		return { ...response.result, meter: usage };
	}
	const auth = task.engine === "API" ? task.auth : undefined;
	const { status, error, reason, metrics } = await executeNetwork(task, {
		signal,
		deadline,
		origin: job.baseUrl,
		credential: auth
			? {
					origin: job.baseUrl,
					secretId: auth.secretId,
					value: credentials[auth.secretId],
				}
			: undefined,
	});
	const durationMs = Math.round(metrics.durationMs);
	usage[task.engine === "HTTP" ? "http" : "api"] = metrics.hops.length;
	usage[task.engine === "HTTP" ? "httpMs" : "apiMs"] = durationMs;
	usage.bytes = metrics.bytes;
	const step = {
		id: task.engine,
		engine: task.engine,
		status,
		error,
		reason,
		durationMs,
		http: metrics.http,
		metrics,
	};
	return {
		status,
		error,
		message: reason,
		stepId: error ? step.id : undefined,
		steps: [step],
		diagnostics: [],
		shots: [],
		meter: usage,
	};
}
