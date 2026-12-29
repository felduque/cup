import assert from "node:assert/strict";
import test from "node:test";
import { client, harness, journeyInput, storeInput } from "./support.ts";

test("S5/S13 hybrid accounting, retry reconciliation, admission concurrency", async (t) => {
	const h = await harness(t);
	const api = client(h.origin);
	await api.post("/auth/sign-up/email", {
		name: "Probe",
		email: "probe-s5@example.test",
		password: crypto.randomUUID(),
	});
	const w = (await api.post("/workspaces", { name: "Probe" })).id;
	const path = `/w/${w}`;
	const storeId = (await api.post(`${path}/stores`, storeInput)).id;
	const domain = (await api.get(`${path}/overview`)).stores[0].domains[0];
	h.fixture.token = domain.token;
	await api.post(`${path}/domains/${domain.id}/verify`);
	const save = async (
		task: object,
		confirmations: object[] = [],
		retries = 0,
	) =>
		(
			await api.post(`${path}/journeys`, {
				...journeyInput,
				storeId,
				minutes: null,
				definition: { version: 2, task, retries },
				confirmations,
			})
		).id;
	const { claim, perform } = await import("../apps/worker/loop.ts");
	const overview = (q = "") => api.get(`${path}/overview${q}`);
	const http = { engine: "HTTP", path: "/monitor/ok" };
	const apiTask = { engine: "API", path: "/monitor/product" };
	await h.db.query(
		"update workspaces set http_limit=2,api_limit=3 where id=$1",
		[w],
	);

	const hybrid = await save({
		engine: "HYBRID",
		segments: [{ task: http }, { task: apiTask }, { task: http }],
	});
	const single = await save(http);
	await api.post(`${path}/journeys/${hybrid}/run`, {});
	const pending = (await overview()).consumption.network;
	assert.deepEqual(pending.HTTP, {
		limit: 2,
		used: 0,
		reserved: 2,
		available: 0,
	});
	assert.deepEqual(pending.API, {
		limit: 3,
		used: 0,
		reserved: 1,
		available: 2,
	});

	// Rejected admission leaves executions byte-identical.
	const hash = async () =>
		(
			await h.db.query(
				"select md5(coalesce(string_agg(e::text,'|' order by e::text),'')) v from executions e",
			)
		).rows[0].v;
	const before = await hash();
	const denied = await api.raw(`${path}/journeys/${single}/run`, 429, {});
	assert.deepEqual(await denied.json(), {
		error: "Network request limit reached",
	});
	assert.equal(await hash(), before, "rejected enqueue stores nothing");

	const lease = await claim(undefined, 0, "HYBRID");
	assert.ok(lease);
	await perform(lease);
	await perform(lease); // repeated perform must not double count
	const detail = await api.get(`${path}/runs/${lease.id}`);
	const usage = detail.usage;
	assert.deepEqual(
		[usage.http_requests, usage.api_requests, usage.browser_launches],
		[2, 1, 0],
	);
	assert.ok(usage.transfer_bytes > 0);
	const after = (await overview()).consumption;
	assert.equal(after.actual.runs, 1);
	assert.equal(after.actual.http_requests, 2);
	assert.equal(after.actual.api_requests, 1);
	assert.equal(after.actual.transfer_bytes, Number(usage.transfer_bytes));
	assert.equal(after.actual.browser_launches, 0);
	assert.ok(after.actual.http_ms > 0);
	assert.ok(after.actual.api_ms > 0);
	assert.deepEqual(after.network.HTTP, {
		limit: 2,
		used: 2,
		reserved: 0,
		available: 0,
	});
	assert.deepEqual(after.network.API, {
		limit: 3,
		used: 1,
		reserved: 0,
		available: 2,
	});

	const monitoring = (await overview()).monitoring;
	assert.equal(monitoring.dimensions.engines.length, 1);
	assert.equal(monitoring.dimensions.engines[0].engine, "HYBRID");
	assert.equal(monitoring.dimensions.engines[0].runs, 1);
	assert.equal(monitoring.dimensions.engines[0].p95_ms, detail.run.duration_ms);
	assert.equal(monitoring.dimensions.runs[0].engine, "HYBRID");

	// Retry: reserved 2 for one retry; both hops charged once.
	const flaky = await save({ engine: "API", path: "/monitor/flaky" }, [], 1);
	await api.post(`${path}/journeys/${flaky}/run`, {});
	const mid = (await overview()).consumption.network.API;
	assert.deepEqual(mid, { limit: 3, used: 1, reserved: 2, available: 0 });
	const retryLease = await claim(undefined, 0, "API");
	assert.ok(retryLease);
	await perform(retryLease);
	const retryDetail = await api.get(`${path}/runs/${retryLease.id}`);
	assert.equal(retryDetail.run.status, "PASSED");
	assert.equal(retryDetail.usage.api_requests, 2);
	const afterRetry = (await overview()).consumption.network.API;
	assert.deepEqual(afterRetry, {
		limit: 3,
		used: 3,
		reserved: 0,
		available: 0,
	});

	// Mid-flight retry: settled hops subtract from the live reservation.
	await h.db.query("update workspaces set api_limit=10 where id=$1", [w]);
	const running = (
		await h.db.query(
			`insert into executions(workspace_id,store_id,journey_id,revision,kind,status,snapshot,device,engine,reserved_api)
			select workspace_id,store_id,id,revision,'MANUAL','RUNNING','{}','network','API',2 from journeys where id=$1 returning id`,
			[flaky],
		)
	).rows[0].id;
	await h.db.query(
		"insert into usage(run_id,workspace_id,queue_ms,api_requests) values($1,$2,0,1)",
		[running, w],
	);
	const inflight = (await overview()).consumption.network.API;
	assert.deepEqual(inflight, { limit: 10, used: 4, reserved: 1, available: 5 });

	// Concurrent admission for the same limit admits exactly one.
	await h.db.query(
		"update executions set status='CANCELLED' where status in ('QUEUED','RUNNING')",
	);
	const usedNow = (await overview()).consumption.network.API.used;
	await h.db.query("update workspaces set api_limit=$2 where id=$1", [
		w,
		usedNow + 1,
	]);
	const a = await save({ engine: "API", path: "/monitor/product" });
	const b = await save({ engine: "API", path: "/monitor/product" });
	const countBefore = (
		await h.db.query(
			"select count(*)::int n from executions where workspace_id=$1",
			[w],
		)
	).rows[0].n;
	const raws = await Promise.all([
		api.raw(`${path}/journeys/${a}/run`, 200, {}).catch((e) => e),
		api.raw(`${path}/journeys/${b}/run`, 200, {}).catch((e) => e),
	]);
	const statuses = raws.map((r: unknown) => {
		if (r instanceof Response) return r.status;
		assert.ok(r instanceof assert.AssertionError);
		return r.actual;
	});
	const countAfter = (
		await h.db.query(
			"select count(*)::int n from executions where workspace_id=$1",
			[w],
		)
	).rows[0].n;
	assert.equal(
		countAfter - countBefore,
		1,
		`exactly one admitted: ${JSON.stringify(statuses)}`,
	);
	assert.deepEqual(
		statuses.slice().sort(),
		[200, 429],
		`statuses ${JSON.stringify(statuses)}`,
	);
});
