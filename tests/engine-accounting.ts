import assert from "node:assert/strict";
import test from "node:test";
import { client, harness, journeyInput, storeInput } from "./support.ts";

test("engine budgets reconcile once and confirmations annotate the primary incident", async (t) => {
	const h = await harness(t);
	const api = client(h.origin);
	const { claim, perform } = await import("../apps/worker/loop.ts");
	await api.post("/auth/sign-up/email", {
		name: "Owner",
		email: "billing@example.test",
		password: crypto.randomUUID(),
	});
	const w = (await api.post("/workspaces", { name: "Tenant" })).id;
	const path = `/w/${w}`;
	const overview = (filters = "") => api.get(`${path}/overview${filters}`);
	const storeId = (await api.post(`${path}/stores`, storeInput)).id;
	const domain = (await overview()).stores[0].domains[0];
	h.fixture.token = domain.token;
	await api.post(`${path}/domains/${domain.id}/verify`);
	await h.db.query(
		"update workspaces set failures=1,recoveries=1,http_limit=2,api_limit=1 where id=$1",
		[w],
	);
	for (const kind of ["SMTP", "TELEGRAM", "DISCORD"])
		await h.db.query(
			"insert into channels(workspace_id,kind,target) values ($1,$2,'local-only')",
			[w, kind],
		);
	const save = async (task: object, confirmations: object[] = []) =>
		(
			await api.post(`${path}/journeys`, {
				...journeyInput,
				name: "Authorization: Bearer test-canary",
				storeId,
				minutes: null,
				definition: { version: 2, task },
				confirmations,
			})
		).id;
	const start = (id: string, status = 200) =>
		api.post(`${path}/journeys/${id}/run`, {}, status);
	const finish = async (engine: "HTTP" | "API" | "HYBRID") => {
		const lease = await claim(undefined, 0, engine);
		assert.ok(lease);
		await perform(lease);
		await perform(lease);
		return api.get(`${path}/runs/${lease.id}`);
	};
	const http = { engine: "HTTP", path: "/monitor/ok" };
	const json = { engine: "API", path: "/monitor/product" };
	const hybrid = await save({
		engine: "HYBRID",
		segments: [{ task: http }, { task: json }],
	});
	const single = await save(json);
	await start(hybrid);
	await start(single, 429);
	const pending = (await overview()).consumption;
	assert.deepEqual(pending.network.API, {
		limit: 1,
		used: 0,
		reserved: 1,
		available: 0,
	});
	const done = await finish("HYBRID");
	const { consumption, monitoring } = await overview();
	assert.equal(consumption.actual.runs, 1);
	assert.equal(consumption.actual.browser_ms, 0);
	assert.equal(consumption.actual.http_requests, 1);
	assert.equal(consumption.actual.api_requests, 1);
	assert.equal(
		consumption.actual.transfer_bytes,
		Number(done.usage.transfer_bytes),
	);
	assert.ok(consumption.actual.transfer_bytes > 0);
	assert.deepEqual(consumption.network.API, {
		limit: 1,
		used: 1,
		reserved: 0,
		available: 0,
	});
	assert.equal(monitoring.dimensions.runs[0].engine, "HYBRID");
	assert.equal(monitoring.dimensions.engines[0].runs, 1);
	assert.equal(monitoring.dimensions.engines[0].p95_ms, done.run.duration_ms);
	await start(single, 429);
	await h.db.query("update workspaces set api_limit=2 where id=$1", [w]);
	const target = await save({ ...json, path: "/monitor/error" });
	const primary = await save({ ...http, path: "/monitor/recovery" }, [
		{ when: "ON_FAILURE", target },
	]);
	await start(primary);
	await finish("HTTP");
	const child = await finish("API");
	assert.equal(child.run.correlation, "CONFIRMED_FAILURE");
	const failed = await overview();
	assert.equal(failed.monitoring.dimensions.workspace.engine, "MIXED");
	assert.deepEqual(
		failed.monitoring.dimensions.engines.map(
			(e: { engine: string }) => e.engine,
		),
		["API", "HTTP", "HYBRID"],
	);
	assert.equal(failed.incidents.length, 1);
	assert.equal(failed.incidents[0].journey_id, primary);
	const timeline = await api.get(`${path}/incidents/${failed.incidents[0].id}`);
	assert.deepEqual(
		timeline.events.map((e: { kind: string }) => e.kind),
		["OPEN", "CONFIRMED_FAILURE"],
	);
	assert.equal(timeline.events[1].run_id, child.run.id);
	assert.equal(failed.deliveries.length, 3);
	for (const { body } of (await h.db.query("select body from deliveries"))
		.rows) {
		assert.doesNotMatch(body, /Authorization|test-canary|\/artifacts\//);
		assert.match(body, /#runs\//);
	}
	assert.equal(failed.metrics.coverage, null);
	assert.equal((await overview("?engine=HTTP")).runs.length, 1);
	await h.db.query("update workspaces set http_limit=3 where id=$1", [w]);
	h.fixture.recovered = true;
	await start(primary);
	await finish("HTTP");
	const recovered = await overview();
	assert.equal(recovered.incidents[0].status, "RESOLVED");
	assert.equal(recovered.deliveries.length, 6);
	await h.db.query(
		"update workspaces set http_limit=4,api_limit=3,maintenance_start=now()-interval '1 minute',maintenance_end=now()+interval '1 hour' where id=$1",
		[w],
	);
	const muted = await save(http, [{ when: "ON_SUCCESS", target: single }]);
	await start(muted);
	assert.equal((await finish("HTTP")).related.length, 0);
});
