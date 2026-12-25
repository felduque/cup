import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = fileURLToPath(
	new URL("../infra/scripts/cost-intelligence.mjs", import.meta.url),
);

function run(args = [], env = {}) {
	const out = spawnSync(process.execPath, [script, ...args], {
		cwd: root,
		encoding: "utf8",
		env: { ...process.env, ...env },
		maxBuffer: 64 * 1024 * 1024,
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

const closeRounded = (actual, expected, message, digits = 6) => {
	const factor = 10 ** digits;
	assert.ok(
		Math.abs(Math.round(actual * factor) - Math.round(expected * factor)) <= 1,
		`${message}: expected ${expected} (rounded to ${digits}), received ${actual}`,
	);
};

const round2 = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
const round4 = (value) => Math.round((value + Number.EPSILON) * 10000) / 10000;

// Explicit hypothetical overhead, independent of the closed-loop client cycle.
const INFRA_SECONDS = 0.344;
const MODEL_SLOT_SECONDS = 1 + INFRA_SECONDS;

const PRICED = [
	"--profile",
	"standard-store",
	"--stores",
	"1000",
	"--journeys",
	"5",
	"--interval",
	"15m",
	"--failure-rate",
	"0%",
	"--retries",
	"0",
	"--manual-per-journey-day",
	"0",
	"--workers-per-server",
	"2",
	"--slots-per-worker",
	"1",
	"--server-month-usd",
	"72",
	"--database-month-usd",
	"18",
	"--storage-gb-month-usd",
	"0.023",
	"--transfer-gb-usd",
	"0.09",
];

test("help documents usage, profiles, prices, topology, formats and the advisory caveats", () => {
	const r = run(["--help"]);
	assert.equal(r.status, 0);
	assert.equal(r.stderr, "");
	for (const text of [
		"cost-intelligence",
		"--profile",
		"synthetic-local",
		"optimized-store",
		"standard-store",
		"complex-store",
		"--stores",
		"--journeys",
		"--interval",
		"--failure-rate",
		"--retries",
		"--peak-multiplier",
		"--headroom",
		"--infrastructure-seconds",
		"--slot-efficiency",
		"--slots-per-worker",
		"--workers-per-server",
		"--server-month-usd",
		"--database-month-usd",
		"--storage-gb-month-usd",
		"--transfer-gb-usd",
		"--price-per-store-month-usd",
		"--price-per-thousand-executions-usd",
		"--server-vcpu",
		"--server-memory-mb",
		"--server-pids",
		"--server-storage-gb",
		"--format",
		"not a sustainable capacity guarantee",
		"No prices are invented",
	]) {
		assert.ok(r.stdout.includes(text), `help must document ${text}`);
	}
});

test("rejects unknown options and malformed values without printing a model", () => {
	for (const args of [
		["--nope"],
		["--stores", "abc"],
		["--stores", "0"],
		["--journeys", "2.5"],
		["--profile", "nope"],
		["--interval", "7m"],
		["--interval", "0m"],
		["--failure-rate", "banana"],
		["--failure-rate", "140%"],
		["--retries", "4"],
		["--retries", "-1"],
		["--headroom", "0.5"],
		["--slot-efficiency", "0"],
		["--slot-efficiency", "1.5"],
		["--navigation-share", "2"],
		["--server-month-usd", "cheap"],
		["--server-month-usd", "-1"],
		["--storage-gb-month-usd", "cheap"],
		["--server-vcpu", "0"],
		["--failure-retention", "2"],
		["--format", "xml"],
	]) {
		usageFailure(args);
	}
});

test("default grid covers 4 profiles x 7 stores x 3 journeys x 4 intervals = 336 rows", () => {
	const r = run();
	assert.equal(r.status, 0, r.stderr);
	const out = r.json();
	assert.equal(out.model, "crp-cost-intelligence");
	assert.equal(out.rowCount, 336);
	assert.equal(out.rows.length, 336);
	assert.deepEqual(
		out.profiles.map((p) => [p.name, p.executionSeconds]),
		[
			["synthetic-local", 1],
			["optimized-store", 5],
			["standard-store", 10],
			["complex-store", 30],
		],
	);
	assert.deepEqual(
		[...new Set(out.rows.map((x) => x.profile))],
		["synthetic-local", "optimized-store", "standard-store", "complex-store"],
	);
	assert.deepEqual(
		[...new Set(out.rows.map((x) => x.stores))],
		[10, 50, 100, 500, 1000, 5000, 10000],
	);
	assert.deepEqual(
		[...new Set(out.rows.map((x) => x.journeysPerStore))],
		[1, 5, 10],
	);
	assert.deepEqual(
		[...new Set(out.rows.map((x) => x.intervalMinutes))],
		[5, 15, 30, 60],
	);
	for (const row of out.rows) {
		for (const value of [
			row.attemptsPerDay,
			row.timeSeconds.meanSlotConcurrency,
			row.timeSeconds.peakSlotConcurrency,
			row.timeSeconds.slotOccupancySecondsPerAttempt,
			row.topology.workers,
			row.topology.servers,
			row.topology.provisionedSlots,
			row.capacity.estimatedMaxRunsPerDay,
			row.resources.evidenceRetainedBytes,
		]) {
			assert.ok(
				Number.isFinite(value),
				`expected finite metric, received ${value} on ${JSON.stringify(row)}`,
			);
		}
		assert.ok(row.topology.servers >= 1);
		assert.ok(row.topology.workers >= 1);
		assert.ok(
			row.timeSeconds.peakSlotConcurrency >=
				row.timeSeconds.meanSlotConcurrency,
		);
		assert.ok(row.attemptsPerDay >= row.logicalRunsPerDay);
	}
});

test("prices default to unknown; no tariffs or totals are invented", () => {
	const out = run([
		"--profile",
		"standard-store",
		"--stores",
		"100",
		"--journeys",
		"5",
		"--interval",
		"15m",
	]).json();
	assert.equal(out.rows.length, 1);
	const row = out.rows[0];
	assert.deepEqual(out.pricing, {
		serverMonthUsd: null,
		databaseMonthUsd: null,
		storageGbMonthUsd: null,
		transferGbUsd: null,
		pricePerStoreMonthUsd: null,
		pricePerThousandExecutionsUsd: null,
		basis: "unknown",
	});
	assert.equal(row.costUsd.fixed.servers, null);
	assert.equal(row.costUsd.fixed.database, null);
	assert.equal(row.costUsd.fixed.total, null);
	assert.equal(row.costUsd.variable.storage, null);
	assert.equal(row.costUsd.variable.transfer, null);
	assert.equal(row.costUsd.variable.total, null);
	assert.equal(row.costUsd.total, null);
	assert.equal(row.perThousandUsd.total, null);
	assert.equal(row.costPerStoreMonthUsd, null);
	assert.equal(row.costPerWorkspaceMonthUsd, null);
	assert.equal(row.marginalCostPerJourneyUsd, null);
	assert.equal(row.retryCostUsd, null);
	assert.equal(row.retentionCostUsd, null);
	for (const pricing of [
		row.pricing.byStoreMonth,
		row.pricing.byThousandExecutions,
	]) {
		assert.equal(pricing.revenueUsd, null);
		assert.equal(pricing.grossMarginUsd, null);
		assert.equal(pricing.grossMarginPct, null);
	}
	for (const [key, value] of Object.entries(row.sensitivity)) {
		assert.ok(
			Number.isFinite(value) && value >= 0,
			`sensitivity ${key} must be a finite coefficient`,
		);
	}
	assert.ok(Array.isArray(out.formulas) && out.formulas.length >= 8);
	assert.ok(
		out.formulas.every((line) => typeof line === "string" && line.includes("=")),
	);
	assert.match(out.measurementNote, /not a sustainable capacity guarantee/i);
	assert.match(out.measurementNote, /no tariffs are invented/i);
});

test("client cycle is not attributed to slot occupancy or infrastructure", () => {
	const out = run([
		"--profile",
		"synthetic-local",
		"--stores",
		"1",
		"--journeys",
		"1",
		"--interval",
		"15m",
		"--failure-rate",
		"0%",
		"--retries",
		"0",
		"--manual-per-journey-day",
		"0",
	]).json();
	assert.equal(out.rows.length, 1);
	const row = out.rows[0];
	assert.equal(out.observed.oneWorkerOneSlotRunsPerMinute, 25.4);
	closeRounded(
		out.observed.clientCycleSecondsPerRun,
		60 / 25.4,
		"observed client cycle",
	);
	assert.equal(row.executionSeconds, 1);
	assert.equal(row.logicalRunsPerDay, 96);
	assert.equal(row.attemptsPerDay, 96);
	assert.equal(row.timeSeconds.effectiveExecutionSecondsPerAttempt, 1);
	assert.equal(row.timeSeconds.navigationSecondsPerAttempt, 1);
	assert.equal(row.timeSeconds.otherExecutionSecondsPerAttempt, 0);
	closeRounded(
		row.timeSeconds.infrastructureSecondsPerAttempt,
		INFRA_SECONDS,
		"infrastructure overhead",
	);
	closeRounded(
		row.timeSeconds.slotOccupancySecondsPerAttempt,
		MODEL_SLOT_SECONDS,
		"slot occupancy",
	);
	closeRounded(
		row.timeSeconds.runsPerMinutePerSlot,
		60 / MODEL_SLOT_SECONDS,
		"runs per minute per slot",
		4,
	);
	closeRounded(
		row.timeSeconds.infrastructureShare,
		INFRA_SECONDS / MODEL_SLOT_SECONDS,
		"infrastructure share",
	);
	closeRounded(
		row.timeSeconds.meanBrowserConcurrency,
		(96 * 1) / 86400,
		"mean browser concurrency",
	);
	closeRounded(
		row.timeSeconds.meanSlotConcurrency,
		(96 * MODEL_SLOT_SECONDS) / 86400,
		"mean slot concurrency",
	);

	const standard = run([
		"--profile",
		"standard-store",
		"--stores",
		"1",
		"--journeys",
		"1",
		"--interval",
		"15m",
		"--failure-rate",
		"0%",
		"--retries",
		"0",
		"--manual-per-journey-day",
		"0",
	]).json().rows[0];
	closeRounded(
		standard.timeSeconds.slotOccupancySecondsPerAttempt,
		10 + INFRA_SECONDS,
		"standard slot occupancy",
	);
	closeRounded(
		standard.timeSeconds.runsPerMinutePerSlot,
		60 / (10 + INFRA_SECONDS),
		"standard runs/min/slot",
		4,
	);

	const split = run([
		"--profile",
		"standard-store",
		"--stores",
		"1",
		"--journeys",
		"1",
		"--interval",
		"15m",
		"--navigation-share",
		"0.5",
	]).json().rows[0];
	assert.equal(split.timeSeconds.navigationSecondsPerAttempt, 5);
	assert.equal(split.timeSeconds.otherExecutionSecondsPerAttempt, 5);
	assert.equal(split.timeSeconds.effectiveExecutionSecondsPerAttempt, 10);

	const damped = run([
		"--profile",
		"synthetic-local",
		"--stores",
		"1",
		"--journeys",
		"1",
		"--interval",
		"15m",
		"--slot-efficiency",
		"0.5",
	]).json().rows[0];
	closeRounded(
		damped.timeSeconds.slotOccupancySecondsPerAttempt,
		MODEL_SLOT_SECONDS * 2,
		"slot efficiency scales slot seconds",
	);
	closeRounded(
		damped.timeSeconds.runsPerMinutePerSlot,
		30 / MODEL_SLOT_SECONDS,
		"slot efficiency scales throughput",
		4,
	);
});

test("configured prices produce exact additive costs and per-1000-execution figures", () => {
	const row = run(PRICED).json().rows[0];
	assert.equal(row.logicalRunsPerDay, 480000);
	assert.equal(row.logicalRunsPerMonth, 14400000);
	assert.equal(row.attemptsPerDay, 480000);
	closeRounded(
		row.timeSeconds.meanSlotConcurrency,
		(480000 * (10 + INFRA_SECONDS)) / 86400,
		"mean slot concurrency",
	);
	closeRounded(
		row.timeSeconds.peakSlotConcurrency,
		2 * ((480000 * (10 + INFRA_SECONDS)) / 86400),
		"peak slot concurrency",
	);
	closeRounded(
		row.timeSeconds.provisionedSlotConcurrency,
		1.3 * 2 * ((480000 * (10 + INFRA_SECONDS)) / 86400),
		"provisioned concurrency",
	);
	assert.equal(row.topology.workers, 150);
	assert.equal(row.topology.servers, 75);
	assert.equal(row.topology.provisionedSlots, 150);
	assert.equal(row.topology.browserProcesses, 150);
	assert.equal(row.resources.evidenceRetainedBytes, 864000000000);
	assert.equal(row.resources.transferBytesPerMonth, 172800000000);
	assert.equal(row.costUsd.fixed.servers, 5400);
	assert.equal(row.costUsd.fixed.database, 18);
	assert.equal(row.costUsd.fixed.total, 5418);
	assert.equal(row.costUsd.variable.storage, 19.87);
	assert.equal(row.costUsd.variable.transfer, 15.55);
	assert.equal(row.costUsd.variable.total, 35.42);
	assert.equal(row.costUsd.total, 5453.42);
	assert.equal(row.retentionCostUsd, row.costUsd.variable.storage);
	assert.equal(row.costPerStoreMonthUsd, round4(5453.42 / 1000));
	assert.equal(row.costPerWorkspaceMonthUsd, round4(5453.42 / 1000));

	const components = {
		servers: row.costUsd.fixed.servers,
		database: row.costUsd.fixed.database,
		fixed: row.costUsd.fixed.total,
		storage: row.costUsd.variable.storage,
		transfer: row.costUsd.variable.transfer,
		variable: row.costUsd.variable.total,
		total: row.costUsd.total,
	};
	for (const [key, component] of Object.entries(components)) {
		assert.equal(
			row.perThousandUsd[key],
			round4((1000 * component) / row.logicalRunsPerMonth),
			`per-thousand ${key}`,
		);
	}

	const expectedMarginal =
		((600000 * 3) / 1e9) * 0.023 + ((600000 * 3 * 0.2) / 1e9) * 0.09;
	closeRounded(
		row.marginalCostPerAttemptUsd,
		expectedMarginal,
		"marginal cost per attempt",
		6,
	);
	closeRounded(
		row.marginalCostPerJourneyUsd,
		expectedMarginal,
		"marginal cost per journey",
		6,
	);
	closeRounded(
		row.sensitivity.perThousandPerServerMonthUsd,
		round4((1000 * 75) / row.logicalRunsPerMonth),
		"server sensitivity",
		4,
	);
	closeRounded(
		row.sensitivity.perThousandPerStorageGbMonthUsd,
		round4((1000 * 864) / row.logicalRunsPerMonth),
		"storage sensitivity",
		4,
	);
	closeRounded(
		row.sensitivity.perThousandPerTransferGbUsd,
		round4((1000 * 172.8) / row.logicalRunsPerMonth),
		"transfer sensitivity",
		4,
	);
	closeRounded(
		row.sensitivity.perThousandPerDatabaseMonthUsd,
		round4(1000 / row.logicalRunsPerMonth),
		"database sensitivity",
		4,
	);

	const wider = run([...PRICED, "--workspaces", "100"]).json().rows[0];
	assert.equal(wider.costPerWorkspaceMonthUsd, round4(5453.42 / 100));
});

test("partial prices stay partially unknown and zero is a configured price", () => {
	const single = [
		"--profile",
		"standard-store",
		"--stores",
		"10",
		"--journeys",
		"1",
		"--interval",
		"15m",
	];
	const partial = run([...single, "--server-month-usd", "50"]).json().rows[0];
	assert.ok(partial.costUsd.fixed.servers > 0);
	assert.equal(partial.costUsd.fixed.database, null);
	assert.equal(partial.costUsd.fixed.total, null);
	assert.equal(partial.costUsd.variable.storage, null);
	assert.equal(partial.costUsd.variable.total, null);
	assert.equal(partial.costUsd.total, null);
	assert.equal(partial.perThousandUsd.fixed, null);
	assert.ok(partial.perThousandUsd.servers > 0);
	assert.equal(partial.retryCostUsd, null);

	const free = run([
		...single,
		"--server-month-usd",
		"0",
		"--database-month-usd",
		"0",
		"--storage-gb-month-usd",
		"0",
		"--transfer-gb-usd",
		"0",
	]).json().rows[0];
	assert.equal(free.costUsd.fixed.servers, 0);
	assert.equal(free.costUsd.fixed.database, 0);
	assert.equal(free.costUsd.fixed.total, 0);
	assert.equal(free.costUsd.variable.storage, 0);
	assert.equal(free.costUsd.variable.transfer, 0);
	assert.equal(free.costUsd.variable.total, 0);
	assert.equal(free.costUsd.total, 0);
	assert.equal(free.perThousandUsd.total, 0);
	assert.equal(free.marginalCostPerJourneyUsd, 0);
	assert.equal(free.retryCostUsd, 0);
});

test("retries multiply attempts geometrically and isolate retry time, evidence and cost", () => {
	const base = [
		"--profile",
		"synthetic-local",
		"--stores",
		"10",
		"--journeys",
		"1",
		"--interval",
		"60m",
		"--failure-rate",
		"50%",
		"--manual-per-journey-day",
		"0",
	];
	const retried = run([...base, "--retries", "2"]).json().rows[0];
	assert.equal(retried.logicalRunsPerDay, 240);
	closeRounded(retried.attemptsPerRun, 1.75, "attempts per run");
	assert.equal(retried.attemptsPerDay, 420);
	assert.equal(retried.retryAttemptsPerDay, 180);
	assert.equal(retried.resources.retentionDays, 8.5);
	assert.equal(
		retried.resources.evidenceRetainedBytes,
		420 * 600000 * 8.5,
	);
	assert.equal(
		retried.resources.retryEvidenceRetainedBytes,
		180 * 600000 * 8.5,
	);
	closeRounded(
		retried.timeSeconds.retrySlotSecondsPerDay,
		180 * MODEL_SLOT_SECONDS,
		"retry slot seconds",
		3,
	);

	const noRetry = run([...base, "--retries", "0"]).json().rows[0];
	assert.equal(noRetry.attemptsPerRun, 1);
	assert.equal(noRetry.attemptsPerDay, 240);
	assert.equal(noRetry.retryAttemptsPerDay, 0);
	assert.equal(noRetry.timeSeconds.retrySlotSecondsPerDay, 0);
	assert.ok(retried.attemptsPerDay > noRetry.attemptsPerDay);

	const certain = run([
		"--profile",
		"synthetic-local",
		"--stores",
		"1",
		"--journeys",
		"1",
		"--interval",
		"60m",
		"--failure-rate",
		"100%",
		"--retries",
		"2",
		"--manual-per-journey-day",
		"0",
	]).json().rows[0];
	assert.equal(certain.attemptsPerRun, 3);
	assert.equal(certain.logicalRunsPerDay, 24);
	assert.equal(certain.attemptsPerDay, 72);

	const pricedBase = [
		"--server-month-usd",
		"72",
		"--database-month-usd",
		"18",
		"--storage-gb-month-usd",
		"0.023",
		"--transfer-gb-usd",
		"0.09",
	];
	const priced = run([...base, "--retries", "2", ...pricedBase]).json()
		.rows[0];
	const pricedNoRetry = run([...base, "--retries", "0", ...pricedBase]).json()
		.rows[0];
	assert.equal(
		priced.topology.retryServers,
		priced.topology.servers - pricedNoRetry.topology.servers,
	);
	const expectedRetryCost = round2(
		priced.topology.retryServers * 72 +
			(priced.resources.retryEvidenceRetainedBytes / 1e9) * 0.023 +
			((priced.resources.retryEvidenceRetainedBytes * 0.2) / 1e9) * 0.09,
	);
	assert.equal(priced.retryCostUsd, expectedRetryCost);
	assert.ok(priced.retryCostUsd > 0);

	const largerBase = [
		"--profile",
		"standard-store",
		"--stores",
		"1000",
		"--journeys",
		"5",
		"--interval",
		"5m",
		"--failure-rate",
		"50%",
		"--manual-per-journey-day",
		"0",
		...pricedBase,
	];
	const retryHeavy = run([...largerBase, "--retries", "2"]).json().rows[0];
	assert.ok(
		retryHeavy.topology.retryServers > 0,
		"retries can require extra servers",
	);
	assert.ok(retryHeavy.retryCostUsd > priced.retryCostUsd);
});

test("worker, slot, browser, server and execution stay distinct with explicit idle capacity", () => {
	const args = [
		"--profile",
		"standard-store",
		"--stores",
		"100",
		"--journeys",
		"5",
		"--interval",
		"15m",
		"--failure-rate",
		"0%",
		"--retries",
		"0",
		"--manual-per-journey-day",
		"0",
		"--slots-per-worker",
		"2",
		"--workers-per-server",
		"2",
	];
	const row = run(args).json().rows[0];
	const expectedProvisioned =
		1.3 * 2 * ((48000 * (10 + INFRA_SECONDS)) / 86400);
	closeRounded(
		row.timeSeconds.provisionedSlotConcurrency,
		expectedProvisioned,
		"provisioned concurrency",
	);
	const workers = Math.max(1, Math.ceil(expectedProvisioned / 2));
	const servers = Math.max(1, Math.ceil(workers / 2));
	assert.equal(row.topology.workers, workers);
	assert.equal(row.topology.servers, servers);
	assert.equal(row.topology.provisionedSlots, servers * 2 * 2);
	assert.equal(row.topology.browserProcesses, row.topology.provisionedSlots);
	assert.equal(row.topology.slotsPerWorker, 2);
	assert.equal(row.topology.workersPerServer, 2);
	assert.equal(
		row.topology.meanConcurrentBrowsers,
		row.timeSeconds.meanBrowserConcurrency,
	);
	closeRounded(
		row.topology.workerHoursPerMonth,
		workers * 720,
		"worker hours per month",
	);
	closeRounded(
		row.topology.serverHoursPerMonth,
		servers * 720,
		"server hours per month",
	);
	assert.ok(
		row.topology.workers < row.topology.provisionedSlots,
		"workers, slots and browsers are different quantities",
	);

	const expectedMaxAttempts =
		(row.topology.provisionedSlots * 86400) / (10 + INFRA_SECONDS);
	closeRounded(
		row.capacity.estimatedMaxAttemptsPerDay,
		expectedMaxAttempts,
		"estimated max attempts",
		3,
	);
	closeRounded(
		row.capacity.estimatedMaxRunsPerDay,
		expectedMaxAttempts,
		"estimated max runs",
		3,
	);
	closeRounded(
		row.capacity.estimatedMaxRunsPerMonth,
		expectedMaxAttempts * 30,
		"estimated max runs per month",
		1,
	);
	closeRounded(
		row.capacity.utilization,
		48000 / expectedMaxAttempts,
		"utilization",
	);
	closeRounded(
		row.capacity.idleSlotFraction,
		1 - row.timeSeconds.meanSlotConcurrency / row.topology.provisionedSlots,
		"idle slot fraction",
	);
	closeRounded(
		row.capacity.idleSlotsAtMean,
		row.topology.provisionedSlots - row.timeSeconds.meanSlotConcurrency,
		"idle slots at mean",
	);
	assert.ok(row.capacity.utilization > 0 && row.capacity.utilization < 1);
	assert.ok(
		row.capacity.idleSlotFraction > 0 && row.capacity.idleSlotFraction < 1,
	);

	const bigger = run([...args, "--stores", "1000"]).json().rows[0];
	assert.ok(bigger.topology.servers > row.topology.servers);
	assert.ok(
		bigger.capacity.estimatedMaxRunsPerDay >
			row.capacity.estimatedMaxRunsPerDay,
	);
});

test("configurable revenue prices produce break-even points and gross margins", () => {
	const row = run([
		...PRICED,
		"--price-per-store-month-usd",
		"10",
		"--price-per-thousand-executions-usd",
		"0.5",
	]).json().rows[0];
	assert.equal(row.costUsd.total, 5453.42);
	assert.equal(row.pricing.byStoreMonth.priceUsd, 10);
	assert.equal(row.pricing.byStoreMonth.revenueUsd, 10000);
	assert.equal(row.pricing.byStoreMonth.grossMarginUsd, 4546.58);
	assert.equal(row.pricing.byStoreMonth.grossMarginPct, 45.47);
	const variablePerStore = row.costUsd.variable.total / row.stores;
	assert.equal(
		row.pricing.byStoreMonth.breakEvenStores,
		Math.ceil(row.costUsd.fixed.total / (10 - variablePerStore)),
	);
	assert.equal(row.pricing.byThousandExecutions.priceUsd, 0.5);
	assert.equal(row.pricing.byThousandExecutions.revenueUsd, 7200);
	assert.equal(row.pricing.byThousandExecutions.grossMarginUsd, 1746.58);
	assert.equal(row.pricing.byThousandExecutions.grossMarginPct, 24.26);
	assert.equal(
		row.pricing.byThousandExecutions.breakEvenUsdPerThousand,
		row.perThousandUsd.total,
	);

	const loss = run([...PRICED, "--price-per-store-month-usd", "5"]).json()
		.rows[0];
	assert.equal(loss.pricing.byStoreMonth.revenueUsd, 5000);
	assert.equal(loss.pricing.byStoreMonth.grossMarginUsd, -453.42);
	assert.equal(loss.pricing.byStoreMonth.grossMarginPct, -9.07);

	const belowVariable = run([
		...PRICED,
		"--price-per-store-month-usd",
		"0.01",
	]).json().rows[0];
	assert.equal(belowVariable.pricing.byStoreMonth.breakEvenStores, null);

	const unpriced = run(PRICED).json().rows[0];
	assert.equal(unpriced.pricing.byStoreMonth.revenueUsd, null);
	assert.equal(unpriced.pricing.byThousandExecutions.grossMarginPct, null);
});

test("optional server envelope limits report the binding constraint without inventing limits", () => {
	const base = [
		"--profile",
		"standard-store",
		"--stores",
		"10",
		"--journeys",
		"1",
		"--interval",
		"15m",
		"--failure-rate",
		"0%",
		"--retries",
		"0",
		"--manual-per-journey-day",
		"0",
	];
	const plain = run(base).json().rows[0];
	assert.equal(plain.envelope.slotsByCpu, null);
	assert.equal(plain.envelope.slotLimit, null);
	assert.equal(plain.envelope.bindingConstraint, null);
	assert.equal(plain.envelope.slotsFit, null);
	assert.equal(plain.envelope.storageFits, null);
	assert.equal(plain.envelope.fits, null);

	const limited = run([
		...base,
		"--server-vcpu",
		"4",
		"--vcpu-per-slot",
		"0.5",
		"--server-memory-mb",
		"4096",
		"--memory-mb-per-slot",
		"512",
		"--server-pids",
		"100",
		"--pids-per-slot",
		"25",
		"--server-storage-gb",
		"1",
	]).json().rows[0];
	assert.equal(limited.envelope.slotsByCpu, 8);
	assert.equal(limited.envelope.slotsByMemory, 8);
	assert.equal(limited.envelope.slotsByPids, 4);
	assert.equal(limited.envelope.slotLimit, 4);
	assert.equal(limited.envelope.bindingConstraint, "pids");
	assert.equal(limited.envelope.slotsFit, true);
	assert.equal(limited.envelope.storageFits, false);
	assert.equal(limited.envelope.fits, false);
	assert.equal(limited.topology.provisionedSlots, 1);

	const memoryBound = run([
		...base,
		"--server-vcpu",
		"4",
		"--vcpu-per-slot",
		"1",
		"--server-memory-mb",
		"256",
		"--memory-mb-per-slot",
		"512",
	]).json().rows[0];
	assert.equal(memoryBound.envelope.slotsByMemory, 0);
	assert.equal(memoryBound.envelope.bindingConstraint, "memory");
	assert.equal(memoryBound.envelope.slotsFit, false);
	assert.equal(memoryBound.envelope.fits, false);
});

test("json is deterministic and table and csv render the same grid", () => {
	const narrow = [
		"--profile",
		"synthetic-local",
		"--stores",
		"10",
		"--journeys",
		"1",
		"--interval",
		"15m",
	];
	const a = run(narrow);
	const b = run(narrow);
	assert.equal(a.status, 0, a.stderr);
	assert.equal(a.stdout, b.stdout);

	const csv = run([...narrow, "--format", "csv"]);
	assert.equal(csv.status, 0, csv.stderr);
	const csvLines = csv.stdout.trim().split("\n");
	assert.equal(csvLines.length, 2);
	assert.ok(csvLines[0].startsWith("profile,"));
	assert.ok(csvLines[0].includes("costTotalUsd"));
	assert.equal(csvLines[1].split(",")[0], "synthetic-local");

	const table = run([...narrow, "--format", "table"]);
	assert.equal(table.status, 0, table.stderr);
	const tableLines = table.stdout.trim().split("\n");
	assert.equal(tableLines.length, 2);
	assert.match(tableLines[0], /profile.*stores.*USD\/mo/);
	assert.match(tableLines[1], /^synthetic-local\s+10\s+1\s+15\s+1/);
});
