#!/usr/bin/env node
// Capacity and cost calculator for the commerce reliability platform.
//
// Every figure is derived from the formulas below. This script measures nothing:
// runtime inputs are duty-cycle theory or explicit hypotheses, and unit prices are
// hypothetical. Read `assumptions[].basis` and `measured` before quoting a number.
//
// Formulas, per grid row:
//   runsPerJourneyDay     = 1440 / intervalMinutes + manualPerJourneyDay
//   logicalRunsPerDay     = stores * journeysPerStore * runsPerJourneyDay
//   attemptsPerRun        = (1 - p^(retries+1)) / (1 - p), or retries+1 when p = 1
//   attemptsPerDay        = logicalRunsPerDay * attemptsPerRun
//   logicalExecutionsPerSecond = logicalRunsPerDay / 86400
//   attemptExecutionsPerSecond = attemptsPerDay / 86400
//   meanConcurrency       = attemptsPerDay * durationSeconds / 86400   // browser time
//   meanSlotConcurrency   = (attemptsPerDay * durationSeconds
//                            + logicalRunsPerDay * loopSleepSeconds) / 86400
//   peakConcurrency       = peakMultiplier * meanSlotConcurrency
//   provisioned           = headroom * peakConcurrency
//   workers               = max(1, ceil(provisioned))        // one browser slot per worker
//   vcpu                  = workers                          // whole workers, never fractional
//   ramMB                 = workers * ramPerWorkerMB
//   cpuHoursPerMonth      = workers * 720                    // 30 days x 24 hours
//   dbOpsPerDay           = logicalRunsPerDay * dbOpsPerRun
//                           + attemptsPerDay * dbOpsPerAttempt
//                           + attemptsPerDay * durationSeconds * leasePulseOpsPerSecond
//   dbGrowthBytes         = attemptsPerDay * dbRowBytes * historyDays
//                           + logicalRunsPerDay * runRowBytes * historyDays
//                           // 900 B history metadata is database growth, not evidence
//   evidencePerAttempt    = shots * captureBytes
//   retentionDays         = (1-p)*successDays + p*failureDays
//   evidenceRetained      = attemptsPerDay * evidencePerAttempt * retentionDays
//   transferPerMonth      = evidenceRetained * readRatio
//   browserTrafficPerMonth= attemptsPerDay * 30 * browserBytesPerAttempt   // unbilled ingress
//   costUsd.compute       = round2(workers * 720 * computeCostPerVcpuHour)
//   costUsd.fixed         = round2(workers * fixedCostPerWorkerMonth)
//   costUsd.storage       = round2(evidenceRetained / 1e9 * storageCostPerGbMonth)
//   costUsd.transfer      = round2(transferPerMonth / 1e9 * transferCostPerGb)
//   costUsd.total         = sum of the four rounded components
//   perThousandUsd[k]     = round4(1000 * costUsd[k] / logicalRunsPerMonth)
//                           // per 1000 EXECUTIONS, never per customer
//   costPerClientUsd      = costUsd.total        // one organization owns the row
//   costPerClientPerStore = costUsd.total / stores  // allocation if 1 client per store
import process from "node:process";

const EXIT_USAGE = 2;
const SECONDS_PER_DAY = 86400;
const HOURS_PER_MONTH = 720;
const BYTES_PER_GB = 1e9;
const LOOP_SLEEP_SECONDS = 1; // Historical 8b95900 baseline, not 1.1A idle polling.
const LEASE_PULSE_OPS_PER_SECOND = 1; // apps/worker/loop.ts renews every 1000 ms
const DAYS_PER_MONTH = 30;
const MAX_RETRIES = 3;
const SCHEDULE_MINUTES = [5, 15, 30, 60, 360, 720, 1440];
const FORMATS = ["json", "table", "csv"];

// Baselines that mirror repository defaults: schema checks, worker loop and retention.
const FIXED = {
	vcpuPerWorker: 1,
	runRowBytes: 900,
	dbRowBytes: 2048,
	dbOpsPerRun: 4,
	dbOpsPerAttempt: 6,
	secondsPerDay: SECONDS_PER_DAY,
	hoursPerMonth: HOURS_PER_MONTH,
};

const DEFAULTS = {
	stores: [10, 100, 500, 1000, 5000, 10000],
	journeys: [1, 5, 10],
	intervalMinutes: [5, 15, 30, 60],
	durationSeconds: [5, 10, 20, 45],
	failureRate: 0.02,
	retries: 0,
	peakMultiplier: 2,
	headroom: 1.3,
	manualPerJourneyDay: 0,
	shots: 5,
	captureBytes: 120000,
	maxBytes: 104857600,
	successRetentionDays: 3,
	failureRetentionDays: 14,
	historyRetentionDays: 90,
	ramPerWorkerMB: 1024,
	computeCostPerVcpuHour: 0.04,
	fixedCostPerWorkerMonth: 12,
	storageCostPerGbMonth: 0.023,
	transferCostPerGb: 0.09,
	readRatio: 0.2,
	browserBytesPerAttempt: 2000000,
};

const DEFAULT_TABLE_CASE = {
	journeys: 5,
	intervalMinutes: 15,
	durationSeconds: 10,
};

// Three named stress scenarios. Each one overrides the scenario knobs after the CLI
// values, so an explicit --scenario supersedes the knobs it owns.
const SCENARIOS = {
	baseline: {
		note: "Steady state: low failure rate, no retries, modest peak and no manual traffic.",
		overrides: {
			failureRate: 0.02,
			retries: 0,
			peakMultiplier: 2,
			manualPerJourneyDay: 0,
		},
	},
	degraded: {
		note: "Failure and retry stress: a fifth of attempts fail and each run retries twice.",
		overrides: { failureRate: 0.2, retries: 2 },
	},
	burst: {
		note: "Peak and manual stress: three times the daily mean, higher headroom and manual runs.",
		overrides: { peakMultiplier: 3, headroom: 1.5, manualPerJourneyDay: 10 },
	},
};
const SCENARIO_NAMES = Object.keys(SCENARIOS);

