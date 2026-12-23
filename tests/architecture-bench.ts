/**
 * Reproducible local architecture benchmark for the CUP review (task T2, specs S3 and S5).
 *
 * Everything runs against loopback-only scratch state: an ephemeral HTTP fixture, a fresh
 * embedded PostgreSQL cluster in a temporary directory, a local SMTP sink and the Playwright
 * Chromium already installed. No demo port (4319/4320/54391), no `.local`, no production
 * configuration, credentials or external traffic is used, and nothing is written to git.
 *
 * Assertions run before any timing sample, so a broken environment fails loudly instead of
 * producing a plausible-looking number. Every measurement is reported with its scope.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { createServer } from "node:http";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { SMTPServer } from "smtp-server";
import EmbeddedPostgres from "embedded-postgres";
import { steps as canonicalJourney } from "./store.ts";
import { Definition } from "../packages/contracts/index.ts";

const LIMIT = { diskBytes: 350 * 1024 * 1024, rows: 20_000 };

type PocStep = {
	action: string;
	value?: string;
	locator?: { by: string; value: string; name?: string };
};

/** The canonical seven-step checkout journey, reused so the PoC measures the same work. */
const journey = canonicalJourney as unknown as PocStep[];

/**
 * Hardening flags mirrored from packages/automation-engine/index.ts LAUNCH_ARGS because the
 * engine does not export them. The Chromium sandbox stays enabled; no --no-sandbox is passed.
 */
const POC_LAUNCH_ARGS = [
	"--disable-background-networking",
	"--disable-component-update",
	"--disable-default-apps",
	"--disable-extensions",
	"--disable-sync",
	"--disable-notifications",
	"--mute-audio",
	"--no-first-run",
	"--host-resolver-rules=MAP * ~NOTFOUND",
];

function log(fields: Record<string, unknown>) {
	console.log(JSON.stringify(fields));
}

/** Progress goes to stderr so a hang is locatable instead of silent. */
function stage(name: string) {
	process.stderr.write(`[bench] ${name}\n`);
}

function percentile(values: number[], p: number): number {
	if (values.length === 0) return 0;
	const sorted = [...values].sort((left, right) => left - right);
	const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
	return sorted[index] ?? 0;
}

function summary(values: number[]) {
	return {
		samples: values.length,
		p50: Math.round(percentile(values, 0.5)),
		p95: Math.round(percentile(values, 0.95)),
		max: Math.round(Math.max(...values, 0)),
	};
}

/** Sums RSS and CPU over this process tree, so Chromium descendants are included. */
function sampleTree() {
	const table = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,%cpu="], {
		encoding: "utf8",
	})
		.trim()
		.split("\n")
		.map((line) => line.trim().split(/\s+/).map(Number));
	const ids = new Set([process.pid]);
	let previous = 0;
	while (previous !== ids.size) {
		previous = ids.size;
		for (const [pid, parent] of table) {
			if (pid !== undefined && parent !== undefined && ids.has(parent)) ids.add(pid);
		}
	}
	let rss = 0;
	let cpu = 0;
	for (const [pid, , treeRss, treeCpu] of table) {
		if (pid === undefined || !ids.has(pid)) continue;
		rss += treeRss ?? 0;
		cpu += treeCpu ?? 0;
	}
	return { rss, cpu, processes: ids.size };
}

class Sampler {
	peakRss = 0;
	peakProcesses = 0;
	cpuSum = 0;
	samples = 0;
	private timer: NodeJS.Timeout;

	constructor(intervalMs = 100) {
		this.timer = setInterval(() => {
			const sample = sampleTree();
			this.peakRss = Math.max(this.peakRss, sample.rss);
			this.peakProcesses = Math.max(this.peakProcesses, sample.processes);
			this.cpuSum += sample.cpu;
			this.samples += 1;
		}, intervalMs).unref();
	}

	stop() {
		clearInterval(this.timer);
		return {
			peakRssKiB: this.peakRss,
			peakProcesses: this.peakProcesses,
			meanCpuPct: this.samples === 0 ? null : Math.round(this.cpuSum / this.samples),
			samples: this.samples,
		};
	}
}

async function freePort(): Promise<number> {
	const server = createNetServer();
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const { port } = server.address() as AddressInfo;
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}

/** Confirms a port refuses connections, used to prove Postgres really stopped. */
async function portClosed(port: number): Promise<boolean> {
	const server = createNetServer();
	try {
		server.listen(port, "127.0.0.1");
		await once(server, "listening");
		return true;
	} catch {
		return false;
	} finally {
		server.close();
	}
}

