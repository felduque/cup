import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = fileURLToPath(
	new URL("../infra/scripts/capacity.mjs", import.meta.url),
);

function run(args = [], env = {}) {
	const out = spawnSync(process.execPath, [script, ...args], {
		cwd: root,
		encoding: "utf8",
		env: { ...process.env, ...env },
	});
	return {
		status: out.status,
		stdout: out.stdout,
		stderr: out.stderr,
		json() {
			return JSON.parse(out.stdout);
		},
	};
}

function usageFailure(args) {
	const r = run(args);
	assert.equal(r.status, 2, `expected usage failure for ${args.join(" ")}`);
	assert.equal(
		r.stdout,
		"",
		"a rejected invocation must not print a partial model",
	);
	assert.match(
		r.stderr,
		/\S/,
		"a rejected invocation must explain itself on stderr",
	);
	return r;
}

const close = (actual, expected, message) =>
	assert.ok(
		Math.abs(actual - expected) < 1e-9,
		`${message}: expected ${expected}, received ${actual}`,
	);

// Published figures are rounded, so compare at the published precision.
const closeRounded = (actual, expected, message, digits = 6) => {
	const factor = 10 ** digits;
	assert.ok(
		Math.abs(Math.round(actual * factor) - Math.round(expected * factor)) <= 1,
		`${message}: expected ${expected} (rounded to ${digits}), received ${actual}`,
	);
};

const round = (value, digits) => {
	const factor = 10 ** digits;
	return Math.round((value + Number.EPSILON) * factor) / factor;
};

const SINGLE = [
	"--stores",
	"1",
	"--journeys",
	"1",
	"--interval",
	"15m",
	"--duration",
	"10s",
	"--failure-rate",
	"0%",
	"--retries",
	"0",
	"--manual-per-journey-day",
	"0",
];

test("help documents usage, the grid, scenarios and every parameter family", () => {
	const r = run(["--help"]);
	assert.equal(r.status, 0);
	assert.equal(r.stderr, "");
	for (const text of [
		"capacity",
		"--stores",
		"--journeys",
		"--interval",
		"--duration",
		"--failure-rate",
		"--retries",
		"--peak-multiplier",
		"--manual-per-journey-day",
		"--headroom",
		"--format",
		"--compute-cost",
		"--fixed-cost",
		"--storage-cost",
		"--transfer-cost",
		"--browser-bytes",
		"--max-bytes",
		"per 1000 executions",
		"theoretical",
	]) {
		assert.ok(r.stdout.includes(text), `help must document ${text}`);
	}
});

test("rejects unknown options, malformed values and unsupported units without printing a model", () => {
	usageFailure(["--nope"]);
	usageFailure(["--stores", "abc"]);
	usageFailure(["--stores", "0"]);
	usageFailure(["--stores", "-3"]);
	usageFailure(["--journeys", "2.5"]);
	usageFailure(["--interval", "0m"]);
	usageFailure(["--interval", "seven"]);
	usageFailure(["--duration", "-5s"]);
	usageFailure(["--duration", "10 parsecs"]);
	usageFailure(["--failure-rate", "banana"]);
	usageFailure(["--failure-rate", "140%"]);
	usageFailure(["--retries", "-1"]);
	usageFailure(["--headroom", "0"]);
	usageFailure(["--compute-cost", "cheap"]);
	usageFailure(["--capture-bytes", "12XB"]);
	usageFailure(["--browser-bytes", "12XB"]);
	usageFailure(["--format", "xml"]);
});

test("normalises units and echoes the resolved assumptions", () => {
	const r = run([
		"--summary",
		"--duration",
		"10s",
		"--interval",
		"15m",
		"--capture-bytes",
		"120KB",
		"--failure-rate",
		"2%",
		"--compute-cost",
		"$0.04",
		"--ram-per-worker",
		"1.5GB",
		"--history-retention",
		"90d",
	]);
	assert.equal(r.status, 0, r.stderr);
	const out = r.json();
	assert.equal(out.assumptions.durationSeconds.value, 10);
	assert.equal(out.assumptions.intervalMinutes.value, 15);
	assert.equal(out.assumptions.captureBytes.value, 120000);
	close(out.assumptions.failureRate.value, 0.02, "failure rate");
	assert.equal(out.assumptions.computeCostPerVcpuHour.value, 0.04);
	assert.equal(out.assumptions.ramPerWorkerMB.value, 1500);
	assert.equal(out.assumptions.historyRetentionDays.value, 90);
});

