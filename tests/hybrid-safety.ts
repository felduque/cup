import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { client, harness, journeyInput, storeInput } from "./support.ts";

const jd = journeyInput.definition;
const httpOk = { engine: "HTTP", path: "/monitor/ok" };
const httpErr = { engine: "HTTP", path: "/monitor/error" };
const apiOk = { engine: "API", path: "/monitor/product" };
const product = {
	engine: "API",
	path: "/monitor/product",
	checks: [
		{ op: "exists", path: ["stock"] },
		{ op: "gt", path: ["price"], value: 0 },
	],
};
const browserSeg = { engine: "BROWSER", journey: jd };

// The harness owns a process-global database pool. Isolate each fixture.
function probe(name: string, body: (t: TestContext) => Promise<void>) {
	if (process.env.CRP_HYBRID_PROBE) {
		if (process.env.CRP_HYBRID_PROBE === name) test(name, body);
		return;
	}
	test(name, () => {
		execFileSync(
			process.execPath,
			["--import", "tsx", fileURLToPath(import.meta.url)],
			{
				env: {
					...process.env,
					CRP_HYBRID_PROBE: name,
					NODE_TEST_CONTEXT: undefined,
				},
			},
		);
	});
}
async function setup(t: TestContext) {
	const h = await harness(t);
	const api = client(h.origin);
	await api.post("/auth/sign-up/email", {
		name: "Owner",
		email: `probe-${crypto.randomUUID()}@example.test`,
		password: crypto.randomUUID(),
	});
	const w = (await api.post("/workspaces", { name: "Tenant" })).id;
	const path = `/w/${w}`;
	const storeId = (await api.post(`${path}/stores`, storeInput)).id;
	const domain = (await api.get(`${path}/overview`)).stores[0].domains[0];
	h.fixture.token = domain.token;
	await api.post(`${path}/domains/${domain.id}/verify`);
	const save = (
		definition: object,
		confirmations: object[] = [],
		id = "",
		status = 200,
		minutes: number | null = null,
	) =>
		api.post(
			`${path}/journeys${id ? `/${id}` : ""}`,
			{ ...journeyInput, storeId, minutes, definition, confirmations },
			status,
		);
	const run = async (
		id: string,
		engine: "HTTP" | "API" | "HYBRID" | "BROWSER",
		until?: string,
		status = 200,
	) => {
		const { claim, perform } = await import("../apps/worker/loop.ts");
		const r = await api.post(`${path}/journeys/${id}/run`, { until }, status);
		if (status !== 200) return r;
		const lease = await claim(undefined, 0, engine);
		assert.ok(lease, `claimed ${engine}`);
		assert.equal(lease.id, r.id);
		await perform(lease);
		return api.get(`${path}/runs/${r.id}`);
	};
	return { h, api, w, path, storeId, save, run };
}

