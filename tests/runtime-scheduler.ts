import assert from "node:assert/strict";
import { statfsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { harness, journeyInput, storeInput } from "./support.ts";

test("measure only real scheduler calls in a fresh local cluster", async (t) => {
	assert.equal(process.env.CUP_SCHEDULE, "isolated");
	process.env.CONCURRENCY = "2";
	const { db, tick } = await harness(t);
	const worker = await import("../apps/worker/loop.ts");
	const modern = typeof worker.dispatch === "function";
	const seen = new WeakSet();
	let statements = 0,
		transactions = 0,
		totalTxMs = 0;
	db.on("acquire", (client) => {
		if (seen.has(client)) return;
		seen.add(client);
		let began = 0;
		client.query = new Proxy(client.query, {
			apply(target, self, args) {
				statements++;
				if (args[0] === "BEGIN") began = performance.now();
				return Reflect.apply(target, self, args);
			},
		});
		db.on("release", (_, released) => {
			if (released === client && began) {
				totalTxMs += performance.now() - began;
				transactions++;
				began = 0;
			}
		});
	});
	const observer = await db.connect();
	const observe = async () =>
		(
			await observer.query(`select pid,wait_event_type='Lock' blocked
		from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()`)
		).rows;
	try {
		const definition = {
			version: 1,
			steps: [
				...journeyInput.definition.steps,
				{ id: "shot", action: "screenshot" },
			],
		};
		const cases = [
			[10, 1, 25, 10],
			[100, 1, 25, 10],
			[500, 1, 25, 10],
			[1000, 1, 25, 10],
		];
		if (modern)
			cases.push(
				[1000, 2, 25, 10],
				[1000, 1, 100, 10],
				[1000, 1, 25, 1],
				[1000, 2, 100, 5],
			);
		cases.push([5000, 1, 25, 10]);
		for (const [size, clients, batch, tenants] of cases) {
			const fs = statfsSync(".");
			assert.ok(fs.bavail * fs.bsize > 2100000000);
			await db.query("truncate workspaces cascade");
			for (let i = 0; i < tenants; i++) {
				const jobs =
					tenants === 5 ? (i === 0 ? 800 : 50) : Math.max(size, 1000) / tenants;
				const w = (
					await db.query(`insert into workspaces(name,daily_runs,daily_seconds)
				values('Bench',10000,1000000) returning id`)
				).rows[0].id;
				const s = (
					await db.query(
						`insert into stores(workspace_id,name,url,timezone,environment,active)
				values($1,'Store',$2,'UTC','staging',true) returning id`,
						[w, storeInput.url],
					)
				).rows[0].id;
				await db.query(
					`insert into domains(store_id,origin,kind,verified_at)
				values($1,$2,'interaction',now())`,
					[s, storeInput.url],
				);
				await db.query(
					`with jobs as (insert into journeys(workspace_id,store_id,name,description,active)
				select $1,$2,'Check '||i,'',true from generate_series(0,$3::int) i returning id)
				insert into versions(journey_id,revision,definition) select id,1,$4 from jobs`,
					[w, s, jobs, definition],
				);
			}
			if (modern) await db.query("update workspaces set queue_limit=2000");
			else
				await db.query(`insert into executions(workspace_id,store_id,journey_id,revision,kind,device,snapshot,status,started_at,lease_until)
			select workspace_id,store_id,id,1,'MANUAL','desktop','{}','RUNNING',now(),now()+interval '1 hour'
			from journeys where name='Check 0' limit 2`);
			for (let trial = 0; trial < 3; trial++) {
				const intended = (
					await db.query(
						`insert into schedules(journey_id,minutes,next_at)
				select id,15,now()-interval '1 second' from journeys where name<>'Check 0'
				order by name,workspace_id limit $1 returning next_at::text`,
						[size],
					)
				).rows[0].next_at;
				let samples = 0,
					lockSamples = 0;
				const timer = setInterval(async () => {
					const rows = await observe();
					samples++;
					if (rows.some((r) => r.blocked)) lockSamples++;
				}, 50);
				t.after(() => clearInterval(timer));
				statements = transactions = totalTxMs = 0;
				const start = performance.now();
				let calls = 0;
				if (modern) {
					let total = 0;
					while (total < size) {
						const counts = await Promise.all(
							Array.from({ length: clients }, () => worker.dispatch(batch)),
						);
						const done = counts.reduce((a, b) => a + b, 0);
						assert.ok(done > 0);
						total += done;
						calls += clients;
					}
				} else for (; calls < size; calls++) await tick();
				const ms = performance.now() - start;
				clearInterval(timer);
				const counters = {
					statements,
					transactions,
					totalTxMs,
					samples,
					lockSamples,
				};
				const pids = (await observe()).map((r) => Number(r.pid)).join(",");
				const backends = execFileSync("ps", ["-p", pids, "-o", "%cpu=,rss="], {
					encoding: "utf8",
				})
					.trim()
					.split("\n")
					.map((line) => line.trim().split(/\s+/).map(Number));
				const row = (
					await db.query(
						`with times as (
				select workspace_id,extract(epoch from (queued_at-$1::timestamptz))*1000 lag
				from executions join schedules using(journey_id) where status='QUEUED'
			), firsts as (select min(lag) first_lag from times group by workspace_id)
			select count(*)::int n,max(lag)::float8 max_lag,avg(lag)::float8 mean_lag,
			(select max(first_lag)-min(first_lag) from firsts)::float8 first_spread from times`,
						[intended],
					)
				).rows[0];
				assert.equal(row.n, size);
				console.log(
					JSON.stringify({
						modern,
						size,
						clients,
						batch: modern ? batch : 1,
						tenants,
						trial,
						calls,
						ms,
						...counters,
						backends,
						rate: (size * 1000) / ms,
						...row,
					}),
				);
				await db.query(
					"delete from schedules; delete from executions where status='QUEUED'",
				);
				if (modern) await db.query("delete from occurrences");
			}
		}
	} finally {
		observer.release();
	}
});