function locator(page: Page, step: PocStep) {
	const spec = step.locator;
	if (spec === undefined) throw Error(`step ${step.action} has no locator in the PoC journey`);
	switch (spec.by) {
		case "role":
			return page.getByRole(spec.value as Parameters<Page["getByRole"]>[0], spec.name === undefined ? undefined : { name: spec.name });
		case "text":
			return page.getByText(spec.value);
		case "label":
			return page.getByLabel(spec.value);
		case "placeholder":
			return page.getByPlaceholder(spec.value);
		case "testId":
			return page.getByTestId(spec.value);
		default:
			return page.locator(spec.value);
	}
}

/** Replays the canonical journey with the same context options the engine uses. */
async function replay(page: Page, base: string) {
	for (const step of journey) {
		if (step.action === "navigate") await page.goto(new URL(step.value ?? "/", base).href, { waitUntil: "load" });
		else if (step.action === "click") await locator(page, step).click({ timeout: 6000 });
		else if (step.action === "visible") await locator(page, step).waitFor({ state: "visible", timeout: 6000 });
		else throw Error(`PoC journey reuses no step of action ${step.action}`);
	}
	const start = performance.now();
	const png = await page.screenshot({ type: "png", animations: "disabled", caret: "hide", maskColor: "#FF00FF" });
	assert.ok(png.length > 1000);
	return { bytes: png.length, ms: performance.now() - start };
}

/**
 * Installs the same request interception shape the engine uses: the browser never resolves a
 * host, Node fetches over real loopback TCP and the response is fulfilled into the browser.
 * This keeps the hardening flag `--host-resolver-rules=MAP * ~NOTFOUND` meaningful, and the
 * page bytes match what the engine would deliver.
 */
async function installRoutes(context: BrowserContext, origin: string) {
	await context.route("**/*", async (route) => {
		const request = route.request();
		if (new URL(request.url()).origin !== origin || request.method() !== "GET")
			return route.abort("blockedbyclient");
		try {
			const response = await fetch(request.url(), {
				redirect: "error",
				method: request.method(),
				headers: { accept: request.headers().accept ?? "*/*" },
			});
			const body = Buffer.from(await response.arrayBuffer());
			await route.fulfill({
				status: response.status,
				headers: { "Content-Type": response.headers.get("content-type") ?? "text/html; charset=utf-8" },
				body,
			});
		} catch {
			await route.abort("failed").catch(() => {});
		}
	});
}

function contextOptions() {
	return {
		viewport: { width: 1280, height: 720 },
		timezoneId: "UTC",
		locale: "en-US",
		deviceScaleFactor: 1,
		serviceWorkers: "block" as const,
		colorScheme: "light" as const,
		reducedMotion: "reduce" as const,
	};
}

