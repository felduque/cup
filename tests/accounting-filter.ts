import assert from "node:assert/strict";
import test from "node:test";
import { client, harness, journeyInput, storeInput } from "./support.ts";

test("engine filter, forecast browser cadence, monitoring engines", async (t) => {
	const h = await harness(t);
	const api = client(h.origin);
	await api.post("/auth/sign-up/email", {
		name: "Probe",
		email: "probe-c3@example.test",
		password: crypto.randomUUID(),
	});
	const w = (await api.post("/workspaces", { name: "Probe" })).id;
	const path = `/w/${w}`;
	const storeId = (await api.post(`${path}/stores`, storeInput)).id;
	const domain = (await api.get(`${path}/overview`)).stores[0].domains[0];
	h.fixture.token = domain.token;
	await api.post(`${path}/domains/${domain.id}/verify`);
	const { claim, perform } = await import("../apps/worker/loop.ts");
	const saveAny = async (definition: object, minutes: number) =>
		(
			await api.post(`${path}/journeys`, {
				...journeyInput,
				storeId,
				minutes,
				definition,
			})
		).id;
	const browser = { version: 1, steps: journeyInput.definition.steps };
	await saveAny(browser, 5);
	await saveAny(
		{ version: 2, task: { engine: "HTTP", path: "/monitor/ok" } },
		5,
	);
	await saveAny(
		{
			version: 2,
			task: {
				engine: "HYBRID",
				segments: [
					{ task: { engine: "HTTP", path: "/monitor/ok" } },
					{ task: { engine: "BROWSER", journey: journeyInput.definition } },
				],
			},
		},
		5,
	);
	const apiOnly = await saveAny(
		{
			version: 2,
			task: {
				engine: "HYBRID",
				segments: [
					{ task: { engine: "HTTP", path: "/monitor/ok" } },
					{ task: { engine: "API", path: "/monitor/product" } },
				],
			},
		},
		5,
	);
	const empty = await api.get(`${path}/overview`);
	assert.equal(empty.consumption.forecast.runs, 4 * 288);
	assert.equal(empty.consumption.forecast.estimated_ms, 2 * 288 * 10000);

	await api.post(`${path}/journeys/${apiOnly}/run`, {});
	const lease = await claim(undefined, 0, "HYBRID");
	assert.ok(lease);
	await perform(lease);
	const hybridRun = await api.get(`${path}/runs/${lease.id}`);
	const onlyHybrid = await api.get(`${path}/overview?engine=HYBRID`);
	assert.equal(onlyHybrid.runs.length, 1);
	assert.equal(onlyHybrid.metrics.total, 1);
	assert.equal(onlyHybrid.runs[0].engine, "HYBRID");
	const none = await api.get(`${path}/overview?engine=API`);
	assert.equal(none.runs.length, 0);
	assert.equal(none.metrics.total, 0);
	const bad = await api.raw(`${path}/overview?engine=NOPE`, 400);
	assert.equal(bad.status, 400);
	const engines = (await api.get(`${path}/overview`)).monitoring.dimensions
		.engines;
	assert.equal(engines.length, 1);
	assert.equal(engines[0].engine, "HYBRID");
	assert.equal(engines[0].http_requests, 1);
	assert.equal(engines[0].api_requests, 1);
	assert.equal(engines[0].p95_ms, hybridRun.run.duration_ms);
});
