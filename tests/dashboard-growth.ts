import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, statfsSync } from "node:fs";
import test from "node:test";
import type { Tx } from "../packages/database/index.ts";
import { harness, journeyInput } from "./support.ts";

type Overview = typeof import("../apps/api/overview.ts").overview;
const free = () => {
	const fs = statfsSync(".");
	return fs.bavail * fs.bsize;
};

function stats(values: number[]) {
	const sorted = values.toSorted((a, b) => a - b);
	const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
	const rank = (p: number) => sorted[Math.ceil(values.length * p) - 1];
	const sd = Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length);
	return { p50: rank(0.5), p95: rank(0.95), mean, sd };
}

async function measure(c: Tx, w: string, read: Overview) {
	const queries: { sql: string; params: unknown[]; ms: number }[] = [];
	const observed = new Proxy(c, {
		get(target, key) {
			if (key !== "query") return Reflect.get(target, key);
			return async (sql: string, params: unknown[]) => {
				const start = performance.now();
				const result = await target.query(sql, params);
				queries.push({ sql, params, ms: performance.now() - start });
				return result;
			};
		},
	});
	const cpu = process.cpuUsage();
	const start = performance.now();
	const value = await read(observed, w, { days: 30 }, "OWNER");
	const ms = performance.now() - start;
	const { user, system } = process.cpuUsage(cpu);
	return { value, queries, ms, cpuMs: (user + system) / 1000, rss: process.memoryUsage().rss };
}

// The historical baseline predates the D1 semantics: status now applies to the
// run list only, incidents are window-scoped, and metrics add measured and
// workspace_open_incidents. Compare the fields whose meaning is unchanged.
function comparable(value: Awaited<ReturnType<Overview>>) {
	const { incidents: _incidents, metrics: raw, ...rest } = value;
	const {
		measured: _measured,
		workspace_open_incidents: _workspace,
		...shared
	} = raw as Record<string, unknown>;
	return { ...rest, metrics: shared };
}

async function plans(c: Tx, trial: Awaited<ReturnType<typeof measure>>) {
	const result = [];
	for (const [i, { sql, params }] of trial.queries.entries()) {
		if (!sql.includes("from executions e") || !sql.includes("sum(u.browser_ms)")) continue;
		const [{ "QUERY PLAN": [plan] }] = (await c.query(
			`explain (analyze,buffers,format json) ${sql}`, params,
		)).rows;
		const root = plan.Plan;
		const scans: { relation: string; rows: number; node: string }[] = [];
		function visit(node: typeof root) {
			if (node["Relation Name"]) scans.push({
				relation: node["Relation Name"], node: node["Node Type"],
				rows: node["Actual Rows"] * node["Actual Loops"],
			});
			for (const child of node.Plans ?? []) visit(child);
		}
		visit(root);
		result.push({ query: i + 1, ms: plan["Execution Time"], hits: root["Shared Hit Blocks"],
			reads: root["Shared Read Blocks"], temp: root["Temp Written Blocks"], scans });
	}
	return result;
}

