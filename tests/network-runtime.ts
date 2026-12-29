import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { client, harness, journeyInput, storeInput } from "./support.ts";

test("scheduler and execution processes retry API and cancel HTTP while Browser is occupied", {
	timeout: 45000,
}, async (t) => {
	const h = await harness(t);
	const api = client(h.origin);
	await api.post("/auth/sign-up/email", {
		name: "Test",
		email: "runtime@example.test",
		password: crypto.randomUUID(),
	});
	const w = (await api.post("/workspaces", { name: "Tenant" })).id;
	const path = `/w/${w}`;
	const storeId = (await api.post(`${path}/stores`, storeInput)).id;
	const domain = (await api.get(`${path}/overview`)).stores[0].domains[0];
	h.fixture.token = domain.token;
	await api.post(`${path}/domains/${domain.id}/verify`);
	const create = async (
		name: string,
		definition: object,
		minutes: number | null = null,
	) =>
		(
			await api.post(`${path}/journeys`, {
				storeId,
				name,
				active: true,
				definition,
				minutes,
			})
		).id;
	const browser = await create("Browser", journeyInput.definition);
	await api.post(`${path}/journeys/${browser}/run`);
	const { claim } = await import("../apps/worker/loop.ts");
	const busy = await claim();
	assert.ok(busy);
	const json = await create(
		"Stock",
		{ version: 2, retries: 1, task: { engine: "API", path: "/monitor/flaky" } },
		5,
	);
	const http = await create("Slow", {
		version: 2,
		task: { engine: "HTTP", path: "/monitor/timeout" },
	});
	await h.db.query("update schedules set next_at=now() where journey_id=$1", [
		json,
	]);
	const children = ["execution", "scheduler"].map((role) =>
		spawn(process.execPath, ["--import", "tsx", "apps/worker/main.ts", role], {
			env: {
				...process.env,
				SCHEDULE_INTERVAL_MS: "100",
				EXECUTION_POLL_MS: "100",
			},
			stdio: "ignore",
		}),
	);
	async function wait(id: string, status: string) {
		for (let n = 0; n < 100; n++) {
			const r = (
				await h.db.query(
					"select * from executions where journey_id=$1 and status=$2",
					[id, status],
				)
			).rows[0];
			if (r) return r;
			await delay(100);
		}
		assert.fail(`Missing ${status} for ${id}`);
	}
	try {
		const slow = await api.post(`${path}/journeys/${http}/run`);
		await wait(http, "RUNNING");
		await api.post(`${path}/runs/${slow.id}/cancel`);
		await wait(http, "CANCELLED");
		const passed = await wait(json, "PASSED");
		assert.equal(passed.kind, "SCHEDULED");
		assert.equal(passed.attempts, 2);
		const usage = (
			await h.db.query(
				"select api_requests,retries,browser_ms from usage where run_id=$1",
				[passed.id],
			)
		).rows[0];
		assert.deepEqual(usage, { api_requests: 2, retries: 1, browser_ms: 0 });
		assert.equal((await wait(browser, "RUNNING")).id, busy.id);
	} finally {
		await Promise.all(
			children.map(async (child) => {
				if (child.exitCode !== null || child.signalCode !== null) return;
				const exit = once(child, "exit");
				child.kill("SIGTERM");
				await exit;
			}),
		);
	}
});
