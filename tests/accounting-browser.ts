import assert from "node:assert/strict";
import test from "node:test";
import { client, harness, journeyInput, storeInput } from "./support.ts";

test("S5/S13 browser launch metering through changed browserAcquired path", {
	timeout: 120_000,
}, async (t) => {
	const h = await harness(t);
	const api = client(h.origin);
	await api.post("/auth/sign-up/email", {
		name: "Probe",
		email: "probe-browser@example.test",
		password: crypto.randomUUID(),
	});
	const w = (await api.post("/workspaces", { name: "Probe" })).id;
	const path = `/w/${w}`;
	const storeId = (await api.post(`${path}/stores`, storeInput)).id;
	const domain = (await api.get(`${path}/overview`)).stores[0].domains[0];
	h.fixture.token = domain.token;
	await api.post(`${path}/domains/${domain.id}/verify`);
	const { claim, perform } = await import("../apps/worker/loop.ts");
	const save = async (definition: object) =>
		(
			await api.post(`${path}/journeys`, {
				...journeyInput,
				storeId,
				minutes: null,
				definition,
			})
		).id;
	const browser = await save({
		version: 1,
		steps: journeyInput.definition.steps,
	});
	await api.post(`${path}/journeys/${browser}/run`, {});
	const lease = await claim(undefined, 0, "BROWSER");
	assert.ok(lease);
	await perform(lease);
	const detail = await api.get(`${path}/runs/${lease.id}`);
	assert.equal(detail.run.status, "PASSED");
	assert.equal(detail.usage.browser_launches, 1);
	assert.ok(detail.usage.browser_ms > 0);
	const overview = await api.get(`${path}/overview`);
	assert.equal(overview.consumption.actual.browser_launches, 1);
	assert.equal(overview.consumption.actual.runs, 1);
	assert.equal(overview.monitoring.dimensions.runs[0].engine, "BROWSER");
	assert.equal(overview.monitoring.dimensions.engines[0].engine, "BROWSER");
	assert.equal(overview.monitoring.dimensions.engines[0].browser_launches, 1);

	const hybrid = await save({
		version: 2,
		task: {
			engine: "HYBRID",
			segments: [
				{ task: { engine: "HTTP", path: "/monitor/ok" } },
				{ task: { engine: "BROWSER", journey: journeyInput.definition } },
			],
		},
	});
	await api.post(`${path}/journeys/${hybrid}/run`, {});
	const hybridLease = await claim(undefined, 0, "HYBRID");
	assert.ok(hybridLease);
	await perform(hybridLease);
	const hybridDetail = await api.get(`${path}/runs/${hybridLease.id}`);
	assert.equal(hybridDetail.run.status, "PASSED");
	assert.equal(hybridDetail.usage.browser_launches, 1);
	assert.equal(hybridDetail.usage.http_requests, 1);
	assert.ok(hybridDetail.usage.browser_ms > 0);
	const after = await api.get(`${path}/overview`);
	assert.equal(after.consumption.actual.browser_launches, 2);
	assert.equal(after.consumption.actual.http_requests, 1);
	assert.equal(after.consumption.actual.runs, 2);
});
