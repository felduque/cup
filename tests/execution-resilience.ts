import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { client, harness, journeyInput, storeInput } from "./support.ts";

test("real worker processes, isolation, outage and replay", {
	timeout: 90000,
}, async (t) => {
	process.env.CONCURRENCY = "2";
	const h = await harness(t);
	const { db } = h;
	const { dispatch, clean } = await import("../apps/worker/loop.ts");
	const { deliver } = await import("../apps/worker/alerts.ts");
	const { fleet } = await import("../apps/worker/fleet.ts");
	const api = client(h.origin);
	await api.post("/auth/sign-up/email", {
		name: "Resilience",
		email: "recovery@example.test",
		password: crypto.randomUUID(),
	});
	const paths: string[] = [];
	for (let n = 0; n < 3; n++) {
		const w = (await api.post("/workspaces", { name: `Tenant ${n}` })).id;
		const path = `/w/${w}`;
		const storeId = (await api.post(`${path}/stores`, storeInput)).id;
		const domain = (await api.get(`${path}/overview`)).stores[0].domains[0];
		h.fixture.token = domain.token;
		await api.post(`${path}/domains/${domain.id}/verify`);
		const { id } = await api.post(`${path}/journeys`, {
			...journeyInput,
			storeId,
		});
		paths.push(`${path}/journeys/${id}/run`);
	}
	await db.query("update schedules set next_at=now()+interval '1 hour'");
	async function waitFor(sql: string) {
		for (let n = 0; n < 300; n++) {
			if ((await db.query(sql)).rows[0]?.ok) return;
			await delay(50);
		}
		assert.fail(sql);
	}
	const launch = (role = "execution") =>
		spawn(process.execPath, ["--import", "tsx", "apps/worker/main.ts", role], {
			env: {
				...process.env,
				WORKER_SLOTS: "1",
				HTTP_SLOTS: "1",
				API_SLOTS: "1",
				HYBRID_SLOTS: "1",
				BETTER_AUTH_SECRET: undefined,
				DATA_KEY: ["scheduler", "retention"].includes(role)
					? undefined
					: process.env.DATA_KEY,
				SMTP_URL: role === "notification" ? process.env.SMTP_URL : undefined,
				RETENTION_INTERVAL_MS: "500",
			},
			stdio: "inherit",
		});
	const children = [launch(), launch()];
	try {
		await waitFor(
			"select count(*)=2 ok from workers where role='execution' and last_success is not null",
		);
		const info = await fleet();
		assert.equal(info.healthy, 2);
		// Fleet capacity includes all lanes; the Browser queue below must
		// still leave one of the three jobs waiting for a Browser slot.
		assert.equal(info.free, 8);
		for (const worker of info.processes) {
			assert.equal(worker.capacity, 4);
			for (const lane of ["HTTP", "API", "HYBRID"])
				assert.ok(worker.capabilities.includes(lane));
		}
		h.fixture.mode = "slow";
		const ids = await Promise.all(
			paths.map(async (path) => (await api.post(path)).id),
		);
		await waitFor(
			"select count(distinct owner_id)=2 ok from executions where status='RUNNING'",
		);
		assert.equal(
			(await db.query("select id from executions where status='QUEUED'"))
				.rowCount,
			1,
		);
		const pending = (
			await db.query("select id from executions where status='QUEUED'")
		).rows[0].id;
		const index = ids.indexOf(pending);
		const cancel = `${paths[index].split("/journeys")[0]}/runs/${pending}/cancel`;
		const responses = await Promise.allSettled([
			api.post(cancel),
			api.post(cancel),
		]);
		assert.equal(responses.filter((r) => r.status === "fulfilled").length, 1);
		const rejected = responses.find((r) => r.status === "rejected");
		assert.match(String(rejected?.reason), /returned 404/);
		h.fixture.mode = "ok";
		await waitFor("select count(*)=2 ok from executions where status='PASSED'");
		assert.equal((await db.query("select run_id from usage")).rowCount, 2);
		assert.equal((await db.query("select run_id from attempts")).rowCount, 2);
		assert.equal(
			(await db.query("select * from workspace_budget where pending_ms>0"))
				.rowCount,
			0,
		);

		// Break just the delivery and janitor tables in this disposable cluster.
		await db.query("alter table deliveries rename to offline_deliveries");
		await db.query("alter table artifacts rename to offline_artifacts");
		try {
			await assert.rejects(deliver(), /deliveries/);
			await assert.rejects(clean(), /artifacts/);
			await db.query("update schedules set next_at=now()");
			await dispatch();
			await waitFor(
				"select count(*)=3 ok from executions where kind='SCHEDULED' and status='PASSED'",
			);
		} finally {
			await db.query("alter table offline_deliveries rename to deliveries");
			await db.query("alter table offline_artifacts rename to artifacts");
		}
		await h.restart();
		await waitFor(
			"select count(*)=2 ok from workers where last_success>pg_postmaster_start_time()",
		);
		const before = (await db.query("select count(*) n from attempts")).rows[0]
			.n;
		const key = crypto.randomUUID();
		const send = () => api.raw(paths[0], 200, {}, key).then((r) => r.json());
		const pair = await Promise.all([send(), send()]);
		assert.equal(pair[0].id, pair[1].id);
		await waitFor(
			"select not exists(select 1 from executions where status in ('RUNNING','QUEUED')) ok",
		);
		assert.equal((await send()).id, pair[0].id);
		assert.equal(
			Number((await db.query("select count(*) n from attempts")).rows[0].n),
			Number(before) + 1,
		);
		assert.equal((await db.query("select * from incidents")).rowCount, 0);
		children.push(
			launch("scheduler"),
			launch("retention"),
			launch("notification"),
		);
		await waitFor(
			"select count(distinct role)=4 ok from workers where state='ready' and last_success is not null",
		);
		await db.query("update schedules set next_at=now()");
		await waitFor(
			"select count(*)=6 ok from executions where kind='SCHEDULED' and status='PASSED'",
		);
	} finally {
		await Promise.all(
			children.map(async (child) => {
				if (child.exitCode !== null || child.signalCode !== null) return;
				const stopped = once(child, "exit");
				child.kill("SIGTERM");
				await stopped;
			}),
		);
	}
	assert.equal(
		(await db.query("select id from workers where state='stopped'")).rowCount,
		5,
	);
	assert.equal((await fetch(`${h.origin}/ready`)).status, 503);
});
