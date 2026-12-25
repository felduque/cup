import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { harness, journeyInput, storeInput } from "./support.ts";

// Copy this file alone into the assessment checkout to measure the previous tick.
// The harness creates a private database, loopback store and local mail sink.
test("measure real scheduling and browser work separately", async (t) => {
	process.env.CONCURRENCY = "2";
	const h = await harness(t);
	const db = h.db;
	const worker = await import("../apps/worker/loop.ts");
	const modern = typeof worker.dispatch === "function";
	const definition = JSON.stringify({
		version: 1,
		steps: [
			...journeyInput.definition.steps,
			{ id: "shot", action: "screenshot" },
		],
	});
	const tenants: string[] = [];
	for (let i = 0; i < 10; i++) {
		const {
			rows: [w],
		} = await db.query(`insert into workspaces(name,daily_runs,daily_seconds)
			values('Bench',10000,1000000) returning id`);
		tenants.push(w.id);
		const {
			rows: [store],
		} = await db.query(
			`insert into stores(workspace_id,name,url,timezone,environment,active)
			values($1,'Store',$2,'UTC','staging',true) returning id`,
			[w.id, storeInput.url],
		);
		await db.query(
			"insert into domains(store_id,origin,kind,verified_at) values($1,$2,'interaction',now())",
			[store.id, storeInput.url],
		);
		await db.query(
			`with jobs as (
			insert into journeys(workspace_id,store_id,name,description,active)
			select $1,$2,'Check '||i,'',true from generate_series(1,101) i returning id)
			insert into versions(journey_id,revision,definition) select id,1,$3 from jobs`,
			[w.id, store.id, definition],
		);
	}
	if (modern) await db.query("update workspaces set queue_limit=2000");
	// Saturate the old loop's browser budget without network I/O. No copied claim SQL.
	await db.query(`insert into executions(workspace_id,store_id,journey_id,revision,kind,device,snapshot,status,started_at,lease_until)
		select workspace_id,store_id,id,1,'MANUAL','desktop','{}','RUNNING',now(),now()+interval '1 hour'
		from journeys where name='Check 101' limit 2`);
	const emit = (data: object) =>
		console.log(JSON.stringify({ bench: modern ? "v2" : "v1", ...data }));
	for (const size of [10, 100, 500, 1000]) {
		await db.query(
			`insert into schedules(journey_id,minutes,next_at)
			select id,15,now()-interval '1 second' from journeys where name<>'Check 101'
			order by name,workspace_id limit $1`,
			[size],
		);
		const start = performance.now();
		if (modern) {
			let done = 0;
			while (done < size) {
				const count = await worker.dispatch(25);
				assert.ok(count > 0);
				done += count;
			}
		} else for (let i = 0; i < size; i++) await h.tick();
		const ms = performance.now() - start;
		const queued = await db.query(
			"select id from executions where status='QUEUED'",
		);
		assert.equal(queued.rowCount, size);
		emit({
			size,
			ms: Math.round(ms),
			queuedPerSecond: Math.round((size * 1000) / ms),
			rss: process.memoryUsage().rss,
		});
		await db.query("delete from schedules");
		await db.query("delete from executions where status='QUEUED'");
	}
	await db.query("delete from executions where status='RUNNING'");
	for (const [instances, slots, processes] of modern
		? [
				[1, 1, 0],
				[1, 2, 0],
				[2, 1, 0],
				[1, 1, 1],
				[1, 2, 1],
				[2, 1, 1],
			]
		: [[1, 1, 0]]) {
		const owners = Array.from({ length: instances }, () => crypto.randomUUID());
		const { enqueue } = await import("../packages/database/queue.ts");
		const { tx } = await import("../packages/database/index.ts");
		for (const w of tenants.slice(0, 6)) {
			const {
				rows: [j],
			} = await db.query(
				"select id from journeys where workspace_id=$1 limit 1",
				[w],
			);
			await tx((c) => enqueue(c, w, j.id, true));
		}
		const start = performance.now();
		let peakRss = 0;
		const persistence: number[] = [];
		const sample = setInterval(() => {
			peakRss = Math.max(peakRss, process.memoryUsage().rss);
		}, 25);
		try {
			if (processes) {
				const children = owners.map(() =>
					spawn(
						process.execPath,
						["--import", "tsx", "apps/worker/main.ts", "execution"],
						{
							env: { ...process.env, WORKER_SLOTS: String(slots) },
							stdio: "inherit",
						},
					),
				);
				try {
					while (
						(
							await db.query(
								"select 1 from executions where status in ('QUEUED','RUNNING') limit 1",
							)
						).rowCount
					) {
						assert.ok(
							performance.now() - start < 60000,
							"worker batch timeout",
						);
						await delay(25);
					}
					const usage = (
						await db.query(`select count(distinct owner_id)::int owners,
						count(distinct (owner_id,owner_slot))::int slots from
						(select owner_id,owner_slot from executions order by queued_at desc limit 6) recent`)
					).rows[0];
					assert.equal(usage.owners, instances);
					assert.equal(usage.slots, instances * slots);
				} finally {
					await Promise.all(
						children.map(async (child) => {
							if (child.exitCode !== null || child.signalCode !== null) return;
							const done = once(child, "exit");
							child.kill("SIGTERM");
							await done;
						}),
					);
				}
			} else if (!modern) for (let i = 0; i < 6; i++) await h.tick();
			else
				await Promise.all(
					owners.flatMap((owner) =>
						Array.from({ length: slots }, async (_, slot) => {
							while (true) {
								const job = await worker.claim(owner, slot);
								if (!job) break;
								await worker.perform(job, (ms) => persistence.push(ms));
							}
						}),
					),
				);
		} finally {
			clearInterval(sample);
		}
		const ms = performance.now() - start;
		const {
			rows: [result],
		} = await db.query(`select count(*)::int n,sum(e.attempts)::int attempts,
			sum(u.bytes)::int bytes, avg(u.queue_ms)::float queue_ms,
			${modern ? "avg(e.acquisition_ms)::float" : "null"} acquire_ms
			from executions e join usage u on u.run_id=e.id where e.status='PASSED'
			and e.id in (select id from executions order by queued_at desc limit 6)`);
		assert.equal(result.n, 6);
		assert.equal(result.attempts, 6);
		assert.ok(result.bytes > 0);
		if (modern && !processes) assert.equal(persistence.length, 6);
		emit({
			processes: Boolean(processes),
			instances,
			slots,
			ms: Math.round(ms),
			peakRss,
			persistence,
			...result,
		});
	}
});
