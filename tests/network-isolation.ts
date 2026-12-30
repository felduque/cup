import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { client, harness, journeyInput, storeInput } from "./support.ts";

test("network quotas, lease fencing and scoped credentials stay isolated", async (t) => {
	process.env.HTTP_CONCURRENCY = "10";
	process.env.API_CONCURRENCY = "10";
	const h = await harness(t);
	const { db } = h;
	const { claim, perform, reconcile } = await import("../apps/worker/loop.ts");
	const { schemaStatus } = await import("../packages/database/schema.ts");
	const { migrate } = await import("../packages/database/migrate.ts");
	const { tx } = await import("../packages/database/index.ts");
	const { loadJob } = await import("../packages/database/queue.ts");
	const api = client(h.origin);
	await api.post("/auth/sign-up/email", {
		name: "Owner",
		email: "owner@example.test",
		password: crypto.randomUUID(),
	});
	async function setup(name: string) {
		const w = (await api.post("/workspaces", { name })).id;
		const path = `/w/${w}`;
		const storeId = (await api.post(`${path}/stores`, storeInput)).id;
		const domain = (await api.get(`${path}/overview`)).stores[0].domains[0];
		h.fixture.token = domain.token;
		await api.post(`${path}/domains/${domain.id}/verify`);
		return { w, path, storeId };
	}
	const save = (ws: { path: string; storeId: string }, body: object, id = "") =>
		api.post(`${ws.path}/journeys${id ? `/${id}` : ""}`, {
			...journeyInput,
			storeId: ws.storeId,
			minutes: null,
			...body,
		});
	const run = (ws: { path: string }, id: string) =>
		api.post(`${ws.path}/journeys/${id}/run`);
	const httpTask = (extra: object = {}) => ({
		version: 2,
		task: {
			engine: "HTTP",
			path: "/monitor/product",
			contains: ["price"],
			...extra,
		},
	});
	const apiTask = (extra: object = {}) => ({
		version: 2,
		task: {
			engine: "API",
			path: "/monitor/product",
			checks: [{ op: "gt", path: ["price"], value: 0 }],
			...extra,
		},
	});

	// --- 004 admission ---
	assert.equal(await schemaStatus(), "READY");
	const cols = (
		await db.query(`select table_name,column_name from information_schema.columns
		where (table_name='executions' and column_name in ('engine','reserved_http','reserved_api'))
		or (table_name='usage' and column_name in ('http_requests','api_requests','browser_launches'))
		or (table_name='workspaces' and column_name in ('http_limit','api_limit'))
		or (table_name='secrets' and column_name='origin')`)
	).rows;
	assert.equal(cols.length, 9);
	assert.equal(
		Number((await db.query("select count(*) n from fleet_slots")).rows[0].n),
		1024,
	);

	// --- resource isolation: Browser slot held, HTTP/API still claim and run ---
	const A = await setup("A");
	const B = await setup("B");
	const browserJourney = await save(A, {});
	await run(A, browserJourney.id);
	const httpA = await save(A, { name: "HTTP A", definition: httpTask() });
	const httpB = await save(B, { name: "HTTP B", definition: httpTask() });
	const apiA = await save(A, { name: "API A", definition: apiTask() });
	await run(A, httpA.id);
	await run(B, httpB.id);
	await run(A, apiA.id);
	const ownerB = crypto.randomUUID();
	const held = await claim(ownerB, 0, "BROWSER");
	assert.ok(held);
	const heldRow = (
		await db.query("select engine,fleet_slot from executions where id=$1", [
			held.id,
		])
	).rows[0];
	assert.equal(heldRow.engine, "BROWSER");
	assert.equal(Number(heldRow.fleet_slot), 1);
	const h1 = await claim(crypto.randomUUID(), 0, "HTTP");
	const h2 = await claim(crypto.randomUUID(), 0, "HTTP");
	const a1 = await claim(crypto.randomUUID(), 0, "API");
	assert.ok(h1 && h2 && a1);
	assert.deepEqual(
		new Set([h1.workspace_id, h2.workspace_id]),
		new Set([A.w, B.w]),
	);
	assert.equal(a1.workspace_id, A.w);
	const fleet = (
		await db.query(
			"select id,engine,fleet_slot from executions where id=any($1::uuid[])",
			[[h1.id, h2.id, a1.id]],
		)
	).rows;
	assert.deepEqual(fleet.map((r) => r.engine).sort(), ["API", "HTTP", "HTTP"]);
	assert.ok(
		fleet
			.filter((r) => r.engine === "HTTP")
			.every((r) => Number(r.fleet_slot) >= 257 && Number(r.fleet_slot) <= 512),
	);
	assert.ok(
		fleet
			.filter((r) => r.engine === "API")
			.every((r) => Number(r.fleet_slot) >= 513 && Number(r.fleet_slot) <= 768),
	);
	await perform(h1);
	await perform(h2);
	await perform(a1);
	for (const [claimRow, id, kind] of [
		[h1, h1.id, "http"],
		[h2, h2.id, "http"],
		[a1, a1.id, "api"],
	] as const) {
		const detail = await api.get(`/w/${claimRow.workspace_id}/runs/${id}`);
		assert.equal(detail.run.status, "PASSED");
		assert.equal(detail.run.engine, kind === "http" ? "HTTP" : "API");
		assert.equal(detail.run.browser, "None");
		const usage = (await db.query("select * from usage where run_id=$1", [id]))
			.rows[0];
		assert.equal(Number(usage.browser_ms), 0);
		assert.equal(Number(usage.browser_launches), 0);
		assert.equal(Number(usage[`${kind}_requests`]), 1);
		const steps = JSON.stringify(detail.attempts[0].steps);
		assert.equal(
			steps.includes('"currency"'),
			false,
			"response body must not persist",
		);
		assert.equal(
			steps.includes('"stock"'),
			false,
			"response body must not persist",
		);
	}
	assert.equal(
		(await db.query("select status from executions where id=$1", [held.id]))
			.rows[0].status,
		"RUNNING",
		"browser claim untouched by network lanes",
	);
	assert.equal(
		Object.keys(createRequire(import.meta.url).cache).some((p) =>
			p.includes("/playwright-core/"),
		),
		false,
	);

	// --- workspace isolation: request limit, secrets, destination scoping ---
	const C = await setup("C");
	const D = await setup("D");
	await db.query("update workspaces set http_limit=1 where id=$1", [C.w]);
	const c1 = await save(C, { name: "C1", definition: httpTask() });
	const c2 = await save(C, { name: "C2", definition: httpTask() });
	const d1 = await save(D, { name: "D1", definition: httpTask() });
	await run(C, c1.id);
	const blocked = await api.raw(`${C.path}/journeys/${c2.id}/run`, 429, {});
	assert.deepEqual(await blocked.json(), {
		error: "Network request limit reached",
	});
	await run(D, d1.id);
	const secret = await api.post(`${C.path}/secrets`, {
		name: "browser-secret",
		value: "browser-secret-value",
	});
	const origin = (
		await db.query("select origin from secrets where id=$1", [secret.id])
	).rows[0].origin;
	assert.equal(origin, null);
	for (const ws of [C, D])
		await api.post(
			`${ws.path}/journeys`,
			{
				...journeyInput,
				storeId: ws.storeId,
				name: "bad API auth",
				minutes: null,
				definition: apiTask({ auth: { kind: "bearer", secretId: secret.id } }),
			},
			400,
		);
	await api.post(
		`${D.path}/secrets`,
		{ name: "cross-store", value: "api-token", storeId: C.storeId },
		400,
	);
	const mkHttps = async (name: string, url: string) => {
		const store = (
			await db.query(
				"insert into stores(workspace_id,name,url,timezone,environment,active) values($1,$2,$3,'UTC','staging',true) returning id",
				[C.w, name, url],
			)
		).rows[0];
		await db.query(
			"insert into domains(store_id,origin,kind,verified_at) values($1,$2,'interaction',now())",
			[store.id, url],
		);
		return store.id as string;
	};
	const apiStore = await mkHttps("API store", "https://api.example.test");
	const apiStore2 = await mkHttps("API store 2", "https://api2.example.test");
	const apiSecret = await api.post(`${C.path}/secrets`, {
		name: "api-secret",
		value: "api-secret-value",
		storeId: apiStore,
	});
	const apiOrigin = (
		await db.query("select origin from secrets where id=$1", [apiSecret.id])
	).rows[0].origin;
	assert.equal(apiOrigin, "https://api.example.test");
	await api.post(
		`${C.path}/journeys`,
		{
			...journeyInput,
			storeId: apiStore2,
			name: "wrong destination",
			minutes: null,
			definition: apiTask({ auth: { kind: "bearer", secretId: apiSecret.id } }),
		},
		400,
	);
	await api.post(
		`${D.path}/journeys`,
		{
			...journeyInput,
			storeId: D.storeId,
			name: "cross workspace",
			minutes: null,
			definition: apiTask({ auth: { kind: "bearer", secretId: apiSecret.id } }),
		},
		400,
	);
	const apiJourney = await api.post(`${C.path}/journeys`, {
		...journeyInput,
		storeId: apiStore,
		name: "scoped API",
		minutes: null,
		definition: apiTask({ auth: { kind: "bearer", secretId: apiSecret.id } }),
	});
	const apiRun = await api.post(`${C.path}/journeys/${apiJourney.id}/run`);
	const apiClaim = await claim(crypto.randomUUID(), 0, "API");
	assert.equal(apiClaim?.id, apiRun.id);
	assert.ok(apiClaim);
	const job = await tx((c) => loadJob(c, apiClaim.id));
	assert.equal(job.credentials[apiSecret.id], "api-secret-value");
	const publicRun = await api.get(`${C.path}/runs/${apiRun.id}`);
	assert.ok(!JSON.stringify(publicRun).includes(apiSecret.id));
	assert.ok(!JSON.stringify(publicRun).includes("api-secret-value"));
	assert.equal(publicRun.definition.task.auth.kind, "bearer");

	// --- retry reservation/settlement and lease fencing for network ---
	await db.query(
		"update executions set status='CANCELLED',finished_at=now() where status='QUEUED'",
	);
	const F = await setup("F");
	const flaky = await save(F, {
		name: "Flaky",
		definition: {
			version: 2,
			retries: 1,
			task: { engine: "HTTP", path: "/monitor/flaky" },
		},
	});
	const flakyRun = await api.post(`${F.path}/journeys/${flaky.id}/run`);
	const reserved = (
		await db.query("select reserved_http,engine from executions where id=$1", [
			flakyRun.id,
		])
	).rows[0];
	assert.equal(Number(reserved.reserved_http), 2);
	assert.equal(reserved.engine, "HTTP");
	const flakyClaim = await claim(crypto.randomUUID(), 0, "HTTP");
	assert.equal(flakyClaim?.id, flakyRun.id);
	assert.ok(flakyClaim);
	await perform(flakyClaim);
	const detail = await api.get(`${F.path}/runs/${flakyRun.id}`);
	assert.equal(detail.run.status, "PASSED");
	assert.equal(detail.attempts.length, 2);
	assert.deepEqual(
		detail.attempts.map((a: { status: string }) => a.status),
		["FAILED", "PASSED"],
	);
	const flakyUsage = (
		await db.query("select * from usage where run_id=$1", [flakyRun.id])
	).rows[0];
	assert.equal(Number(flakyUsage.http_requests), 2);
	assert.equal(Number(flakyUsage.retries), 1);
	assert.equal(Number(flakyUsage.browser_ms), 0);
	const slow = await save(F, {
		name: "Slow",
		definition: { version: 2, task: { engine: "HTTP", path: "/monitor/slow" } },
	});
	const slowRun = await api.post(`${F.path}/journeys/${slow.id}/run`);
	const slowClaim = await claim(crypto.randomUUID(), 0, "HTTP");
	assert.equal(slowClaim?.id, slowRun.id);
	await db.query(
		"update executions set lease_until=now()-interval '1 second' where id=$1",
		[slowRun.id],
	);
	assert.ok(slowClaim);
	await perform(slowClaim);
	assert.equal(
		(
			await db.query("select count(*) n from attempts where run_id=$1", [
				slowRun.id,
			])
		).rows[0].n,
		"0",
	);
	await reconcile();
	const lost = (
		await db.query(
			"select status,error,lease_expired from executions where id=$1",
			[slowRun.id],
		)
	).rows[0];
	assert.equal(lost.status, "INFRA_ERROR");
	assert.equal(lost.error, "INFRASTRUCTURE_ERROR");
	assert.equal(lost.lease_expired, true);

	// --- populated 004 re-admission ---
	await db.query("delete from migrations where version>=4");
	assert.equal(await schemaStatus(), "MIGRATIONS_PENDING");
	await migrate();
	assert.equal(await schemaStatus(), "READY");
	assert.ok(
		Number((await db.query("select count(*) n from workspaces")).rows[0].n) >=
			5,
	);
});