const HELP = `capacity — reproducible capacity and hypothetical USD cost model

Usage
  node infra/scripts/capacity.mjs [options]
  node infra/scripts/capacity.mjs --runtime [JSON]  measured fixture, shared servers; see docs/architecture/runtime-capacity.md

Each run prints one machine-readable JSON document. With no axis option the grid is
6 stores x 3 journey counts x 4 intervals x 4 durations = 288 cells, and 3 named
scenarios per cell, for 864 rows.

Scenario knobs (single-case overrides)
  --stores <n[,n]>             stores in the model                 (default ${DEFAULTS.stores.join(",")})
  --journeys <n[,n]>           journeys per store                  (default ${DEFAULTS.journeys.join(",")})
  --interval <m[,m]>           schedule minutes, one of            (default ${DEFAULTS.intervalMinutes.join(",")})
                               ${SCHEDULE_MINUTES.join(", ")}
  --duration <s[,s]>           browser seconds per execution       (default ${DEFAULTS.durationSeconds.join(",s")})
  --failure-rate <p|p%>        chance one attempt fails            (default ${DEFAULTS.failureRate * 100}%)
  --retries <0..${MAX_RETRIES}>                 retries inside the run budget     (default ${DEFAULTS.retries})
  --peak-multiplier <x>        peak over the daily mean            (default ${DEFAULTS.peakMultiplier})
  --headroom <x>               provisioning over peak              (default ${DEFAULTS.headroom})
  --manual-per-journey-day <n> manual and preview runs per journey (default ${DEFAULTS.manualPerJourneyDay})
  --scenario <name[,name]>     named knob bundles:                       (default all three)
                               baseline, degraded, burst
                               baseline = 2% failure, no retries, x2 peak
                               degraded = 20% failure, 2 retries
                               burst    = x3 peak, x1.5 headroom, 10 manual/journey/day

Evidence and retention
  --shots <n>                  screenshots per attempt             (default ${DEFAULTS.shots})
  --capture-bytes <size>       bytes per screenshot, B|KB|MB|GB    (default ${DEFAULTS.captureBytes})
  --max-bytes <size>           workspace artifact budget            (default ${DEFAULTS.maxBytes})
  --history-retention <d>      run history days                    (default ${DEFAULTS.historyRetentionDays})
  --success-retention <d>      successful evidence days            (default ${DEFAULTS.successRetentionDays})
  --failure-retention <d>      failed evidence days                (default ${DEFAULTS.failureRetentionDays})

Hypothetical cost inputs, not a quote
  --compute-cost <usd>         USD per vCPU-hour                   (default ${DEFAULTS.computeCostPerVcpuHour})
  --fixed-cost <usd>           USD per worker instance per month   (default ${DEFAULTS.fixedCostPerWorkerMonth})
  --storage-cost <usd>         USD per GB-month retained           (default ${DEFAULTS.storageCostPerGbMonth})
  --transfer-cost <usd>        USD per GB transferred              (default ${DEFAULTS.transferCostPerGb})
  --read-ratio <0..1>          share of retained evidence read     (default ${DEFAULTS.readRatio})
  --browser-bytes <size>       browser bytes per attempt, unbilled ingress
                                                               (default ${DEFAULTS.browserBytesPerAttempt})
  --ram-per-worker <size>      RAM per worker, MB|GB               (default ${DEFAULTS.ramPerWorkerMB}MB)

Output
  --format <json|table|csv>    JSON document, aligned table or CSV  (default json)
  --summary                    assumptions plus the six-row default cost table
  --help                       this text

Cost denominators
  perThousandUsd is USD per 1000 executions (logical runs), never per 1000 customers.
  costPerClientUsd is the whole row total for one organization; costPerClientPerStoreUsd
  allocates it if one client owns each store. Provisioning charges whole workers.

Assumption basis
  Every assumption is labelled measured, hypothesis, theoretical or derived. No real
  workload was measured here, so no value is labelled measured. No capacity or worker is
  pooled between customers, and the calculator enforces no artifact cap: it reports
  evidenceWithinBudget as a flag only.

Examples
  node infra/scripts/capacity.mjs --summary
  node infra/scripts/capacity.mjs --stores 1000 --journeys 5 --interval 15m --duration 10s
  node infra/scripts/capacity.mjs --format table --stores 100 --journeys 5
  node infra/scripts/capacity.mjs --format csv --failure-rate 100% --retries 3 > /tmp/capacity.csv`;

class UsageError extends Error {}

function fail(message) {
	throw new UsageError(message);
}

const round2 = (value) => Math.round((value + Number.EPSILON) * 100) / 100;

function roundTo(value, digits) {
	const factor = 10 ** digits;
	return Math.round((value + Number.EPSILON) * factor) / factor;
}

const BYTE_UNITS = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9 };

function parseNumber(raw, label) {
	const text = String(raw).trim().replace(/^\$/, "");
	if (!/^-?\d+(?:\.\d+)?$/.test(text)) {
		fail(`${label} expects a number, received "${raw}"`);
	}
	const value = Number(text);
	if (!Number.isFinite(value)) fail(`${label} is not a finite number`);
	return value;
}

function parseBytes(raw, label) {
	const text = String(raw).trim();
	if (/^\d+$/.test(text)) return Number(text);
	const match = /^(\d+(?:\.\d+)?)\s*([A-Za-z]+)$/.exec(text);
	if (!match)
		fail(
			`${label} expects a size such as 120KB or 104857600, received "${raw}"`,
		);
	const factor = BYTE_UNITS[match[2].toLowerCase()];
	if (!factor)
		fail(`${label} unit "${match[2]}" is unsupported; use B, KB, MB or GB`);
	const bytes = Math.round(Number(match[1]) * factor);
	if (bytes <= 0) fail(`${label} must be greater than zero`);
	return bytes;
}

