import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { client, harness, journeyInput, storeInput } from "./support.ts";

test("measure a single busy slot independently of client polling", async (t) => {
	assert.ok(!existsSync(".git") && existsSync(".runtime-archive"));
	const h = await harness(t);
	const api = client(h.origin);
	await api.post("/auth/sign-up/email", {
		name: "Fixture", email: "fixture@example.test", password: crypto.randomUUID(),
	});
	const w = (await api.post("/workspaces", { name: "Local" })).id;
	const path = `/w/${w}`;
	const storeId = (await api.post(`${path}/stores`, storeInput)).id;
	const domain = (await api.get(`${path}/overview`)).stores[0].domains[0];
	h.fixture.token = domain.token;
	await api.post(`${path}/domains/${domain.id}/verify`);
	const steps = journeyInput.definition.steps;
	const definitions = [
		steps,
		[...steps, { id: "png", action: "screenshot" }],
		[
			{ id: "home", action: "navigate", value: "/" },
			{ id: "missing", action: "visible", timeoutMs: 1400,
				locator: { by: "text", value: "Absent fixture label" } },
		],
	];
	const runs = [];
	for (let i = -1; i < 9; i++) {
		const fixture = Math.max(i, 0) % 3;
		const j = await api.post(`${path}/journeys`, {
			...journeyInput, name: `Test ${i + 1}`, storeId, minutes: null,
			definition: { version: 1, steps: definitions[fixture] },
		});
		const run = await api.post(`${path}/journeys/${j.id}/run`);
		runs.push({ id: run.id, fixture });
	}
	const child = spawn(process.execPath, ["--import", "tsx", "apps/worker/main.ts", "execution"], {
		env: {
			...process.env, WORKER_SLOTS: "1", CONCURRENCY: "1",
			CRP_PROFILE: "1", CRP_GOVERNOR: "off", CRP_BROWSER_IPC: "0",
		},
		stdio: ["ignore", "pipe", "inherit"],
	});
	const closed = once(child, "close");
	const profiles = new Map<string, Record<string, number>>();
	createInterface({ input: child.stdout }).on("line", (line) => {
		if (!line.startsWith("{")) return;
		const row = JSON.parse(line);
		if (row.event === "execution.profile") profiles.set(row.execution, row.ms);
	});
	const start = performance.now();
	try {
		while (profiles.size < runs.length) {
			assert.ok(child.exitCode === null && performance.now() - start < 60000);
			await delay(100);
		}
	} finally {
		if (child.exitCode === null) child.kill("SIGTERM");
		await closed;
	}
	assert.equal(child.exitCode, 0);
	const trials = [];
	for (const { id, fixture } of runs) {
		const ms = profiles.get(id);
		assert.ok(ms && ms.occupancy >= ms.execution && ms.execution >= ms.browser);
		assert.ok(ms.acquisition >= ms.capacity && ms.persistence >= ms.serialization);
		const { rows: [record] } = await h.db.query(
			`select e.status,e.attempts,u.queue_ms from executions e
			 join usage u on u.run_id=e.id where e.id=$1`, [id],
		);
		assert.equal(record.status, fixture === 2 ? "FAILED" : "PASSED");
		assert.equal(record.attempts, 1);
		trials.push({ fixture, ms, queueMs: record.queue_ms });
	}
	assert.equal((await h.db.query("select pending_count from workspace_budget where workspace_id=$1", [w])).rows[0].pending_count, "0");
	console.log(JSON.stringify({ warmupExcluded: 1, trials: trials.slice(1) }));
});
