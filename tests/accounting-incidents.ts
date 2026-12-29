import assert from "node:assert/strict";
import test from "node:test";
import { client, harness, journeyInput, storeInput } from "./support.ts";

test("S13 derived correlation, incidents, notifications, maintenance", async (t) => {
	const h = await harness(t);
	const api = client(h.origin);
	await api.post("/auth/sign-up/email", {
		name: "Probe",
		email: "probe-s13@example.test",
		password: crypto.randomUUID(),
	});
	const w = (await api.post("/workspaces", { name: "Probe" })).id;
	const path = `/w/${w}`;
	const storeId = (await api.post(`${path}/stores`, storeInput)).id;
	const domain = (await api.get(`${path}/overview`)).stores[0].domains[0];
	h.fixture.token = domain.token;
	await api.post(`${path}/domains/${domain.id}/verify`);
	const save = async (task: object, confirmations: object[] = []) =>
		(
			await api.post(`${path}/journeys`, {
				...journeyInput,
				storeId,
				minutes: null,
				definition: { version: 2, task },
				confirmations,
			})
		).id;
	const { claim, perform } = await import("../apps/worker/loop.ts");
	for (const kind of ["SMTP", "TELEGRAM", "DISCORD"])
		await h.db.query(
			"insert into channels(workspace_id,kind,target) values($1,$2,'local-only')",
			[w, kind],
		);
	await h.db.query(
		"update workspaces set failures=1,recoveries=1,http_limit=100,api_limit=100 where id=$1",
		[w],
	);
	const start = (id: string) => api.post(`${path}/journeys/${id}/run`, {});
	const finish = async (engine: "HTTP" | "API") => {
		const lease = await claim(undefined, 0, engine);
		assert.ok(lease);
		await perform(lease);
		return api.get(`${path}/runs/${lease.id}`);
	};
	const deliveries = async () =>
		(
			await h.db.query(
				"select c.kind from deliveries d join channels c on c.id=d.channel_id where c.workspace_id=$1 order by c.kind,d.created_at",
				[w],
			)
		).rows.map((r: { kind: string }) => r.kind);

	// Engine discrepancy: failed HTTP primary, passing API confirmation.
	const target1 = await save({ engine: "API", path: "/monitor/product" });
	const primary1 = await save({ engine: "HTTP", path: "/monitor/error" }, [
		{ when: "ON_FAILURE", target: target1 },
	]);
	await start(primary1);
	const primaryRun1 = await finish("HTTP");
	assert.deepEqual(await deliveries(), ["DISCORD", "SMTP", "TELEGRAM"]);
	assert.equal(primaryRun1.related.length, 1);
	const related1 = primaryRun1.related;
	assert.equal(related1[0].kind, "DERIVED");
	assert.equal(related1[0].parent_id, primaryRun1.run.id);
	assert.equal(related1[0].root_id, primaryRun1.run.id);
	assert.equal(related1[0].trigger_reason, "ON_FAILURE");
	const child1 = await finish("API");
	assert.equal(child1.run.correlation, "ENGINE_DISCREPANCY");
	assert.equal(child1.run.parent_id, primaryRun1.run.id);
	assert.equal(child1.run.root_id, primaryRun1.run.id);
	assert.equal(child1.related[0].id, primaryRun1.run.id);
	const overview1 = await api.get(`${path}/overview`);
	const incident1 = overview1.incidents.find(
		(i: { journey_id: string }) => i.journey_id === primary1,
	);
	const timeline1 = await api.get(`${path}/incidents/${incident1.id}`);
	assert.deepEqual(
		timeline1.events.map((e: { kind: string }) => e.kind),
		["OPEN", "ENGINE_DISCREPANCY"],
	);
	assert.equal(timeline1.events[1].run_id, child1.run.id);
	assert.equal(timeline1.incident.occurrences, 1);
	assert.equal(
		(await deliveries()).length,
		3,
		"confirmation outcome adds no alert",
	);

	// Same engine, both failed: CONFIRMED_FAILURE, deterministic on repeat.
	for (let i = 0; i < 2; i++) {
		const target = await save({ engine: "HTTP", path: "/monitor/error" });
		const primary = await save({ engine: "HTTP", path: "/monitor/error" }, [
			{ when: "ON_FAILURE", target },
		]);
		await start(primary);
		const p = await finish("HTTP");
		const child = await finish("HTTP");
		assert.equal(child.run.correlation, "CONFIRMED_FAILURE");
		const overview = await api.get(`${path}/overview`);
		const incident = overview.incidents.find(
			(x: { journey_id: string }) => x.journey_id === primary,
		);
		const timeline = await api.get(`${path}/incidents/${incident.id}`);
		assert.deepEqual(
			timeline.events.map((e: { kind: string }) => e.kind),
			["OPEN", "CONFIRMED_FAILURE"],
		);
		assert.equal(timeline.incident.occurrences, 1);
		assert.equal(p.related[0].status, "QUEUED");
		assert.equal(child.run.status, "FAILED");
	}

	// Same engine discrepancy: primary failed, target passed.
	const target3 = await save({ engine: "HTTP", path: "/monitor/ok" });
	const primary3 = await save({ engine: "HTTP", path: "/monitor/error" }, [
		{ when: "ON_FAILURE", target: target3 },
	]);
	await start(primary3);
	await finish("HTTP");
	const child3 = await finish("HTTP");
	assert.equal(child3.run.correlation, "RESULT_DISCREPANCY");

	// ON_SUCCESS target failure: no originating incident.
	const target4 = await save({ engine: "API", path: "/monitor/error" });
	const primary4 = await save({ engine: "HTTP", path: "/monitor/ok" }, [
		{ when: "ON_SUCCESS", target: target4 },
	]);
	await start(primary4);
	await finish("HTTP");
	const child4 = await finish("API");
	assert.equal(child4.run.status, "FAILED");
	assert.equal(child4.run.correlation, "ENGINE_DISCREPANCY");
	const overview4 = await api.get(`${path}/overview`);
	const targetIncident = overview4.incidents.find(
		(i: { journey_id: string }) => i.journey_id === target4,
	);
	assert.equal(targetIncident?.status, "OPEN");

	// Maintenance suppresses derived work; expired window does not.
	await h.db.query(
		"update workspaces set maintenance_start=now()-interval '1 minute',maintenance_end=now()+interval '1 hour' where id=$1",
		[w],
	);
	const target5 = await save({ engine: "HTTP", path: "/monitor/ok" });
	const primary5 = await save({ engine: "HTTP", path: "/monitor/error" }, [
		{ when: "ON_FAILURE", target: target5 },
	]);
	await start(primary5);
	const muted = await finish("HTTP");
	assert.equal(muted.related.length, 0, "maintenance suppresses derived child");
	await h.db.query(
		"update workspaces set maintenance_start=now()-interval '2 hours',maintenance_end=now()-interval '1 hour' where id=$1",
		[w],
	);
	const target6 = await save({ engine: "HTTP", path: "/monitor/ok" });
	const primary6 = await save({ engine: "HTTP", path: "/monitor/error" }, [
		{ when: "ON_FAILURE", target: target6 },
	]);
	await start(primary6);
	const expired = await finish("HTTP");
	assert.equal(expired.related.length, 1, "expired maintenance allows child");
});