function parsePositive(
	raw,
	label,
	{ integer = false, max = Infinity, allowZero = false } = {},
) {
	const value = parseNumber(raw, label);
	if (integer && !Number.isInteger(value))
		fail(`${label} must be a whole number, received "${raw}"`);
	if (allowZero ? value < 0 : !(value > 0)) {
		fail(
			`${label} must be ${allowZero ? "zero or greater" : "greater than zero"}, received "${raw}"`,
		);
	}
	if (value > max) fail(`${label} must not exceed ${max}, received "${raw}"`);
	return value;
}

function parseSuffixed(raw, label, suffixes, scale = 1) {
	const text = String(raw).trim();
	const match = /^(\d+(?:\.\d+)?)\s*([A-Za-z]*)$/.exec(text);
	if (!match) fail(`${label} expects a number, received "${raw}"`);
	const suffix = match[2].toLowerCase();
	if (suffix && !suffixes.includes(suffix)) {
		fail(
			`${label} unit "${match[2]}" is unsupported; use ${suffixes.map((x) => x || "none").join(", ")}`,
		);
	}
	const value = Number(match[1]) * scale;
	if (!(value > 0))
		fail(`${label} must be greater than zero, received "${raw}"`);
	return value;
}

function parseDuration(raw) {
	const text = String(raw).trim();
	const match = /^(\d+(?:\.\d+)?)\s*([sm]?)$/i.exec(text);
	if (!match) fail(`--duration expects seconds such as 10s, received "${raw}"`);
	const suffix = match[2].toLowerCase();
	const multiplier = suffix === "m" ? 60 : 1;
	const seconds = Number(match[1]) * multiplier;
	if (!(seconds > 0)) fail("--duration must be greater than zero");
	return seconds;
}

function parseInterval(raw) {
	const minutes = parseSuffixed(raw, "--interval", ["", "m"], 1);
	if (!SCHEDULE_MINUTES.includes(minutes)) {
		fail(
			`--interval must be one of ${SCHEDULE_MINUTES.join(", ")} minutes, received "${raw}"`,
		);
	}
	return minutes;
}

function parseFailureRate(raw) {
	const text = String(raw).trim();
	const percent = text.endsWith("%");
	const value = parseNumber(
		percent ? text.slice(0, -1) : text,
		"--failure-rate",
	);
	const rate = percent ? value / 100 : value;
	if (!(rate >= 0 && rate <= 1)) {
		fail(
			`--failure-rate must be between 0 and 1 or 0% and 100%, received "${raw}"`,
		);
	}
	return rate;
}

function parseList(raw, label, parse) {
	const parts = String(raw)
		.split(",")
		.map((part) => part.trim())
		.filter(Boolean);
	if (!parts.length) fail(`${label} needs at least one value`);
	return [...new Set(parts.map((part) => parse(part)))].sort((a, b) => a - b);
}

function splitInline(arg) {
	const at = arg.indexOf("=");
	return at < 0 ? [arg, undefined] : [arg.slice(0, at), arg.slice(at + 1)];
}

