import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./support.ts";

test("schema admission fails closed until controlled migration succeeds", async (t) => {
	const { db, origin } = await harness(t, async () => {
		const { schemaStatus } = await import("../packages/database/schema.ts");
		assert.equal(await schemaStatus(), "MIGRATIONS_PENDING");
	});
	const { migrate } = await import("../packages/database/migrate.ts");
	const { schemaStatus } = await import("../packages/database/schema.ts");
	assert.equal(await schemaStatus(), "READY");
	await db.query("create table sentinel as select 42 as value");
	await db.query("delete from migrations where version=5");
	assert.equal(await schemaStatus(), "MIGRATIONS_PENDING");
	await migrate();
	await db.query("delete from migrations where version>=4");
	assert.equal(await schemaStatus(), "MIGRATIONS_PENDING");
	await migrate();
	assert.equal(await schemaStatus(), "READY");
	await db.query("delete from migrations where version=3");
	assert.equal(await schemaStatus(), "SCHEMA_INCOMPATIBLE");
	await db.query("delete from migrations where version>=4");
	assert.equal(await schemaStatus(), "MIGRATIONS_PENDING");
	for (const path of ["/ready", "/api/me"]) {
		const response = await fetch(origin + path);
		assert.equal(response.status, 503);
		assert.deepEqual(await response.json(), { error: "MIGRATIONS_PENDING" });
	}
	assert.equal((await fetch(`${origin}/health`)).status, 200);
	const { start } = await import("../apps/worker/runtime.ts");
	for (const role of [
		"scheduler",
		"execution",
		"notification",
		"retention",
	] as const)
		await assert.rejects(start(role), /^Error: MIGRATIONS_PENDING$/);
	assert.equal((await db.query("select * from workers")).rowCount, 0);
	// Existing 003 objects force DDL failure. The ledger must not advance.
	await assert.rejects(migrate(), /MIGRATION_FAILED/);
	assert.equal(await schemaStatus(), "MIGRATIONS_PENDING");
	await db.query(`drop trigger attempt_step_count on attempts;
		drop function maintain_dashboard_steps();
		drop view dashboard_step_drift; drop table dashboard_steps`);
	await Promise.all([migrate(), migrate()]);
	await migrate();
	assert.equal(await schemaStatus(), "READY");
	assert.equal(
		(await db.query("select value from sentinel")).rows[0].value,
		42,
	);
	assert.equal((await fetch(`${origin}/api/me`)).status, 401);
	await db.query("insert into migrations(version) values (999)");
	assert.equal(await schemaStatus(), "SCHEMA_INCOMPATIBLE");
	await assert.rejects(migrate(), /MIGRATION_FAILED/);
	await db.query("delete from migrations where version=999");
	await db.query(`insert into workers(id,seen,rss,role,state,capacity,occupied,protocol,capabilities,region,last_success)
		values(gen_random_uuid(),now(),1,'execution','ready',1,0,1,ARRAY['BROWSER'],null,now())`);
	assert.equal((await fetch(`${origin}/ready`)).status, 200);
	await db.query("alter table attempts disable trigger attempt_step_count");
	assert.equal(await schemaStatus(), "SCHEMA_INCOMPATIBLE");
	for (const path of ["/ready/", "/READY", "/Ready/", "/ready", "/api/me"]) {
		const response = await fetch(origin + path);
		assert.equal(response.status, 503, path);
		assert.deepEqual(
			await response.json(),
			{ error: "SCHEMA_INCOMPATIBLE" },
			path,
		);
	}
	await db.query("alter table attempts enable trigger attempt_step_count");
	assert.equal((await fetch(`${origin}/ready`)).status, 200);
	await db.query("alter table workers rename to unavailable_workers");
	assert.equal((await fetch(`${origin}/ready`)).status, 503);
});
