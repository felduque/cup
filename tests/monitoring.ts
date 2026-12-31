import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { assertMetric } from "./metric-assertion.ts";
import { client, harness, journeyInput, storeInput } from "./support.ts";

type Indicator = {key: string; value: number | null; ok: boolean | null};

const hour = 3_600_000;
const now = Date.now();
const ago = (hours: number, offsetMs = 0) =>
	new Date(now - hours * hour + offsetMs).toISOString();

test("operational and consumption read models stay scoped and measurable", async (t) => {
	process.env.CRP_RATE_RUN = "0.01";
	process.env.CRP_RATE_THOUSAND = "5";
	process.env.CRP_RATE_CURRENCY = "EUR";
	process.env.CRP_THRESHOLD_QUEUE_DEPTH = "1";
	const h = await harness(t);
	const { db } = h;
	const api = client(h.origin);
	await api.post("/auth/sign-up/email", {
		name: "Operator",
		email: "operator@example.test",
		password: "test-pass-4217",
	});
	const w = (await api.post("/workspaces", { name: "Read models" })).id;
	const base = `/w/${w}`;
	const store = (await api.post(`${base}/stores`, storeInput)).id;
	const scheduled = (
		await api.post(`${base}/journeys`, { ...journeyInput, storeId: store })
	).id;
	const nightly = (
		await api.post(`${base}/journeys`, {
			...journeyInput,
			storeId: store,
			name: "Nightly",
			minutes: 1440,
		})
	).id;
	const weekly = (
		await api.post(`${base}/journeys`, {
			...journeyInput,
			storeId: store,
			name: "Weekly",
			minutes: 1440,
		})
	).id;

	// No measurements must stay unknown rather than report 100%.
	const empty = await api.get(`${base}/overview?days=1`);
	assert.equal(empty.monitoring.lag.p50, null);
	assert.equal(empty.monitoring.lag.samples, 0);
	assert.equal(empty.monitoring.queue.depth, 0);
	assert.equal(empty.monitoring.queue.oldest_ms, null);
	assert.equal(empty.monitoring.reliability.internal, null);
	assert.equal(empty.monitoring.reliability.site, null);
	assert.equal(empty.monitoring.thresholds.basis, "indicator");
	const unmeasured = Object.fromEntries(
		empty.monitoring.indicators.map((entry: Indicator) => [entry.key, entry]),
	);
	for (const key of ["coverage", "lag_p95", "infrastructure"])
		assert.deepEqual([unmeasured[key].value, unmeasured[key].ok], [null, null]);
	assert.deepEqual([unmeasured.queue_depth.value, unmeasured.queue_depth.ok], [0, true]);
	assert.deepEqual([unmeasured.expired_leases.value, unmeasured.expired_leases.ok], [0, true]);
	assert.equal(empty.metrics.coverage, null);

	type Run = {
		journey: string;
		status: string;
		queued: string;
		started: string | null;
		duration?: number;
		reserved?: number;
		acquired?: number | null;
		attempts?: number;
		expired?: boolean;
	};
	async function run(input: Run) {
		const row = (
			await db.query(
				`insert into executions(workspace_id,store_id,journey_id,revision,kind,status,queued_at,
				started_at,finished_at,duration_ms,error,snapshot,device,reserved_ms,acquisition_ms,lease_expired,attempts,browser)
				values($1,$2,$3,1,'SCHEDULED',$4,$5,$6,$7,$8,$9,'{}','Desktop',$10,$11,$12,$13,'Chromium') returning id`,
				[
					w,
					store,
					input.journey,
					input.status,
					input.queued,
					input.started,
					input.started
						? new Date(Date.parse(input.started) + 2000).toISOString()
						: null,
					input.duration ?? null,
					input.status === "INFRA_ERROR" ? "INFRASTRUCTURE_ERROR" : null,
					input.reserved ?? 0,
					input.acquired ?? null,
					input.expired ?? false,
					input.attempts ?? 1,
				],
			)
		).rows[0];
		return row.id as string;
	}
	async function usage(id: string, browser: number, bytes: number, retries = 0) {
		await db.query(
			`insert into usage(run_id,workspace_id,browser_ms,queue_ms,retries,bytes,captures)
			values($1,$2,$3,100,$4,$5,1)`,
			[id, w, browser, retries, bytes],
		);
	}
	async function steps(id: string, sizes: number[]) {
		for (const [index, size] of sizes.entries())
			await db.query(
				"insert into attempts(run_id,number,status,duration_ms,error,steps,diagnostics) values($1,$2,'PASSED',100,'',$3::jsonb,'[]')",
				[
					id,
					index + 1,
					JSON.stringify(
						Array.from({ length: size }, () => ({ id: "s", status: "PASSED" })),
					),
				],
			);
	}
	async function occurrence(input: {
		journey: string;
		intended: string;
		slots?: number;
		reason?: string;
		execution?: string;
	}) {
		await db.query(
			`insert into occurrences(workspace_id,journey_id,revision,intended_at,minutes,slot_count,reason,execution_id)
			values($1,$2,1,$3,5,$4,$5,$6)`,
			[
				w,
				input.journey,
				input.intended,
				input.slots ?? 1,
				input.reason ?? null,
				input.execution ?? null,
			],
		);
	}

	await occurrence({ journey: scheduled, intended: ago(48), slots: 3, reason: "MISSED" });
	const gapsOnly = await api.get(`${base}/overview?days=7`);
	assert.equal(gapsOnly.monitoring.omissions.missed, 3);
	assert.equal(gapsOnly.metrics.coverage, 0);
	assert.equal(gapsOnly.metrics.availability, null);
	assert.equal(gapsOnly.monitoring.reliability.site, null);

	const passed = await run({
		journey: scheduled,
		status: "PASSED",
		queued: ago(3),
		started: ago(3, 1000),
		duration: 1200,
		reserved: 10000,
		acquired: 12,
		attempts: 2,
	});
	const failed = await run({
		journey: scheduled,
		status: "FAILED",
		queued: ago(2),
		started: ago(2, 2000),
		duration: 900,
		reserved: 5000,
		acquired: 20,
	});
	const recovered = await run({
		journey: scheduled,
		status: "PASSED",
		queued: ago(1),
		started: ago(1, 3000),
		duration: 700,
		reserved: 5000,
		acquired: 30,
	});
	await run({
		journey: scheduled,
		status: "INFRA_ERROR",
		queued: ago(1.5),
		started: ago(1.5, 2000),
		reserved: 5000,
		acquired: 20,
		expired: true,
	});
	await run({
		journey: nightly,
		status: "QUEUED",
		queued: ago(0.5),
		started: null,
		reserved: 4000,
		attempts: 0,
	});
	const newest = await run({
		journey: weekly,
		status: "QUEUED",
		queued: ago(1 / 6),
		started: null,
		reserved: 4000,
		attempts: 0,
	});
	await usage(passed, 500, 200, 1);
	await usage(failed, 500, 200);
	await usage(recovered, 500, 200);
	await steps(passed, [2, 1]);
	await steps(failed, [2]);
	await steps(recovered, [2]);
	const rebuild = await readFile(new URL("../packages/database/rebuild-steps.sql", import.meta.url), "utf8");
	const connectionForRepair = await db.connect();
	try {
		const check = async () => {
			const drift = await connectionForRepair.query("select * from dashboard_step_drift");
			assert.deepEqual(drift.rows, []);
		};
		await connectionForRepair.query("begin");
		await check();
		for (let i = 0; i < 2; i++) {
			await connectionForRepair.query(`insert into attempts(run_id,number,status,duration_ms,steps,diagnostics)
				values($1,99,'FAILED',10,'[{},{}]','{}') on conflict do nothing`, [passed]);
		}
		await check();
		await connectionForRepair.query("update attempts set steps='[{}]',run_id=$2 where run_id=$1 and number=99", [passed, failed]);
		await check();
		await connectionForRepair.query("delete from attempts where number=99");
		await check();
		await connectionForRepair.query("update dashboard_steps set total=0 where run_id=$1", [passed]);
		assert.equal((await connectionForRepair.query("select * from dashboard_step_drift")).rowCount, 1);
		await connectionForRepair.query(rebuild);
		await connectionForRepair.query(rebuild);
		await check();
		await connectionForRepair.query("delete from executions where id=$1", [passed]);
		assert.equal((await connectionForRepair.query("select * from dashboard_steps where run_id=$1", [passed])).rowCount, 0);
		await check();
	} finally {
		await connectionForRepair.query("rollback");
		connectionForRepair.release();
	}
	await occurrence({ journey: scheduled, intended: ago(3), execution: passed });
	await occurrence({ journey: scheduled, intended: ago(2), execution: failed });
	await occurrence({ journey: scheduled, intended: ago(1), execution: recovered });
	await occurrence({ journey: scheduled, intended: ago(5), slots: 2, reason: "MISSED" });
	await occurrence({ journey: scheduled, intended: ago(4), reason: "QUOTA_EXCEEDED" });
	await occurrence({
		journey: scheduled,
		intended: ago(1.5),
		reason: "INVALID_CONFIGURATION",
	});
	await occurrence({ journey: scheduled, intended: ago(1.2), reason: "MAINTENANCE" });

	const requestStart = Date.now();
	const o = await api.get(`${base}/overview?days=1`);
	const requestEnd = Date.now();
	const m = o.monitoring;
	assert.equal(m.lag.samples, 3);
	assertMetric(m.lag.p50, 2000);
	assertMetric(m.lag.p95, 2900);
	assertMetric(m.lag.p99, 2980);
	assert.equal(m.queue.depth, 2);
	assert.ok(m.queue.oldest_ms >= 1_790_000 && m.queue.oldest_ms <= 1_890_000);
	assert.equal(m.queue.claims, 4);
	assertMetric(m.queue.claimed_per_hour, 4 / 24);
	assertMetric(m.queue.claim_ms.p50, 20);
	assertMetric(m.queue.claim_ms.p95, 28.5);
	assert.equal(m.leases.expired, 1);
	assert.equal(m.omissions.missed, 2);
	assert.equal(m.omissions.denied, 1);
	assert.equal(m.omissions.other, 1);
	const reasons = Object.fromEntries(
		m.omissions.reasons.map((entry: { reason: string; slots: number }) => [
			entry.reason,
			entry.slots,
		]),
	);
	assert.deepEqual(reasons, {
		INVALID_CONFIGURATION: 1,
		MAINTENANCE: 1,
		MISSED: 2,
		QUOTA_EXCEEDED: 1,
	});
	assert.equal(m.reservations.pending, 2);
	assert.equal(m.reservations.reserved_ms, 8000);
	assert.equal(m.reliability.infrastructure, 1);
	assert.equal(m.reliability.terminal, 4);
	assert.equal(m.reliability.internal, 75);
	assert.ok(Math.abs(m.reliability.site - 200 / 3) < 1e-9);
	assert.notEqual(m.reliability.internal, m.reliability.site);
	assert.equal(m.thresholds.queue_depth, 1);
	assert.equal(m.thresholds.basis, "indicator");
	const indicator = (key: string) =>
		m.indicators.find((entry: Indicator) => entry.key === key);
	assert.deepEqual(
		[indicator("queue_depth").value, indicator("queue_depth").ok],
		[2, false],
	);
	assertMetric(indicator("lag_p95").value, 2900);
	assert.equal(indicator("lag_p95").ok, true);
	assert.deepEqual(
		[indicator("expired_leases").value, indicator("expired_leases").ok],
		[1, false],
	);

	const runs = m.dimensions.runs;
	assert.equal(runs.length, 6);
	assert.equal(runs[0].id, newest);
	const row = runs.find((entry: {id: string}) => entry.id === passed);
	assert.deepEqual(
		{
			engine: row.engine,
			browser: row.browser,
			kind: row.kind,
			attempts: row.attempts,
			steps: row.steps,
			bytes: row.bytes,
			queue_ms: row.queue_ms,
			duration_ms: row.duration_ms,
			acquisition_ms: row.acquisition_ms,
			reserved_ms: row.reserved_ms,
			consumed_ms: row.consumed_ms,
		},
		{
			engine: "BROWSER",
			browser: "Chromium",
			kind: "SCHEDULED",
			attempts: 2,
			steps: 3,
			bytes: 200,
			queue_ms: 100,
			duration_ms: 1200,
			acquisition_ms: 12,
			reserved_ms: 10000,
			consumed_ms: 500,
		},
	);
	const stores = m.dimensions.stores;
	assert.equal(stores.length, 1);
	assert.deepEqual(
		[
			stores[0].runs,
			stores[0].consumed_ms,
			stores[0].reserved_ms,
			stores[0].attempts,
			stores[0].steps,
		],
		[6, 1500, 33000, 5, 7],
	);
	assert.deepEqual(
		m.dimensions.journeys.map((entry: {id: string}) => entry.id).sort(),
		[scheduled, nightly, weekly].sort(),
	);
	assert.equal(m.dimensions.workspace.consumed_ms, 1500);
	assert.equal(m.dimensions.workspace.engine,"BROWSER");

	const c = o.consumption;
	assert.equal(c.period_hours, 24);
	assert.equal(c.forecast.runs, 290);
	assert.equal(c.forecast.estimated_ms, 2_900_000);
	assert.equal(c.warning, false);
	// Quotas use UTC days, unlike the rolling 24-hour usage below. Allow
	// either day only if the HTTP request itself crossed midnight.
	const dailyBudget = (at: number) => {
		const midnight = Math.floor(at / (24 * hour)) * 24 * hour;
		const inPeriod = (age: number) => Date.parse(ago(age)) >= midnight;
		const used = [3, 2, 1, 1.5, 0.5, 1 / 6].filter(inPeriod).length;
		const ms = [3, 2, 1].filter(inPeriod).length * 500;
		return {
			runs: { limit: 500, used, available: 500 - used },
			ms: { limit: 3_600_000, used: ms, reserved: 8000, available: 3_592_000 - ms },
		};
	};
	const expected = dailyBudget(requestStart);
	assert.deepEqual({ runs: c.runs, ms: c.ms },
		c.runs.used === expected.runs.used ? expected : dailyBudget(requestEnd));
	assert.deepEqual(
		[
			c.actual.runs,
			c.actual.browser_ms,
			c.actual.bytes,
			c.actual.captures,
			c.actual.retries,
		],
		[3, 1500, 600, 3, 1],
	);
	assert.deepEqual(c.rates, {
		currency: "EUR",
		per_run: 0.01,
		per_thousand: 5,
		basis: "estimated",
		invoiced: false,
	});
	assert.equal(c.estimated.runs, 290);
	assert.equal(c.estimated.browser_ms, 2_900_000);
	assert.ok(Math.abs(c.estimated.cost - 4.35) < 1e-9);
	assert.notEqual(c.actual.browser_ms, c.estimated.browser_ms);

	// Existing filters and legacy metrics keep their meaning.
	assert.equal(o.metrics.total, 6);
	assert.ok(Math.abs(o.metrics.coverage - 37.5) < 1e-9);
	assert.equal(o.runs[0].id, newest);
	const filtered = await api.get(`${base}/overview?days=1&journey=${scheduled}`);
	assert.deepEqual(
		filtered.monitoring.dimensions.journeys.map((entry: {id: string}) => entry.id),
		[scheduled],
	);
	assert.equal(filtered.monitoring.queue.depth, 0);
	assert.equal(filtered.monitoring.omissions.missed, 2);
	await h.db.query(`update executions set finished_at=now()-interval '2 days',
		started_at=now()-interval '2 days', queued_at=now()-interval '2 days' where lease_expired`);
	assert.equal((await api.get(`${base}/overview?days=1`)).monitoring.leases.expired, 0);
	await h.db.query("update usage set queue_ms=1000000000 where workspace_id=$1", [w]);
	const longWindow = await api.get(`${base}/overview?days=7`);
	assert.equal(longWindow.monitoring.leases.expired, 1);
	assert.equal(longWindow.consumption.actual.queue_ms, 3000000000);
	// Exercise the same read boundary as the HTTP handler, including usage
	// gaps and retries, without coupling assertions to the SQL spelling.
	const { overview } = await import("../apps/api/overview.ts");
	const connection = await db.connect();
	try {
		let calls = 0;
		const observed = new Proxy(connection, {
			get(target, key) {
				if (key !== "query") return Reflect.get(target, key);
				return (...args: unknown[]) => {
					calls++;
					return Reflect.apply(target.query, target, args);
				};
			},
		});
		const result = await overview(observed, w, { days: 7 }, "OWNER");
		assert.deepEqual(JSON.parse(JSON.stringify(result.monitoring.dimensions)), longWindow.monitoring.dimensions);
		assert.deepEqual(result.consumption.actual, longWindow.consumption.actual);
		assert.ok(calls <= 19, `expected at most 19 queries, got ${calls}`);
	} finally {
		connection.release();
	}

	// Another tenant's traffic stays invisible and no internal worker identity leaks.
	const other = client(h.origin);
	await other.post("/auth/sign-up/email", {
		name: "Other",
		email: "other@example.test",
		password: "test-pass-4217",
	});
	const foreign = (await other.post("/workspaces", { name: "Foreign" })).id;
	const otherStore = (
		await other.post(`/w/${foreign}/stores`, storeInput)
	).id;
	const otherJourney = (
		await db.query(
			`insert into journeys(workspace_id,store_id,name,description,active) values($1,$2,'Other journey','',true) returning id`,
			[foreign, otherStore],
		)
	).rows[0].id;
	await db.query(
		`insert into versions(journey_id,revision,definition) values($1,1,'{"version":1,"steps":[]}'::jsonb)`,
		[otherJourney],
	);
	await db.query(
		`insert into executions(workspace_id,store_id,journey_id,revision,kind,status,snapshot,device)
		values($1,$2,$3,1,'SCHEDULED','QUEUED','{}','Desktop')`,
		[foreign, otherStore, otherJourney],
	);
	const scoped = await api.get(`${base}/overview?days=1`);
	assert.equal(scoped.monitoring.queue.depth, 2);
	assert.equal(scoped.monitoring.dimensions.stores.length, 1);
	const text = JSON.stringify(scoped);
	assert.ok(!text.includes(foreign));
	assert.ok(!text.includes("Other journey"));
	assert.ok(!text.includes("fleet"));
	assert.ok(!text.includes("owner_id"));
	assert.equal((await other.raw(`${base}/overview`, 403)).status, 403);
	const anonymous = await fetch(`${h.origin}/api/w/${w}/overview`, {
		headers: { origin: h.origin },
	});
	assert.equal(anonymous.status, 401);

	// Two first attempts can reach the same summary key before it exists.
	const append = (n: number) => db.query(
		`insert into attempts(run_id,number,status,duration_ms,steps,diagnostics)
		 values($1,$2,'PASSED',10,'[{},{}]','{}')`, [newest, n],
	);
	await Promise.all([append(1), append(2)]);
	await Promise.all([append(3), append(4)]);
	await Promise.all([
		db.query("delete from attempts where run_id=$1 and number=1", [newest]),
		append(5),
	]);
	const totals = await db.query("select total from dashboard_steps where run_id=$1", [newest]);
	assert.equal(Number(totals.rows[0].total), 8);
	assert.deepEqual((await db.query("select * from dashboard_step_drift")).rows, []);
});
