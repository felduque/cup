import assert from "node:assert/strict";
import test from "node:test";
import { client, harness, journeyInput, storeInput } from "./support.ts";

test("hybrid checkout, preview, confirmation and bounded causal history", async (t) => {
	const h = await harness(t);
	const { db } = h;
	const { claim, perform, reconcile } = await import("../apps/worker/loop.ts");
	const api = client(h.origin);
	await api.post("/auth/sign-up/email", {
		name: "Owner",
		email: "hybrid@example.test",
		password: crypto.randomUUID(),
	});
	const w = (await api.post("/workspaces", { name: "Tenant" })).id;
	const path = `/w/${w}`;
	const storeId = (await api.post(`${path}/stores`, storeInput)).id;
	const domain = (await api.get(`${path}/overview`)).stores[0].domains[0];
	h.fixture.token = domain.token;
	await api.post(`${path}/domains/${domain.id}/verify`);
	const save = (
		definition: object,
		confirmations: object[] = [],
		id = "",
		status = 200,
	) =>
		api.post(
			`${path}/journeys${id ? `/${id}` : ""}`,
			{
				...journeyInput,
				storeId,
				minutes: null,
				definition,
				confirmations,
			},
			status,
		);
	const run = async (
		id: string,
		engine: "HTTP" | "API" | "HYBRID" | "BROWSER",
		until?: string,
	) => {
		const r = await api.post(`${path}/journeys/${id}/run`, { until });
		const lease = await claim(undefined, 0, engine);
		assert.ok(lease);
		assert.equal(lease.id, r.id);
		await perform(lease);
		return api.get(`${path}/runs/${r.id}`);
	};
	const http = { engine: "HTTP", path: "/monitor/ok" };
	const product = {
		engine: "API",
		path: "/monitor/product",
		checks: [
			{ op: "exists", path: ["stock"] },
			{ op: "gt", path: ["price"], value: 0 },
		],
	};
	const browser = { engine: "BROWSER", journey: journeyInput.definition };
	const hybrid = {
		version: 2,
		task: {
			engine: "HYBRID",
			segments: [
				{ task: http },
				{ task: product },
				{ task: http, when: "ON_FAILURE" },
				{ task: browser },
			],
		},
	};
	const monitor = await save(hybrid);
	const checkout = await run(monitor.id, "HYBRID");
	assert.equal(checkout.run.status, "PASSED");
	assert.deepEqual(
		checkout.attempts[0].steps.map((s: { status: string }) => s.status),
		["PASSED", "PASSED", "SKIPPED", "PASSED"],
	);
	assert.equal(checkout.attempts[0].steps[3].steps.at(-1).id, "form");
	const usage = (
		await db.query("select * from usage where run_id=$1", [checkout.run.id])
	).rows[0];
	assert.deepEqual(
		[usage.http_requests, usage.api_requests, usage.browser_launches],
		[1, 1, 1],
	);
	assert.ok(usage.browser_ms > 0);
	const preview = await run(monitor.id, "HYBRID", "2");
	assert.equal(preview.attempts[0].steps.length, 2);
	assert.equal(preview.run.kind, "PREVIEW");
	const target = await save(journeyInput.definition);
	await api.post(`${path}/journeys/${target.id}/run`);
	const held = await claim();
	assert.ok(held);
	const stopped = await save({
		version: 2,
		task: {
			engine: "HYBRID",
			segments: [
				{ task: { ...http, path: "/monitor/error" } },
				{ task: browser },
			],
		},
	});
	const skipped = await run(stopped.id, "HYBRID");
	assert.equal(skipped.run.status, "FAILED");
	assert.equal(skipped.attempts[0].steps[1].reason, "STOPPED");
	assert.equal(skipped.usage.browser_launches, 0);
	const bounded = await save({
		version: 2,
		task: {
			engine: "HYBRID",
			segments: [{ task: http }, { task: browser, timeoutMs: 1000 }],
		},
	});
	const blocked = await run(bounded.id, "HYBRID");
	assert.equal(blocked.run.status, "TIMED_OUT");
	assert.equal(blocked.usage.browser_launches, 0);
	await perform(held);
	const rule = { target: target.id, when: "ON_FAILURE", cooldown: 60 };
	const broken = { version: 2, task: { ...http, path: "/monitor/error" } };
	const primary = await save(broken, [rule]);
	await save(
		journeyInput.definition,
		[{ ...rule, target: primary.id }],
		target.id,
		400,
	);
	await save(broken, [{ ...rule, target: primary.id }], primary.id, 400);
	const failed = await run(primary.id, "HTTP");
	assert.equal(failed.run.status, "FAILED");
	const secondary = await claim();
	assert.ok(secondary);
	await perform(secondary);
	await perform(secondary);
	const detail = await api.get(`${path}/runs/${failed.run.id}`);
	assert.equal(detail.related.length, 1);
	assert.equal(detail.related[0].kind, "DERIVED");
	assert.equal(detail.related[0].status, "PASSED");
	assert.equal(detail.related[0].correlation, "ENGINE_DISCREPANCY");
	assert.equal(detail.run.status, "FAILED");
	await run(primary.id, "HTTP");
	assert.equal(await claim(), undefined);
	assert.equal((await db.query("select * from occurrences")).rowCount, 0);
	for (const [when, url] of [
		["ON_SUCCESS", "ok"],
		["ON_TIMEOUT", "timeout"],
		["ON_ASSERTION_FAILED", "error"],
		["ON_HTTP_STATUS", "missing"],
		["ON_RESPONSE_TIME_EXCEEDED", "slow"],
	]) {
		const next = await save({ version: 2, task: http });
		const trigger = await save(
			{
				version: 2,
				timeoutMs: 1500,
				task: {
					...http,
					path: `/monitor/${url}`,
					...(url === "slow" ? { maxResponseMs: 1 } : {}),
				},
			},
			[
				{
					...rule,
					when,
					target: next.id,
					...(url === "missing" ? { status: 404 } : {}),
				},
			],
		);
		const parent = await run(trigger.id, "HTTP");
		assert.equal(parent.related.length, 1, when);
		assert.equal(parent.related[0].trigger_reason, when);
		const child = await claim(undefined, 0, "HTTP");
		assert.ok(child);
		await perform(child);
	}
	await api.post(`${path}/journeys/${monitor.id}/run`);
	const stale = await claim(undefined, 0, "HYBRID");
	assert.ok(stale);
	await db.query(
		"update executions set lease_until=now()-interval '1 minute' where id=$1",
		[stale.id],
	);
	await perform(stale);
	await reconcile();
	assert.equal(
		(await api.get(`${path}/runs/${stale.id}`)).run.status,
		"INFRA_ERROR",
	);
});
