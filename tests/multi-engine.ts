import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { client, harness, journeyInput, storeInput } from "./support.ts";

test("verified network monitors share the real queue without borrowing Browser slots", async (t) => {
	const h = await harness(t);
	const { db } = h;
	const { claim, perform, dispatch } = await import("../apps/worker/loop.ts");
	const api = client(h.origin);
	await api.post("/auth/sign-up/email", {
		name: "Owner",
		email: "owner@example.test",
		password: crypto.randomUUID(),
	});
	const w = (await api.post("/workspaces", { name: "Merchant" })).id;
	const path = `/w/${w}`;
	const storeId = (await api.post(`${path}/stores`, storeInput)).id;
	const domain = (await api.get(`${path}/overview`)).stores[0].domains[0];
	h.fixture.token = domain.token;
	await api.post(`${path}/domains/${domain.id}/verify`);
	const save = (body: object, id = "") =>
		api.post(`${path}/journeys${id ? `/${id}` : ""}`, {
			...journeyInput,
			storeId,
			minutes: null,
			...body,
		});
	const run = (id: string) => api.post(`${path}/journeys/${id}/run`);
	for (const minutes of [1, 2, 10]) {
		assert.deepEqual(
			await api.post(
				`${path}/journeys`,
				{ ...journeyInput, storeId, minutes },
				400,
			),
			{ error: "Invalid configuration" },
		);
	}
	const browser = await save({});
	await run(browser.id);
	const held = await claim();
	assert.ok(held);
	await db.query("update workspaces set daily_seconds=0 where id=$1", [w]);
	for (const engine of ["HTTP", "API"] as const) {
		const task = {
			engine,
			path: "/monitor/product",
			...(engine === "API"
				? { checks: [{ op: "gt", path: ["price"], value: 0 }] }
				: { contains: ["price"] }),
		};
		const definition = { version: 2, task };
		const monitor = await save({ name: engine, definition, active: false });
		const { id } = await run(monitor.id);
		const network = await claim(undefined, 0, engine);
		assert.equal(network?.id, id);
		assert.ok(network);
		await perform(network);
		const detail = await api.get(`${path}/runs/${id}`);
		assert.equal(detail.run.status, "PASSED");
		assert.equal(detail.run.engine, engine);
		assert.equal(detail.attempts[0].steps[0].http, 200);
		const usage = (await db.query("select * from usage where run_id=$1", [id]))
			.rows[0];
		assert.equal(usage.browser_ms, 0);
		assert.equal(usage[`${engine.toLowerCase()}_requests`], 1);
		await save(
			{
				name: engine,
				definition: {
					...definition,
					task: { ...task, path: "/monitor/recovery" },
				},
				minutes: 10,
			},
			monitor.id,
		);
		assert.equal(
			(await api.get(`${path}/runs/${id}`)).definition.task.path,
			task.path,
		);
		for (const success of [false, true]) {
			h.fixture.recovered = success;
			await db.query(
				"update schedules set next_at=clock_timestamp()-interval '1 second' where journey_id=$1",
				[monitor.id],
			);
			await dispatch();
			const scheduled = await claim(undefined, 0, engine);
			assert.ok(scheduled);
			await perform(scheduled);
			const result = await api.get(`${path}/runs/${scheduled.id}`);
			assert.equal(result.run.kind, "SCHEDULED");
			assert.equal(result.run.status, success ? "PASSED" : "FAILED");
		}
		await save({ name: engine, definition, active: false }, monitor.id);
		const other = (await api.post("/workspaces", { name: `Other ${engine}` }))
			.id;
		await api.get(`/w/${other}/runs/${id}`, 404);
	}
	assert.equal(
		Object.keys(createRequire(import.meta.url).cache).some((p) =>
			p.includes("/playwright-core/"),
		),
		false,
	);
});
