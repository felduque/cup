import assert from "node:assert/strict";
import test from "node:test";
import { client, harness, journeyInput, storeInput } from "./support.ts";

// Standalone reproduction from the independent recheck. Disposable database only.
test("an invalid stored revision cannot stall other due journeys", async (t) => {
	const h = await harness(t);
	const owner = client(h.origin);
	await owner.post("/auth/sign-up/email", {
		name: "Test",
		email: "legacy@example.test",
		password: crypto.randomUUID(),
	});
	const w = `/w/${(await owner.post("/workspaces", { name: "Test" })).id}`;
	const storeId = (await owner.post(`${w}/stores`, storeInput)).id;
	const domain = (await owner.get(`${w}/overview`)).stores[0].domains[0];
	h.fixture.token = domain.token;
	await owner.post(`${w}/domains/${domain.id}/verify`);
	const create = async (name: string) =>
		(await owner.post(`${w}/journeys`, { ...journeyInput, name, storeId })).id;
	const legacy = await create("Legacy");
	const healthy = await create("Healthy");
	const invalid = {
		version: 1,
		steps: [
			{ id: "home", action: "navigate", value: "/" },
			{ id: "scroll", action: "scroll", value: "abc" },
		],
	};
	await h.db.query("update versions set definition=$2 where journey_id=$1", [
		legacy,
		invalid,
	]);
	assert.deepEqual(await owner.post(`${w}/journeys/${legacy}/run`, {}, 400), {
		error: "Invalid configuration",
	});
	await h.db.query(
		`update schedules set next_at=now()-case when journey_id=$1 then interval '2 seconds' else interval '1 second' end`,
		[legacy],
	);
	// A bad revision must neither roll back its slot nor starve a valid one.
	await h.tick();
	await h.tick();
	const result = await h.db.query(
		"select status from executions where journey_id=$1",
		[healthy],
	);
	assert.deepEqual(result.rows, [{ status: "PASSED" }]);
	assert.equal(
		(
			await h.db.query("select reason from occurrences where journey_id=$1", [
				legacy,
			])
		).rows[0].reason,
		"INVALID_CONFIGURATION",
	);
	assert.equal((await owner.get(`${w}/overview`)).metrics.coverage, 50);
	await h.db.query("update journeys set revision=99 where id=$1", [legacy]);
	await h.db.query(
		"update schedules set next_at=now()-interval '26 minutes' where journey_id=$1",
		[legacy],
	);
	await h.tick();
	assert.equal(
		(
			await h.db.query(
				"select invalid_revision from schedules where journey_id=$1",
				[legacy],
			)
		).rows[0].invalid_revision,
		99,
	);
	assert.equal((await owner.get(`${w}/overview`)).metrics.coverage, 12.5);
	assert.equal(
		(await owner.get(`${w}/overview?status=FAILED`)).metrics.coverage,
		12.5,
	);
	assert.equal(
		(
			await h.db.query("select id from executions where journey_id=$1", [
				legacy,
			])
		).rowCount,
		0,
	);
	await h.db.query(
		`insert into occurrences(workspace_id,journey_id,revision,intended_at,minutes,slot_count,reason)
		select workspace_id,id,revision,now()-interval '10 days',5,2,'MISSED' from journeys where id=$1`,
		[healthy],
	);
	assert.equal(
		(await owner.get(`${w}/overview?days=1`)).metrics.coverage,
		12.5,
	);
	assert.equal((await owner.get(`${w}/overview?days=30`)).metrics.coverage, 10);
	await h.db.query("update journeys set revision=1 where id=$1", [legacy]);
	await owner.post(`${w}/journeys/${legacy}`, {
		...journeyInput,
		name: "Repaired",
		storeId,
	});
	await h.db.query("update schedules set next_at=now() where journey_id=$1", [
		legacy,
	]);
	await h.tick();
	assert.deepEqual(
		(
			await h.db.query(
				"select status,revision from executions where journey_id=$1",
				[legacy],
			)
		).rows,
		[{ status: "PASSED", revision: 2 }],
	);
});