test("the whole grid covers 6 store sizes x 3 journey counts x 4 intervals x 4 durations", () => {
	const r = run();
	assert.equal(r.status, 0, r.stderr);
	const out = r.json();
	assert.equal(
		out.rows.length,
		864,
		"288 grid cells per scenario, three scenarios",
	);
	assert.deepEqual(
		[...new Set(out.rows.map((x) => x.scenario))],
		["baseline", "degraded", "burst"],
	);
	assert.deepEqual(
		[...new Set(out.rows.map((x) => x.stores))],
		[10, 100, 500, 1000, 5000, 10000],
	);
	assert.deepEqual(
		[...new Set(out.rows.map((x) => x.journeysPerStore))],
		[1, 5, 10],
	);
	assert.deepEqual(
		[...new Set(out.rows.map((x) => x.intervalMinutes))],
		[5, 15, 30, 60],
	);
	assert.deepEqual(
		[...new Set(out.rows.map((x) => x.durationSeconds))],
		[5, 10, 20, 45],
	);
	for (const row of out.rows) {
		for (const key of [
			"stores",
			"journeysPerStore",
			"intervalMinutes",
			"durationSeconds",
			"logicalRunsPerDay",
			"logicalRunsPerMonth",
			"logicalExecutionsPerSecond",
			"attemptsPerDay",
			"attemptsPerMonth",
			"attemptExecutionsPerSecond",
			"attemptsPerRun",
			"meanConcurrency",
			"meanSlotConcurrency",
			"peakConcurrency",
			"provisionedConcurrency",
			"workers",
			"vcpu",
			"ramMB",
			"cpuHoursPerMonth",
			"dbOpsPerDay",
			"dbGrowthBytes",
			"evidenceRetainedBytes",
			"transferBytesPerMonth",
			"browserTrafficBytesPerMonth",
			"costPerClientUsd",
			"costPerClientPerStoreUsd",
		]) {
			assert.ok(
				Number.isFinite(row[key]),
				`${key} missing on ${JSON.stringify(row)}`,
			);
		}
		assert.ok(Number.isFinite(row.costUsd.total));
		assert.ok(Number.isFinite(row.perThousandUsd.total));
		assert.ok(row.peakConcurrency >= row.meanSlotConcurrency);
		assert.ok(row.provisionedConcurrency >= row.peakConcurrency);
		assert.ok(row.workers >= 1);
		assert.ok(row.attemptsPerDay >= row.logicalRunsPerDay);
		assert.ok(row.costUsd.total > 0);
	}
});

