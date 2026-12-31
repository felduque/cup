// biome-ignore-all lint/suspicious/noExplicitAny: overview JSON payloads are asserted structurally in this integration test.
import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { assertMetric } from "./metric-assertion.ts";
import { client, harness, journeyInput, storeInput } from "./support.ts";

const hour = 3_600_000;
const T0 = "2026-03-10T12:00:00.000Z";

type Db = Awaited<ReturnType<typeof harness>>["db"];

const shift = (iso: string, ms: number) =>
	new Date(Date.parse(iso) + ms).toISOString();
const ago = (ms: number, from = T0) => shift(from, -ms);

const browserDefinition = {
	version: 1,
	steps: journeyInput.definition.steps,
};
const httpDefinition = {
	version: 2,
	task: { engine: "HTTP", path: "/monitor/ok" },
};
const apiDefinition = {
	version: 2,
	task: { engine: "API", path: "/monitor/product" },
};
const hybridDefinition = {
	version: 2,
	task: {
		engine: "HYBRID",
		segments: [
			{ task: { engine: "HTTP", path: "/monitor/ok" } },
			{ task: { engine: "API", path: "/monitor/product" } },
		],
	},
};

async function setup(t: Parameters<typeof harness>[0]) {
	const h = await harness(t, async () => {
		const clock = new pg.Client({ connectionString: process.env.DATABASE_URL });
		await clock.connect();
		try {
			await clock.query(
				"create table public.test_clock(id int primary key, at timestamptz)",
			);
			await clock.query(`create or replace function public.now()
				returns timestamptz language sql stable as $$
				select coalesce((select at from public.test_clock where id=1), pg_catalog.now())
				$$`);
			await clock.query(
				"alter database postgres set search_path to public, pg_catalog",
			);
		} finally {
			await clock.end();
		}
	});
	const api = client(h.origin);
	await setClock(h.db, T0);
	await api.post("/auth/sign-up/email", {
		name: "Consistency",
		email: `consistency-${crypto.randomUUID()}@example.test`,
		password: crypto.randomUUID(),
	});
	return { h, api };
}

async function setClock(db: Db, iso: string) {
	await db.query(
		`insert into public.test_clock(id,at) values(1,$1::timestamptz)
		on conflict(id) do update set at=excluded.at`,
		[iso],
	);
}

async function tenant(api: ReturnType<typeof client>, name: string) {
	const id = (await api.post("/workspaces", { name })).id as string;
	return { id, path: `/w/${id}` };
}

async function store(
	api: ReturnType<typeof client>,
	path: string,
	name: string,
	timezone = "UTC",
) {
	return (await api.post(`${path}/stores`, { ...storeInput, name, timezone }))
		.id as string;
}

async function journey(
	api: ReturnType<typeof client>,
	path: string,
	storeId: string,
	name: string,
	definition: object,
	active = true,
) {
	return (
		await api.post(`${path}/journeys`, {
			...journeyInput,
			storeId,
			name,
			definition,
			active,
		})
	).id as string;
}

async function insertRun(
	db: Db,
	input: {
		w: string;
		store: string;
		journey: string;
		revision?: number;
		engine: string;
		kind?: string;
		status?: string;
		queued: string;
		startedOffsetMs?: number;
		duration?: number;
		error?: string | null;
		attempts?: number;
		acquisition?: number;
		reserved?: number;
		parent?: string | null;
		root?: string | null;
	},
) {
	const kind = input.kind ?? "SCHEDULED";
	const status = input.status ?? "PASSED";
	const duration = input.duration ?? 1000;
	const started =
		input.startedOffsetMs === undefined
			? null
			: shift(input.queued, input.startedOffsetMs);
	const finished = started ? shift(started, duration) : null;
	const row = (
		await db.query(
			`insert into executions(workspace_id,store_id,journey_id,revision,kind,device,status,snapshot,
			queued_at,started_at,finished_at,duration_ms,error,attempts,browser,engine,acquisition_ms,reserved_ms,
			parent_id,root_id)
			values($1,$2,$3,$4,$5,'Desktop',$6,'{}'::jsonb,$7::timestamptz,$8::timestamptz,$9::timestamptz,
			$10,$11,$12,'Chromium',$13,$14,$15,$16,$17) returning id`,
			[
				input.w,
				input.store,
				input.journey,
				input.revision ?? 1,
				kind,
				status,
				input.queued,
				started,
				finished,
				started ? duration : null,
				input.error ?? null,
				input.attempts ?? 1,
				input.engine,
				input.acquisition ?? 10,
				input.reserved ?? 5000,
				input.parent ?? null,
				input.root ?? null,
			],
		)
	).rows[0];
	return row.id as string;
}