function parseConfig(argv) {
	const config = {
		stores: [...DEFAULTS.stores],
		journeys: [...DEFAULTS.journeys],
		intervalMinutes: [...DEFAULTS.intervalMinutes],
		durationSeconds: [...DEFAULTS.durationSeconds],
		scenarios: [...SCENARIO_NAMES],
		explicit: new Set(),
		format: "json",
		summary: false,
		help: false,
	};
	const s = {
		failureRate: DEFAULTS.failureRate,
		retries: DEFAULTS.retries,
		peakMultiplier: DEFAULTS.peakMultiplier,
		headroom: DEFAULTS.headroom,
		manualPerJourneyDay: DEFAULTS.manualPerJourneyDay,
		shots: DEFAULTS.shots,
		captureBytes: DEFAULTS.captureBytes,
		maxBytes: DEFAULTS.maxBytes,
		historyRetentionDays: DEFAULTS.historyRetentionDays,
		successRetentionDays: DEFAULTS.successRetentionDays,
		failureRetentionDays: DEFAULTS.failureRetentionDays,
		ramPerWorkerMB: DEFAULTS.ramPerWorkerMB,
		computeCostPerVcpuHour: DEFAULTS.computeCostPerVcpuHour,
		fixedCostPerWorkerMonth: DEFAULTS.fixedCostPerWorkerMonth,
		storageCostPerGbMonth: DEFAULTS.storageCostPerGbMonth,
		transferCostPerGb: DEFAULTS.transferCostPerGb,
		readRatio: DEFAULTS.readRatio,
		browserBytesPerAttempt: DEFAULTS.browserBytesPerAttempt,
	};

	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (!arg.startsWith("-")) fail(`unexpected argument "${arg}"; run --help`);
		const [flag, inline] = splitInline(arg);
		const value = () => {
			if (inline !== undefined) return inline;
			const next = argv[index + 1];
			if (next === undefined || next.startsWith("--"))
				fail(`${flag} needs a value`);
			index += 1;
			return next;
		};
		const explicit = (...keys) => {
			for (const key of keys) config.explicit.add(key);
		};
		switch (flag) {
			case "--help":
			case "-h":
				config.help = true;
				break;
			case "--summary":
				config.summary = true;
				break;
			case "--stores":
				config.stores = parseList(value(), flag, (v) =>
					parsePositive(v, flag, { integer: true }),
				);
				break;
			case "--journeys":
				config.journeys = parseList(value(), flag, (v) =>
					parsePositive(v, flag, { integer: true }),
				);
				break;
			case "--interval":
				config.intervalMinutes = parseList(value(), flag, parseInterval);
				break;
			case "--duration":
				config.durationSeconds = parseList(value(), flag, parseDuration);
				break;
			case "--failure-rate":
				s.failureRate = parseFailureRate(value());
				explicit("failureRate");
				break;
			case "--retries":
				s.retries = parsePositive(value(), flag, {
					integer: true,
					max: MAX_RETRIES,
					allowZero: true,
				});
				explicit("retries");
				break;
			case "--peak-multiplier":
				s.peakMultiplier = parsePositive(value(), flag);
				explicit("peakMultiplier");
				break;
			case "--headroom":
				s.headroom = parsePositive(value(), flag);
				if (s.headroom < 1)
					fail("--headroom must be at least 1 to avoid optimistic pooling");
				explicit("headroom");
				break;
			case "--manual-per-journey-day":
				s.manualPerJourneyDay = parsePositive(value(), flag, {
					allowZero: true,
				});
				explicit("manualPerJourneyDay");
				break;
			case "--shots":
				s.shots = parsePositive(value(), flag, { integer: true });
				break;
			case "--capture-bytes":
				s.captureBytes = parseBytes(value(), flag);
				break;
			case "--max-bytes":
				s.maxBytes = parseBytes(value(), flag);
				break;
			case "--history-retention":
				s.historyRetentionDays = parseSuffixed(value(), flag, ["", "d"], 1);
				break;
			case "--success-retention":
				s.successRetentionDays = parseSuffixed(value(), flag, ["", "d"], 1);
				break;
			case "--failure-retention":
				s.failureRetentionDays = parseSuffixed(value(), flag, ["", "d"], 1);
				break;
			case "--browser-bytes":
				s.browserBytesPerAttempt = parseBytes(value(), flag);
				explicit("browserBytesPerAttempt");
				break;
			case "--ram-per-worker":
				s.ramPerWorkerMB = Math.round(parseBytes(value(), flag) / 1e6);
				if (!(s.ramPerWorkerMB > 0)) fail("--ram-per-worker is too small");
				break;
			case "--compute-cost":
				s.computeCostPerVcpuHour = parsePositive(value(), flag, {
					allowZero: true,
				});
				break;
			case "--fixed-cost":
				s.fixedCostPerWorkerMonth = parsePositive(value(), flag, {
					allowZero: true,
				});
				break;
			case "--storage-cost":
				s.storageCostPerGbMonth = parsePositive(value(), flag, {
					allowZero: true,
				});
				break;
			case "--transfer-cost":
				s.transferCostPerGb = parsePositive(value(), flag, { allowZero: true });
				break;
			case "--read-ratio": {
				s.readRatio = parseNumber(value(), flag);
				if (!(s.readRatio >= 0 && s.readRatio <= 1))
					fail("--read-ratio must be between 0 and 1");
				break;
			}
			case "--scenario": {
				const names = value()
					.split(",")
					.map((x) => x.trim())
					.filter(Boolean);
				if (!names.length) fail("--scenario needs at least one name");
				for (const name of names) {
					if (!SCENARIO_NAMES.includes(name)) {
						fail(
							`--scenario must be one of ${SCENARIO_NAMES.join(", ")}, received "${name}"`,
						);
					}
				}
				config.scenarios = SCENARIO_NAMES.filter((name) =>
					names.includes(name),
				);
				break;
			}
			case "--format": {
				const format = value().toLowerCase();
				if (!FORMATS.includes(format)) {
					fail(
						`--format must be one of ${FORMATS.join(", ")}, received "${format}"`,
					);
				}
				config.format = format;
				break;
			}
			default:
				fail(`unknown option "${flag}"; run --help`);
		}
	}

	if (s.failureRetentionDays < s.successRetentionDays) {
		fail("--failure-retention must not be shorter than --success-retention");
	}
	return { config, s };
}

function attemptsPerRun(failureRate, retries) {
	if (failureRate >= 1) return retries + 1;
	if (failureRate <= 0) return 1;
	return (1 - failureRate ** (retries + 1)) / (1 - failureRate);
}

// Scenario bundles fill only knobs the caller did not set explicitly, so an
// explicit single-case override always wins over a named scenario.
function scenarioInputs(s, name, explicit) {
	const merged = { ...s };
	for (const [key, value] of Object.entries(SCENARIOS[name].overrides)) {
		if (!explicit.has(key)) merged[key] = value;
	}
	return merged;
}