test("a single case reproduces the documented arithmetic exactly", () => {
	const r = run(SINGLE);
	assert.equal(r.status, 0, r.stderr);
	const out = r.json();
	assert.equal(out.rows.length, 3, "one grid cell across the three scenarios");
	const row = out.rows.find((x) => x.scenario === "baseline");

	assert.equal(row.logicalRunsPerDay, 96);
	assert.equal(row.logicalRunsPerMonth, 2880);
	assert.equal(row.attemptsPerDay, 96);
	assert.equal(row.attemptsPerRun, 1);
	closeRounded(row.logicalExecutionsPerSecond, 96 / 86400, "logical EPS");
	closeRounded(row.attemptExecutionsPerSecond, 96 / 86400, "attempt EPS");

	// Browser concurrency counts attempt seconds; slot concurrency adds the 1 s loop sleep.
	closeRounded(
		row.meanConcurrency,
		(96 * 10) / 86400,
		"mean browser concurrency",
	);
	closeRounded(
		row.meanSlotConcurrency,
		(96 * 10 + 96 * 1) / 86400,
		"mean slot concurrency",
	);
	closeRounded(row.peakConcurrency, 2 * ((96 * 11) / 86400), "peak");
	closeRounded(
		row.provisionedConcurrency,
		1.3 * 2 * ((96 * 11) / 86400),
		"provisioned",
	);
	assert.equal(row.workers, 1);

	// Whole workers, not fractional vCPU, and a 720 hour month.
	assert.equal(row.vcpu, row.workers);
	assert.equal(row.ramMB, row.workers * 1024);
	assert.equal(row.cpuHoursPerMonth, row.workers * 720);
	assert.equal(row.costUsd.compute, 1 * 720 * 0.04);
	assert.equal(row.costUsd.fixed, 1 * 12);

	// Four run statements, six attempt statements and one lease pulse per attempt second.
	assert.equal(row.dbOpsPerDay, 96 * 4 + 96 * 6 + 96 * 10 * 1);
	// 900 B history metadata is database growth, never PNG evidence or transfer.
	assert.equal(row.dbGrowthBytes, 96 * 1 * 2048 * 90 + 96 * 900 * 90);

	const retainedDays = 3;
	assert.equal(row.evidenceRetainedBytes, 96 * 5 * 120000 * retainedDays);
	assert.equal(row.evidenceWithinBudget, false, "reported, not enforced");
	// Browser traffic is reported separately as unbilled ingress.
	assert.equal(row.browserTrafficBytesPerMonth, 2880 * 2000000);
	assert.equal(row.transferBytesPerMonth, row.evidenceRetainedBytes * 0.2);

	const storage = round((row.evidenceRetainedBytes / 1e9) * 0.023, 2);
	const transfer = round((row.transferBytesPerMonth / 1e9) * 0.09, 2);
	assert.equal(row.costUsd.storage, storage);
	assert.equal(row.costUsd.transfer, transfer);
	assert.equal(
		row.costUsd.total,
		round(
			row.costUsd.compute +
				row.costUsd.fixed +
				row.costUsd.storage +
				row.costUsd.transfer,
			2,
		),
	);
});

test("cost per 1000 executions divides by logical executions, never by customers", () => {
	const out = run(SINGLE).json();
	const row = out.rows.find((x) => x.scenario === "baseline");
	for (const key of ["compute", "fixed", "storage", "transfer", "total"]) {
		assert.equal(
			row.perThousandUsd[key],
			round((1000 * row.costUsd[key]) / row.logicalRunsPerMonth, 4),
			`per-1000-executions ${key}`,
		);
	}
	// The distinction is material: a customer is far cheaper than 1000 executions here.
	assert.ok(
		row.perThousandUsd.total < row.costUsd.total,
		"one customer runs 2880 executions, so 1000 executions cost less than one customer",
	);
});

test("per-client cost is the row total, with an explicit per-store allocation", () => {
	const out = run(["--stores", "100", "--journeys", "5"]).json();
	const row = out.rows[0];
	assert.equal(row.costPerClientUsd, row.costUsd.total);
	assert.equal(row.costPerClientPerStoreUsd, round(row.costUsd.total / 100, 4));
});

test("retries raise mean browser concurrency, not just attempts", () => {
	const noRetry = run([
		...SINGLE.slice(0, 8),
		"--failure-rate",
		"50%",
		"--retries",
		"0",
	])
		.json()
		.rows.find((x) => x.scenario === "baseline");
	const retried = run([
		...SINGLE.slice(0, 8),
		"--failure-rate",
		"50%",
		"--retries",
		"2",
	])
		.json()
		.rows.find((x) => x.scenario === "baseline");
	assert.equal(noRetry.logicalRunsPerDay, retried.logicalRunsPerDay);
	assert.ok(retried.attemptsPerDay > noRetry.attemptsPerDay);
	assert.ok(
		retried.meanConcurrency > noRetry.meanConcurrency,
		"mean browser concurrency must include retried attempt time",
	);
	closeRounded(
		retried.meanConcurrency,
		(retried.attemptsPerDay * 10) / 86400,
		"mean browser concurrency tracks attempts",
	);
});

