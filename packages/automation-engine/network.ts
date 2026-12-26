import type { Failure, Result } from "../contracts/index.ts";
import type { NetworkTask } from "../contracts/monitor.ts";
import { validateJson } from "./api-checks.ts";
import {
	EgressError,
	fetchPinned,
	firstHeader,
	type EgressResponse,
	type HopMetrics,
} from "./egress.ts";
import { statusForFailure, TEST_ORIGIN } from "./policy.ts";

type Context = {
	// Supplied by the worker after rechecking ownership, never from task JSON.
	origin: string;
	signal: AbortSignal;
	deadline: number;
	credential?: { origin: string; secretId: string; value: string };
};

function assertion(
	task: NetworkTask,
	response: EgressResponse,
	duration: number,
	hops: HopMetrics[],
) {
	const { status, headers, body } = response;
	if (
		!task.statuses.some((s) =>
			typeof s === "number" ? status === s : status >= s[0] && status <= s[1],
		)
	)
		return task.engine === "API" ? "API_RESPONSE" : "HTTP_STATUS";
	if (task.maxResponseMs !== undefined && duration > task.maxResponseMs)
		return "PERFORMANCE";
	const minimum = task.minTlsDays;
	if (
		minimum !== undefined &&
		hops.some((hop) => hop.tlsDays === undefined || hop.tlsDays < minimum)
	)
		return "TLS";
	if (
		task.expectedHeaders.some(
			({ name, value }) => firstHeader(headers, name) !== value,
		)
	)
		return "HEADER";
	const mime = response.contentType.split(";")[0].trim().toLowerCase();
	if (task.contentType && mime !== task.contentType.toLowerCase())
		return "CONTENT_TYPE";
	if (task.method === "HEAD") return;
	if ((firstHeader(headers, "content-encoding") ?? "identity") !== "identity")
		return "ENCODING";
	if (task.engine === "API") {
		if (mime !== "application/json" && !mime.endsWith("+json"))
			return "API_RESPONSE";
		return validateJson(body, task.checks);
	}
	if (body.length < task.minBytes || body.length > task.maxBytes) return "SIZE";
	if (
		task.html &&
		(mime !== "text/html" ||
			!/<(?:!doctype\s+html|html)\b/i.test(body.toString("utf8", 0, 4096)))
	)
		return "HTML";
	if (
		task.contains.some((s) => !body.includes(s)) ||
		task.excludes.some((s) => body.includes(s))
	)
		return "CONTENT";
}

export async function executeNetwork(task: NetworkTask, context: Context) {
	const started = performance.now();
	const hops: HopMetrics[] = [];
	const { origin, deadline, signal, credential } = context;
	const fixture =
		process.env.NODE_ENV === "test" &&
		process.env.CRP_TEST_STORE === "1" &&
		origin === TEST_ORIGIN;
	const allowed = (url: URL) => {
		if (
			url.origin !== origin ||
			url.username ||
			url.password ||
			(!fixture && (url.protocol !== "https:" || url.port !== ""))
		)
			throw new EgressError(
				"SECURITY_POLICY_VIOLATION",
				"destination rejected",
			);
	};
	let error: Failure | undefined;
	let reason: string | undefined;
	const controller = new AbortController();
	const combined = AbortSignal.any([signal, controller.signal]);
	const timer = setTimeout(
		() => controller.abort(),
		Math.max(1, deadline - Date.now()),
	);
	try {
		const url = new URL(task.path, origin);
		allowed(url);
		for (const { name, value } of task.query)
			url.searchParams.append(name, value);
		const auth = task.engine === "API" ? task.auth : undefined;
		if (
			auth &&
			(!credential ||
				auth.secretId !== credential.secretId ||
				credential.origin !== origin)
		)
			throw new EgressError(
				"SECURITY_POLICY_VIOLATION",
				"missing scoped credential",
			);
		const request = fetchPinned(
			url.href,
			{
				method: task.method,
				headers: { ...task.headers } as Record<string, string>,
			},
			{
				signal: combined,
				deadline,
				allowPrivate: fixture,
				isAllowed: allowed,
				maxRedirects: task.redirects,
				maxBytes: 1_048_576,
				monitor: {
					onHop: (hop) => hops.push(hop),
					credential:
						auth && credential
							? {
									origin,
									name: auth.kind === "bearer" ? "authorization" : "x-api-key",
									value:
										auth.kind === "bearer"
											? `Bearer ${credential.value}`
											: credential.value,
								}
							: undefined,
				},
			},
		);
		// DNS may outlive the request. Return on cancellation and prevent late connects.
		const response = await Promise.race([
			request,
			new Promise<never>((_, reject) => {
				const cancel = () => reject(new EgressError("CANCELLED", "cancelled"));
				if (combined.aborted) cancel();
				else combined.addEventListener("abort", cancel, { once: true });
			}),
		]);
		reason = assertion(task, response, performance.now() - started, hops);
		if (reason) error = "ASSERTION_FAILED";
	} catch (e) {
		error = signal.aborted
			? "CANCELLED"
			: controller.signal.aborted
				? "TIMEOUT"
				: e instanceof EgressError
					? e.failure
					: "INVALID_CONFIGURATION";
		reason = error;
	} finally {
		clearTimeout(timer);
	}
	const status: Result["status"] = error ? statusForFailure(error) : "PASSED";
	const metrics = {
		durationMs: performance.now() - started,
		hops,
		bytes: hops.reduce((sum, h) => sum + h.bytes, 0),
		http: hops.at(-1)?.status,
		redirects: Math.max(0, hops.length - 1),
	};
	return { status, error, reason, metrics };
}