function modelRow(cell, s, scenarioName) {
	const runsPerJourneyDay = 1440 / cell.intervalMinutes + s.manualPerJourneyDay;
	const logicalRunsPerDay = cell.stores * cell.journeys * runsPerJourneyDay;
	const attempts = attemptsPerRun(s.failureRate, s.retries);
	const attemptsPerDay = logicalRunsPerDay * attempts;

	// Executions per second, quoted once for logical runs and once for attempts.
	const logicalExecutionsPerSecond = logicalRunsPerDay / SECONDS_PER_DAY;
	const attemptExecutionsPerSecond = attemptsPerDay / SECONDS_PER_DAY;

	// Browser time counts attempt seconds. Provisioning must also pay the one-second
	// worker loop sleep per logical run, because a slot is held for the whole tick.
	const meanConcurrency =
		(attemptsPerDay * cell.durationSeconds) / SECONDS_PER_DAY;
	const meanSlotConcurrency =
		(attemptsPerDay * cell.durationSeconds +
			logicalRunsPerDay * LOOP_SLEEP_SECONDS) /
		SECONDS_PER_DAY;
	const peakConcurrency = s.peakMultiplier * meanSlotConcurrency;
	const provisionedRaw = s.headroom * peakConcurrency;
	// Publish the rounded provisioning figure so workers can be recomputed from the output.
	const provisioned = roundTo(provisionedRaw, 6);
	const workers = Math.max(1, Math.ceil(provisioned));
	// Whole workers are charged: fractional vCPU would be optimistic pooling.
	const vcpu = workers;
	const cpuHoursPerMonth = workers * HOURS_PER_MONTH;

	const dbOpsPerDay =
		logicalRunsPerDay * FIXED.dbOpsPerRun +
		attemptsPerDay * FIXED.dbOpsPerAttempt +
		attemptsPerDay * cell.durationSeconds * LEASE_PULSE_OPS_PER_SECOND;
	// 900 B of history metadata is database growth, separate from the PNG evidence budget.
	const dbGrowthBytes =
		attemptsPerDay * FIXED.dbRowBytes * s.historyRetentionDays +
		logicalRunsPerDay * FIXED.runRowBytes * s.historyRetentionDays;

	const evidencePerAttempt = s.shots * s.captureBytes;
	const evidencePerDay = attemptsPerDay * evidencePerAttempt;
	// Retention is weighted per attempt slot by failure probability: a simplifying
	// projection that ignores whole-run outcomes and correlated attempts.
	const retentionDays =
		(1 - s.failureRate) * s.successRetentionDays +
		s.failureRate * s.failureRetentionDays;
	// Only PNG evidence is stored and transferred; history metadata stays in the database.
	const evidenceRetained = evidencePerDay * retentionDays;
	const transferPerMonth = evidenceRetained * s.readRatio;
	// Browser bytes are unbilled ingress, reported for network planning and not charged.
	const browserTrafficPerMonth =
		attemptsPerDay * DAYS_PER_MONTH * s.browserBytesPerAttempt;

	const cost = {
		compute: round2(cpuHoursPerMonth * s.computeCostPerVcpuHour),
		fixed: round2(workers * s.fixedCostPerWorkerMonth),
		storage: round2(
			(evidenceRetained / BYTES_PER_GB) * s.storageCostPerGbMonth,
		),
		transfer: round2((transferPerMonth / BYTES_PER_GB) * s.transferCostPerGb),
	};
	cost.total = round2(cost.compute + cost.fixed + cost.storage + cost.transfer);

	const logicalRunsPerMonth = logicalRunsPerDay * DAYS_PER_MONTH;
	// Denominator is executions, never customers: a customer runs many executions.
	const perThousand = {};
	for (const key of ["compute", "fixed", "storage", "transfer", "total"]) {
		perThousand[key] = roundTo((1000 * cost[key]) / logicalRunsPerMonth, 4);
	}

	return {
		scenario: scenarioName,
		stores: cell.stores,
		journeysPerStore: cell.journeys,
		intervalMinutes: cell.intervalMinutes,
		durationSeconds: cell.durationSeconds,
		logicalRunsPerDay: roundTo(logicalRunsPerDay, 3),
		logicalRunsPerMonth: roundTo(logicalRunsPerMonth, 1),
		logicalExecutionsPerSecond: roundTo(logicalExecutionsPerSecond, 6),
		attemptsPerRun: roundTo(attempts, 6),
		attemptsPerDay: roundTo(attemptsPerDay, 3),
		attemptsPerMonth: roundTo(attemptsPerDay * DAYS_PER_MONTH, 1),
		attemptExecutionsPerSecond: roundTo(attemptExecutionsPerSecond, 6),
		meanConcurrency: roundTo(meanConcurrency, 6),
		meanSlotConcurrency: roundTo(meanSlotConcurrency, 6),
		peakConcurrency: roundTo(peakConcurrency, 6),
		provisionedConcurrency: roundTo(provisioned, 6),
		workers,
		vcpu: roundTo(vcpu, 6),
		ramMB: workers * s.ramPerWorkerMB,
		cpuHoursPerMonth: roundTo(cpuHoursPerMonth, 4),
		dbOpsPerDay: roundTo(dbOpsPerDay, 1),
		dbGrowthBytes: Math.round(dbGrowthBytes),
		evidencePerDayBytes: Math.round(evidencePerDay),
		evidenceRetainedBytes: Math.round(evidenceRetained),
		evidenceWithinBudget: evidenceRetained <= s.maxBytes,
		transferBytesPerMonth: Math.round(transferPerMonth),
		browserTrafficBytesPerMonth: Math.round(browserTrafficPerMonth),
		costUsd: cost,
		perThousandUsd: perThousand,
		costPerClientUsd: cost.total,
		costPerClientPerStoreUsd: roundTo(cost.total / cell.stores, 4),
	};
}

function gridCells(config) {
	const cells = [];
	for (const scenario of config.scenarios) {
		for (const stores of config.stores) {
			for (const journeys of config.journeys) {
				for (const intervalMinutes of config.intervalMinutes) {
					for (const durationSeconds of config.durationSeconds) {
						cells.push({
							scenario,
							stores,
							journeys,
							intervalMinutes,
							durationSeconds,
						});
					}
				}
			}
		}
	}
	return cells;
}

const axis = (values, unit, note) => ({
	value: values.length === 1 ? values[0] : null,
	values: [...values],
	unit,
	basis: "hypothesis",
	note,
});

const fact = (value, unit, basis, note) => ({ value, unit, basis, note });