probe(
	"migration 005 upgrades populated 004, enforces kind check and re-admits",
	async (t) => {
		const { db, origin } = await harness(t, async () => {
			const { db: d } = await import("../packages/database/index.ts");
			const { readFile } = await import("node:fs/promises");
			const { getMigrations } = await import("better-auth/db/migration");
			const { auth } = await import("../apps/api/auth.ts");
			await d.query(
				"create table if not exists migrations(version int primary key, applied_at timestamptz default now())",
			);
			await (await getMigrations(auth.options)).runMigrations();
			for (const v of [1, 2, 3, 4]) {
				const sql = await readFile(
					new URL(`../packages/database/00${v}.sql`, import.meta.url),
					"utf8",
				);
				await d.query(sql);
				await d.query("insert into migrations(version) values($1)", [v]);
			}
			const w = (
				await d.query(
					"insert into workspaces(name) values('Legacy') returning id",
				)
			).rows[0].id;
			const s = (
				await d.query(
					"insert into stores(workspace_id,name,url,timezone,environment,active) values($1,'L','https://legacy.example','UTC','production',true) returning id",
					[w],
				)
			).rows[0].id;
			const j = (
				await d.query(
					"insert into journeys(workspace_id,store_id,name,description,active) values($1,$2,'J','',true) returning id,revision",
					[w, s],
				)
			).rows[0];
			await d.query(
				"insert into versions(journey_id,revision,definition) values($1,$2,$3)",
				[j.id, j.revision, JSON.stringify({ version: 1, steps: [] })],
			);
			await d.query(
				`insert into executions(workspace_id,store_id,journey_id,revision,kind,device,snapshot,status,owner_id,owner_slot,fleet_slot,lease_until)
			 values($1,$2,$3,$4,'MANUAL','desktop','{}','RUNNING',gen_random_uuid(),0,1,now()+interval '1 hour')`,
				[w, s, j.id, j.revision],
			);
		});
		const { schemaStatus } = await import("../packages/database/schema.ts");
		const { migrate } = await import("../packages/database/migrate.ts");
		assert.equal(await schemaStatus(), "READY");
		const cols = (
			await db.query(
				"select column_name from information_schema.columns where table_name='executions' and column_name in ('segment_engine','segment_slot','segment_owner_slot','parent_id','root_id','trigger_reason','depth','depth_limit','chain_deadline','correlation')",
			)
		).rowCount;
		assert.equal(cols, 10);
		const legacy = (
			await db.query(
				"select kind,segment_slot,parent_id,root_id from executions",
			)
		).rows[0];
		assert.equal(legacy.kind, "MANUAL");
		assert.equal(legacy.segment_slot, null);
		const conf = (await db.query("select confirmations from versions")).rows[0]
			.confirmations;
		assert.deepEqual(conf, []);
		const idx = (
			await db.query(
				"select indexname from pg_indexes where indexname in ('one_confirmation','segment_capacity','local_segment_capacity','children','confirmation_cooldown')",
			)
		).rowCount;
		assert.equal(idx, 5);
		// kind check now allows DERIVED and rejects unknown
		await db.query("update executions set kind='DERIVED'");
		await assert.rejects(db.query("update executions set kind='BOGUS'"), {
			code: "23514",
		});
		// populated 004 re-admission of 005 is idempotent
		await db.query("delete from migrations where version=5");
		assert.equal(await schemaStatus(), "MIGRATIONS_PENDING");
		await migrate();
		assert.equal(await schemaStatus(), "READY");
		const ready = await fetch(`${origin}/api/me`);
		assert.equal(ready.status, 401);
	},
);

