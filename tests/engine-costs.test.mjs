import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = fileURLToPath(
	new URL("../infra/scripts/engine-costs.mjs", import.meta.url),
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
		/^engine-costs: \S/,
		"a rejected invocation must explain itself on stderr",
	);
	return r;
}

const closeRounded = (actual, expected, message, digits = 3) => {
	const factor = 10 ** digits;
	assert.ok(
		Math.abs(Math.round(actual * factor) - Math.round(expected * factor)) <= 1,
		`${message}: expected ${expected} (rounded to ${digits}), received ${actual}`,
	);
};

// Simple, zero-failure workload so every count below is an exact integer.
const BASE = [
	"--profile",
	"standard-store",
	"--stores",
	"10",
	"--journeys",
	"10",
	"--failure-rate",
	"0%",
	"--retries",
	"0",
	"--manual-per-journey-day",
	"0",
	"--browser-interval",
	"15m",
	"--http-interval",
	"15m",
];

test("help documents mixes, engine measurements, conditional checks and advisory caveats", () => {
	const r = run(["--help"]);
	assert.equal(r.status, 0);
	assert.equal(r.stderr, "");
	for (const text of [
		"engine-costs",
		"cost-intelligence",
		"--profile",
		"standard-store",
		"--stores",
		"--journeys",
		"--browser-interval",
		"--http-interval",
		"--mix",
		"--conditional-checks",
		"--http-seconds",
		"--http-bytes",
		"--http-cpu-seconds",
		"--http-memory-mb",
		"--browser-cpu-seconds",
		"--browser-memory-mb",
		"--server-month-usd",
		"--database-month-usd",
		"--storage-gb-month-usd",
		"--transfer-gb-usd",
		"--format",
		"100% Browser",
		"75%",
		"50%",
		"25%",
		"10%",
		"conditional checks",
		"functional coverage",
		"unknown remains unknown",
		"No prices or measurements are invented",
		"not a sustainable capacity guarantee",
	]) {
		assert.ok(r.stdout.includes(text), `help must document ${text}`);
	}
});

test("rejects malformed input without printing a model", () => {
	for (const args of [
		["--nope"],
		["--profile", "nope"],
		["--stores", "0"],
		["--journeys", "2.5"],
		["--browser-interval", "7m"],
		["--http-interval", "0m"],
		["--mix", "abc"],
		["--mix", "120%"],
		["--mix", "0.5,2"],
		["--mix", "-0.1"],
		["--conditional-checks", "-1"],
		["--http-seconds", "-1"],
		["--http-bytes", "big"],
		["--http-cpu-seconds", "fast"],
		["--http-memory-mb", "0"],
		["--server-month-usd", "cheap"],
		["--storage-gb-month-usd", "cheap"],
		["--failure-retention", "2"],
		["--format", "xml"],
	]) {
		usageFailure(args);
	}
});

test("default grid models the five S9 mixes and different frequencies per engine", () => {
	const r = run();
	assert.equal(r.status, 0, r.stderr);
	const out = r.json();
	assert.equal(out.model, "crp-engine-costs");
	assert.equal(out.version, 1);
	assert.equal(out.advisory, true);
	assert.equal(out.companion, "cost-intelligence");
	assert.equal(out.rowCount, out.rows.length);
	assert.equal(out.rowCount, 40);

	const mixes = new Map(
		out.rows.map((row) => [
			`${row.browserShare}:${row.httpShare}`,
			row,
		]),
	);
	for (const key of [
		"1:0",
		"0.75:0.25",
		"0.5:0.5",
		"0.25:0.75",
		"0.1:0.9",
	]) {
		assert.ok(mixes.has(key), `default grid must include mix ${key}`);
	}
	assert.ok(
		out.rows.some(
			(row) => row.browserIntervalMinutes !== row.httpIntervalMinutes,
		),
		"default grid must include a scenario with different frequencies per engine",
	);
	assert.ok(
		out.rows.some(
			(row) => row.browserIntervalMinutes === row.httpIntervalMinutes,
		),
		"default grid must include an aligned cadence scenario",
	);
	for (const row of out.rows) {
		assert.equal(
			row.mixLabel,
			`${Math.round(row.browserShare * 100)}% browser / ${Math.round(row.httpShare * 100)}% HTTP/API`,
		);
		assert.ok(Number.isFinite(row.baseline.browserAttemptsPerDay));
		assert.ok(Number.isFinite(row.savings.browserSecondsPerDay));
		assert.ok(Number.isFinite(row.scenario.http.runsPerDay));
	}
});