test("attempts multiply by the geometric series of failure probabilities", () => {
	const row = run([
		"--stores",
		"10",
		"--journeys",
		"1",
		"--interval",
		"60m",
		"--duration",
		"10s",
		"--failure-rate",
		"50%",
		"--retries",
		"2",
		"--manual-per-journey-day",
		"0",
	]).json().rows[0];
	assert.equal(row.logicalRunsPerDay, 240);
	close(row.attemptsPerDay, 240 * (1 + 0.5 + 0.25), "attempts with retries");
	// 420 attempts: 210 successes retained 3 days and 210 failures retained 14.
	assert.equal(row.evidenceRetainedBytes, 210 * (3 + 14) * 600000);
	assert.equal(row.transferBytesPerMonth, 428400000);
});

test("differential retention keeps failed evidence longer than successful evidence", () => {
	const base = [
		"--stores",
		"100",
		"--journeys",
		"5",
		"--interval",
		"15m",
		"--duration",
		"10s",
		"--retries",
		"0",
		"--manual-per-journey-day",
		"0",
	];
	const allPass = run([...base, "--failure-rate", "0%"]).json().rows[0];
	const allFail = run([...base, "--failure-rate", "100%"]).json().rows[0];
	assert.equal(allPass.logicalRunsPerDay, allFail.logicalRunsPerDay);
	assert.ok(
		allFail.evidenceRetainedBytes === allPass.evidenceRetainedBytes * (14 / 3),
		"retention is weighted by the attempt failure probability",
	);
});

test("costs are additive and the compute line dominates the fixed fee", () => {
	const out = run([
		"--stores",
		"500",
		"--journeys",
		"5",
		"--interval",
		"15m",
		"--duration",
		"10s",
	]).json();
	const row = out.rows[0];
	const sum = round(
		row.costUsd.compute +
			row.costUsd.fixed +
			row.costUsd.storage +
			row.costUsd.transfer,
		2,
	);
	assert.equal(row.costUsd.total, sum);
	// Whole workers at 720 h x 0.04 USD exceed the 12 USD instance fee per worker.
	assert.ok(
		row.costUsd.compute > row.costUsd.fixed,
		"compute, not the fixed fee, is the majority line",
	);
	assert.equal(row.workers, Math.max(1, Math.ceil(row.provisionedConcurrency)));
});

test("separates theoretical, hypothesis and measured assumptions", () => {
	const out = run(["--summary"]).json();
	const basis = new Set(
		Object.values(out.assumptions)
			.map((x) => (typeof x === "object" && x ? x.basis : undefined))
			.filter(Boolean),
	);
	for (const value of basis) {
		assert.ok(
			["measured", "hypothesis", "theoretical", "derived"].includes(value),
			`unexpected basis ${value}`,
		);
	}
	assert.equal(out.assumptions.peakMultiplier.basis, "hypothesis");
	assert.equal(out.assumptions.computeCostPerVcpuHour.basis, "hypothesis");
	assert.equal(out.assumptions.browserBytesPerAttempt.basis, "hypothesis");
	assert.deepEqual(out.measured, []);
	assert.match(out.measurementNote, /no real workload|not measured/i);
});

test("the six-row default cost table uses 5 journeys, 15 minutes and 10 seconds", () => {
	const out = run(["--summary"]).json();
	assert.equal(out.defaultTable.length, 6);
	assert.deepEqual(
		out.defaultTable.map((x) => x.stores),
		[10, 100, 500, 1000, 5000, 10000],
	);
	for (const row of out.defaultTable) {
		assert.equal(row.journeysPerStore, 5);
		assert.equal(row.intervalMinutes, 15);
		assert.equal(row.durationSeconds, 10);
		assert.ok(row.costUsd.total > 0);
	}
	assert.ok(
		out.defaultTable.every(
			(x, i, all) => i === 0 || x.costUsd.total >= all[i - 1].costUsd.total,
		),
		"cost must not decrease as stores grow",
	);
});