test("compare original and grouped dashboards on isolated histories", async (t) => {
	assert.equal(process.env.CUP_GROWTH, "isolated");
	assert.ok(!existsSync(".git") && existsSync(".runtime-archive"));
	assert.ok(free() >= 2_370_000_000);
	const layout = process.env.CUP_LAYOUT;
	assert.ok(layout === "single" || layout === "distributed");
	const { db } = await harness(t);
	const baseline = "../apps/api/baseline.ts";
	const control: Overview = (await import(baseline)).overview;
	const { overview } = await import("../apps/api/overview.ts");
	const c = await db.connect();
	try {
		const pid = (await c.query("select pg_backend_pid() pid")).rows[0].pid;
		await c.query(`create temporary table lanes as
			select n,gen_random_uuid() j,gen_random_uuid() s,gen_random_uuid() w
			from generate_series(0,119) n;
			update lanes a set w=b.w from lanes b where b.n=a.n%${layout === "single" ? 1 : 10};
			insert into workspaces(id,name) select distinct w,'Tenant' from lanes;
			insert into stores(id,workspace_id,name,url,timezone,environment,active)
			select s,w,'Shop '||n,'https://shop.example.test','UTC','staging',true from lanes;
			insert into journeys(id,workspace_id,store_id,name,description,active)
			select j,w,s,'Checkout '||n,'',true from lanes`);
		await c.query("insert into versions(journey_id,revision,definition) select j,1,$1::jsonb from lanes", [journeyInput.definition]);
		const [{ w, s, j }] = (await c.query("select * from lanes where n=0")).rows;
		let count = 0;
		for (const target of [10000, 50000, 100000, 500000, 1000000]) {
			const required = 2_300_000_000 + (target - count) * 7000;
			if (free() < required) {
				console.log(JSON.stringify({ layout, stoppedBefore: target, required, free: free() }));
				break;
			}
			while (count < target) {
				assert.ok(free() > 1.5 * 1024 ** 3);
				await c.query(`with seeded as (
					select i,w,s,j,now()-((i*97%138240)+1)*interval '1 minute' as at,
					case when i%31=0 then 'FAILED' else 'PASSED' end outcome
					from generate_series($1::int,$2::int) i join lanes on n=i%120
				), added as (
					insert into executions(workspace_id,store_id,journey_id,revision,kind,status,queued_at,started_at,finished_at,duration_ms,device,snapshot,attempts)
					select w,s,j,1,'SCHEDULED',outcome,at,at+interval '250 ms',at+interval '1250 ms'+(i%500)*interval '1 ms',
					1000+i%500,'desktop',$3,1+(i%17=0)::int from seeded returning *
				), attempted as (
					insert into attempts(run_id,number,status,duration_ms,steps,diagnostics)
					select id,k,case when k<attempts then 'FAILED' else status end,duration_ms,
					'[{"id":"home"},{"id":"cart"},{"id":"checkout"}]','{}' from added,generate_series(1,attempts) k
				), used as (
					insert into usage(run_id,workspace_id,browser_ms,queue_ms,retries,bytes,captures)
					select id,workspace_id,duration_ms,250,attempts-1,120000,1 from added
				), incident as (
					insert into incidents(workspace_id,store_id,journey_id,status,first_at,last_at,resolved_at,error)
					select workspace_id,store_id,journey_id,'RESOLVED',finished_at,finished_at,finished_at+interval '1 minute','ASSERTION'
					from added where status='FAILED'
				)
				insert into occurrences(workspace_id,journey_id,revision,intended_at,minutes,execution_id)
				select workspace_id,journey_id,1,queued_at,5,id from added`,
					[count + 1, count + 5000, journeyInput.definition]);
				count += 5000;
			}
			await c.query("analyze");
			assert.equal(Number((await c.query("select count(*) from executions")).rows[0].count), count);
			const sizes = (await c.query(`select relname,pg_table_size(oid)::float8 heap,pg_indexes_size(oid)::float8 indexes
				from pg_class where relname in ('executions','attempts','occurrences','incidents','usage') order by 1`)).rows;
			await c.query("begin isolation level repeatable read read only");
			for (const query of [{ days: 1 }, { days: 7, store: s }, { days: 30, journey: j },
				{ days: 30, store: crypto.randomUUID() }, { days: 30, status: "FAILED" }]) {
				const original = await control(c, w, query, "OWNER");
				const expected = query.status
					? { ...await control(c, w, { days: query.days }, "OWNER"), runs: original.runs }
					: original;
				assert.deepEqual(comparable(await overview(c, w, query, "OWNER")), comparable(expected));
			}
			const before: Awaited<ReturnType<typeof measure>>[] = [];
			const after: typeof before = [];
			for (let i = 0; i <= 20; i++) {
				assert.ok(free() > 1.5 * 1024 ** 3);
				const first = await measure(c, w, i % 2 ? overview : control);
				const second = await measure(c, w, i % 2 ? control : overview);
				assert.deepEqual(comparable(first.value), comparable(second.value));
				if (!i) continue;
				before.push(i % 2 ? second : first);
				after.push(i % 2 ? first : second);
			}
			const summarize = async (runs: typeof before) => ({
				ms: stats(runs.map(r => r.ms)), clientCpuMs: stats(runs.map(r => r.cpuMs)),
				clientPeakSampleRss: Math.max(...runs.map(r => r.rss)),
				queries: runs[0].queries.length,
				queryMeanMs: runs[0].queries.map((_, i) => stats(runs.map(r => r.queries[i].ms)).mean),
				plans: await plans(c, runs[0]),
			});
			const backend = execFileSync("ps", ["-p", String(pid), "-o", "rss=,time="], { encoding: "utf8" }).trim();
			console.log(JSON.stringify({ layout, count, sizes, backend, control: await summarize(before), grouped: await summarize(after) }));
			await c.query("commit");
		}
	} finally {
		c.release();
	}
});