/** Loopback fixture that mirrors the controlled storefront pages, on an ephemeral port. */
async function pocFixture() {
	const token = randomBytes(16).toString("hex");
	const pages: Record<string, string> = {
		"/": '<h1>Catalog</h1><a href="/product">Backpack</a>',
		"/product":
			'<h1>Backpack</h1><p>In stock</p><button onclick="sessionStorage.cart=1;location.href=\'/cart\'">Add to cart</button>',
		"/cart": `<h1>Cart</h1><div></div><script>if(sessionStorage.cart)document.querySelector("div").innerHTML='Backpack × 1 <a href="/checkout">Checkout</a>'</script>`,
		"/checkout": '<h1>Test checkout</h1><label>Delivery address<input></label><button onclick="location.href=\'/complete\'">Test order</button>',
		"/complete": "Test complete",
	};
	const server = createServer((req, res) => {
		res.setHeader("Cache-Control", "no-store");
		if (req.url === "/.well-known/crp.txt") {
			res.end(token);
			return;
		}
		if (req.url === "/favicon.ico") {
			res.writeHead(204).end();
			return;
		}
		res.setHeader("Content-Type", "text/html; charset=utf-8");
		res.end(`<!doctype html><title>Bench fixture</title>${pages[req.url ?? "/"] ?? "Not found"}`);
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const { port } = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${port}`,
		close: () => {
			server.close();
			server.closeAllConnections();
		},
	};
}

/**
 * Compares the two acquisition strategies the engine could use under identical work:
 * one cold Chromium process per run (what the engine does today) versus one warm browser
 * whose context is disposable per run. Both replay the canonical journey against the same
 * loopback fixture, so only acquisition differs.
 */
async function browserPoc(rounds: number) {
	const artifactDir = await mkdtemp(join(tmpdir(), "crp-bench-shots-"));
	const fixture = await pocFixture();
	const results: Record<string, unknown>[] = [];
	const baseline = sampleTree().processes;
	const launch = () => chromium.launch({
		headless: true,
		chromiumSandbox: true,
		args: POC_LAUNCH_ARGS,
		timeout: 20_000,
		env: { PATH: process.env.PATH ?? "", TMPDIR: tmpdir(), HOME: artifactDir },
	});

	const acquire = async (cold: boolean, browser: Browser | undefined) => {
		if (cold) {
			const launched = await launch();
			const context = await launched.newContext(contextOptions());
			await installRoutes(context, fixture.url);
			const page = await context.newPage();
			return { browser: launched, context, page, ownsBrowser: true };
		}
		const owned = browser as Browser;
		const context = await owned.newContext(contextOptions());
		await installRoutes(context, fixture.url);
		const page = await context.newPage();
		return { browser: owned, context, page, ownsBrowser: false };
	};

	try {
		stage("browser: assertions");
		// Assertions first: one run of each strategy must really pass before any timing.
		const probe = await acquire(true, undefined);
		try {
			const { bytes } = await replay(probe.page, fixture.url);
			assert.ok(bytes > 1000, `cold PoC screenshot was only ${bytes} bytes`);
		} finally {
			await probe.context.close();
			await probe.browser.close();
		}

		const warmProbe = await launch();
		try {
			const probeContext = await warmProbe.newContext(contextOptions());
			await installRoutes(probeContext, fixture.url);
			const probePage = await probeContext.newPage();
			const { bytes } = await replay(probePage, fixture.url);
			assert.ok(bytes > 1000, `warm PoC screenshot was only ${bytes} bytes`);
			await probeContext.close();
			assert.ok(warmProbe.isConnected(), "warm browser died after a disposable context closed");
		} finally {
			await warmProbe.close();
		}

		for (const cold of [true, false]) {
			stage(cold ? "browser: cold process per run" : "browser: warm browser disposable context");
			const latencies: number[] = [];
			const acquireLatencies: number[] = [];
			const endToEnd: number[] = [];
			const bytesPerRun: { bytes: number; ms: number }[] = [];
			const sampler = new Sampler(80);
			const started = performance.now();
			let warm: Browser | undefined;
			try {
				if (!cold) warm = await launch();
				// One untimed warm-up run keeps JIT and disk cache effects out of the sample.
				const warmup = await acquire(cold, warm);
				try {
					await replay(warmup.page, fixture.url);
				} finally {
					await warmup.context.close();
					if (warmup.ownsBrowser) await warmup.browser.close();
				}
				for (let round = 0; round < rounds; round++) {
					// Acquisition is the difference between the strategies, so it is timed here
					// and not excluded: the clock starts before launch/newContext.
					const roundStart = performance.now();
					const run = await acquire(cold, warm);
					const acquiredAt = performance.now();
					try {
						const screenshot = await replay(run.page, fixture.url);
						const finishedAt = performance.now();
						bytesPerRun.push(screenshot);
						latencies.push(Math.round(finishedAt - acquiredAt));
						acquireLatencies.push(Math.round(acquiredAt - roundStart));
						endToEnd.push(Math.round(finishedAt - roundStart));
					} finally {
						await run.context.close();
						if (run.ownsBrowser) await run.browser.close();
					}
				}
			} finally {
				if (warm) await warm.close();
			}
			const elapsed = Math.round(performance.now() - started);
			const resources = sampler.stop();
			const afterClose = sampleTree().processes;
			const pngBytes = bytesPerRun.reduce((sum, item) => sum + item.bytes, 0);
			results.push({
				...resources,
				mode: cold ? "cold-process-per-run" : "warm-browser-disposable-context",
				rounds,
				elapsedMs: elapsed,
				acquireMs: summary(acquireLatencies),
				replayMs: summary(latencies),
				runMs: summary(endToEnd),
				screenshot: {
					totalBytes: pngBytes,
					meanBytes: Math.round(pngBytes / Math.max(1, bytesPerRun.length)),
					meanMs: Math.round(
						bytesPerRun.reduce((sum, item) => sum + item.ms, 0) / Math.max(1, bytesPerRun.length),
					),
				},
				processesAtStart: baseline,
				processesAfterRuns: afterClose,
				released: afterClose <= baseline,
			});
			// Resource release is an assertion, not an observation: leftover Chromium fails the run.
			assert.ok(
				afterClose <= baseline,
				`${cold ? "cold" : "warm"} runs left ${afterClose - baseline} process(es) behind`,
			);
		}
	} finally {
		fixture.close();
		await rm(artifactDir, { recursive: true, force: true });
	}
	return results;
}

/**
 * Isolated database and queue measurements.
 *
 * Measured through real code paths: `migrate()`, `enqueue()`, the worker `tick()` dispatch
 * step, `deliver()` against a local SMTP sink and `overview()` from the API layer. Steps whose
 * implementation is module-private in the worker (`claim()`, `persist()`) are reproduced as
 * SQL equivalents copied from apps/worker/loop.ts and labelled as such; their observable
 * invariants (global limit, per-workspace concurrency, single claim token, skip-locked losers)
 * are asserted, not assumed.
 */
async function databaseBench() {
	stage("database: entry");
	const root = await mkdtemp(join(tmpdir(), "crp-bench-pg-"));
	const password = randomBytes(24).toString("hex");
	const port = await freePort();
	const appPort = await freePort();
	const smtpPort = await freePort();
	const origin = `http://127.0.0.1:${appPort}`;
	const mail: string[] = [];
	const atSign = String.fromCharCode(64);
	const mailFrom = `CUP Bench <cup-bench${atSign}bench.invalid>`;
	const smtp = new SMTPServer({
		disabledCommands: ["STARTTLS", "AUTH"],
		onData(stream, _session, done) {
			let body = "";
			stream.on("data", (chunk: Buffer) => {
				body += chunk.toString("utf8");
			});
			stream.on("end", () => {
				mail.push(body.replace(/=\r?\n/g, "").replaceAll("=3D", "="));
				done();
			});
		},
	});
	stage("database: smtp listen");
	await new Promise<void>((resolve) => {
		smtp.listen(smtpPort, "127.0.0.1", () => resolve());
	});

	Object.assign(process.env, {
		NODE_ENV: "test",
		APP_URL: origin,
		DATABASE_URL: `postgres://postgres:${password}@127.0.0.1:${port}/postgres`,
		SMTP_URL: `smtp://127.0.0.1:${smtpPort}`,
		MAIL_FROM: mailFrom,
		DATA_KEY: randomBytes(32).toString("hex"),
		BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
		ARTIFACT_DIR: join(root, "shots"),
		S3_BUCKET: "",
		BROWSER_WS: "",
		CONCURRENCY: "2",
		CRP_STAGING_ORIGINS: "",
	});
	// The loopback plaintext fixture gate must stay closed: this run never reaches a store.
	delete process.env.CRP_TEST_STORE;

	const pg = new EmbeddedPostgres({
		databaseDir: join(root, "pg"),
		port,
		user: "postgres",
		password,
		persistent: true,
		authMethod: "scram-sha-256",
		postgresFlags: ["-h", "127.0.0.1", "-k", tmpdir()],
		onLog: () => {},
		onError: () => {},
	});

	stage("database: starting embedded PostgreSQL");
	await pg.initialise();
	await pg.start();

	stage("database: pg started, importing modules");
	const { db, tx } = await import("../packages/database/index.ts");
	const { migrate } = await import("../packages/database/migrate.ts");
	const { enqueue } = await import("../packages/database/queue.ts");
	const { overview } = await import("../apps/api/overview.ts");
	const { resolvePolicy } = await import("../packages/automation-engine/policy.ts");
	const loop = await import("../apps/worker/loop.ts");
	const alerts = await import("../apps/worker/alerts.ts");
	const storage = await import("../packages/database/storage.ts");
	const results: Record<string, unknown>[] = [];

	const scratchBytes = async (): Promise<number> => {
		let total = 0;
		const walk = async (dir: string): Promise<void> => {
			for (const entry of await readdir(dir, { withFileTypes: true })) {
				const path = join(dir, entry.name);
				if (entry.isDirectory()) await walk(path);
				else total += (await stat(path)).size;
			}
		};
		await walk(root);
		return total;
	};

	const processesAtEntry = sampleTree().processes;
	try {
		stage("database: migrate");
		await migrate();
		await migrate();

		/* ---- fixture rows through real catalogue-shaped SQL ---- */
		const workspace = (
			await db.query("insert into workspaces(name) values('Bench') returning id")
		).rows[0].id as string;
		const store = (
			await db.query(
				"insert into stores(workspace_id,name,url,timezone,environment,active) values($1,'Bench','https://bench.invalid','UTC','staging',true) returning id",
				[workspace],
			)
		).rows[0].id as string;
		await db.query(
			"insert into domains(store_id,origin,kind,verified_at) values($1,'https://bench.invalid','interaction',now())",
			[store],
		);
		const journey = (
			await db.query(
				"insert into journeys(workspace_id,store_id,name,description,active) values($1,$2,'Bench','',true) returning id",
				[workspace, store],
			)
		).rows[0].id as string;
		await db.query("insert into versions(journey_id,revision,definition) values($1,1,$2)", [
			journey,
			JSON.stringify({ version: 1, steps: [{ id: "home", action: "navigate", value: "/" }] }),
		]);

		/* ---- invariant: the plaintext loopback gate stays closed ---- */
		const snapshot = JSON.stringify({
			baseUrl: "https://bench.invalid",
			timezone: "UTC",
			environment: "staging",
			origins: ["https://bench.invalid"],
			assets: [],
		});
		const bareDefinition = Definition.parse({
			version: 1,
			steps: [{ id: "home", action: "navigate", value: "/" }],
		});
		const blockedPolicy = resolvePolicy(
			{
				definition: bareDefinition,
				baseUrl: "http://127.0.0.1:4319",
				timezone: "UTC",
				environment: "staging",
				origins: [],
				assets: [],
				secrets: {},
			},
			{
				nodeEnv: "test",
				testStore: false,
				stagingOrigins: new Set<string>(),
			},
		);
		assert.equal(blockedPolicy.ok, false, "engine accepted the loopback fixture without CRP_TEST_STORE");
		const blockedPlain = resolvePolicy(
			{
				definition: bareDefinition,
				baseUrl: "http://127.0.0.1:8080",
				timezone: "UTC",
				environment: "staging",
				origins: [],
				assets: [],
				secrets: {},
			},
			{ nodeEnv: "test", testStore: true, stagingOrigins: new Set<string>() },
		);
		assert.equal(blockedPlain.ok, false, "engine accepted an arbitrary plaintext origin");

		stage("database: real enqueue");
		/* ---- real enqueue() latency ---- */
		const enqueueLatencies: number[] = [];
		for (let index = 0; index < 12; index++) {
			const key = crypto.randomUUID();
			const start = performance.now();
			const row = await tx((c) => enqueue(c, workspace, journey, true, undefined, key));
			enqueueLatencies.push(performance.now() - start);
			assert.equal(typeof row.id, "string");
			// Queue rows are resolved so the measurement reflects a fresh insert, not a replay.
			await db.query("update executions set status='CANCELLED',finished_at=now() where id=$1", [row.id]);
		}
		results.push({
			engine: "real packages/database/queue.ts enqueue()",
			metric: "enqueue latency",
			latencyMs: summary(enqueueLatencies),
		});

		stage("database: real tick dispatch");
		/* ---- real tick() dispatch: a due schedule becomes one QUEUED execution ---- */
		// Two RUNNING executions on their own journeys keep the global budget (CONCURRENCY=2)
		// saturated, so tick() performs dispatch but claim() finds nothing to execute. The
		// target journey must stay free because one_live is unique per journey.
		const busyWorkspace = (
			await db.query("insert into workspaces(name,concurrency) values('Busy',4) returning id")
		).rows[0].id as string;
		const busyStore = (
			await db.query(
				"insert into stores(workspace_id,name,url,timezone,environment,active) values($1,'B','https://bench.invalid','UTC','staging',true) returning id",
				[busyWorkspace],
			)
		).rows[0].id as string;
		const blockers: string[] = [];
		for (let index = 0; index < 2; index++) {
			const busyJourney = (
				await db.query(
					"insert into journeys(workspace_id,store_id,name,description,active) values($1,$2,'B','',true) returning id",
					[busyWorkspace, busyStore],
				)
			).rows[0].id as string;
			await db.query("insert into versions(journey_id,revision,definition) values($1,1,$2)", [
				busyJourney,
				JSON.stringify({ version: 1, steps: [{ id: "home", action: "navigate", value: "/" }] }),
			]);
			blockers.push(
				(
					await db.query(
						`insert into executions(workspace_id,store_id,journey_id,revision,kind,device,snapshot,status,started_at,lease_until,claim)
             values($1,$2,$3,1,'MANUAL','desktop',$4,'RUNNING',now(),now()+interval '45 seconds',gen_random_uuid()) returning id`,
						[busyWorkspace, busyStore, busyJourney, snapshot],
					)
				).rows[0].id as string,
			);
		}
		await db.query("insert into schedules(journey_id,minutes,next_at) values($1,5,now()-interval '1 second')", [journey]);
		const dispatchLatencies: number[] = [];
		for (let index = 0; index < 5; index++) {
			await db.query("update schedules set next_at=now()-interval '1 second' where journey_id=$1", [journey]);
			const start = performance.now();
			await loop.tick();
			dispatchLatencies.push(performance.now() - start);
			const queued = await db.query(
				"select count(*)::int n from executions where journey_id=$1 and status='QUEUED'",
				[journey],
			);
			assert.equal(queued.rows[0].n, 1, "dispatch did not produce exactly one queued execution");
			const running = await db.query("select count(*)::int n from executions where status='RUNNING'");
			assert.equal(running.rows[0].n, 2, `claims exceeded CONCURRENCY=2 (saw ${running.rows[0].n})`);
			await db.query(
				"update executions set status='CANCELLED',finished_at=now(),claim=null,lease_until=null where status='QUEUED'",
			);
			await db.query("update executions set lease_until=now()+interval '45 seconds' where id=any($1::uuid[])", [
				blockers,
			]);
		}
		await db.query(
			"update executions set status='CANCELLED',finished_at=now(),claim=null,lease_until=null where id=any($1::uuid[])",
			[blockers],
		);
		await db.query("delete from schedules where journey_id=$1", [journey]);
		results.push({
			engine: "real apps/worker/loop.ts tick() dispatch",
			metric: "due schedule to queued execution",
			latencyMs: summary(dispatchLatencies),
		});

		stage("database: concurrent claim");
		/* ---- SQL equivalent of claim() under concurrent acquisition ---- */
		const CLAIM = `with candidate as (
      select e.id from executions e join workspaces w on w.id=e.workspace_id where e.status='QUEUED'
      and (select count(*) from executions where status='RUNNING')<$1
      and (select count(*) from executions where status='RUNNING' and workspace_id=w.id)<w.concurrency
      order by e.queued_at-case when kind='SCHEDULED' then interval '0' else interval '1 minute' end limit 1 for update of e skip locked)
      update executions e set status='RUNNING',started_at=now(),lease_until=now()+interval '45 seconds',claim=gen_random_uuid()
      from candidate where e.id=candidate.id returning e.id,e.claim`;
		// Ten workspaces with two journeys each, so both the global and per-workspace limits bite.
		const contenders: string[] = [];
		let ws = "";
		for (let index = 0; index < 20; index++) {
			if (index % 2 === 0)
				ws = (await db.query("insert into workspaces(name) values($1) returning id", [`C${index}`])).rows[0].id as string;
			const st = (
				await db.query(
					"insert into stores(workspace_id,name,url,timezone,environment,active) values($1,'S','https://bench.invalid','UTC','staging',true) returning id",
					[ws],
				)
			).rows[0].id as string;
			const jr = (
				await db.query(
					"insert into journeys(workspace_id,store_id,name,description,active) values($1,$2,'J','',true) returning id",
					[ws, st],
				)
			).rows[0].id as string;
			await db.query("insert into versions(journey_id,revision,definition) values($1,1,$2)", [
				jr,
				JSON.stringify({ version: 1, steps: [{ id: "home", action: "navigate", value: "/" }] }),
			]);
			const exec = (
				await db.query(
					`insert into executions(workspace_id,store_id,journey_id,revision,kind,device,snapshot,queued_at)
           values($1,$2,$3,1,'MANUAL','desktop',$4,now()-interval '2 minutes') returning id`,
					[ws, st, jr, JSON.stringify({ baseUrl: "https://bench.invalid", timezone: "UTC", environment: "staging", origins: ["https://bench.invalid"], assets: [] })],
				)
			).rows[0].id as string;
			contenders.push(exec);
		}
		let claimRounds = 0;
		const claimLatencies: number[] = [];
		for (let round = 0; round < 4; round++) {
			await db.query("update executions set status='QUEUED',claim=null,started_at=null where id=any($1::uuid[])", [contenders]);
			const start = performance.now();
			// claim() takes pg_advisory_xact_lock(71001) before reading the budget; without it the
			// global-limit subquery races and would over-claim. Copied verbatim from loop.ts.
			const claimed = await Promise.all(
				Array.from({ length: 8 }, () =>
					tx(async (c) => {
						await c.query("select pg_advisory_xact_lock(71001)");
						return (await c.query(CLAIM, [2])).rows;
					}),
				),
			);
			claimLatencies.push(performance.now() - start);
			const flat = claimed.flat();
			const tokens = new Set(flat.map((row) => row.claim as string));
			const ids = flat.map((row) => row.id as string);
			assert.equal(tokens.size, flat.length, "two concurrent claims produced the same claim token");
			assert.equal(new Set(ids).size, ids.length, "one execution was claimed twice");
			assert.equal(flat.length, 2, "expected exactly two winners");
			const perWorkspace = await db.query(
				"select workspace_id,count(*)::int n from executions where status='RUNNING' group by 1",
			);
			for (const row of perWorkspace.rows) assert.equal(row.n, 1, "workspace concurrency exceeded");
			const running = await db.query("select count(*)::int n from executions where status='RUNNING'");
			assert.equal(running.rows[0].n, flat.length, "RUNNING row count drifted from claims returned");
			claimRounds += flat.length;
			await db.query("update executions set status='CANCELLED',finished_at=now(),claim=null where status='RUNNING'");
		}
		assert.ok(claimRounds > 0, "concurrent claims never acquired a run");
		results.push({
			engine: "SQL equivalent of apps/worker/loop.ts claim()",
			metric: "concurrent claim (8 contenders, limit 2)",
			latencyMs: summary(claimLatencies),
			claimsObserved: claimRounds,
		});

		stage("database: completion persistence");
		/* ---- SQL equivalent of persist(): completion writes in one transaction ---- */
		const persistLatencies: number[] = [];
		const png = randomBytes(34_560);
		for (let index = 0; index < 12; index++) {
			const row = (
				await db.query(
					`insert into executions(workspace_id,store_id,journey_id,revision,kind,device,snapshot,status,started_at,lease_until,claim)
           values($1,$2,$3,1,'MANUAL','desktop',$4,'RUNNING',now()-interval '2 seconds',now()+interval '45 seconds',gen_random_uuid()) returning id,claim`,
					[workspace, store, journey, JSON.stringify({ baseUrl: "https://bench.invalid", timezone: "UTC", environment: "staging", origins: ["https://bench.invalid"], assets: [] })],
				)
			).rows[0];
			const start = performance.now();
			await tx(async (c) => {
				await c.query("insert into usage(run_id,workspace_id,queue_ms) values($1,$2,$3)", [row.id, workspace, 12]);
				const artifact = crypto.randomUUID();
				await storage.put(artifact, png);
				await c.query("insert into artifacts values($1,$2,$3,$4,$5,now()+interval '3 days')", [
					artifact,
					row.id,
					"shot",
					1,
					png.length,
				]);
				await c.query("insert into attempts values($1,$2,$3,$4,$5,$6,$7)", [
					row.id,
					1,
					"PASSED",
					900,
					null,
					JSON.stringify([{ id: "home", durationMs: 900, status: "passed" }]),
					JSON.stringify(["step=home status=passed"]),
				]);
				await c.query("update usage set browser_ms=browser_ms+$2,bytes=bytes+$3,captures=captures+1 where run_id=$1", [
					row.id,
					900,
					png.length,
				]);
				await c.query(
					`update executions set status='PASSED',finished_at=clock_timestamp(),duration_ms=900,claim=null,lease_until=null where id=$1`,
					[row.id],
				);
			});
			persistLatencies.push(performance.now() - start);
		}
		const persisted = await db.query(
			"select count(*)::int attempts from attempts a join executions e on e.id=a.run_id where e.workspace_id=$1",
			[workspace],
		);
		assert.ok(persisted.rows[0].attempts >= 12, "completion writes did not persist attempts");
		results.push({
			engine: "SQL equivalent of apps/worker/loop.ts persist()",
			metric: "completion persistence (usage, artifact, attempt, status)",
			latencyMs: summary(persistLatencies),
		});

		stage("database: notification delivery");
		/* ---- real deliver() against a local SMTP sink ---- */
		const channel = (
			await db.query(
				"insert into channels(workspace_id,kind,target) values($1,'SMTP',$2) returning id",
				[workspace, `alerts${atSign}bench.invalid`],
			)
		).rows[0].id as string;
		const deliveryLatencies: number[] = [];
		for (let index = 0; index < 5; index++) {
			await db.query(
				"insert into deliveries(channel_id,kind,body,dedupe) values($1,'OPEN','incident', $2)",
				[channel, `bench:${index}`],
			);
			mail.length = 0;
			const start = performance.now();
			await alerts.deliver();
			deliveryLatencies.push(performance.now() - start);
			assert.equal(mail.length, 1, "the local SMTP sink did not receive exactly one notification");
			assert.match(mail[0] ?? "", /OPEN/, "delivered body lost its incident kind");
			const sent = await db.query("select status from deliveries where channel_id=$1 and dedupe=$2", [
				channel,
				`bench:${index}`,
			]);
			assert.equal(sent.rows[0].status, "SENT", "delivery status was not persisted as SENT");
		}
		results.push({
			engine: "real apps/worker/alerts.ts deliver() with local SMTP",
			metric: "notification processing",
			latencyMs: summary(deliveryLatencies),
		});

		stage("database: table growth");
		/* ---- table growth: real overview() query latency and WAL ---- */
		const growth: Record<string, unknown>[] = [];
		let inserted = 0;
		let previousWal = (await db.query("select pg_current_wal_lsn()::text lsn")).rows[0].lsn as string;
		for (const target of [1_000, 5_000, LIMIT.rows]) {
			const batch = target - inserted;
			await db.query(
				`insert into executions(workspace_id,store_id,journey_id,revision,kind,device,snapshot,status,queued_at,started_at,finished_at,duration_ms,error)
         select $1,$2,$3,1,'SCHEDULED','desktop',$4,
           case when s%10=0 then 'FAILED' else 'PASSED' end,
           now()-((s%1440)||' minutes')::interval,now()-((s%1440)||' minutes')::interval+interval '2 seconds',
           now()-((s%1440)||' minutes')::interval+interval '3 seconds',1200,
           case when s%10=0 then 'ASSERTION_FAILED' else null end
         from generate_series(1,$5) s`,
				[workspace, store, journey, snapshot, batch],
			);
			await db.query(
				`insert into usage(run_id,workspace_id,browser_ms,queue_ms,bytes,captures)
         select id,workspace_id,1200,40,3456,1 from executions where workspace_id=$1 and not exists(select 1 from usage u where u.run_id=executions.id)`,
				[workspace],
			);
			inserted = target;
			const latency: number[] = [];
			for (let index = 0; index < 15; index++) {
				const start = performance.now();
				await tx(async (c) => {
					await overview(c, workspace, { days: 30 }, "OWNER");
				});
				latency.push(performance.now() - start);
			}
			const currentWal = (await db.query("select pg_current_wal_lsn()::text lsn")).rows[0].lsn as string;
			const wal = await db.query("select pg_wal_lsn_diff($1::pg_lsn,$2::pg_lsn)::bigint bytes", [
				currentWal,
				previousWal,
			]);
			const heap = await db.query(
				"select pg_database_size(current_database())::bigint bytes, (select count(*)::int from executions) executions",
			);
			growth.push({
				rows: target,
				queryMs: summary(latency),
				walBytes: Number(wal.rows[0].bytes),
				databaseBytes: Number(heap.rows[0].bytes),
				executions: heap.rows[0].executions,
			});
			previousWal = currentWal;
		}
		results.push({ engine: "real apps/api/overview.ts overview()", metric: "query latency vs table growth", growth });

		const disk = await scratchBytes();
		assert.ok(
			disk < LIMIT.diskBytes,
			`scratch state used ${(disk / 1024 / 1024).toFixed(1)} MiB, above the ${LIMIT.diskBytes / 1024 / 1024} MiB ceiling`,
		);
		results.push({ metric: "scratch footprint", bytes: disk, limitBytes: LIMIT.diskBytes });
	} finally {
		stage("database: stopping");
		await db.end().catch(() => {});
		await pg.stop().catch(() => {});
		const closed = await portClosed(port);
		assert.equal(closed, true, "PostgreSQL port stayed open after stop()");
		smtp.close();
		await rm(root, { recursive: true, force: true });
		// Release is asserted, not observed: a leaked postgres process fails the run.
		const processesAfter = sampleTree().processes;
		results.push({
			metric: "processes released after database teardown",
			before: processesAtEntry,
			after: processesAfter,
			released: processesAfter <= processesAtEntry,
		});
		assert.ok(
			processesAfter <= processesAtEntry,
			`database teardown left ${processesAfter - processesAtEntry} process(es) behind`,
		);
	}

	return results;
}

/** Entry point: environment banner, then both halves of the benchmark. */
const require = createRequire(import.meta.url);
const results = {
	platform: process.platform,
	arch: process.arch,
	node: process.version,
	cores: availableParallelism(),
	playwright: (require("playwright/package.json") as { version: string }).version,
	fixture: "loopback ephemeral ports",
} as Record<string, unknown>;

results.browser = await browserPoc(6);
results.database = await databaseBench();

log({ event: "architecture-bench", ...results });
