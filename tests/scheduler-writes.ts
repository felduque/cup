import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { harness, journeyInput, storeInput } from "./support.ts";

test("one final write round trip preserves occurrence, cursor and fairness under contention", async (t) => {
	assert.ok(!existsSync(".git") && existsSync(".runtime-archive"));
	const { db } = await harness(t);
	const { dispatch } = await import("../apps/worker/scheduler.ts");
	const w = (await db.query("insert into workspaces(name) values('Test') returning id")).rows[0].id;
	const s = (await db.query(
		`insert into stores(workspace_id,name,url,timezone,environment,active)
		values($1,'Shop',$2,'UTC','staging',true) returning id`, [w, storeInput.url],
	)).rows[0].id;
	await db.query("insert into domains(store_id,origin,kind,verified_at) values($1,$2,'interaction',now())", [s, storeInput.url]);
	const j = (await db.query(
		`insert into journeys(workspace_id,store_id,name,description,active)
		values($1,$2,'Checkout','',true) returning id`, [w, s],
	)).rows[0].id;
	await db.query("insert into versions(journey_id,revision,definition) values($1,1,$2)", [j, journeyInput.definition]);
	await db.query("insert into schedules(journey_id,minutes,next_at) values($1,15,now()-interval '1 second')", [j]);
	const seen = new WeakSet();
	let writes = 0;
	db.on("acquire", (c) => {
		if (seen.has(c)) return;
		seen.add(c);
		c.query = new Proxy(c.query, {
			apply(target, self, args) {
				if (/update\s+(occurrences|schedules|workspaces)\s+set/i.test(args[0])) writes++;
				return Reflect.apply(target, self, args);
			},
		});
	});
	const results = await Promise.all([dispatch(1), dispatch(1)]);
	assert.equal(results[0] + results[1], 1);
	assert.equal(await dispatch(1), 0);
	const { rows } = await db.query(
		`select o.reason,e.status,e.reserved_ms>0 reserved,
		 s.next_at=o.intended_at+interval '15 minutes' advanced,
		 w.last_dispatch is not null dispatched
		 from occurrences o join schedules s using(journey_id)
		 join workspaces w on w.id=o.workspace_id
		 left join executions e on e.id=o.execution_id where o.journey_id=$1`, [j],
	);
	assert.deepEqual(rows, [{ reason: null, status: "QUEUED", reserved: true, advanced: true, dispatched: true }]);
	assert.equal(writes, 1);

	// A cursor replay must not clear the existing mapping, even while the
	// revision is quarantined. A null timestamp cannot match the winning row.
	await db.query(`update schedules set next_at=(select intended_at from occurrences where journey_id=$1),
		invalid_revision=1 where journey_id=$1`, [j]);
	assert.equal(await dispatch(1), 1);
	const replay = await db.query(
		`select o.reason, o.execution_id=e.id linked, s.invalid_revision,
		 s.next_at=o.intended_at+interval '15 minutes' advanced
		 from occurrences o join schedules s using(journey_id)
		 join executions e using(journey_id) where o.journey_id=$1`, [j],
	);
	assert.deepEqual(replay.rows, [{ reason: null, linked: true, invalid_revision: 1, advanced: true }]);
	await db.query("update workspaces set daily_runs=1 where id=$1", [w]);
	await db.query("update schedules set invalid_revision=null, next_at=now()-interval '1 second' where journey_id=$1", [j]);
	await db.query("update executions set status='CANCELLED',finished_at=now() where journey_id=$1", [j]);
	assert.equal(await dispatch(1), 1);
	const denied = await db.query(
		`select reason, execution_id from occurrences where journey_id=$1
		 order by intended_at desc limit 1`, [j],
	);
	assert.deepEqual(denied.rows, [{ reason: "QUOTA_EXCEEDED", execution_id: null }]);
	assert.equal((await db.query("select id from executions where journey_id=$1", [j])).rowCount, 1);
});
