import type { MonitorJob } from "../../packages/database/queue.ts";
import type { Result } from "../../packages/contracts/index.ts";
import { tasksOf } from "../../packages/contracts/monitor.ts";
import { executeNetwork } from "../../packages/automation-engine/network.ts";
import { span } from "../../packages/automation-engine/profile.ts";
import { browser } from "./adapters.ts";
import { reserveSegment } from "./segment-capacity.ts";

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
	claim: string,
): Promise<MeasuredResult> {
	const { credentials, definition, chainDeadline, ...payload } = job;
	if (chainDeadline && Date.now() >= chainDeadline)
		return {
			status: "TIMED_OUT",
			error: "TIMEOUT",
			steps: [],
			shots: [],
			diagnostics: [],
		};
	if (definition.version === 2 && definition.task.engine === "HYBRID") {
		const total = meter();
		const output: MeasuredResult = {
			status: "PASSED",
			steps: [],
			shots: [],
			diagnostics: [],
			meter: total,
		};
		let passed = true;
		for (const [index, segment] of definition.task.segments.entries()) {
			const id = String(index + 1);
			const { engine } = segment.task;
			const meta = { id, engine };
			if (
				!segment.enabled ||
				output.status !== "PASSED" ||
				(segment.when !== "ALWAYS" &&
					(segment.when === "ON_SUCCESS") !== passed)
			) {
				const skip = {
					...meta,
					status: "SKIPPED",
					durationMs: 0,
					reason: !segment.enabled
						? "DISABLED"
						: output.status !== "PASSED"
							? "STOPPED"
							: "CONDITION",
				};
				output.steps.push(skip);
				continue;
			}
			const start = Date.now();
			const end = Math.min(
				deadline,
				start + (segment.timeoutMs ?? definition.timeoutMs),
			);
			const release = await reserveSegment(runId, claim, engine, end, signal);
			try {
				const remaining = end - Date.now();
				let child: MeasuredResult;
				if (!release || remaining <= 0 || signal.aborted) {
					child = {
						status: "TIMED_OUT",
						error: "TIMEOUT",
						steps: [],
						diagnostics: [],
						shots: [],
					};
				} else {
					const timer = AbortSignal.timeout(remaining);
					child = await executeMonitor(
						{ ...job, definition: { ...definition, task: segment.task } },
						runId,
						attempt,
						AbortSignal.any([signal, timer]),
						end,
						claim,
					);
					if (timer.aborted && !signal.aborted) {
						child.status = "TIMED_OUT";
						child.error = "TIMEOUT";
					}
				}
				if (child.meter)
					for (const key of Object.keys(total) as (keyof typeof total)[])
						total[key] += child.meter[key];
				passed = child.status === "PASSED";
				const warning =
					!passed &&
					segment.onFailure === "WARN" &&
					["FAILED", "TIMED_OUT"].includes(child.status) &&
					Date.now() < deadline;
				const step = {
					...meta,
					status: child.status,
					error: child.error,
					reason: child.message,
					warning,
					durationMs: Date.now() - start,
					http: child.steps.at(-1)?.http,
					steps: child.steps,
					usage: child.meter,
				};
				output.steps.push(step);
				output.shots.push(
					...child.shots.map((s) => ({ ...s, stepId: `${id}:${s.stepId}` })),
				);
				output.diagnostics.push(...child.diagnostics);
				if (!passed && !warning)
					Object.assign(output, {
						status: child.status,
						error: child.error,
						stepId: id,
						message: child.message,
					});
			} finally {
				await release?.();
			}
		}
		return output;
	}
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
					payload: {
						...payload,
						definition: {
							...task.journey,
							evidence: definition.evidence && task.journey.evidence,
							timeoutMs: Math.min(
								task.journey.timeoutMs,
								Math.max(1000, deadline - Date.now()),
							),
						},
					},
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
		usage.launches = response.result.browserAcquired ? 1 : 0;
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