probe(
	"confirmation graph rejects self/2/3 cycles, missing and cross-org targets, serializes edits",
	async (t) => {
		const { h, api, path, storeId, save } = await setup(t);
		const A = await save(jd);
		const B = await save(jd);
		const C = await save(jd);
		const rule = (target: string) => [
			{ target, when: "ON_FAILURE", cooldown: 60 },
		];
		await save(jd, rule(A.id), A.id, 400); // self
		await save(jd, rule(B.id), A.id, 200); // A->B
		await save(jd, rule(A.id), B.id, 400); // B->A
		await save(jd, rule(C.id), B.id, 200); // B->C
		await save(jd, rule(A.id), C.id, 400); // C->A 3-cycle
		await save(jd, rule("00000000-0000-4000-8000-000000000000"), A.id, 400); // missing
		// cross-workspace target
		const other = (await api.post("/workspaces", { name: "Other" })).id;
		const otherStore = (await api.post(`/w/${other}/stores`, storeInput)).id;
		const D = await api.post(`/w/${other}/journeys`, {
			...journeyInput,
			storeId: otherStore,
			minutes: null,
			definition: jd,
			confirmations: [],
		});
		await save(jd, rule(D.id), A.id, 400);
		// edit without confirmations preserves existing rules
		await api.post(`${path}/journeys/${A.id}`, {
			...journeyInput,
			storeId,
			name: "Renamed",
			minutes: null,
			definition: jd,
		});
		const list = (await api.get(`${path}/overview`)).journeys;
		const a = list.find((j: { id: string }) => j.id === A.id);
		assert.equal(a.confirmations.length, 1);
		assert.equal(a.confirmations[0].target, B.id);
		// concurrent opposite edges: workspace lock serializes so exactly one wins
		const base = h.origin;
		let cookie = "";
		const signin = await fetch(`${base}/api/auth/sign-up/email`, {
			method: "POST",
			headers: { origin: base, "content-type": "application/json" },
			body: JSON.stringify({
				name: "Concurrent",
				email: `c-${crypto.randomUUID()}@example.test`,
				password: crypto.randomUUID(),
			}),
		});
		cookie = signin.headers
			.getSetCookie()
			.map((c) => c.split(";")[0])
			.join("; ");
		const mk = await fetch(`${base}/api/workspaces`, {
			method: "POST",
			headers: { origin: base, cookie, "content-type": "application/json" },
			body: JSON.stringify({ name: "CW" }),
		});
		const cw = (await mk.json()).id;
		const cs = await fetch(`${base}/api/w/${cw}/stores`, {
			method: "POST",
			headers: { origin: base, cookie, "content-type": "application/json" },
			body: JSON.stringify(storeInput),
		});
		const cstore = (await cs.json()).id;
		const create = async () =>
			(
				await (
					await fetch(`${base}/api/w/${cw}/journeys`, {
						method: "POST",
						headers: {
							origin: base,
							cookie,
							"content-type": "application/json",
						},
						body: JSON.stringify({
							...journeyInput,
							storeId: cstore,
							minutes: null,
							definition: jd,
							confirmations: [],
						}),
					})
				).json()
			).id;
		const CX = await create();
		const CY = await create();
		const post = (id: string, target: string) =>
			fetch(`${base}/api/w/${cw}/journeys/${id}`, {
				method: "POST",
				headers: { origin: base, cookie, "content-type": "application/json" },
				body: JSON.stringify({
					...journeyInput,
					storeId: cstore,
					minutes: null,
					definition: jd,
					confirmations: rule(target),
				}),
			});
		const [r1, r2] = await Promise.all([post(CX, CY), post(CY, CX)]);
		const statuses = [r1.status, r2.status].sort();
		assert.deepEqual(statuses, [200, 400]);
	},
);

probe(
	"retries and preview do not duplicate or create derived runs",
	async (t) => {
		const { h, save, run } = await setup(t);
		const { db } = h;
		const { claim, perform } = await import("../apps/worker/loop.ts");
		const target = await save({ version: 2, task: httpOk });
		const parent = await save(
			{ version: 2, timeoutMs: 6000, retries: 2, task: httpErr },
			[{ target: target.id, when: "ON_FAILURE", cooldown: 60 }],
		);
		const parentRun = await run(parent.id, "HTTP");
		assert.equal(parentRun.run.status, "FAILED");
		assert.equal(parentRun.attempts.length, 3);
		const kids = (
			await db.query("select * from executions where parent_id=$1", [
				parentRun.run.id,
			])
		).rows;
		assert.equal(kids.length, 1);
		assert.equal(kids[0].kind, "DERIVED");
		// replaying the same child claim twice is a no-op
		const childLease = await claim(undefined, 0, "HTTP");
		assert.ok(childLease);
		await perform(childLease);
		await perform(childLease);
		assert.equal(
			(
				await db.query(
					"select count(*)::int n from executions where parent_id=$1",
					[parentRun.run.id],
				)
			).rows[0].n,
			1,
		);
		// preview (until=1) of a failing hybrid does not trigger confirmation
		const prevTarget = await save({ version: 2, task: httpOk });
		const previewJourney = await save(
			{
				version: 2,
				task: {
					engine: "HYBRID",
					segments: [{ task: httpErr }, { task: apiOk }],
				},
			},
			[{ target: prevTarget.id, when: "ON_FAILURE", cooldown: 60 }],
		);
		const preview = await run(previewJourney.id, "HYBRID", "1");
		assert.equal(preview.run.kind, "PREVIEW");
		assert.equal(preview.run.status, "FAILED");
		assert.equal(
			(
				await db.query(
					"select count(*)::int n from executions where journey_id=$1 and kind='DERIVED'",
					[prevTarget.id],
				)
			).rows[0].n,
			0,
		);
	},
);