function assumptions(config, s) {
	return {
		stores: axis(
			config.stores,
			"stores",
			"Grid axis; one storefront per tenant store.",
		),
		journeysPerStore: axis(
			config.journeys,
			"journeys",
			"Grid axis; a journey is a monitored shopping path.",
		),
		intervalMinutes: axis(
			config.intervalMinutes,
			"minutes",
			`Repository schedule allowlist ${SCHEDULE_MINUTES.join("/")}.`,
		),
		durationSeconds: axis(
			config.durationSeconds,
			"seconds",
			"Execution wall time the scheduler charges to the daily browser budget.",
		),
		failureRate: fact(
			s.failureRate,
			"probability",
			"hypothesis",
			"Chance one attempt fails; drives retries, incidents and evidence retention.",
		),
		retries: fact(
			s.retries,
			"retries",
			"hypothesis",
			`Journey contract caps retries at ${MAX_RETRIES}.`,
		),
		peakMultiplier: fact(
			s.peakMultiplier,
			"x mean",
			"hypothesis",
			"Arrival bursts and initial jitter lift peak concurrency above the daily mean.",
		),
		headroom: fact(
			s.headroom,
			"x peak",
			"hypothesis",
			"Provisioning margin so spare capacity is never lent to another customer.",
		),
		manualPerJourneyDay: fact(
			s.manualPerJourneyDay,
			"runs/journey/day",
			"hypothesis",
			"Manual and preview runs share workers and daily quotas.",
		),
		shots: fact(
			s.shots,
			"screenshots/attempt",
			"theoretical",
			"One screenshot per step, bounded by the artifact budget.",
		),
		captureBytes: fact(
			s.captureBytes,
			"bytes",
			"hypothesis",
			"Typical PNG size; a workspace stops capturing when max_bytes is reached.",
		),
		maxBytes: fact(
			s.maxBytes,
			"bytes",
			"theoretical",
			"Schema default workspace max_bytes.",
		),
		successRetentionDays: fact(
			s.successRetentionDays,
			"days",
			"theoretical",
			"Successful evidence retention default.",
		),
		failureRetentionDays: fact(
			s.failureRetentionDays,
			"days",
			"theoretical",
			"Failed evidence retention default.",
		),
		historyRetentionDays: fact(
			s.historyRetentionDays,
			"days",
			"theoretical",
			"Run history retention default; bounds database growth.",
		),
		runRowBytes: fact(
			FIXED.runRowBytes,
			"bytes/run",
			"hypothesis",
			"Execution and usage metadata kept with history. Counted in database growth only.",
		),
		dbRowBytes: fact(
			FIXED.dbRowBytes,
			"bytes/attempt",
			"hypothesis",
			"Attempt steps and diagnostics JSONB payload.",
		),
		dbOpsPerRun: fact(
			FIXED.dbOpsPerRun,
			"statements/run",
			"theoretical",
			"Claim, load, finish and usage writes per execution.",
		),
		dbOpsPerAttempt: fact(
			FIXED.dbOpsPerAttempt,
			"statements/attempt",
			"theoretical",
			"Attempt insert, execution update, usage update and lease checks.",
		),
		vcpuPerWorker: fact(
			FIXED.vcpuPerWorker,
			"vCPU/worker",
			"theoretical",
			"One browser slot per worker process; extra replicas need isolated sockets. Whole workers are charged.",
		),
		ramPerWorkerMB: fact(
			s.ramPerWorkerMB,
			"MB",
			"hypothesis",
			"Node plus Chromium RSS for a single-slot worker.",
		),
		computeCostPerVcpuHour: fact(
			s.computeCostPerVcpuHour,
			"USD/vCPU-hour",
			"hypothesis",
			"Hypothetical on-demand price, not a vendor quote.",
		),
		fixedCostPerWorkerMonth: fact(
			s.fixedCostPerWorkerMonth,
			"USD/worker-month",
			"hypothesis",
			"Hypothetical base fee per isolated worker instance.",
		),
		storageCostPerGbMonth: fact(
			s.storageCostPerGbMonth,
			"USD/GB-month",
			"hypothesis",
			"Hypothetical private object storage price.",
		),
		transferCostPerGb: fact(
			s.transferCostPerGb,
			"USD/GB",
			"hypothesis",
			"Hypothetical egress price for streamed evidence.",
		),
		readRatio: fact(
			s.readRatio,
			"fraction",
			"hypothesis",
			"Share of retained evidence read per month.",
		),
		browserBytesPerAttempt: fact(
			s.browserBytesPerAttempt,
			"bytes/attempt",
			"hypothesis",
			"Unbilled ingress: page, image and script bytes fetched per attempt. Reported for network planning, never charged.",
		),
		loopSleepSeconds: fact(
			LOOP_SLEEP_SECONDS,
			"seconds/run",
			"theoretical",
			"Historical baseline: worker tick sleeps one second per logical run; 1.1A polls when idle.",
		),
		leasePulseOpsPerSecond: fact(
			LEASE_PULSE_OPS_PER_SECOND,
			"statements/second/attempt",
			"theoretical",
			"Lease renewal runs every 1000 ms while an attempt is running.",
		),
		pooling: fact(
			"excluded",
			"mode",
			"hypothesis",
			"No worker or capacity is shared between customers; provisioning charges whole workers.",
		),
		artifactCapEnforced: fact(
			"reported",
			"mode",
			"theoretical",
			"evidenceWithinBudget is a flag only. This calculator truncates nothing.",
		),
		billingRoundingUsd: fact(
			0.01,
			"USD",
			"theoretical",
			"Components round to cents before summing.",
		),
	};
}

// The default table always uses the six store sizes with the documented
// 5 journeys / 15 minute / 10 second case, under the first selected scenario.
function defaultTable(config, s) {
	const scenarioName = config.scenarios[0];
	return DEFAULTS.stores.map((stores) => {
		const row = modelRow(
			{
				stores,
				journeys: DEFAULT_TABLE_CASE.journeys,
				intervalMinutes: DEFAULT_TABLE_CASE.intervalMinutes,
				durationSeconds: DEFAULT_TABLE_CASE.durationSeconds,
			},
			scenarioInputs(s, scenarioName, config.explicit),
			scenarioName,
		);
		return {
			scenario: row.scenario,
			stores: row.stores,
			journeysPerStore: row.journeysPerStore,
			intervalMinutes: row.intervalMinutes,
			durationSeconds: row.durationSeconds,
			logicalRunsPerDay: row.logicalRunsPerDay,
			logicalRunsPerMonth: row.logicalRunsPerMonth,
			attemptsPerDay: row.attemptsPerDay,
			peakConcurrency: row.peakConcurrency,
			workers: row.workers,
			costUsd: row.costUsd,
			perThousandUsd: row.perThousandUsd,
			costPerClientUsd: row.costPerClientUsd,
			costPerClientPerStoreUsd: row.costPerClientPerStoreUsd,
		};
	});
}