test("100% Browser baseline has no savings, no variation and maintained coverage", () => {
	const row = run([...BASE, "--mix", "100%"]).json().rows[0];
	assert.equal(row.browserShare, 1);
	assert.equal(row.httpShare, 0);
	assert.equal(row.mixLabel, "100% browser / 0% HTTP/API");
	assert.equal(row.baseline.browserRunsPerDay, 9600);
	assert.equal(row.baseline.browserAttemptsPerDay, 9600);
	assert.equal(row.scenario.browser.runsPerDay, 9600);
	assert.equal(row.scenario.browser.attemptsPerDay, 9600);
	assert.equal(row.scenario.http.runsPerDay, 0);
	assert.equal(row.scenario.http.totalAttemptsPerDay, 0);
	assert.equal(row.baseline.browserSecondsPerDay, 96000);
	assert.equal(row.scenario.browser.secondsPerDay, 96000);
	for (const saved of [
		row.savings.browserSecondsPerDay,
		row.savings.browserSecondsPerMonth,
		row.savings.chromiumLaunchesPerDay,
		row.savings.chromiumLaunchesPerMonth,
		row.savings.browserSlotSecondsPerDay,
	]) {
		assert.equal(saved, 0);
	}
	assert.equal(row.variation.transferBytesPerMonth, 0);
	assert.equal(row.variation.cpuSecondsPerDay, 0);
	assert.equal(row.variation.memoryMbSecondsPerDay, 0);
	assert.equal(row.conditional.checksPerDay, 0);
	assert.equal(row.coverage.maintained, true);
});

test("mixed scenarios report exact Browser second and Chromium launch savings", () => {
	const row = run([...BASE, "--mix", "75%"]).json().rows[0];
	assert.equal(row.browserShare, 0.75);
	assert.equal(row.httpShare, 0.25);
	assert.equal(row.scenario.browser.runsPerDay, 7200);
	assert.equal(row.scenario.browser.attemptsPerDay, 7200);
	assert.equal(row.scenario.browser.secondsPerDay, 72000);
	assert.equal(row.scenario.http.runsPerDay, 2400);
	assert.equal(row.scenario.http.attemptsPerDay, 2400);
	assert.equal(row.savings.browserSecondsPerDay, 24000);
	assert.equal(row.savings.browserSecondsPerMonth, 720000);
	assert.equal(row.savings.chromiumLaunchesPerDay, 2400);
	assert.equal(row.savings.chromiumLaunchesPerMonth, 72000);
	// Slot seconds saved reuse the cost-intelligence occupancy formula.
	closeRounded(
		row.savings.browserSlotSecondsPerDay,
		2400 * (10 + 0.344),
		"browser slot seconds saved",
	);

	// Fraction and percent forms of the same mix are identical.
	const fraction = run([...BASE, "--mix", "0.75"]).json().rows[0];
	assert.deepEqual(fraction, row);
});

test("independent cadences run each engine on its own interval", () => {
	const row = run([...BASE, "--mix", "50%", "--http-interval", "5m"]).json()
		.rows[0];
	assert.equal(row.browserIntervalMinutes, 15);
	assert.equal(row.httpIntervalMinutes, 5);
	assert.equal(row.baseline.browserRunsPerDay, 9600);
	assert.equal(row.scenario.browser.runsPerDay, 4800);
	assert.equal(row.scenario.http.runsPerDay, 14400);
	assert.equal(row.scenario.http.attemptsPerDay, 14400);
	assert.equal(row.scenario.http.totalAttemptsPerDay, 14400);
	assert.equal(row.savings.browserSecondsPerDay, 48000);
	assert.equal(row.savings.chromiumLaunchesPerDay, 4800);
});

test("conditional checks add HTTP consumption without inflating Browser savings", () => {
	const row = run([...BASE, "--mix", "75%", "--conditional-checks", "2"]).json()
		.rows[0];
	assert.equal(row.browserShare, 0.75);
	assert.equal(row.scenario.browser.attemptsPerDay, 7200);
	assert.equal(row.scenario.http.attemptsPerDay, 2400);
	assert.equal(row.conditional.perBrowserRun, 2);
	assert.equal(row.conditional.checksPerDay, 14400);
	assert.equal(row.scenario.http.conditionalChecksPerDay, 14400);
	assert.equal(row.scenario.http.totalAttemptsPerDay, 16800);
	assert.equal(row.savings.browserSecondsPerDay, 24000);
	assert.equal(row.savings.chromiumLaunchesPerDay, 2400);
	assert.equal(row.coverage.maintained, null);

	// Conditional checks are also additional consumption on a 100% Browser mix.
	const pure = run([...BASE, "--mix", "100%", "--conditional-checks", "1"]).json()
		.rows[0];
	assert.equal(pure.scenario.browser.attemptsPerDay, 9600);
	assert.equal(pure.conditional.checksPerDay, 9600);
	assert.equal(pure.scenario.http.totalAttemptsPerDay, 9600);
	assert.equal(pure.savings.browserSecondsPerDay, 0);
	assert.equal(pure.coverage.maintained, true);
});

