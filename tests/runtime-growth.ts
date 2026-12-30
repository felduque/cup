import assert from "node:assert/strict";
import { statfsSync } from "node:fs";
import test from "node:test";
import { profileDashboard } from "./dashboard-profile.ts";
import { harness, journeyInput } from "./support.ts";

const freeBytes = () => {
	const fs = statfsSync(".");
	return fs.bavail * fs.bsize;
};

// Never accept a URL. Run only in a fresh, port-remapped test archive.
test("measure tenant dashboards against disposable execution history", async (t) => {
	assert.equal(process.env.CUP_GROWTH, "isolated");
	const h = await harness(t);
	const { overview } = await import("../apps/api/overview.ts");
	const c = await h.db.connect();
	const stats = [];
	try {
		await c.query(`create temporary table lanes(n int,w uuid,s uuid,j uuid);
			insert into lanes select i,gen_random_uuid(),gen_random_uuid(),gen_random_uuid() from generate_series(0,9) i;
			insert into workspaces(id,name) select w,'Tenant '||n from lanes;
			insert into stores(id,workspace_id,name,url,timezone,environment,active)
			select s,w,'Shop','https://shop.example.test','UTC','staging',true from lanes;
			insert into journeys(id,workspace_id,store_id,name,description,active)
			select j,w,s,'Checkout','',true from lanes`);
		await c.query(
			"insert into versions(journey_id,revision,definition) select j,1,$1::jsonb from lanes",
			[journeyInput.definition],
		);
		const w = (await c.query("select w from lanes where n=0")).rows[0].w;
		let count = 0;
		for (const target of [10000, 50000, 100000, 500000, 1000000]) {
			if (freeBytes() < 2300000000 + (target - count) * 7000) break;
			while (count < target) {
				assert.ok(freeBytes() > 1.5 * 1024 ** 3);
				await c.query(
					`with seeded as (
					select i,w,s,j,now()-((i*97%138240)+1)*interval '1 minute' as at,
					case when i%31=0 then 'FAILED' else 'PASSED' end as outcome
					from generate_series($1::int,$2::int) i join lanes on n=i%10
				), added as (
					insert into executions(workspace_id,store_id,journey_id,revision,kind,status,queued_at,started_at,finished_at,duration_ms,device,snapshot,attempts)
					select w,s,j,1,'SCHEDULED',outcome,at,at+interval '250 ms',at+interval '1250 ms'+(i%500)*interval '1 ms',
					1000+i%500,'desktop',$3,1 from seeded returning *
				), attempts_added as (
					insert into attempts(run_id,number,status,duration_ms,steps,diagnostics)
					select id,1,status,duration_ms,'[{"id":"home","ms":300},{"id":"cart","ms":400},{"id":"checkout","ms":300}]','{}' from added
				), usage_added as (
					insert into usage(run_id,workspace_id,browser_ms,queue_ms)
					select id,workspace_id,duration_ms,250 from added
				), incident_added as (
					insert into incidents(workspace_id,store_id,journey_id,status,first_at,last_at,resolved_at,error)
					select workspace_id,store_id,journey_id,'RESOLVED',finished_at,finished_at,finished_at+interval '1 minute','ASSERTION'
					from added where status='FAILED'
				)
				insert into occurrences(workspace_id,journey_id,revision,intended_at,minutes,execution_id)
				select workspace_id,journey_id,1,queued_at,5,id from added`,
					[count + 1, count + 5000, journeyInput.definition],
				);
				count += 5000;
			}
			await c.query("analyze");
			const sizes = (
				await c.query(`select relname,pg_table_size(oid)::float8 as heap,pg_indexes_size(oid)::float8 as indexes
				from pg_class where relname in ('executions','attempts','occurrences','incidents','usage') order by 1`)
			).rows;
			const queries = [];
			for (const [days, page] of [
				[1, 1],
				[7, 1],
				[30, 1],
				[30, 10],
			]) {
				const times = [];
				for (let i = 0; i < 4; i++) {
					const start = performance.now();
					const result = await overview(c, w, { days, page }, "OWNER");
					if (i) times.push(+(performance.now() - start).toFixed(2));
					assert.ok(result.runs.length <= 25);
				}
				queries.push({ days, page, times });
			}
			const plans = [];
			for (const sql of [
				"select id from executions where workspace_id=$1 order by queued_at desc,id limit 25 offset 225",
				"select percentile_cont(.95) within group(order by duration_ms) from executions where workspace_id=$1 and queued_at>=now()-interval '30 days'",
			]) {
				const plan = (
					await c.query(`explain (analyze,buffers,format json) ${sql}`, [w])
				).rows[0]["QUERY PLAN"][0];
				plans.push({
					ms: plan["Execution Time"],
					blocks: plan.Plan["Shared Hit Blocks"],
					nodes: JSON.stringify(plan).match(/"Node Type":"[^"]+"/g),
				});
			}
			const actual = Number(
				(await c.query("select count(*) from executions")).rows[0].count,
			);
			assert.equal(actual, count);
			const profile =
				process.env.CUP_PROFILE === "1"
					? await profileDashboard(c, w, overview, {
							days: 30,
							page: 1,
							role: "OWNER",
							samples: 30,
						})
					: undefined;
			stats.push({
				count,
				sizes,
				queries,
				plans,
				...(profile ? { profile } : {}),
			});
		}
		const start = performance.now();
		await h.clean();
		const cleanupMs = performance.now() - start;
		const removed =
			count -
			Number((await c.query("select count(*) from executions")).rows[0].count);
		console.log(JSON.stringify({ stats, cleanupMs, removed }));
		assert.equal(removed, 100);
	} finally {
		c.release();
	}
});