function buildDocument(config, s) {
	const rows = gridCells(config).map((cell) =>
		modelRow(
			cell,
			scenarioInputs(s, cell.scenario, config.explicit),
			cell.scenario,
		),
	);
	const out = {
		model: "crp-capacity",
		version: 1,
		scenarios: config.scenarios.map((name) => ({
			name,
			note: SCENARIOS[name].note,
			...SCENARIOS[name].overrides,
		})),
		scenario: {
			stores: config.stores,
			journeysPerStore: config.journeys,
			intervalMinutes: config.intervalMinutes,
			durationSeconds: config.durationSeconds,
			failureRate: s.failureRate,
			retries: s.retries,
			peakMultiplier: s.peakMultiplier,
			headroom: s.headroom,
			manualPerJourneyDay: s.manualPerJourneyDay,
		},
		assumptions: assumptions(config, s),
		measured: [],
		measurementNote:
			"No real workload was measured: no store, browser or cloud bill. Concurrency is duty-cycle arithmetic, failure and peak inputs are hypotheses, and cost inputs are hypothetical unit prices. Treat every row as a projection.",
		rowCount: rows.length,
		defaultTable: defaultTable(config, s),
		rows,
	};
	return out;
}

const TABLE_COLUMNS = [
	["scenario", 8, (r) => String(r.scenario ?? "-")],
	["stores", 6, (r) => String(r.stores)],
	["journ", 5, (r) => String(r.journeysPerStore)],
	["int", 4, (r) => String(r.intervalMinutes)],
	["dur", 4, (r) => String(r.durationSeconds)],
	["runs/d", 9, (r) => fixed(r.logicalRunsPerDay)],
	["att/d", 9, (r) => fixed(r.attemptsPerDay)],
	["EPS", 8, (r) => fixed(r.logicalExecutionsPerSecond)],
	["mean", 7, (r) => fixed(r.meanConcurrency)],
	["slot", 7, (r) => fixed(r.meanSlotConcurrency)],
	["peak", 7, (r) => fixed(r.peakConcurrency)],
	["prov", 7, (r) => fixed(r.provisionedConcurrency)],
	["workers", 7, (r) => String(r.workers)],
	["vCPU", 7, (r) => fixed(r.vcpu)],
	["RAM MB", 8, (r) => String(r.ramMB)],
	["GB kept", 10, (r) => fixed(r.evidenceRetainedBytes / BYTES_PER_GB)],
	["cost USD/mo", 11, (r) => r.costUsd.total.toFixed(2)],
	["USD/1k exec", 11, (r) => r.perThousandUsd.total.toFixed(4)],
];