probe(
	"worker restart/lease expiry and expired chain deadline do not duplicate derived runs",
	async (t) => {
		const { h, api, path, save, run } = await setup(t);
		const { db } = h;
		const { claim, perform, reconcile } = await import(
			"../apps/worker/loop.ts"
		);
		const target = await save({ version: 2, task: httpOk });
		const parent = await save({ version: 2, task: httpErr }, [
			{ target: target.id, when: "ON_FAILURE", cooldown: 60 },
		]);
		const parentRun = await run(parent.id, "HTTP");
		const kids = (
			await db.query("select * from executions where parent_id=$1", [
				parentRun.run.id,
			])
		).rows;
		assert.equal(kids.length, 1);
		// simulated worker crash on child: expire lease, reconcile, ensure no replay
		const child = await claim(undefined, 0, "HTTP");
		assert.ok(child);
		await db.query(
			"update executions set lease_until=now()-interval '1 minute' where id=$1",
			[child.id],
		);
		await perform(child);
		await reconcile();
		assert.equal(
			(await api.get(`${path}/runs/${child.id}`)).run.status,
			"INFRA_ERROR",
		);
		assert.equal(
			(
				await db.query(
					"select count(*)::int n from executions where parent_id=$1",
					[parentRun.run.id],
				)
			).rows[0].n,
			1,
		);
		// expired chain deadline blocks execution rather than replaying
		const target2 = await save({ version: 2, task: httpOk });
		const parent2 = await save({ version: 2, task: httpErr }, [
			{ target: target2.id, when: "ON_FAILURE", cooldown: 60 },
		]);
		const p2 = await run(parent2.id, "HTTP");
		const kid2 = (
			await db.query("select * from executions where parent_id=$1", [p2.run.id])
		).rows[0];
		assert.ok(kid2);
		await db.query(
			"update executions set chain_deadline=now()-interval '1 minute' where id=$1",
			[kid2.id],
		);
		const lease2 = await claim(undefined, 0, "HTTP");
		assert.ok(lease2);
		assert.equal(lease2?.id, kid2.id);
		await perform(lease2);
		assert.equal(
			(await api.get(`${path}/runs/${kid2.id}`)).run.status,
			"INFRA_ERROR",
		);
	},
);

probe(
	"hybrid without enabled browser segment uses no browser capacity; definition bounds",
	async (t) => {
		const { h, api, path, save, run } = await setup(t);
		const { db } = h;
		const { claim, perform } = await import("../apps/worker/loop.ts");
		// hold the single browser slot
		const heldJourney = await save(jd);
		await api.post(`${path}/journeys/${heldJourney.id}/run`);
		const held = await claim();
		assert.ok(held);
		// no browser segment at all
		const noBrowser = await save({
			version: 2,
			task: {
				engine: "HYBRID",
				segments: [{ task: httpOk }, { task: product }],
			},
		});
		const r1 = await run(noBrowser.id, "HYBRID");
		assert.equal(r1.run.status, "PASSED");
		assert.equal(r1.run.browser, "None");
		assert.equal(r1.usage.browser_launches, 0);
		assert.equal(r1.usage.browser_ms, 0);
		const row1 = (
			await db.query("select reserved_ms,engine from executions where id=$1", [
				r1.run.id,
			])
		).rows[0];
		assert.equal(row1.reserved_ms, 0);
		// disabled browser segment
		const disabled = await save({
			version: 2,
			task: {
				engine: "HYBRID",
				segments: [
					{ task: httpOk },
					{ task: browserSeg, enabled: false },
					{ task: apiOk },
				],
			},
		});
		const r2 = await run(disabled.id, "HYBRID");
		assert.equal(r2.run.status, "PASSED");
		assert.equal(r2.attempts[0].steps[1].status, "SKIPPED");
		assert.equal(r2.attempts[0].steps[1].reason, "DISABLED");
		assert.equal(r2.usage.browser_launches, 0);
		// invalid hybrid shapes rejected
		await save(
			{ version: 2, task: { engine: "HYBRID", segments: [{ task: httpOk }] } },
			[],
			"",
			400,
		);
		await save(
			{
				version: 2,
				task: {
					engine: "HYBRID",
					segments: [{ task: httpOk }, { task: httpErr }],
				},
			},
			[],
			"",
			400,
		);
		await save(
			{
				version: 2,
				task: {
					engine: "HYBRID",
					segments: [{ task: httpOk, when: "ON_FAILURE" }, { task: apiOk }],
				},
			},
			[],
			"",
			400,
		);
		const many = Array.from({ length: 13 }, () => ({ task: httpOk }));
		await save(
			{ version: 2, task: { engine: "HYBRID", segments: many } },
			[],
			"",
			400,
		);
		await perform(held);
	},
);

