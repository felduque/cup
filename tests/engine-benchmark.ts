import assert from "node:assert/strict";
import test from "node:test";
import type { EngineKind } from "../packages/contracts/execution.ts";
import { client, harness, journeyInput, storeInput } from "./support.ts";

test("compare local availability probes and checkout coverage", {
	timeout: 120000,
}, async (t) => {
	const h = await harness(t);
	const api = client(h.origin);
	const { claim, perform } = await import("../apps/worker/loop.ts");
	await api.post("/auth/sign-up/email", {
		name: "Bench",
		email: "bench@example.test",
		password: crypto.randomUUID(),
	});
	const w = (await api.post("/workspaces", { name: "Bench" })).id;
	const path = `/w/${w}`;
	const storeId = (await api.post(`${path}/stores`, storeInput)).id;
	const domain = (await api.get(`${path}/overview`)).stores[0].domains[0];
	h.fixture.token = domain.token;
	await api.post(`${path}/domains/${domain.id}/verify`);
	const endpoint = "/monitor/product";
	const http = { engine: "HTTP", path: endpoint, statuses: [200] };
	const json = {
		engine: "API",
		path: endpoint,
		statuses: [200],
		checks: [{ op: "gt", path: ["price"], value: 0 }],
	};
	const browser = {
		version: 1,
		steps: [
			{ id: "page", action: "navigate", value: endpoint },
			{ id: "status", action: "http", value: "200" },
		],
	};
	const hybrid = (...tasks: object[]) => ({
		version: 2,
		task: { engine: "HYBRID", segments: tasks.map((task) => ({ task })) },
	});
	const checkout = { engine: "BROWSER", journey: journeyInput.definition };
	const scenarios: [string, EngineKind, object, number][] = [
		["http", "HTTP", { version: 2, task: http }, 10],
		["api", "API", { version: 2, task: json }, 10],
		["network-hybrid", "HYBRID", hybrid(http, json), 10],
		["browser", "BROWSER", browser, 10],
		["checkout", "BROWSER", journeyInput.definition, 5],
		["full-hybrid", "HYBRID", hybrid(http, json, checkout), 5],
		[
			"early-stop",
			"HYBRID",
			hybrid({ ...http, path: "/monitor/error" }, json, checkout),
			5,
		],
	];
	for (const [name, engine, definition, n] of scenarios) {
		const journey = (
			await api.post(`${path}/journeys`, {
				...journeyInput,
				storeId,
				name,
				minutes: null,
				definition,
			})
		).id;
		const run = async () => {
			const { id } = await api.post(`${path}/journeys/${journey}/run`);
			const lease = await claim(undefined, 0, engine);
			assert.ok(lease && lease.id === id);
			await perform(lease);
			return id;
		};
		await run();
		const ids: string[] = [];
		const before = h.fixture.responseBytes;
		const cpu = process.cpuUsage();
		const started = performance.now();
		let peak = process.memoryUsage.rss();
		const timer = setInterval(() => {
			peak = Math.max(peak, process.memoryUsage.rss());
		}, 20);
		try {
			for (let i = 0; i < n; i++) ids.push(await run());
		} finally {
			clearInterval(timer);
		}
		const elapsed = performance.now() - started;
		const { user, system } = process.cpuUsage(cpu);
		const bytes = h.fixture.responseBytes - before;
		const report = (
			await h.db.query(
				`select count(*)::int runs,
			count(*) filter(where e.status<>'PASSED')::int failures,
			percentile_cont(.5) within group(order by e.duration_ms) p50_ms,
			percentile_cont(.95) within group(order by e.duration_ms) p95_ms,
			sum(browser_launches)::int launches,sum(browser_ms)::int browser_ms,
			sum(http_requests+api_requests)::int requests,sum(transfer_bytes)::int body_bytes,
			sum(pg_column_size(e)+pg_column_size(u)+pg_column_size(a))::int row_bytes
			from executions e join usage u on e.id=u.run_id join attempts a on a.run_id=e.id
			where e.id=any($1::uuid[])`,
				[ids],
			)
		).rows[0];
		assert.equal(report.runs, n);
		assert.equal(report.failures, name === "early-stop" ? n : 0, name);
		assert.equal(
			report.launches,
			engine === "BROWSER" || name === "full-hybrid" ? n : 0,
		);
		assert.ok(bytes > 0);
		console.log(
			JSON.stringify({
				name,
				...report,
				response_bytes: bytes,
				wall_ms: Math.round(elapsed),
				runs_s: +((n * 1000) / elapsed).toFixed(2),
				node_cpu_ms: Math.round((user + system) / 1000),
				node_rss_mib: +(peak / 1048576).toFixed(1),
			}),
		);
	}
});