test("table and csv formats render the same rows as json", () => {
	const table = run(["--format", "table", "--stores", "10", "--journeys", "1"]);
	assert.equal(table.status, 0, table.stderr);
	const tableRows = table.stdout.trim().split("\n");
	assert.equal(
		tableRows.length,
		1 + 48,
		"header plus three scenarios x four intervals x four durations",
	);
	assert.match(tableRows[0], /scenario.*stores.*workers.*cost/i);

	const csv = run(["--format", "csv"]);
	assert.equal(csv.status, 0, csv.stderr);
	const csvRows = csv.stdout.trim().split("\n");
	assert.equal(csvRows.length, 1 + 864);
	assert.equal(csvRows[0].split(",")[0], "scenario");
});

test("--scenario selects one named stress bundle and its overrides win only where the caller stays silent", () => {
	const degraded = run([
		"--scenario",
		"degraded",
		"--stores",
		"10",
		"--journeys",
		"1",
		"--interval",
		"15m",
		"--duration",
		"10s",
	]).json();
	assert.equal(
		degraded.rows.length,
		1,
		"narrowed axes leave one cell for the selected scenario",
	);
	assert.equal(degraded.scenarios.length, 1);
	assert.equal(degraded.scenarios[0].name, "degraded");
	assert.equal(degraded.rows[0].scenario, "degraded");
	assert.equal(
		degraded.rows[0].attemptsPerRun > 1,
		true,
		"degraded retries raise attempts",
	);

	const explicit = run([
		"--scenario",
		"degraded",
		"--stores",
		"10",
		"--journeys",
		"1",
		"--interval",
		"15m",
		"--duration",
		"10s",
		"--retries",
		"0",
		"--failure-rate",
		"0%",
	]).json();
	assert.equal(
		explicit.rows[0].attemptsPerRun,
		1,
		"explicit knobs override the bundle",
	);

	const burst = run([
		"--scenario",
		"burst",
		"--stores",
		"10",
		"--journeys",
		"1",
		"--interval",
		"15m",
		"--duration",
		"10s",
	]).json();
	const baseline = run([
		"--scenario",
		"baseline",
		"--stores",
		"10",
		"--journeys",
		"1",
		"--interval",
		"15m",
		"--duration",
		"10s",
	]).json();
	assert.ok(
		burst.rows[0].peakConcurrency > baseline.rows[0].peakConcurrency * 1.5,
	);
	assert.ok(
		burst.rows[0].provisionedConcurrency / burst.rows[0].peakConcurrency >
			baseline.rows[0].provisionedConcurrency /
				baseline.rows[0].peakConcurrency,
		"burst provisions more headroom per unit of peak",
	);
	usageFailure(["--scenario", "apocalyptic"]);
});

test("the default table follows the selected scenario instead of silently using baseline knobs", () => {
	const baseline = run(["--summary"]).json().defaultTable[0];
	const degraded = run(["--summary", "--scenario", "degraded"]).json()
		.defaultTable[0];
	assert.equal(baseline.scenario, "baseline");
	assert.equal(degraded.scenario, "degraded");
	assert.ok(
		degraded.attemptsPerDay > baseline.attemptsPerDay,
		"degraded retries must appear in the default table",
	);
	assert.equal(degraded.logicalRunsPerDay, baseline.logicalRunsPerDay);
});

test("a closed downstream pipe ends output quietly instead of crashing", () => {
	const piped = spawnSync(
		"sh",
		["-c", `node "${script}" --format csv | head -2`],
		{ cwd: root, encoding: "utf8" },
	);
	assert.equal(piped.status, 0, piped.stderr);
	assert.equal(
		piped.stderr,
		"",
		"an early pipe close must not print an EPIPE trace",
	);
	assert.equal(piped.stdout.trim().split("\n").length, 2);
});

test("summary bounds output and json output is deterministic", () => {
	const a = run(["--summary"]);
	const b = run(["--summary"]);
	assert.equal(a.status, 0);
	assert.equal(a.stdout, b.stdout);
	assert.equal(a.json().rowCount, 864);
	assert.ok(a.stdout.length < 9000, "summary stays small");

	const full = run([]);
	const fullAgain = run([]);
	assert.equal(full.status, 0);
	assert.equal(full.stdout, fullAgain.stdout);
});