test("missing measurements and prices stay unknown instead of being estimated", () => {
	const row = run([...BASE, "--mix", "50%"]).json().rows[0];
	assert.equal(row.scenario.http.executionSecondsPerAttempt, null);
	assert.equal(row.scenario.http.slotOccupancySecondsPerAttempt, null);
	assert.equal(row.scenario.http.secondsPerDay, null);
	assert.equal(row.scenario.servers, null);
	assert.equal(row.variation.transferBytesPerMonth, null);
	assert.equal(row.variation.cpuSecondsPerDay, null);
	assert.equal(row.variation.memoryMbSecondsPerDay, null);
	assert.equal(row.costUsd.baseline, null);
	assert.equal(row.costUsd.scenario, null);
	assert.equal(row.costUsd.savings, null);
	assert.equal(row.coverage.maintained, null);
	assert.ok(row.coverage.basis.length > 0);

	// Supplying one measurement reveals only that metric; the rest stay unknown.
	const partial = run([...BASE, "--mix", "50%", "--http-bytes", "500000"]).json()
		.rows[0];
	assert.equal(partial.variation.transferBytesPerMonth, -216000000000);
	assert.equal(partial.variation.cpuSecondsPerDay, null);
	assert.equal(partial.variation.memoryMbSecondsPerDay, null);
	assert.equal(partial.costUsd.savings, null);
	assert.equal(partial.coverage.maintained, null);
});

test("real measurements and tariffs produce exact CPU, memory, transfer and cost deltas", () => {
	const row = run([
		...BASE,
		"--mix",
		"50%",
		"--http-seconds",
		"2",
		"--http-bytes",
		"500000",
		"--browser-cpu-seconds",
		"0.5",
		"--http-cpu-seconds",
		"0.1",
		"--browser-memory-mb",
		"200",
		"--http-memory-mb",
		"50",
		"--server-month-usd",
		"72",
		"--database-month-usd",
		"18",
		"--storage-gb-month-usd",
		"0.023",
		"--transfer-gb-usd",
		"0.09",
	]).json().rows[0];
	assert.equal(row.scenario.http.executionSecondsPerAttempt, 2);
	closeRounded(
		row.scenario.http.slotOccupancySecondsPerAttempt,
		2 + 0.344,
		"http slot occupancy",
	);
	assert.equal(row.scenario.http.secondsPerDay, 4800 * 2);
	// Transfer: browser ingress shrinks, HTTP ingress is added.
	assert.equal(row.variation.transferBytesPerMonth, -216000000000);
	// CPU: 4800*0.5 + 4800*0.1 - 9600*0.5 = -1920 s/day.
	assert.equal(row.variation.cpuSecondsPerDay, -1920);
	// Memory: 4800*10*200 + 4800*2*50 - 9600*10*200 = -9,120,000 MB-seconds/day.
	assert.equal(row.variation.memoryMbSecondsPerDay, -9120000);
	// Baseline: 3 servers, 17.28 GB evidence -> 234.71 USD/month.
	assert.equal(row.baseline.servers, 3);
	assert.equal(row.scenario.servers, 2);
	assert.equal(row.costUsd.baseline, 234.71);
	assert.equal(row.costUsd.scenario, 162.36);
	assert.equal(row.costUsd.savings, 72.35);
	assert.equal(row.coverage.maintained, null);
});

test("json is deterministic and table and csv render the same rows", () => {
	const narrow = [...BASE, "--mix", "100%,50%", "--http-interval", "15m"];
	const a = run(narrow);
	const b = run(narrow);
	assert.equal(a.status, 0, a.stderr);
	assert.equal(a.stdout, b.stdout);
	assert.equal(a.stdout.trim().split("\n").length, 1);
	assert.equal(a.json().rows.length, 2);

	const csv = run([...narrow, "--format", "csv"]);
	assert.equal(csv.status, 0, csv.stderr);
	const csvLines = csv.stdout.trim().split("\n");
	assert.equal(csvLines.length, 3);
	assert.ok(csvLines[0].startsWith("profile,"));
	assert.ok(csvLines[0].includes("browserSecondsSavedPerDay"));
	assert.ok(csvLines[0].includes("transferVariationBytesPerMonth"));
	assert.ok(csvLines[0].includes("coverageMaintained"));

	const table = run([...narrow, "--format", "table"]);
	assert.equal(table.status, 0, table.stderr);
	const tableLines = table.stdout.trim().split("\n");
	assert.equal(tableLines.length, 3);
	assert.match(tableLines[0], /profile.*mix.*saved s\/d.*launch\/d/);
});
test("network cadences include one-minute checks through daily checks", () => {
	const minutes = [1, 2, 5, 10, 15, 30, 60, 360, 720, 1440];
	const result = run([...BASE, "--mix", "50%", "--http-interval", minutes.join(",")]);
	assert.equal(result.status, 0);
	assert.equal(result.stderr, "");
	assert.deepEqual(result.json().rows.map((row) => row.httpIntervalMinutes), minutes);
});
