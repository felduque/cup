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
	await h.db.query(
		`update schedules set next_at=now()-case when journey_id=$1 then interval '2 seconds' else interval '1 second' end`,
		[legacy],
	);
	// The dispatcher takes one schedule per tick.
	await h.tick();
	await h.tick();
	const result = await h.db.query(
		"select status from executions where journey_id=$1",
		[healthy],
	);
	assert.deepEqual(result.rows, [{ status: "PASSED" }]);
});
