import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { harness, journeyInput } from "./support.ts";

test("operator and execution profiles distinguish claim, queue, lag and unpriced usage", async (t) => {
	assert.ok(!existsSync(".git") && existsSync(".runtime-archive"));
	const { db } = await harness(t);
	const c = await db.connect();
	try {
		const workspace = (await c.query("insert into workspaces(name) values('Test') returning id")).rows[0].id;
		const store = (await c.query(
			`insert into stores(workspace_id,name,url,timezone,environment,active)
			 values($1,'Shop','https://shop.example.test','UTC','staging',true) returning id`,
			[workspace],
		)).rows[0].id;
		const journey = (await c.query(
			`insert into journeys(workspace_id,store_id,name,description,active)
			 values($1,$2,'Checkout','',true) returning id`, [workspace, store],
		)).rows[0].id;
		await c.query("insert into versions(journey_id,revision,definition) values($1,1,$2)", [journey, journeyInput.definition]);
		const run = (await c.query(
			`insert into executions(workspace_id,store_id,journey_id,revision,kind,device,status,snapshot,
			 queued_at,started_at,finished_at,duration_ms,attempts)
			 values($1,$2,$3,1,'SCHEDULED','desktop','PASSED','{}',
			 now()-interval '3 seconds',now()-interval '2 seconds',now(),2000,1) returning id`,
			[workspace, store, journey],
		)).rows[0].id;
		await c.query(
			`insert into occurrences(workspace_id,journey_id,revision,intended_at,minutes,execution_id)
			 select workspace_id,journey_id,1,queued_at-interval '4 seconds',5,id from executions where id=$1`,
			[run],
		);
		const sql = (name: string) => c.query(readFileSync(`infra/runtime/${name}.sql`, "utf8"));
		const [trace] = (await sql("profile")).rows;
		assert.equal(trace.execution, run);
		assert.deepEqual([trace.scheduling_ms, trace.queue_ms, trace.execution_ms, trace.end_to_end_ms].map(Number),
			[4000, 1000, 2000, 7000]);
		await c.query("insert into usage(run_id,workspace_id,browser_ms,queue_ms) values($1,$2,1800,1000)", [run, workspace]);
		const [usage] = (await sql("operator")).rows;
		assert.equal(usage.estimated_browser_usd, null);
		assert.equal(usage.scheduling_lag_p95_ms, 4000);
		assert.equal(usage.claimed_p95_ms, 2000);
		assert.equal(Number(usage.throughput_per_minute), 1);
		await c.query("set cup.browser_hour_usd='2'");
		assert.equal(Number((await sql("operator")).rows[0].estimated_browser_usd), 0.001);
	} finally {
		c.release();
	}
});