test("peak multiplier, headroom and manual runs are configurable knobs with visible effects", () => {
	const flat = run([
		"--stores",
		"100",
		"--journeys",
		"1",
		"--interval",
		"60m",
		"--duration",
		"10s",
		"--peak-multiplier",
		"1",
		"--headroom",
		"1",
		"--manual-per-journey-day",
		"0",
		"--failure-rate",
		"0%",
		"--retries",
		"0",
	]).json().rows[0];
	const spiky = run([
		"--stores",
		"100",
		"--journeys",
		"1",
		"--interval",
		"60m",
		"--duration",
		"10s",
		"--peak-multiplier",
		"3",
		"--headroom",
		"2",
		"--manual-per-journey-day",
		"10",
		"--failure-rate",
		"0%",
		"--retries",
		"0",
	]).json().rows[0];
	closeRounded(
		spiky.meanConcurrency / flat.meanConcurrency,
		spiky.logicalRunsPerDay / flat.logicalRunsPerDay,
		"mean browser concurrency tracks logical runs",
	);
	assert.ok(spiky.peakConcurrency > flat.peakConcurrency * 3 - 1e-9);
	assert.ok(spiky.workers > flat.workers);
});

// PRESERVE: the calculator's baselines must keep matching the repository defaults
// they were derived from, so drift in the schema or contract is caught here.
test("baselines stay aligned with the repository retention and quota defaults", () => {
	const sql = readFileSync(
		fileURLToPath(new URL("../packages/database/001.sql", import.meta.url)),
		"utf8",
	);
	const maxBytes = /max_bytes bigint NOT NULL DEFAULT (\d+)/.exec(sql);
	assert.ok(maxBytes, "workspace max_bytes default must remain readable");
	const out = run(["--summary"]).json();
	assert.equal(out.assumptions.maxBytes.value, Number(maxBytes[1]));
	assert.equal(out.assumptions.maxBytes.basis, "theoretical");

	// The lease is renewed once per second and expires after 45 seconds.
	const loop = readFileSync(
		fileURLToPath(new URL("../apps/worker/loop.ts", import.meta.url)),
		"utf8",
	);
	assert.match(
		loop,
		/interval '45 seconds'/,
		"claim lease must stay 45 seconds",
	);
	assert.match(loop, /\}, 1000\);/, "lease pulse interval must stay 1000 ms");
	assert.match(
		loop,
		/make_interval\(days=>\$1\)/,
		"history retention must stay parameterised",
	);
	// The tick loop sleeps one second per logical run, so provisioning must count it.
	// The role split moved that poll into the execution runtime; the calculator's
	// one-second legacy assumption stays the baseline until capacity is remeasured.
	const runtime = readFileSync(
		fileURLToPath(new URL("../apps/worker/runtime.ts", import.meta.url)),
		"utf8",
	);
	assert.match(
		runtime,
		/number\("EXECUTION_POLL_MS", 1000/,
		"execution poll must stay 1000 ms",
	);
	assert.match(
		runtime,
		/number\("WORKER_SLOTS", 1, 8\)/,
		"slots stay bounded 1..8 with a single-slot default",
	);
	assert.match(
		runtime,
		/number\("CONCURRENCY", 1, 256\)/,
		"the global claim cap must keep its documented bounds",
	);
	assert.equal(out.assumptions.loopSleepSeconds.value, 1);
	assert.equal(out.assumptions.leasePulseOpsPerSecond.value, 1);

	const contracts = readFileSync(
		fileURLToPath(new URL("../packages/contracts/index.ts", import.meta.url)),
		"utf8",
	);
	const retries = /retries: z\.int\(\)\.min\(0\)\.max\((\d+)\)/.exec(contracts);
	assert.ok(retries, "journey retry cap must remain readable");
	assert.equal(out.assumptions.retries.note.includes(retries[1]), true);
});
