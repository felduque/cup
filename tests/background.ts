import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { harness, client, storeInput, journeyInput } from "./support.ts";

test("independent worker restart, readiness and replay protection", {
	timeout: 60000,
}, async (t) => {
	const h = await harness(t);
	const a = client(h.origin);
	await a.post("/auth/sign-up/email", {
		name: "Test",
		email: "local@example.test",
		password: "unique-local-only-900",
	});
	const w = `/w/${(await a.post("/workspaces", { name: "Background" })).id}`;
	const storeId = (await a.post(`${w}/stores`, storeInput)).id;
	const domain = (await a.get(`${w}/overview`)).stores[0].domains[0];
	h.fixture.token = domain.token;
	await a.post(`${w}/domains/${domain.id}/verify`);
	const { id } = await a.post(`${w}/journeys`, { ...journeyInput, storeId });
	assert.equal((await fetch(`${h.origin}/ready`)).status, 503);
	const launch = () =>
		spawn(process.execPath, ["--import", "tsx", "apps/worker/main.ts"], {
			stdio: "inherit",
		});
	let worker = launch();
	const stop = async () => {
		if (worker.exitCode !== null || worker.signalCode !== null) return;
		const done = once(worker, "exit");
		worker.kill("SIGTERM");
		await done;
	};
	try {
		const waitFor = async (status: string) => {
			for (let i = 0; i < 150; i++) {
				const row = (
					await h.db.query(
						"select status from executions where journey_id=$1 order by queued_at desc limit 1",
						[id],
					)
				).rows[0];
				if (row?.status === status) return;
				await delay(100);
			}
			assert.fail(`Worker did not reach ${status}`);
		};
		h.fixture.mode = "slow";
		const first = await a.post(`${w}/journeys/${id}/run`);
		await waitFor("RUNNING");
		assert.equal((await fetch(`${h.origin}/ready`)).status, 200);
		const exited = once(worker, "exit");
		worker.kill("SIGKILL");
		await exited;
		await h.db.query(
			"update executions set lease_until=now()-interval '1 second' where id=$1",
			[first.id],
		);
		h.fixture.mode = "ok";
		worker = launch();
		await waitFor("INFRA_ERROR");
		assert.equal((await a.get(`${w}/overview`)).incidents.length, 0);
		const key = crypto.randomUUID();
		const post = async () =>
			(await a.raw(`${w}/journeys/${id}/run`, 200, {}, key)).json();
		const [next, duplicate] = await Promise.all([post(), post()]);
		assert.equal(next.id, duplicate.id);
		await waitFor("PASSED");
		assert.equal((await post()).id, next.id);
		assert.equal((await a.get(`${w}/runs/${next.id}`)).attempts.length, 1);
	} finally {
		await stop();
	}
});