probe(
	"segment capacity locks, disjoint ranges and lease fencing",
	async (t) => {
		const { h, api, w, path, storeId, save } = await setup(t);
		const { db } = h;
		const { claim } = await import("../apps/worker/loop.ts");
		const { reserveSegment } = await import(
			"../apps/worker/segment-capacity.ts"
		);
		process.env.HYBRID_CONCURRENCY = "2";
		await db.query("update workspaces set concurrency=2 where id=$1", [w]);
		await db.query("update stores set slot_limit=2 where id=$1", [storeId]);
		const h1 = await save({
			version: 2,
			task: { engine: "HYBRID", segments: [{ task: httpOk }, { task: apiOk }] },
		});
		const h2 = await save({
			version: 2,
			task: { engine: "HYBRID", segments: [{ task: httpOk }, { task: apiOk }] },
		});
		await api.post(`${path}/journeys/${h1.id}/run`);
		await api.post(`${path}/journeys/${h2.id}/run`);
		const c1 = await claim(undefined, 0, "HYBRID");
		const c2 = await claim(undefined, 1, "HYBRID");
		assert.ok(c1 && c2 && c1.id !== c2.id);
		const sig = new AbortController().signal;
		const rel1 = await reserveSegment(
			c1.id,
			c1.claim,
			"BROWSER",
			Date.now() + 1000,
			sig,
		);
		assert.equal(typeof rel1, "function");
		const r1 = (
			await db.query(
				"select segment_engine,segment_slot,segment_owner_slot from executions where id=$1",
				[c1.id],
			)
		).rows[0];
		assert.deepEqual(r1, {
			segment_engine: "BROWSER",
			segment_slot: 1,
			segment_owner_slot: 0,
		});
		const rel2 = await reserveSegment(
			c2.id,
			c2.claim,
			"BROWSER",
			Date.now() + 300,
			sig,
		);
		assert.equal(rel2, undefined);
		const r2 = (
			await db.query("select segment_slot from executions where id=$1", [c2.id])
		).rows[0];
		assert.equal(r2.segment_slot, null);
		// unique segment_capacity index blocks a second row on the same slot
		await assert.rejects(
			db.query(
				"update executions set segment_engine='BROWSER',segment_slot=1,segment_owner_slot=1 where id=$1",
				[c2.id],
			),
			{ code: "23505" },
		);
		await rel1?.();
		assert.equal(
			(
				await db.query("select segment_slot from executions where id=$1", [
					c1.id,
				])
			).rows[0].segment_slot,
			null,
		);
		const rel2b = await reserveSegment(
			c2.id,
			c2.claim,
			"BROWSER",
			Date.now() + 1000,
			sig,
		);
		assert.equal(typeof rel2b, "function");
		// lease fencing: expired lease cannot reserve
		await db.query(
			"update executions set lease_until=now()-interval '1 minute' where id=$1",
			[c1.id],
		);
		const lost = await reserveSegment(
			c1.id,
			c1.claim,
			"HTTP",
			Date.now() + 300,
			sig,
		);
		assert.equal(lost, undefined);
		// HTTP segment uses disjoint slot range and leaves Browser slot claimable
		const relHttp = await reserveSegment(
			c2.id,
			c2.claim,
			"HTTP",
			Date.now() + 1000,
			sig,
		);
		assert.equal(relHttp, undefined); // c2 already holds browser segment
		await rel2b?.();
		const relHttp2 = await reserveSegment(
			c2.id,
			c2.claim,
			"HTTP",
			Date.now() + 1000,
			sig,
		);
		assert.equal(typeof relHttp2, "function");
		const httpRow = (
			await db.query(
				"select segment_engine,segment_slot from executions where id=$1",
				[c2.id],
			)
		).rows[0];
		assert.equal(httpRow.segment_engine, "HTTP");
		assert.ok(httpRow.segment_slot >= 257 && httpRow.segment_slot <= 512);
		const browserJourney = await save(jd);
		await api.post(`${path}/journeys/${browserJourney.id}/run`);
		const browserLease = await claim();
		assert.ok(browserLease);
		await relHttp2?.();
	},
);