async function insertUsage(
	db: Db,
	w: string,
	runId: string,
	input: Partial<{
		browser_ms: number;
		queue_ms: number;
		retries: number;
		bytes: number;
		captures: number;
		http_requests: number;
		api_requests: number;
		http_ms: number;
		api_ms: number;
		transfer_bytes: number;
		browser_launches: number;
	}> = {},
) {
	const u = {
		browser_ms: 0,
		queue_ms: 0,
		retries: 0,
		bytes: 0,
		captures: 0,
		http_requests: 0,
		api_requests: 0,
		http_ms: 0,
		api_ms: 0,
		transfer_bytes: 0,
		browser_launches: 0,
		...input,
	};
	await db.query(
		`insert into usage(run_id,workspace_id,browser_ms,queue_ms,retries,bytes,captures,
		http_requests,api_requests,http_ms,api_ms,transfer_bytes,browser_launches)
		values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
		[
			runId,
			w,
			u.browser_ms,
			u.queue_ms,
			u.retries,
			u.bytes,
			u.captures,
			u.http_requests,
			u.api_requests,
			u.http_ms,
			u.api_ms,
			u.transfer_bytes,
			u.browser_launches,
		],
	);
}

async function insertOccurrence(
	db: Db,
	input: {
		w: string;
		journey: string;
		revision?: number;
		intended: string;
		minutes?: number;
		slots?: number;
		reason?: string | null;
		execution?: string | null;
	},
) {
	await db.query(
		`insert into occurrences(workspace_id,journey_id,revision,intended_at,minutes,slot_count,reason,execution_id)
		values($1,$2,$3,$4::timestamptz,$5,$6,$7,$8)`,
		[
			input.w,
			input.journey,
			input.revision ?? 1,
			input.intended,
			input.minutes ?? 5,
			input.slots ?? 1,
			input.reason ?? null,
			input.execution ?? null,
		],
	);
}

async function insertIncident(
	db: Db,
	input: {
		w: string;
		store: string;
		journey: string;
		status: string;
		firstAt: string;
		lastAt?: string;
		resolvedAt?: string | null;
		error?: string;
		occurrences?: number;
	},
) {
	return (
		await db.query(
			`insert into incidents(workspace_id,store_id,journey_id,status,first_at,last_at,resolved_at,error,occurrences)
				values($1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7::timestamptz,$8,$9) returning id`,
			[
				input.w,
				input.store,
				input.journey,
				input.status,
				input.firstAt,
				input.lastAt ?? input.firstAt,
				input.resolvedAt ?? null,
				input.error ?? "ASSERTION_FAILED",
				input.occurrences ?? 1,
			],
		)
	).rows[0].id as string;
}

async function insertEvent(
	db: Db,
	incidentId: string,
	kind: string,
	runId: string,
) {
	await db.query(
		"insert into events(incident_id,kind,run_id) values($1,$2,$3)",
		[incidentId, kind, runId],
	);
}

test("dashboard consistency: scoped logical metrics, global totals and controlled clock", async (t) => {
	const { h, api } = await setup(t);
	const { db } = h;

	const main = await tenant(api, "Main");
	const north = await store(api, main.path, "North");
	const south = await store(api, main.path, "South");

	const browser = await journey(
		api,
		main.path,
		north,
		"Browser",
		browserDefinition,
	);
	const http = await journey(api, main.path, north, "HTTP", httpDefinition);
	const apiJourney = await journey(api, main.path, north, "API", apiDefinition);
	const hybrid = await journey(
		api,
		main.path,
		north,
		"Hybrid",
		hybridDefinition,
	);
	const southBrowser = await journey(
		api,
		main.path,
		south,
		"South browser",
		browserDefinition,
	);
	const southHttp = await journey(
		api,
		main.path,
		south,
		"South HTTP",
		httpDefinition,
	);

	const r1 = await insertRun(db, {
		w: main.id,
		store: north,
		journey: browser,
		engine: "BROWSER",
		queued: ago(2 * hour),
		startedOffsetMs: 2000,
		duration: 1000,
		attempts: 2,
		acquisition: 12,
		reserved: 10000,
	});
	const r2 = await insertRun(db, {
		w: main.id,
		store: north,
		journey: browser,
		engine: "BROWSER",
		status: "FAILED",
		queued: ago(3 * hour),
		startedOffsetMs: 2000,
		duration: 900,
		error: "ASSERTION_FAILED",
	});
	const r3 = await insertRun(db, {
		w: main.id,
		store: north,
		journey: browser,
		engine: "BROWSER",
		kind: "MANUAL",
		queued: ago(1 * hour),
		startedOffsetMs: 2000,
		duration: 800,
	});
	const r4 = await insertRun(db, {
		w: main.id,
		store: north,
		journey: http,
		engine: "HTTP",
		queued: ago(4 * hour),
		startedOffsetMs: 2000,
		duration: 500,
	});
	const r5 = await insertRun(db, {
		w: main.id,
		store: north,
		journey: apiJourney,
		engine: "API",
		status: "FAILED",
		queued: ago(5 * hour),
		startedOffsetMs: 2000,
		duration: 400,
		error: "ASSERTION_FAILED",
	});
	const r6 = await insertRun(db, {
		w: main.id,
		store: north,
		journey: hybrid,
		engine: "HYBRID",
		queued: ago(6 * hour),
		startedOffsetMs: 2000,
		duration: 1500,
	});
	const r7 = await insertRun(db, {
		w: main.id,
		store: north,
		journey: browser,
		engine: "BROWSER",
		kind: "PREVIEW",
		queued: ago(7 * hour),
		startedOffsetMs: 2000,
		duration: 1200,
	});
	const r8 = await insertRun(db, {
		w: main.id,
		store: north,
		journey: apiJourney,
		engine: "API",
		kind: "DERIVED",
		status: "FAILED",
		queued: ago(5.5 * hour),
		startedOffsetMs: 2000,
		duration: 300,
		error: "ASSERTION_FAILED",
		parent: r5,
		root: r5,
	});
	const r9 = await insertRun(db, {
		w: main.id,
		store: south,
		journey: southBrowser,
		engine: "BROWSER",
		queued: ago(2 * hour),
		startedOffsetMs: 2000,
		duration: 700,
	});
	const r10 = await insertRun(db, {
		w: main.id,
		store: south,
		journey: southHttp,
		engine: "HTTP",
		status: "FAILED",
		queued: ago(3 * hour),
		startedOffsetMs: 2000,
		duration: 600,
		error: "ASSERTION_FAILED",
	});

	await insertUsage(db, main.id, r1, {
		browser_ms: 400,
		queue_ms: 50,
		retries: 1,
		bytes: 100,
		captures: 1,
		browser_launches: 1,
	});
	await insertUsage(db, main.id, r2, {
		browser_ms: 200,
		queue_ms: 20,
		bytes: 20,
		browser_launches: 1,
	});
	await insertUsage(db, main.id, r3, {
		browser_ms: 300,
		queue_ms: 10,
		bytes: 30,
		captures: 1,
		browser_launches: 1,
	});
	await insertUsage(db, main.id, r4, {
		queue_ms: 10,
		http_requests: 1,
		http_ms: 20,
		transfer_bytes: 50,
	});
	await insertUsage(db, main.id, r5, {
		queue_ms: 15,
		api_requests: 1,
		api_ms: 15,
		transfer_bytes: 30,
	});
	await insertUsage(db, main.id, r6, {
		browser_ms: 600,
		queue_ms: 30,
		retries: 2,
		bytes: 80,
		captures: 2,
		http_requests: 2,
		api_requests: 3,
		http_ms: 30,
		api_ms: 40,
		transfer_bytes: 200,
		browser_launches: 1,
	});
	await insertUsage(db, main.id, r7, {
		browser_ms: 100,
		queue_ms: 5,
		bytes: 20,
		browser_launches: 1,
	});
	await insertUsage(db, main.id, r8, {
		queue_ms: 5,
		bytes: 10,
		api_requests: 1,
		api_ms: 5,
		transfer_bytes: 10,
	});
	await insertUsage(db, main.id, r9, {
		browser_ms: 300,
		queue_ms: 15,
		bytes: 40,
		captures: 1,
		browser_launches: 1,
	});
	await insertUsage(db, main.id, r10, {
		queue_ms: 5,
		http_requests: 1,
		http_ms: 10,
		transfer_bytes: 25,
	});

	for (const [runId, journeyId, queued] of [
		[r1, browser, ago(2 * hour)],
		[r2, browser, ago(3 * hour)],
		[r4, http, ago(4 * hour)],
		[r5, apiJourney, ago(5 * hour)],
		[r6, hybrid, ago(6 * hour)],
		[r9, southBrowser, ago(2 * hour)],
		[r10, southHttp, ago(3 * hour)],
	] as const) {
		await insertOccurrence(db, {
			w: main.id,
			journey: journeyId,
			intended: ago(1000, queued),
			execution: runId,
		});
	}
	await insertOccurrence(db, {
		w: main.id,
		journey: browser,
		intended: ago(30 * 60_000),
		slots: 2,
		reason: "MISSED",
	});
	await insertOccurrence(db, {
		w: main.id,
		journey: apiJourney,
		intended: ago(40 * 60_000),
		reason: "QUOTA_EXCEEDED",
	});
	await insertOccurrence(db, {
		w: main.id,
		journey: southHttp,
		intended: ago(20 * 60_000),
		reason: "MISSED",
	});

	const i1 = await insertIncident(db, {
		w: main.id,
		store: north,
		journey: browser,
		status: "OPEN",
		firstAt: ago(10 * hour),
	});
	await insertEvent(db, i1, "OPEN", r2);
	const i2 = await insertIncident(db, {
		w: main.id,
		store: north,
		journey: apiJourney,
		status: "RESOLVED",
		firstAt: ago(5 * hour),
		resolvedAt: ago(4 * hour),
	});
	await insertEvent(db, i2, "OPEN", r5);
	const i3 = await insertIncident(db, {
		w: main.id,
		store: south,
		journey: southHttp,
		status: "OPEN",
		firstAt: ago(2 * hour),
	});
	await insertEvent(db, i3, "OPEN", r10);
	const i4 = await insertIncident(db, {
		w: main.id,
		store: north,
		journey: hybrid,
		status: "RESOLVED",
		firstAt: ago(8 * hour),
		resolvedAt: ago(7 * hour),
	});
	await insertEvent(db, i4, "OPEN", r6);
	const i5 = await insertIncident(db, {
		w: main.id,
		store: north,
		journey: http,
		status: "RESOLVED",
		firstAt: ago(3 * 24 * hour),
		resolvedAt: ago(2 * 24 * hour),
	});
	await insertEvent(db, i5, "OPEN", r4);
	const i6 = await insertIncident(db, {
		w: main.id,
		store: north,
		journey: http,
		status: "SUSPECT",
		firstAt: ago(9 * hour),
	});
	await insertEvent(db, i6, "SUSPECT", r1);
	const i7 = await insertIncident(db, {
		w: main.id,
		store: north,
		journey: browser,
		status: "DISMISSED",
		firstAt: ago(11 * hour),
		resolvedAt: ago(10.5 * hour),
	});
	await insertEvent(db, i7, "DISMISSED", r1);
	const i8 = await insertIncident(db, {
		w: main.id,
		store: south,
		journey: southBrowser,
		status: "RESOLVED",
		firstAt: ago(3 * 24 * hour),
		resolvedAt: ago(1 * hour),
	});
	await insertEvent(db, i8, "OPEN", r9);

	const overview = (query = "") =>
		api.get(`${main.path}/overview${query}`) as Promise<Record<string, any>>;

	await t.test(
		"S9-03/04/05/06 engine filters scope runs, logical metrics and physical actuals",
		async () => {
			const base = await overview("?days=1");
			assert.equal(base.metrics.total, 10);
			assert.equal(base.metrics.measured, 8);
			assertMetric(base.metrics.success, 62.5);
			assertMetric(base.metrics.availability, (4 / 7) * 100);
			assertMetric(base.metrics.average, 800);
			assertMetric(base.metrics.p95, 1325);
			assertMetric(base.metrics.coverage, (7 / 11) * 100);
			assert.equal(base.metrics.open_incidents, 2);
			assert.equal(base.metrics.workspace_open_incidents, 2);
			assert.equal(base.metrics.active_stores, 2);
			assert.equal(base.metrics.active_journeys, 6);
			assertMetric(base.metrics.browser_seconds, 1.9);
			assertMetric(base.metrics.queue_ms, 16.5);
			assert.equal(base.metrics.retries, 3);
			assert.equal(base.metrics.bytes, 300);
			assert.equal(base.metrics.captures, 5);
			assert.equal(base.monitoring.lag.samples, 7);
			assertMetric(base.monitoring.lag.p50, 3000);
			assertMetric(base.monitoring.lag.p95, 3000);
			assertMetric(base.monitoring.lag.p99, 3000);
			assert.equal(base.monitoring.omissions.missed, 3);
			assert.equal(base.monitoring.omissions.denied, 1);
			assert.equal(base.monitoring.reliability.terminal, 8);
			assert.equal(base.monitoring.reliability.infrastructure, 0);
			assert.equal(base.monitoring.reliability.internal, 100);
			assertMetric(base.monitoring.reliability.site, (4 / 7) * 100);
			const series = Object.fromEntries(
				base.metrics.series.map(
					(s: { at: string; total: number; failed: number }) => [
						s.at.slice(11, 16),
						[s.total, s.failed],
					],
				),
			);
			assert.deepEqual(series, {
				"06:00": [1, 0],
				"07:00": [1, 1],
				"08:00": [1, 0],
				"09:00": [2, 2],
				"10:00": [2, 0],
				"11:00": [1, 0],
			});
			const worst = Object.fromEntries(
				base.metrics.worst.map((w: { name: string; failed: number }) => [
					w.name,
					w.failed,
				]),
			);
			assert.deepEqual(worst, {
				Browser: 1,
				API: 1,
				"South HTTP": 1,
			});
			const baseActual = base.consumption.actual;
			assert.deepEqual(baseActual, {
				http_requests: 4,
				api_requests: 5,
				http_ms: 60,
				api_ms: 60,
				transfer_bytes: 315,
				browser_launches: 6,
				runs: 10,
				browser_ms: 1900,
				queue_ms: 165,
				retries: 3,
				bytes: 300,
				captures: 5,
			});

			const browsers = await overview("?days=1&engine=BROWSER");
			assert.equal(browsers.runs.length, 5);
			assert.equal(browsers.metrics.total, 5);
			assert.equal(browsers.metrics.measured, 4);
			assertMetric(browsers.metrics.success, 75);
			assertMetric(browsers.metrics.availability, (2 / 3) * 100);
			assertMetric(browsers.metrics.coverage, 60);
			assert.equal(browsers.monitoring.lag.samples, 3);
			assert.equal(browsers.monitoring.omissions.missed, 2);
			assert.equal(browsers.monitoring.reliability.terminal, 4);
			assertMetric(browsers.monitoring.reliability.site, (2 / 3) * 100);
			assert.deepEqual(browsers.monitoring.dimensions.engines, [
				{
					runs: 5,
					engine: "BROWSER",
					p95_ms: 1160,
					http_requests: 0,
					api_requests: 0,
					http_ms: 0,
					api_ms: 0,
					transfer_bytes: 0,
					browser_launches: 5,
					consumed_ms: 1300,
					reserved_ms: 30000,
					queue_ms: 20,
					duration_ms: 920,
					steps: 0,
					attempts: 6,
					bytes: 210,
					acquisition_ms: 10.4,
					browser: "Chromium",
				},
			]);
			assert.equal(browsers.metrics.open_incidents, 1);
			assert.equal(browsers.metrics.workspace_open_incidents, 2);
			assert.equal(browsers.metrics.active_stores, 2);
			assert.equal(browsers.metrics.active_journeys, 6);
			assert.deepEqual(browsers.consumption.actual, {
				http_requests: 0,
				api_requests: 0,
				http_ms: 0,
				api_ms: 0,
				transfer_bytes: 0,
				browser_launches: 5,
				runs: 5,
				browser_ms: 1300,
				queue_ms: 100,
				retries: 1,
				bytes: 210,
				captures: 3,
			});

			const httpOnly = await overview("?days=1&engine=HTTP");
			assert.equal(httpOnly.runs.length, 2);
			assert.equal(httpOnly.metrics.total, 2);
			assert.equal(httpOnly.metrics.measured, 2);
			assertMetric(httpOnly.metrics.success, 50);
			assertMetric(httpOnly.metrics.availability, 50);
			assertMetric(httpOnly.metrics.coverage, (2 / 3) * 100);
			assert.equal(httpOnly.monitoring.lag.samples, 2);
			assert.equal(httpOnly.monitoring.omissions.missed, 1);
			assert.equal(httpOnly.metrics.open_incidents, 1);
			assert.equal(httpOnly.metrics.workspace_open_incidents, 2);
			assert.deepEqual(httpOnly.consumption.actual, {
				http_requests: 2,
				api_requests: 0,
				http_ms: 30,
				api_ms: 0,
				transfer_bytes: 75,
				browser_launches: 0,
				runs: 2,
				browser_ms: 0,
				queue_ms: 15,
				retries: 0,
				bytes: 0,
				captures: 0,
			});

			const apiOnly = await overview("?days=1&engine=API");
			assert.equal(apiOnly.runs.length, 2);
			assert.equal(apiOnly.metrics.total, 2);
			assert.equal(apiOnly.metrics.measured, 1);
			assert.equal(apiOnly.metrics.success, 0);
			assert.equal(apiOnly.metrics.availability, 0);
			assertMetric(apiOnly.metrics.coverage, 50);
			assert.equal(apiOnly.monitoring.lag.samples, 1);
			assert.equal(apiOnly.monitoring.omissions.denied, 1);
			assert.equal(apiOnly.monitoring.reliability.terminal, 1);
			assert.equal(apiOnly.metrics.open_incidents, 0);
			assert.equal(apiOnly.metrics.workspace_open_incidents, 2);
			assert.deepEqual(apiOnly.consumption.actual, {
				http_requests: 0,
				api_requests: 2,
				http_ms: 0,
				api_ms: 20,
				transfer_bytes: 40,
				browser_launches: 0,
				runs: 2,
				browser_ms: 0,
				queue_ms: 20,
				retries: 0,
				bytes: 10,
				captures: 0,
			});

			const hybridOnly = await overview("?days=1&engine=HYBRID");
			assert.equal(hybridOnly.runs.length, 1);
			assert.equal(hybridOnly.metrics.total, 1);
			assert.equal(hybridOnly.metrics.measured, 1);
			assert.equal(hybridOnly.metrics.success, 100);
			assert.equal(hybridOnly.metrics.availability, 100);
			assert.equal(hybridOnly.metrics.coverage, 100);
			assert.equal(hybridOnly.monitoring.lag.samples, 1);
			assert.equal(hybridOnly.monitoring.reliability.terminal, 1);
			assert.equal(hybridOnly.metrics.open_incidents, 0);
			assert.equal(hybridOnly.metrics.workspace_open_incidents, 2);
			assert.deepEqual(hybridOnly.consumption.actual, {
				http_requests: 2,
				api_requests: 3,
				http_ms: 30,
				api_ms: 40,
				transfer_bytes: 200,
				browser_launches: 1,
				runs: 1,
				browser_ms: 600,
				queue_ms: 30,
				retries: 2,
				bytes: 80,
				captures: 2,
			});
			assert.deepEqual(
				hybridOnly.monitoring.dimensions.engines.map(
					(e: { engine: string; runs: number }) => [e.engine, e.runs],
				),
				[["HYBRID", 1]],
			);
		},
	);

	await t.test(
		"S9-07/08 store and journey filters keep global totals global",
		async () => {
			const base = await overview("?days=1");
			const northView = await overview(`?days=1&store=${north}`);
			assert.equal(northView.runs.length, 8);
			assert.equal(northView.metrics.total, 8);
			assert.equal(northView.metrics.measured, 6);
			assertMetric(northView.metrics.success, (4 / 6) * 100);
			assertMetric(northView.metrics.availability, (3 / 5) * 100);
			assertMetric(northView.metrics.coverage, 62.5);
			assert.equal(northView.metrics.open_incidents, 1);
			assert.equal(northView.metrics.workspace_open_incidents, 2);
			assert.equal(northView.metrics.active_stores, 2);
			assert.equal(northView.metrics.active_journeys, 6);
			assert.equal(northView.monitoring.lag.samples, 5);
			assert.equal(northView.monitoring.omissions.missed, 2);
			assert.equal(northView.monitoring.omissions.denied, 1);
			assert.deepEqual(
				northView.monitoring.dimensions.stores.map((s: { id: string }) => s.id),
				[north],
			);
			assert.deepEqual(
				northView.monitoring.dimensions.journeys
					.map((j: { id: string }) => j.id)
					.sort(),
				[browser, http, apiJourney, hybrid].sort(),
			);
			assert.equal(northView.consumption.actual.runs, 8);
			assert.equal(northView.consumption.actual.http_requests, 3);
			assert.equal(northView.consumption.actual.api_requests, 5);
			assert.equal(northView.consumption.actual.browser_ms, 1600);
			assert.deepEqual(
				northView.incidents.map((i: { id: string }) => i.id).sort(),
				[i1, i2, i4].sort(),
			);

			const southView = await overview(`?days=1&store=${south}`);
			assert.equal(southView.runs.length, 2);
			assert.equal(southView.metrics.total, 2);
			assert.equal(southView.metrics.measured, 2);
			assertMetric(southView.metrics.success, 50);
			assertMetric(southView.metrics.availability, 50);
			assertMetric(southView.metrics.coverage, (2 / 3) * 100);
			assert.equal(southView.metrics.open_incidents, 1);
			assert.equal(southView.metrics.workspace_open_incidents, 2);
			assert.equal(southView.metrics.active_stores, 2);
			assert.equal(southView.metrics.active_journeys, 6);
			assert.deepEqual(southView.consumption.actual, {
				http_requests: 1,
				api_requests: 0,
				http_ms: 10,
				api_ms: 0,
				transfer_bytes: 25,
				browser_launches: 1,
				runs: 2,
				browser_ms: 300,
				queue_ms: 20,
				retries: 0,
				bytes: 40,
				captures: 1,
			});
			assert.deepEqual(
				southView.incidents.map((i: { id: string }) => i.id).sort(),
				[i3, i8].sort(),
			);

			const journeyView = await overview(`?days=1&journey=${browser}`);
			assert.equal(journeyView.runs.length, 4);
			assert.equal(journeyView.metrics.total, 4);
			assert.equal(journeyView.metrics.measured, 3);
			assertMetric(journeyView.metrics.success, (2 / 3) * 100);
			assertMetric(journeyView.metrics.availability, 50);
			assertMetric(journeyView.metrics.coverage, 50);
			assert.equal(journeyView.metrics.open_incidents, 1);
			assert.equal(journeyView.metrics.workspace_open_incidents, 2);
			assert.equal(journeyView.metrics.active_stores, 2);
			assert.equal(journeyView.metrics.active_journeys, 6);
			assert.equal(journeyView.monitoring.lag.samples, 2);
			assert.equal(journeyView.monitoring.omissions.missed, 2);
			assert.equal(journeyView.consumption.actual.runs, 4);
			assert.equal(journeyView.consumption.actual.browser_ms, 1000);
			assert.deepEqual(
				journeyView.incidents.map((i: { id: string }) => i.id),
				[i1],
			);

			const mismatch = await overview(
				`?days=1&store=${north}&journey=${southBrowser}`,
			);
			assert.equal(mismatch.runs.length, 0);
			assert.equal(mismatch.metrics.total, 0);
			assert.equal(mismatch.metrics.measured, 0);
			assert.equal(mismatch.metrics.success, null);
			assert.equal(mismatch.metrics.availability, null);
			assert.equal(mismatch.metrics.coverage, null);
			assert.equal(mismatch.metrics.open_incidents, 0);
			assert.equal(mismatch.metrics.workspace_open_incidents, 2);
			assert.equal(mismatch.monitoring.lag.samples, 0);
			assert.equal(mismatch.monitoring.lag.p50, null);
			assert.equal(mismatch.monitoring.reliability.internal, null);
			assert.equal(mismatch.monitoring.reliability.site, null);
			assert.equal(mismatch.consumption.actual.runs, 0);

			for (const view of [base, northView, southView, journeyView]) {
				assert.equal(view.metrics.active_stores, 2);
				assert.equal(view.metrics.active_journeys, 6);
				assert.equal(view.metrics.workspace_open_incidents, 2);
				assert.deepEqual(
					view.monitoring.reservations,
					base.monitoring.reservations,
				);
				assert.deepEqual(view.consumption.runs, base.consumption.runs);
				assert.deepEqual(view.consumption.ms, base.consumption.ms);
				assert.deepEqual(view.consumption.network, base.consumption.network);
				assert.deepEqual(view.consumption.forecast, base.consumption.forecast);
				assert.equal(view.consumption.period_hours, 24);
			}
			assert.deepEqual(base.consumption.forecast, {
				runs: 1728,
				estimated_ms: 5_760_000,
				period_hours: 24,
			});
			assert.deepEqual(base.consumption.runs, {
				limit: 500,
				used: 10,
				available: 490,
			});
			assert.deepEqual(base.consumption.ms, {
				limit: 3_600_000,
				used: 1900,
				reserved: 0,
				available: 3_598_100,
			});
			assert.deepEqual(base.consumption.network, {
				HTTP: { limit: 10000, used: 4, reserved: 0, available: 9996 },
				API: { limit: 10000, used: 5, reserved: 0, available: 9995 },
			});
		},
	);

	await t.test("S9-09 status and page apply to the run list only", async () => {
		const base = await overview("?days=1");
		const failed = await overview("?days=1&status=FAILED");
		assert.ok(failed.runs.length > 0);
		assert.ok(
			failed.runs.every((r: { status: string }) => r.status === "FAILED"),
		);
		assert.equal(
			failed.runs.length,
			base.runs.filter((r: { status: string }) => r.status === "FAILED").length,
		);
		assert.deepEqual(failed.metrics, base.metrics);
		assert.deepEqual(failed.monitoring, base.monitoring);
		assert.deepEqual(failed.consumption, base.consumption);
		assert.deepEqual(failed.incidents, base.incidents);
		const passed = await overview("?days=1&status=PASSED&engine=BROWSER");
		assert.equal(passed.runs.length, 4);
		assert.equal(passed.metrics.total, 5);
		assert.equal(passed.metrics.measured, 4);
		const second = await overview("?days=1&page=2");
		assert.equal(second.runs.length, 0);
		assert.deepEqual(second.metrics, base.metrics);
		assert.deepEqual(second.monitoring, base.monitoring);
		assert.deepEqual(second.consumption, base.consumption);
		assert.deepEqual(second.incidents, base.incidents);
	});

	await t.test(
		"S9-15 secondary and preview executions do not double count logical results",
		async () => {
			const base = await overview("?days=1");
			assert.equal(base.metrics.total, 10);
			assert.equal(base.metrics.measured, 8);
			assertMetric(base.metrics.success, (5 / 8) * 100);
			assertMetric(base.metrics.availability, (4 / 7) * 100);
			const seriesTotal = base.metrics.series.reduce(
				(sum: number, s: { total: number }) => sum + s.total,
				0,
			);
			const seriesFailed = base.metrics.series.reduce(
				(sum: number, s: { failed: number }) => sum + s.failed,
				0,
			);
			assert.equal(seriesTotal, 8);
			assert.equal(seriesFailed, 3);
			const worst = Object.fromEntries(
				base.metrics.worst.map((w: { name: string; failed: number }) => [
					w.name,
					w.failed,
				]),
			);
			assert.equal(worst.API, 1);
			assert.equal(base.monitoring.reliability.terminal, 8);
			assert.equal(base.monitoring.reliability.infrastructure, 0);
			assert.equal(base.monitoring.dimensions.runs.length, 10);
			const byId = new Map(
				base.monitoring.dimensions.runs.map(
					(r: { id: string; kind: string }) => [r.id, r.kind],
				),
			);
			assert.equal(byId.get(r7), "PREVIEW");
			assert.equal(byId.get(r8), "DERIVED");
			assert.equal(base.consumption.actual.runs, 10);
			assert.equal(base.consumption.actual.browser_ms, 1900);
			assert.equal(base.consumption.actual.api_requests, 5);
		},
	);

	await t.test(
		"S9-20 absence of data never fabricates availability",
		async () => {
			const empty = await tenant(api, "Empty");
			await store(api, empty.path, "Empty store");
			const view = (await api.get(`${empty.path}/overview?days=1`)) as Record<
				string,
				any
			>;
			assert.equal(view.metrics.total, 0);
			assert.equal(view.metrics.measured, 0);
			assert.equal(view.metrics.success, null);
			assert.equal(view.metrics.availability, null);
			assert.equal(view.metrics.coverage, null);
			assert.equal(view.metrics.average, null);
			assert.equal(view.metrics.p95, null);
			assert.deepEqual(view.metrics.series, []);
			assert.deepEqual(view.metrics.worst, []);
			assert.equal(view.metrics.open_incidents, 0);
			assert.equal(view.metrics.workspace_open_incidents, 0);
			assert.equal(view.metrics.active_stores, 1);
			assert.equal(view.metrics.active_journeys, 0);
			assert.equal(view.monitoring.coverage, null);
			assert.equal(view.monitoring.lag.samples, 0);
			assert.equal(view.monitoring.lag.p50, null);
			assert.equal(view.monitoring.lag.p95, null);
			assert.equal(view.monitoring.lag.p99, null);
			assert.equal(view.monitoring.queue.depth, 0);
			assert.equal(view.monitoring.queue.oldest_ms, null);
			assert.equal(view.monitoring.reliability.terminal, 0);
			assert.equal(view.monitoring.reliability.internal, null);
			assert.equal(view.monitoring.reliability.site, null);
			const indicator = (key: string) =>
				view.monitoring.indicators.find((i: { key: string }) => i.key === key);
			assert.deepEqual(
				[indicator("coverage").value, indicator("coverage").ok],
				[null, null],
			);
			assert.deepEqual(
				[indicator("lag_p95").value, indicator("lag_p95").ok],
				[null, null],
			);
			assert.deepEqual(
				[indicator("infrastructure").value, indicator("infrastructure").ok],
				[null, null],
			);
			assert.equal(view.consumption.actual.runs, 0);
			assert.equal(view.consumption.actual.browser_ms, 0);
			assert.deepEqual(view.monitoring.dimensions.runs, []);
			assert.deepEqual(view.monitoring.dimensions.engines, []);
		},
	);

	await t.test(
		"S9-13 workspace isolation keeps every scoped and global metric tenant-local",
		async () => {
			const other = client(h.origin);
			await other.post("/auth/sign-up/email", {
				name: "Foreign",
				email: `foreign-${crypto.randomUUID()}@example.test`,
				password: crypto.randomUUID(),
			});
			const foreign = await tenant(other, "Foreign");
			const foreignStore = await store(other, foreign.path, "Foreign store");
			const foreignJourney = await journey(
				other,
				foreign.path,
				foreignStore,
				"Foreign journey",
				httpDefinition,
			);
			const foreignRun = await insertRun(db, {
				w: foreign.id,
				store: foreignStore,
				journey: foreignJourney,
				engine: "HTTP",
				queued: ago(1 * hour),
				startedOffsetMs: 2000,
			});
			await insertUsage(db, foreign.id, foreignRun, {
				http_requests: 9,
				queue_ms: 100,
				browser_ms: 999,
			});
			await insertOccurrence(db, {
				w: foreign.id,
				journey: foreignJourney,
				intended: ago(1000, ago(1 * hour)),
				execution: foreignRun,
			});
			const foreignIncident = await insertIncident(db, {
				w: foreign.id,
				store: foreignStore,
				journey: foreignJourney,
				status: "OPEN",
				firstAt: ago(1 * hour),
			});
			await insertEvent(db, foreignIncident, "OPEN", foreignRun);

			const mine = await overview("?days=1");
			assert.equal(mine.metrics.total, 10);
			assert.equal(mine.metrics.open_incidents, 2);
			assert.equal(mine.metrics.workspace_open_incidents, 2);
			assert.equal(mine.consumption.actual.http_requests, 4);
			const text = JSON.stringify(mine);
			assert.ok(!text.includes(foreign.id));
			assert.ok(!text.includes(foreignStore));
			assert.ok(!text.includes(foreignJourney));
			assert.ok(!text.includes(foreignIncident));

			const crossFilter = await overview(`?days=1&store=${foreignStore}`);
			assert.equal(crossFilter.runs.length, 0);
			assert.equal(crossFilter.metrics.total, 0);
			assert.equal(crossFilter.metrics.open_incidents, 0);
			assert.equal(crossFilter.metrics.workspace_open_incidents, 2);
			assert.equal(crossFilter.monitoring.lag.samples, 0);
			assert.equal(crossFilter.consumption.actual.runs, 0);

			const theirs = (await other.get(
				`${foreign.path}/overview?days=1`,
			)) as Record<string, any>;
			assert.equal(theirs.metrics.total, 1);
			assert.equal(theirs.metrics.open_incidents, 1);
			assert.equal(theirs.metrics.workspace_open_incidents, 1);
			assert.equal(theirs.consumption.actual.http_requests, 9);
			await other.raw(`${main.path}/overview`, 403);
			await api.raw(`${foreign.path}/overview`, 403);
		},
	);

	await t.test(
		"S9-11/12 open incidents stay counted beyond 250 rows and outside the window",
		async () => {
			const inc = await tenant(api, "Incidents");
			const incStore1 = await store(api, inc.path, "Incident north");
			const incStore2 = await store(api, inc.path, "Incident south");
			const incJourney1 = await journey(
				api,
				inc.path,
				incStore1,
				"Incident HTTP",
				httpDefinition,
			);
			const incJourney2 = await journey(
				api,
				inc.path,
				incStore2,
				"Incident API",
				apiDefinition,
			);
			const incRun1 = await insertRun(db, {
				w: inc.id,
				store: incStore1,
				journey: incJourney1,
				engine: "HTTP",
				queued: ago(2 * hour),
				startedOffsetMs: 2000,
			});
			const incRun2 = await insertRun(db, {
				w: inc.id,
				store: incStore2,
				journey: incJourney2,
				engine: "API",
				queued: ago(2 * hour),
				startedOffsetMs: 2000,
			});
			const oldOpen1 = await insertIncident(db, {
				w: inc.id,
				store: incStore1,
				journey: incJourney1,
				status: "OPEN",
				firstAt: ago(40 * 24 * hour),
			});
			await insertEvent(db, oldOpen1, "OPEN", incRun1);
			const oldOpen2 = await insertIncident(db, {
				w: inc.id,
				store: incStore2,
				journey: incJourney2,
				status: "RECOVERING",
				firstAt: ago(50 * 24 * hour),
			});
			await db.query(
				"insert into events(incident_id,kind,run_id,at) values($1,'OPEN',null,now()-interval '1 day')",
				[oldOpen2],
			);
			await insertEvent(db, oldOpen2, "OPEN", incRun2);
			const oldResolved = await insertIncident(db, {
				w: inc.id,
				store: incStore1,
				journey: incJourney1,
				status: "RESOLVED",
				firstAt: ago(45 * 24 * hour),
				resolvedAt: ago(44 * 24 * hour),
			});
			await insertEvent(db, oldResolved, "OPEN", incRun1);
			await db.query(
				`insert into incidents(workspace_id,store_id,journey_id,status,first_at,last_at,resolved_at,error)
			select $1,$2,$3,'RESOLVED',$4::timestamptz-make_interval(secs=>i*60),
				$4::timestamptz-make_interval(secs=>i*60),
				$4::timestamptz-make_interval(secs=>i*60)+interval '10 seconds','ASSERTION_FAILED'
			from generate_series(1,260) i`,
				[inc.id, incStore1, incJourney1, ago(1 * hour)],
			);
			const view = (await api.get(`${inc.path}/overview?days=1`)) as Record<
				string,
				any
			>;
			assert.equal(view.incidents.length, 250);
			assert.deepEqual(
				view.incidents.slice(0, 2).map((i: { id: string }) => i.id),
				[oldOpen1, oldOpen2],
			);
			assert.equal(view.metrics.open_incidents, 2);
			assert.equal(view.metrics.workspace_open_incidents, 2);
			const thirty = (await api.get(`${inc.path}/overview?days=30`)) as Record<
				string,
				any
			>;
			assert.equal(thirty.metrics.open_incidents, 2);
			assert.equal(thirty.metrics.workspace_open_incidents, 2);
			assert.ok(
				!thirty.incidents.some((i: { id: string }) => i.id === oldResolved),
			);

			const httpView = (await api.get(
				`${inc.path}/overview?days=1&engine=HTTP`,
			)) as Record<string, any>;
			assert.equal(httpView.metrics.open_incidents, 1);
			assert.equal(httpView.metrics.workspace_open_incidents, 2);
			assert.deepEqual(
				httpView.incidents.map((i: { id: string }) => i.id),
				[oldOpen1],
			);
			const apiView = (await api.get(
				`${inc.path}/overview?days=1&engine=API`,
			)) as Record<string, any>;
			assert.equal(apiView.metrics.open_incidents, 1);
			assert.equal(apiView.metrics.workspace_open_incidents, 2);
			assert.deepEqual(
				apiView.incidents.map((i: { id: string }) => i.id),
				[oldOpen2],
			);
			const store1View = (await api.get(
				`${inc.path}/overview?days=1&store=${incStore1}`,
			)) as Record<string, any>;
			assert.equal(store1View.metrics.open_incidents, 1);
			assert.equal(store1View.metrics.workspace_open_incidents, 2);
			assert.equal(store1View.incidents.length, 250);
			assert.equal(store1View.incidents[0].id, oldOpen1);
			const store2View = (await api.get(
				`${inc.path}/overview?days=1&store=${incStore2}`,
			)) as Record<string, any>;
			assert.equal(store2View.metrics.open_incidents, 1);
			assert.equal(store2View.metrics.workspace_open_incidents, 2);
			assert.deepEqual(
				store2View.incidents.map((i: { id: string }) => i.id),
				[oldOpen2],
			);
			const journeyView = (await api.get(
				`${inc.path}/overview?days=1&journey=${incJourney1}`,
			)) as Record<string, any>;
			assert.equal(journeyView.metrics.open_incidents, 1);
			assert.equal(journeyView.metrics.workspace_open_incidents, 2);
			const detail = (await api.get(
				`${inc.path}/incidents/${oldOpen1}`,
			)) as Record<string, any>;
			assert.equal(detail.incident.status, "OPEN");
			assert.equal(detail.events.length, 1);
			for (const invalid of [
				"engine=browser",
				"days=2",
				"page=0",
				"store=bad",
				"status=NOPE",
			]) {
				const response = await api.raw(`${inc.path}/overview?${invalid}`, 400);
				assert.equal((await response.json()).error, "Invalid configuration");
			}
			await api.post(`${inc.path}/journeys/${incJourney1}`, {
				...journeyInput,
				storeId: incStore1,
				name: "Incident HTTP",
				definition: apiDefinition,
			});
			await insertOccurrence(db, {
				w: inc.id,
				journey: incJourney1,
				revision: 1,
				intended: ago(hour),
				reason: "MISSED",
			});
			const previous = await api.get(`${inc.path}/overview?engine=HTTP`);
			const current = await api.get(`${inc.path}/overview?engine=API`);
			assert.equal(previous.monitoring.omissions.missed, 1);
			assert.equal(current.monitoring.omissions.missed, 0);
			assert.ok(view.stores.some((s: { id: string }) => s.id === incStore1));
			assert.ok(
				view.journeys.some((j: { id: string }) => j.id === incJourney1),
			);
		},
	);

	await t.test(
		"S9-14 UTC day change separates rolling windows from calendar quotas",
		async () => {
			try {
				await setClock(db, "2026-03-11T12:00:00.000Z");
				const time = await tenant(api, "UTC");
				const timeStore = await store(
					api,
					time.path,
					"UTC store",
					"America/New_York",
				);
				const timeJourney = await journey(
					api,
					time.path,
					timeStore,
					"UTC journey",
					browserDefinition,
				);
				const timeRun = (queued: string) =>
					insertRun(db, {
						w: time.id,
						store: timeStore,
						journey: timeJourney,
						engine: "BROWSER",
						queued,
						startedOffsetMs: 2000,
						duration: 1000,
					});

				const c0 = "2026-03-11T23:59:00.000Z";
				await setClock(db, c0);
				const runA = await timeRun("2026-03-11T23:50:00.000Z");
				const beforeMidnight = (await api.get(
					`${time.path}/overview?days=1`,
				)) as Record<string, any>;
				assert.equal(beforeMidnight.metrics.total, 1);
				assert.equal(beforeMidnight.metrics.measured, 1);
				assert.equal(beforeMidnight.consumption.runs.used, 1);
				assert.ok(
					beforeMidnight.runs.some((r: { id: string }) => r.id === runA),
				);

				const c1 = "2026-03-12T00:01:00.000Z";
				await setClock(db, c1);
				const runB = await timeRun("2026-03-12T00:00:30.000Z");
				const edgeIn = await timeRun("2026-03-11T00:01:00.000Z");
				const edgeOld = await timeRun("2026-03-11T00:00:59.999Z");
				const old = await timeRun("2026-03-10T23:59:00.000Z");
				const nowAt = await timeRun("2026-03-12T00:01:00.000Z");
				await insertOccurrence(db, {
					w: time.id,
					journey: timeJourney,
					intended: "2026-03-11T00:00:00.000Z",
					minutes: 1440,
					slots: 3,
					reason: "MISSED",
				});
				await insertOccurrence(db, {
					w: time.id,
					journey: timeJourney,
					intended: "2026-03-11T00:01:00.000Z",
					reason: "MISSED",
				});
				await insertOccurrence(db, {
					w: time.id,
					journey: timeJourney,
					intended: "2026-03-11T00:00:59.999Z",
					reason: "MISSED",
				});

				const rolling = (await api.get(
					`${time.path}/overview?days=1`,
				)) as Record<string, any>;
				assert.equal(rolling.metrics.total, 4);
				assert.equal(rolling.metrics.measured, 4);
				const rollingIds = new Set(
					rolling.runs.map((r: { id: string }) => r.id),
				);
				for (const included of [runA, runB, edgeIn, nowAt])
					assert.ok(rollingIds.has(included));
				assert.ok(!rollingIds.has(edgeOld));
				assert.ok(!rollingIds.has(old));
				assert.equal(rolling.consumption.runs.used, 2);
				assert.equal(rolling.monitoring.omissions.missed, 2);
				assert.equal(rolling.metrics.coverage, 0);

				const week = (await api.get(`${time.path}/overview?days=7`)) as Record<
					string,
					any
				>;
				assert.equal(week.metrics.total, 6);
				assert.equal(week.metrics.measured, 6);
				const weekIds = new Set(week.runs.map((r: { id: string }) => r.id));
				for (const included of [runA, runB, edgeIn, edgeOld, old, nowAt])
					assert.ok(weekIds.has(included));
				const days = Object.fromEntries(
					week.metrics.series.map(
						(s: { at: string; total: number; failed: number }) => [
							s.at.slice(0, 10),
							[s.total, s.failed],
						],
					),
				);
				assert.deepEqual(days, {
					"2026-03-10": [1, 0],
					"2026-03-11": [3, 0],
					"2026-03-12": [2, 0],
				});
				assert.equal(week.monitoring.omissions.missed, 4);
				assert.equal(week.metrics.coverage, 0);
				assert.equal(week.consumption.runs.used, 2);

				const future = await timeRun("2026-03-12T00:01:00.001Z");
				const afterFuture = (await api.get(
					`${time.path}/overview?days=1`,
				)) as Record<string, any>;
				assert.equal(afterFuture.metrics.total, 4);
				assert.ok(
					!afterFuture.runs.some((r: { id: string }) => r.id === future),
				);
				assert.ok(
					!afterFuture.monitoring.dimensions.runs.some(
						(r: { id: string }) => r.id === future,
					),
				);
				const weekAfterFuture = (await api.get(
					`${time.path}/overview?days=7`,
				)) as Record<string, any>;
				assert.equal(weekAfterFuture.metrics.total, 6);

				await setClock(db, "2026-04-01T00:01:00.000Z");
				const monthEdge = await timeRun("2026-03-02T00:01:00.000Z");
				const outside = await timeRun("2026-03-02T00:00:59.999Z");
				const april = await timeRun("2026-04-01T00:00:00.000Z");
				const month = await api.get(`${time.path}/overview?days=30`);
				const ids = new Set(month.runs.map((run: { id: string }) => run.id));
				assert.ok(ids.has(monthEdge));
				assert.ok(!ids.has(outside));
				assert.ok(ids.has(april));
				assert.equal(month.metrics.total, 9);
				assert.equal(month.consumption.runs.used, 1);
				await insertRun(db, {
					w: time.id,
					store: timeStore,
					journey: timeJourney,
					engine: "BROWSER",
					status: "QUEUED",
					queued: "2026-04-01T00:01:00.001Z",
				});
				const snapshot = await api.get(`${time.path}/overview?days=1`);
				assert.equal(snapshot.monitoring.queue.depth, 0);
				assert.equal(snapshot.monitoring.queue.oldest_ms, null);
				await setClock(db, "2026-04-01T00:01:00.001Z");
				const due = await api.get(`${time.path}/overview?days=1`);
				assert.equal(due.monitoring.queue.depth, 1);
				assert.equal(due.monitoring.queue.oldest_ms, 0);
			} finally {
				await setClock(db, T0);
			}
		},
	);
});