function fixed(value) {
	if (Number.isInteger(value)) return String(value);
	return value.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

function renderTable(rows) {
	const header = TABLE_COLUMNS.map(([title, width]) =>
		title.padEnd(width),
	).join(" ");
	const lines = [header];
	for (const row of rows) {
		lines.push(
			TABLE_COLUMNS.map(([, width, cell]) => cell(row).padEnd(width)).join(" "),
		);
	}
	return lines.join("\n");
}

const CSV_COLUMNS = [
	["scenario", (r) => r.scenario],
	["stores", (r) => r.stores],
	["journeysPerStore", (r) => r.journeysPerStore],
	["intervalMinutes", (r) => r.intervalMinutes],
	["durationSeconds", (r) => r.durationSeconds],
	["logicalRunsPerDay", (r) => r.logicalRunsPerDay],
	["logicalRunsPerMonth", (r) => r.logicalRunsPerMonth],
	["logicalExecutionsPerSecond", (r) => r.logicalExecutionsPerSecond],
	["attemptsPerDay", (r) => r.attemptsPerDay],
	["attemptExecutionsPerSecond", (r) => r.attemptExecutionsPerSecond],
	["attemptsPerMonth", (r) => r.attemptsPerMonth],
	["meanConcurrency", (r) => r.meanConcurrency],
	["meanSlotConcurrency", (r) => r.meanSlotConcurrency],
	["peakConcurrency", (r) => r.peakConcurrency],
	["provisionedConcurrency", (r) => r.provisionedConcurrency],
	["workers", (r) => r.workers],
	["vcpu", (r) => r.vcpu],
	["ramMB", (r) => r.ramMB],
	["cpuHoursPerMonth", (r) => r.cpuHoursPerMonth],
	["dbOpsPerDay", (r) => r.dbOpsPerDay],
	["dbGrowthBytes", (r) => r.dbGrowthBytes],
	["evidenceRetainedBytes", (r) => r.evidenceRetainedBytes],
	["transferBytesPerMonth", (r) => r.transferBytesPerMonth],
	["browserTrafficBytesPerMonth", (r) => r.browserTrafficBytesPerMonth],
	["costCompute", (r) => r.costUsd.compute],
	["costFixed", (r) => r.costUsd.fixed],
	["costStorage", (r) => r.costUsd.storage],
	["costTransfer", (r) => r.costUsd.transfer],
	["costTotal", (r) => r.costUsd.total],
	["usdPerThousandExecutions", (r) => r.perThousandUsd.total],
	["costPerClientUsd", (r) => r.costPerClientUsd],
	["costPerClientPerStoreUsd", (r) => r.costPerClientPerStoreUsd],
];

function renderCsv(rows) {
	const lines = [CSV_COLUMNS.map(([name]) => name).join(",")];
	for (const row of rows) {
		lines.push(CSV_COLUMNS.map(([, cell]) => cell(row)).join(","));
	}
	return lines.join("\n");
}

// Human-readable default cost table, used by `--summary --format table`.
function renderDefaultTable(doc) {
	const lines = [
		`crp-capacity default table: ${DEFAULT_TABLE_CASE.journeys} journeys per store, ` +
			`${DEFAULT_TABLE_CASE.intervalMinutes} minute interval, ${DEFAULT_TABLE_CASE.durationSeconds} second runs`,
		`grid rows: ${doc.rowCount}`,
		"",
		"stores  runs/day  att/day  peak     workers  USD/mo   USD/1k exec",
	];
	for (const row of doc.defaultTable) {
		lines.push(
			[
				String(row.stores).padStart(6),
				fixed(row.logicalRunsPerDay).padStart(9),
				fixed(row.attemptsPerDay).padStart(8),
				fixed(row.peakConcurrency).padStart(8),
				String(row.workers).padStart(8),
				row.costUsd.total.toFixed(2).padStart(8),
				row.perThousandUsd.total.toFixed(4).padStart(11),
			].join(" "),
		);
	}
	lines.push("", doc.measurementNote);
	return lines.join("\n");
}

function runtime(options) {
	const settings = {
		workersPerServer: null,
		slotsPerWorker: 1,
		serverMonthUsd: null,
		storageGbMonthUsd: null,
		workspaceCount: 1,
		failureRate: 0,
		retries: 0,
		bytesPerAttempt: null,
	};
	if (!options || Array.isArray(options) || typeof options !== "object")
		throw new UsageError("expected runtime options object");
	for (const [key, value] of Object.entries(options)) {
		if (!Object.hasOwn(settings, key) || !Number.isFinite(value) || value < 0)
			throw new UsageError("invalid runtime option");
		if (
			["workersPerServer", "slotsPerWorker", "workspaceCount"].includes(key) &&
			(!Number.isSafeInteger(value) || value < 1)
		)
			throw new UsageError("expected positive count");
		settings[key] = value;
	}
	const {
		workersPerServer,
		slotsPerWorker,
		workspaceCount,
		serverMonthUsd,
		storageGbMonthUsd,
		retries,
		failureRate,
	} = settings;
	if (failureRate > 1 || !Number.isInteger(retries) || retries > MAX_RETRIES)
		throw new UsageError("invalid retry scenario");
	// One observed six-run mix. Evidence is a lower bound, not an average PNG size.
	const browserSecondsPerAttempt = 6173 / 6000;
	const bytes = settings.bytesPerAttempt ?? 7074 / 6;
	const rows = [10, 50, 100, 500, 1000].map((stores) => {
		const {
			logicalRunsPerDay,
			logicalRunsPerMonth,
			attemptsPerDay,
			meanConcurrency,
		} = modelRow(
			{
				stores,
				journeys: 5,
				intervalMinutes: 15,
				durationSeconds: browserSecondsPerAttempt,
			},
			{ ...DEFAULTS, retries, failureRate },
			"runtime",
		);
		const slots = Math.ceil(
			meanConcurrency * DEFAULTS.peakMultiplier * DEFAULTS.headroom,
		);
		const workers = Math.ceil(slots / slotsPerWorker);
		const servers =
			workersPerServer === null ? null : Math.ceil(workers / workersPerServer);
		const evidenceWrittenBytesMonth = attemptsPerDay * 30 * bytes;
		const storageUsd =
			storageGbMonthUsd === null
				? null
				: (evidenceWrittenBytesMonth / 1e9) * storageGbMonthUsd;
		const total =
			servers === null || serverMonthUsd === null || storageUsd === null
				? null
				: servers * serverMonthUsd + storageUsd;
		return {
			stores,
			logicalRunsPerDay,
			attemptsPerDay,
			meanConcurrency,
			slots,
			workers,
			servers,
			retryBrowserSecondsPerDay:
				(attemptsPerDay - logicalRunsPerDay) * browserSecondsPerAttempt,
			evidenceWrittenBytesMonth,
			storageUsd,
			perThousandUsd:
				total === null ? null : (1000 * total) / logicalRunsPerMonth,
			perWorkspaceUsd: total === null ? null : total / workspaceCount,
		};
	});
	return {
		basis:
			"Fixture demand only; not sustainable capacity. Full month of evidence writes retained. Excludes database and transfer.",
		settings,
		browserSecondsPerAttempt,
		rows,
	};
}

function main(argv) {
	let parsed;
	try {
		if (argv[0] === "--runtime") {
			if (argv.length > 2)
				throw new UsageError("expected a single JSON object");
			process.stdout.write(
				`${JSON.stringify(runtime(JSON.parse(argv[1] ?? "{}")))}\n`,
			);
			return 0;
		}
		parsed = parseConfig(argv);
	} catch (err) {
		if (err instanceof SyntaxError) {
			process.stderr.write("capacity: invalid runtime JSON\n");
			return EXIT_USAGE;
		}
		if (err instanceof UsageError) {
			process.stderr.write(`capacity: ${err.message}\n`);
			return EXIT_USAGE;
		}
		throw err;
	}
	if (parsed.config.help) {
		process.stdout.write(`${HELP}\n`);
		return 0;
	}
	const doc = buildDocument(parsed.config, parsed.s);
	if (parsed.config.format === "json") {
		if (parsed.config.summary) {
			const { rows, ...summary } = doc;
			process.stdout.write(`${JSON.stringify({ ...summary, rows: [] })}\n`);
			return 0;
		}
		process.stdout.write(`${JSON.stringify(doc)}\n`);
		return 0;
	}
	if (parsed.config.format === "table") {
		process.stdout.write(
			`${parsed.config.summary ? renderDefaultTable(doc) : renderTable(doc.rows)}\n`,
		);
		return 0;
	}
	process.stdout.write(`${renderCsv(doc.rows)}\n`);
	return 0;
}

// A closed downstream pipe (for example `| head`) is a normal end of output, not a crash.
process.stdout.on("error", (err) => {
	if (err.code !== "EPIPE") throw err;
});
process.exitCode = main(process.argv.slice(2));
