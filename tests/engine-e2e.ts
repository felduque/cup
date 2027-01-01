import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { client, harness, journeyInput, storeInput } from "./support.ts";

test("CUP 1.1C local process acceptance", { timeout: 120000 }, async (t) => {
	const h = await harness(t);
	const api = client(h.origin);
	await api.post("/auth/sign-up/email", {
		name: "Operator",
		email: "local@example.test",
		password: crypto.randomUUID(),
	});
	const w = (await api.post("/workspaces", { name: "Acceptance" })).id;
	const path = `/w/${w}`;
	const overview = () => api.get(`${path}/overview`);
	const storeId = (await api.post(`${path}/stores`, storeInput)).id;
	const domain = (await overview()).stores[0].domains[0];
	h.fixture.token = domain.token;
	await api.post(`${path}/domains/${domain.id}/verify`);
	const launch = (role: string) =>
		spawn(process.execPath, ["--import", "tsx", "apps/worker/main.ts", role], {
			env: {
				...process.env,
				SCHEDULE_INTERVAL_MS: "100",
				EXECUTION_POLL_MS: "100",
			},
			stdio: "ignore",
		});
	const stop = async (child: ReturnType<typeof launch>) => {
		if (child.exitCode !== null || child.signalCode !== null) return;
		const done = once(child, "exit");
		child.kill("SIGTERM");
		await done;
	};
	const scheduler = launch("scheduler");
	let worker = launch("execution");
	const http = { engine: "HTTP", path: "/monitor/ok", contains: ["In stock"] };
	const json = {
		engine: "API",
		path: "/monitor/product",
		checks: [
			{ path: ["stock"], op: "exists" },
			{ path: ["price"], op: "gt", value: 0 },
		],
	};
	const browser = { engine: "BROWSER", journey: journeyInput.definition };
	const hybrid = {
		engine: "HYBRID",
		segments: [http, json, browser].map((task) => ({ task })),
	};
	const data = (task: object) => ({
		...journeyInput,
		storeId,
		minutes: null,
		definition: { version: 2, task },
	});
	const create = async (task: object, extra: object = {}) =>
		(await api.post(`${path}/journeys`, { ...data(task), ...extra }))
			.id as string;
	const queue = async (id: string, body: object = {}) =>
		(await api.post(`${path}/journeys/${id}/run`, body)).id as string;
	const detail = (id: string) => api.get(`${path}/runs/${id}`);
	async function wait(sql: string, id: string) {
		for (let i = 0; i < 150; i++) {
			const row = (await h.db.query(sql, [id])).rows[0];
			if (row) return row;
			await delay(80);
		}
		assert.fail(`Timed out waiting for ${id}`);
	}
	async function finish(id: string, expected = "PASSED") {
		const row = await wait(
			"select * from executions where id=$1 and finished_at is not null",
			id,
		);
		assert.equal(row.status, expected, `${row.engine}: ${row.error}`);
		return detail(id);
	}
	async function scheduled(task: object) {
		const id = await create(task, { minutes: 5 });
		await h.db.query("update schedules set next_at=now() where journey_id=$1", [
			id,
		]);
		const row = await wait(
			"select id from executions where journey_id=$1 and kind='SCHEDULED'",
			id,
		);
		return finish(row.id);
	}
	try {
		await t.test(
			"E2E-01 scheduled HTTP checks do not acquire Chromium",
			async () => {
				const r = await scheduled(http);
				assert.equal(r.usage.http_requests, 1);
				assert.equal(r.usage.browser_launches, 0);
				assert.equal(r.attempts[0].steps[0].http, 200);
			},
		);
		await t.test("E2E-02 scheduled API contract and invalid JSON", async () => {
			const r = await scheduled(json);
			assert.equal(r.usage.api_requests, 1);
			assert.equal(r.usage.browser_ms, 0);
			const bad = await create({ ...json, path: "/monitor/invalid-json" });
			assert.equal(
				(await finish(await queue(bad), "FAILED")).run.error,
				"ASSERTION_FAILED",
			);
		});
		await t.test("E2E-03 Browser v1 retains checkout steps", async () => {
			const id = await create(browser, journeyInput);
			const r = await finish(await queue(id));
			assert.equal(r.definition.version, 1);
			assert.equal(r.attempts[0].steps.at(-1).id, "form");
			assert.equal(r.usage.browser_launches, 1);
		});
		await t.test("E2E-04 Hybrid checkout and early stop", async () => {
			const r = await scheduled(hybrid);
			assert.equal(r.attempts[0].steps[2].steps.at(-1).id, "form");
			assert.deepEqual(
				[r.usage.http_requests, r.usage.api_requests, r.usage.browser_launches],
				[1, 1, 1],
			);
			const id = await create({
				...hybrid,
				segments: [
					{ task: { ...http, path: "/monitor/error" } },
					{ task: browser },
				],
			});
			const stopped = await finish(await queue(id), "FAILED");
			assert.equal(stopped.attempts[0].steps[1].status, "SKIPPED");
			assert.equal(stopped.usage.browser_launches, 0);
		});
		await t.test(
			"E2E-05 worker restart does not repeat a confirmation",
			async () => {
				const target = await create(json);
				const id = await create(http, {
					confirmations: [{ target, when: "ON_SUCCESS" }],
				});
				const parent = await finish(await queue(id));
				assert.equal(parent.related.length, 1);
				const child = await finish(parent.related[0].id);
				assert.equal(child.run.root_id, parent.run.id);
				await stop(worker);
				worker = launch("execution");
				await finish(await queue(id));
				assert.equal((await detail(parent.run.id)).related.length, 1);
				assert.equal(
					(
						await h.db.query(
							"select count(*)::int n from executions where journey_id=$1",
							[target],
						)
					).rows[0].n,
					1,
				);
			},
		);
		await t.test(
			"E2E-06 API failure and successful Browser stay distinct",
			async () => {
				const target = await create(browser);
				const id = await create(
					{ ...json, path: "/monitor/api/broken" },
					{ confirmations: [{ target, when: "ON_HTTP_STATUS", status: 500 }] },
				);
				const parent = await finish(await queue(id), "FAILED");
				const child = await finish(parent.related[0].id);
				assert.equal(child.run.correlation, "ENGINE_DISCREPANCY");
				assert.equal((await detail(parent.run.id)).run.status, "FAILED");
			},
		);
		await t.test(
			"E2E-07 two failures and two recoveries keep one incident",
			async () => {
				const id = await create({ ...json, path: "/monitor/recovery" });
				for (const status of ["FAILED", "FAILED", "PASSED", "PASSED"]) {
					h.fixture.recovered = status === "PASSED";
					await finish(await queue(id), status);
				}
				const incidents = (await overview()).incidents.filter(
					(i: { journey_id: string }) => i.journey_id === id,
				);
				assert.equal(incidents.length, 1);
				assert.equal(incidents[0].status, "RESOLVED");
			},
		);
		await t.test("E2E-08 API quota excludes HTTP and Browser", async () => {
			await h.db.query("update workspaces set api_limit=0 where id=$1", [w]);
			try {
				const id = await create(json);
				await api.post(`${path}/journeys/${id}/run`, {}, 429);
				await finish(await queue(await create(http)));
				await finish(await queue(await create(browser)));
			} finally {
				await h.db.query("update workspaces set api_limit=10000 where id=$1", [
					w,
				]);
			}
		});
		await t.test(
			"E2E-09 reject private overrides, credential misuse and cross-workspace reads",
			async () => {
				await api.post(
					`${path}/journeys`,
					data({ ...http, path: "//127.0.0.1/private" }),
					400,
				);
				await api.post(
					`${path}/secrets`,
					{ storeId, name: "Token", value: "test-only" },
					400,
				);
				const id = await queue(await create(json));
				await finish(id);
				const other = (await api.post("/workspaces", { name: "Other" })).id;
				await api.get(`/w/${other}/runs/${id}`, 404);
			},
		);
		await t.test(
			"E2E-10 cancellation releases a live HTTP reservation",
			async () => {
				const id = await queue(
					await create({ ...http, path: "/monitor/timeout" }),
				);
				await wait(
					"select id from executions where id=$1 and status='RUNNING'",
					id,
				);
				await api.post(`${path}/runs/${id}/cancel`);
				await finish(id, "CANCELLED");
				assert.equal((await overview()).consumption.network.HTTP.reserved, 0);
			},
		);
		await t.test(
			"E2E-11 editing a v1 journey leaves earlier results intact",
			async () => {
				const id = await create(browser, journeyInput);
				const preview = await finish(await queue(id, { until: "home" }));
				await api.post(`${path}/journeys/${id}`, {
					...journeyInput,
					storeId,
					active: false,
					definition: {
						version: 1,
						steps: journeyInput.definition.steps.slice(0, 1),
					},
				});
				const old = await detail(preview.run.id);
				assert.equal(old.run.kind, "PREVIEW");
				assert.equal(old.definition.steps.length, 7);
				assert.equal(old.attempts[0].steps.length, 1);
			},
		);
		await t.test(
			"E2E-12 dashboard separates engine totals from scheduled coverage",
			async () => {
				const view = await overview();
				assert.deepEqual(
					view.monitoring.dimensions.engines
						.map((x: { engine: string }) => x.engine)
						.sort(),
					["API", "BROWSER", "HTTP", "HYBRID"],
				);
				assert.equal(view.monitoring.coverage, 100);
				assert.equal(
					(
						await h.db.query(
							"select count(*)::int n from occurrences where workspace_id=$1",
							[w],
						)
					).rows[0].n,
					3,
				);
			},
		);
	} finally {
		await Promise.all([stop(worker), stop(scheduler)]);
	}
});