probe(
	"segment budgets: overall deadline, segment timeout, WARN/ON_FAILURE and preview until",
	async (t) => {
		const { api, path, save, run } = await setup(t);
		// overall deadline bounds a hanging HTTP segment
		const overall = await save({
			version: 2,
			timeoutMs: 1000,
			task: {
				engine: "HYBRID",
				segments: [
					{ task: { engine: "HTTP", path: "/monitor/timeout" } },
					{ task: apiOk },
				],
			},
		});
		const t0 = Date.now();
		const rOverall = await run(overall.id, "HYBRID");
		assert.ok(Date.now() - t0 < 5000, "overall deadline not honored");
		assert.equal(rOverall.run.status, "TIMED_OUT");
		assert.equal(rOverall.attempts[0].steps[0].status, "TIMED_OUT");
		assert.equal(rOverall.attempts[0].steps[1].status, "SKIPPED");
		assert.equal(rOverall.attempts[0].steps[1].reason, "STOPPED");
		// segment timeout smaller than overall
		const seg = await save({
			version: 2,
			timeoutMs: 45000,
			task: {
				engine: "HYBRID",
				segments: [
					{ task: httpOk },
					{
						task: { engine: "API", path: "/monitor/timeout" },
						timeoutMs: 1000,
					},
				],
			},
		});
		const t1 = Date.now();
		const rSeg = await run(seg.id, "HYBRID");
		assert.ok(Date.now() - t1 < 5000, "segment timeout not honored");
		assert.equal(rSeg.run.status, "TIMED_OUT");
		assert.equal(rSeg.attempts[0].steps[0].status, "PASSED");
		assert.equal(rSeg.attempts[0].steps[1].status, "TIMED_OUT");
		// WARN continues and ON_FAILURE runs after it
		const warn = await save({
			version: 2,
			task: {
				engine: "HYBRID",
				segments: [
					{ task: httpErr, onFailure: "WARN" },
					{ task: apiOk, when: "ON_FAILURE" },
				],
			},
		});
		const rWarn = await run(warn.id, "HYBRID");
		assert.equal(rWarn.attempts[0].steps[0].status, "FAILED");
		assert.equal(rWarn.attempts[0].steps[0].warning, true);
		assert.equal(rWarn.attempts[0].steps[1].status, "PASSED");
		assert.equal(rWarn.run.status, "PASSED");
		// conditional skip
		const cond = await save({
			version: 2,
			task: {
				engine: "HYBRID",
				segments: [{ task: httpOk }, { task: apiOk, when: "ON_FAILURE" }],
			},
		});
		const rCond = await run(cond.id, "HYBRID");
		assert.equal(rCond.attempts[0].steps[1].status, "SKIPPED");
		assert.equal(rCond.attempts[0].steps[1].reason, "CONDITION");
		// preview until bounds and validation
		const prev = await save({
			version: 2,
			task: { engine: "HYBRID", segments: [{ task: httpOk }, { task: apiOk }] },
		});
		for (const bad of ["0", "3", "abc", "01"]) {
			await api.post(`${path}/journeys/${prev.id}/run`, { until: bad }, 400);
		}
		const p1 = await run(prev.id, "HYBRID", "1");
		assert.equal(p1.run.kind, "PREVIEW");
		assert.equal(p1.attempts[0].steps.length, 1);
		const p2 = await run(prev.id, "HYBRID", "2");
		assert.equal(p2.attempts[0].steps.length, 2);
	},
);
