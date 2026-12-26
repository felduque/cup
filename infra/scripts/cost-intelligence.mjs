#!/usr/bin/env node
// Cost intelligence calculator for CUP: demand, time separation, topology, evidence,
// shared resources, configurable prices, sensitivity, break-even and idle capacity.
//
// Advisory only: this script measures nothing and invents no price. Every price input
// defaults to null (unknown). Capacity fields are arithmetic at full slot occupancy,
// not a sustainable capacity guarantee. infra/scripts/capacity.mjs stays unchanged;
// this calculator is standalone and reuses compatible formulas and parser helpers.
//
// Formulas (per row; p = failureRate, r = retries):
//   runsPerJourneyDay      = 1440 / intervalMinutes + manualPerJourneyDay
//   logicalRunsPerDay      = stores * journeysPerStore * runsPerJourneyDay
//   attemptsPerRun         = (1 - p^(r+1)) / (1 - p), or r + 1 when p = 1
//   attemptsPerDay         = logicalRunsPerDay * attemptsPerRun
//   slotOccupancySeconds   = (effectiveExecutionSeconds + infrastructureSeconds) / slotEfficiency
//   infrastructureSeconds is a hypothesis until slot-level traces are available.
//   meanBrowserConcurrency = attemptsPerDay * effectiveExecutionSeconds / 86400
//   meanSlotConcurrency    = attemptsPerDay * slotOccupancySeconds / 86400
//   peakSlotConcurrency    = peakMultiplier * meanSlotConcurrency
//   workers                = max(1, ceil(headroom * peakSlotConcurrency / slotsPerWorker))
//   servers                = max(1, ceil(workers / workersPerServer))
//   provisionedSlots       = servers * workersPerServer * slotsPerWorker
//   estimatedMaxAttemptsPerDay = provisionedSlots * 86400 / slotOccupancySeconds
//   estimatedMaxRunsPerDay     = estimatedMaxAttemptsPerDay / attemptsPerRun
//   idleSlotFraction       = 1 - meanSlotConcurrency / provisionedSlots
//   evidenceRetainedBytes  = attemptsPerDay * shots * captureBytes
//                            * ((1 - p) * successRetentionDays + p * failureRetentionDays)
//   transferBytesPerMonth  = evidenceRetainedBytes * readRatio
//   dbGrowthBytes          = historyRetentionDays * (attemptsPerDay * 2048 + logicalRunsPerDay * 900)
//   fixedCostUsd           = round2(servers * serverMonthUsd) + round2(databaseMonthUsd)
//   variableCostUsd        = round2(evidenceRetainedBytes / 1e9 * storageGbMonthUsd)
//                            + round2(transferBytesPerMonth / 1e9 * transferGbUsd)
//   totalCostUsd           = fixedCostUsd + variableCostUsd
//   perThousandUsd         = 1000 * component / logicalRunsPerMonth
//   perStoreMonthUsd       = totalCostUsd / stores; perWorkspaceMonthUsd = total / workspaces
//   marginalCostPerAttempt = (evidencePerAttempt * retentionDays / 1e9) * storageGbMonthUsd
//                            + (evidencePerAttempt * retentionDays * readRatio / 1e9) * transferGbUsd
//   retryCostUsd           = retryServers * serverMonthUsd
//                            + retryEvidenceRetainedBytes / 1e9 * storageGbMonthUsd
//                            + retryTransferBytesPerMonth / 1e9 * transferGbUsd
//   breakEvenStores        = ceil(fixedCost / (pricePerStoreMonthUsd - variableCostPerStore))
//   grossMarginPct         = 100 * (revenueUsd - totalCostUsd) / revenueUsd
import process from "node:process";

const EXIT_USAGE = 2;
const SECONDS_PER_DAY = 86400;
const HOURS_PER_MONTH = 720;
const BYTES_PER_GB = 1e9;
const DAYS_PER_MONTH = 30;
const MAX_RETRIES = 3;
const LEASE_PULSE_OPS_PER_SECOND = 1;
const DB_OPS_PER_RUN = 4;
const DB_OPS_PER_ATTEMPT = 6;
const RUN_ROW_BYTES = 900;
const DB_ROW_BYTES = 2048;

// Observed short-burst baselines from docs/testing/runtime-benchmarks.md. The 1x1
// throughput includes queueing, client polling and synchronization.
const OBSERVED = {
	source: "docs/testing/runtime-benchmarks.md",
	oneWorkerOneSlotRunsPerMinute: 25.4,
	oneWorkerTwoSlotsRunsPerMinute: 45.59,
	twoWorkersOneSlotRunsPerMinute: 40.13,
	browserTaskLimit: 192,
	fixtureBrowserSecondsPerAttempt: 6173 / 6000,
	clientCycleSecondsPerRun: 60 / 25.4,
	relativeEfficiencyOneWorkerTwoSlots: 45.59 / (2 * 25.4),
	relativeEfficiencyTwoWorkersOneSlot: 40.13 / (2 * 25.4),
};

// Four mandatory modeling profiles; not authorized external measurements.
const PROFILES = [
	{
		name: "synthetic-local",
		seconds: 1,
		note: "Synthetic local fixture; modeled 1 second.",
	},
	{
		name: "optimized-store",
		seconds: 5,
		note: "Optimized commerce; modeled 5 seconds.",
	},
	{
		name: "standard-store",
		seconds: 10,
		note: "Standard commerce; modeled 10 seconds.",
	},
	{
		name: "complex-store",
		seconds: 30,
		note: "Complex commerce; modeled 30 seconds.",
	},
];
const PROFILE_NAMES = PROFILES.map((profile) => profile.name);
const STORES = [10, 50, 100, 500, 1000, 5000, 10000];
const JOURNEYS = [1, 5, 10];
const SCHEDULE_MINUTES = [5, 15, 30, 60];
const FORMATS = ["json", "table", "csv"];

const DEFAULTS = {
	failureRate: 0.02,
	retries: 0,
	peakMultiplier: 2,
	headroom: 1.3,
	manualPerJourneyDay: 0,
	infrastructureSeconds: 0.344,
	slotEfficiency: 1,
	navigationShare: 1,
	slotsPerWorker: 1,
	workersPerServer: 1,
	workspaces: null,
	shots: 5,
	captureBytes: 120000,
	successRetentionDays: 3,
	failureRetentionDays: 14,
	historyRetentionDays: 90,
	readRatio: 0.2,
	browserBytesPerAttempt: 2000000,
	serverMonthUsd: null,
	databaseMonthUsd: null,
	storageGbMonthUsd: null,
	transferGbUsd: null,
	pricePerStoreMonthUsd: null,
	pricePerThousandExecutionsUsd: null,
	serverVcpu: null,
	serverMemoryMb: null,
	serverPids: null,
	serverStorageGb: null,
	vcpuPerSlot: null,
	memoryMbPerSlot: null,
	pidsPerSlot: null,
};

const HELP = `cost-intelligence — advisory demand, time and cost model with configurable prices

Usage
  node infra/scripts/cost-intelligence.mjs [options]

Independent of commercial billing and of infra/scripts/capacity.mjs (unchanged).
Each run prints one JSON document by default. No prices are invented: every price input
defaults to unknown (null), and totals stay null until all four cost prices are supplied.
Capacity fields are arithmetic projections at full slot occupancy, not a sustainable capacity guarantee.

Profiles (modeled execution seconds; scenarios, not authorized external measurements)
  --profile <name[,name]>       synthetic-local (1s), optimized-store (5s),
                                standard-store (10s), complex-store (30s)  (default all)
  --stores <n[,n]>              stores in the model   (default ${STORES.join(",")})
  --journeys <n[,n]>            journeys per store     (default ${JOURNEYS.join(",")})
  --interval <m[,m]>            schedule minutes; one of ${SCHEDULE_MINUTES.join(", ")} (default all four)

Workload and time separation
  --failure-rate <p|p%>         chance one attempt fails             (default 2%)
  --retries <0..${MAX_RETRIES}>              retries per run                      (default 0)
  --peak-multiplier <x>         peak over the daily mean             (default 2)
  --headroom <x>                provisioning over peak, at least 1    (default 1.3)
  --manual-per-journey-day <n>  manual runs per journey per day       (default 0)
  --infrastructure-seconds <s>  assumed per-attempt overhead (default 0.344, not measured)
  --slot-efficiency <0..1]      slot throughput factor                (default 1)
  --navigation-share <0..1>     share of execution counted as navigation (default 1)

Topology and shared resources
  --slots-per-worker <n>        slots per worker                      (default 1)
  --workers-per-server <n>      workers per server                    (default 1)
  --workspaces <n>              workspaces for allocation             (default one per store)
  --shots <n>                   screenshots per attempt               (default 5)
  --capture-bytes <size>        bytes per screenshot, B|KB|MB|GB      (default 120000)
  --success-retention <d>       successful evidence retention days    (default 3)
  --failure-retention <d>       failed evidence retention days        (default 14)
  --history-retention <d>       run history retention days            (default 90)
  --read-ratio <0..1>           share of retained evidence read       (default 0.2)
  --browser-bytes <size>        unbilled browser ingress per attempt  (default 2000000)

Configurable prices (no defaults; null means unknown)
  --server-month-usd <usd>      allocated monthly cost of one server
  --database-month-usd <usd>    shared monthly database cost for the modeled row
  --storage-gb-month-usd <usd>  USD per GB-month of retained evidence
  --transfer-gb-usd <usd>       USD per GB of evidence egress
  --price-per-store-month-usd <usd>              revenue per store per month
  --price-per-thousand-executions-usd <usd>      revenue per 1000 logical executions

Optional server envelope limits (null unless supplied)
  --server-vcpu <n>             server vCPU limit
  --vcpu-per-slot <n>           vCPU per slot
  --server-memory-mb <size>     server memory limit, MB or size suffix
  --memory-mb-per-slot <size>   memory per slot, MB or size suffix
  --server-pids <n>             server process/task limit
  --pids-per-slot <n>           processes per slot
  --server-storage-gb <n>       available storage for retained evidence, decimal GB

Output
  --format <json|table|csv>     output shape                         (default json)
  --help, -h                    this text

Observed baseline (docs/testing/runtime-benchmarks.md)
  One worker / one slot: 25.40 runs/min -> 2.362205 s client cycle, not slot occupancy.
  One worker / two slots: 45.59 runs/min (relative efficiency 0.8974); two workers / one
  slot: 40.13 runs/min (0.7900); two workers / two slots aborted at 192 tasks.
  Queue and client delays are not slot overhead. Replace the hypothesis with
  measured resource occupancy before provisioning.

Examples
  node infra/scripts/cost-intelligence.mjs --help
  node infra/scripts/cost-intelligence.mjs --profile standard-store --stores 10,100,1000 --journeys 5 --interval 15m --format table
  node infra/scripts/cost-intelligence.mjs --profile standard-store --stores 1000 --journeys 5 --interval 15m --server-month-usd 72 --database-month-usd 18 --storage-gb-month-usd 0.023 --transfer-gb-usd 0.09`;

class UsageError extends Error {}

function fail(message) {
	throw new UsageError(message);
}

function roundTo(value, digits) {
	const factor = 10 ** digits;
	return Math.round((value + Number.EPSILON) * factor) / factor;
}

const round1 = (value) => roundTo(value, 1);
const round2 = (value) => roundTo(value, 2);
const round3 = (value) => roundTo(value, 3);
const round4 = (value) => roundTo(value, 4);
const round6 = (value) => roundTo(value, 6);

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

// Plain numbers are megabytes; suffixed sizes (for example 4GB) are converted to MB.
function parseMegabytes(raw, label) {
	const text = String(raw).trim();
	if (/^\d+(?:\.\d+)?$/.test(text)) {
		const mb = Number(text);
		if (!(mb > 0))
			fail(`${label} must be greater than zero, received "${raw}"`);
		return mb;
	}
	const mb = parseBytes(text, label) / 1e6;
	if (!(mb > 0)) fail(`${label} is too small`);
	return mb;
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

function parseCsv(raw, label) {
	const parts = String(raw)
		.split(",")
		.map((part) => part.trim())
		.filter(Boolean);
	if (!parts.length) fail(`${label} needs at least one value`);
	return parts;
}

function parseList(raw, label, parse) {
	return [...new Set(parseCsv(raw, label).map(parse))].sort((a, b) => a - b);
}

function splitInline(arg) {
	const at = arg.indexOf("=");
	return at < 0 ? [arg, undefined] : [arg.slice(0, at), arg.slice(at + 1)];
}

function parseConfig(argv) {
	const config = {
		stores: [...STORES],
		journeys: [...JOURNEYS],
		intervalMinutes: [...SCHEDULE_MINUTES],
		profiles: [...PROFILES],
		format: "json",
		help: false,
	};
	const s = { ...DEFAULTS };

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
		switch (flag) {
			case "--help":
			case "-h":
				config.help = true;
				break;
			case "--profile": {
				const names = parseCsv(value(), flag);
				for (const name of names) {
					if (!PROFILE_NAMES.includes(name)) {
						fail(
							`--profile must be one of ${PROFILE_NAMES.join(", ")}, received "${name}"`,
						);
					}
				}
				config.profiles = PROFILES.filter((profile) =>
					names.includes(profile.name),
				);
				break;
			}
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
			case "--failure-rate":
				s.failureRate = parseFailureRate(value());
				break;
			case "--retries":
				s.retries = parsePositive(value(), flag, {
					integer: true,
					max: MAX_RETRIES,
					allowZero: true,
				});
				break;
			case "--peak-multiplier":
				s.peakMultiplier = parsePositive(value(), flag);
				break;
			case "--headroom":
				s.headroom = parsePositive(value(), flag);
				if (s.headroom < 1)
					fail("--headroom must be at least 1 to avoid optimistic pooling");
				break;
			case "--manual-per-journey-day":
				s.manualPerJourneyDay = parsePositive(value(), flag, {
					allowZero: true,
				});
				break;
			case "--infrastructure-seconds":
				s.infrastructureSeconds = parsePositive(value(), flag, {
					allowZero: true,
				});
				break;
			case "--slot-efficiency":
				s.slotEfficiency = parseNumber(value(), flag);
				if (!(s.slotEfficiency > 0 && s.slotEfficiency <= 1))
					fail("--slot-efficiency must be greater than zero and at most 1");
				break;
			case "--navigation-share":
				s.navigationShare = parseNumber(value(), flag);
				if (!(s.navigationShare >= 0 && s.navigationShare <= 1))
					fail("--navigation-share must be between 0 and 1");
				break;
			case "--slots-per-worker":
				s.slotsPerWorker = parsePositive(value(), flag, { integer: true });
				break;
			case "--workers-per-server":
				s.workersPerServer = parsePositive(value(), flag, { integer: true });
				break;
			case "--workspaces":
				s.workspaces = parsePositive(value(), flag, { integer: true });
				break;
			case "--shots":
				s.shots = parsePositive(value(), flag, { integer: true });
				break;
			case "--capture-bytes":
				s.captureBytes = parseBytes(value(), flag);
				break;
			case "--success-retention":
				s.successRetentionDays = parseSuffixed(value(), flag, ["", "d"], 1);
				break;
			case "--failure-retention":
				s.failureRetentionDays = parseSuffixed(value(), flag, ["", "d"], 1);
				break;
			case "--history-retention":
				s.historyRetentionDays = parseSuffixed(value(), flag, ["", "d"], 1);
				break;
			case "--read-ratio":
				s.readRatio = parseNumber(value(), flag);
				if (!(s.readRatio >= 0 && s.readRatio <= 1))
					fail("--read-ratio must be between 0 and 1");
				break;
			case "--browser-bytes":
				s.browserBytesPerAttempt = parseBytes(value(), flag);
				break;
			case "--server-month-usd":
				s.serverMonthUsd = parsePositive(value(), flag, { allowZero: true });
				break;
			case "--database-month-usd":
				s.databaseMonthUsd = parsePositive(value(), flag, { allowZero: true });
				break;
			case "--storage-gb-month-usd":
				s.storageGbMonthUsd = parsePositive(value(), flag, {
					allowZero: true,
				});
				break;
			case "--transfer-gb-usd":
				s.transferGbUsd = parsePositive(value(), flag, { allowZero: true });
				break;
			case "--price-per-store-month-usd":
				s.pricePerStoreMonthUsd = parsePositive(value(), flag, {
					allowZero: true,
				});
				break;
			case "--price-per-thousand-executions-usd":
				s.pricePerThousandExecutionsUsd = parsePositive(value(), flag, {
					allowZero: true,
				});
				break;
			case "--server-vcpu":
				s.serverVcpu = parsePositive(value(), flag);
				break;
			case "--vcpu-per-slot":
				s.vcpuPerSlot = parsePositive(value(), flag);
				break;
			case "--server-memory-mb":
				s.serverMemoryMb = parseMegabytes(value(), flag);
				break;
			case "--memory-mb-per-slot":
				s.memoryMbPerSlot = parseMegabytes(value(), flag);
				break;
			case "--server-pids":
				s.serverPids = parsePositive(value(), flag, { integer: true });
				break;
			case "--pids-per-slot":
				s.pidsPerSlot = parsePositive(value(), flag, { integer: true });
				break;
			case "--server-storage-gb":
				s.serverStorageGb = parsePositive(value(), flag);
				break;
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

function modelRow(cell, s) {
	const { profile, stores, journeys, intervalMinutes } = cell;
	const executionSeconds = profile.seconds;
	const slotBaseSeconds = executionSeconds + s.infrastructureSeconds;
	const slotOccupancySeconds = slotBaseSeconds / s.slotEfficiency;
	const navigationSeconds = executionSeconds * s.navigationShare;
	const otherExecutionSeconds = executionSeconds - navigationSeconds;

	const runsPerJourneyDay = 1440 / intervalMinutes + s.manualPerJourneyDay;
	const logicalRunsPerDay = stores * journeys * runsPerJourneyDay;
	const logicalRunsPerMonth = logicalRunsPerDay * DAYS_PER_MONTH;
	const attemptsPerRunValue = attemptsPerRun(s.failureRate, s.retries);
	const attemptsPerDay = logicalRunsPerDay * attemptsPerRunValue;
	const retryAttemptsPerDay = attemptsPerDay - logicalRunsPerDay;

	const meanBrowserConcurrency =
		(attemptsPerDay * executionSeconds) / SECONDS_PER_DAY;
	const meanSlotConcurrency =
		(attemptsPerDay * slotOccupancySeconds) / SECONDS_PER_DAY;
	const peakSlotConcurrency = s.peakMultiplier * meanSlotConcurrency;
	const provisionedSlotConcurrency = s.headroom * peakSlotConcurrency;
	const workers = Math.max(
		1,
		Math.ceil(provisionedSlotConcurrency / s.slotsPerWorker),
	);
	const servers = Math.max(1, Math.ceil(workers / s.workersPerServer));
	const provisionedSlots = servers * s.workersPerServer * s.slotsPerWorker;

	// Retry cost compares against the same row with zero retries (same peak/headroom).
	const noRetryMeanSlot =
		(logicalRunsPerDay * slotOccupancySeconds) / SECONDS_PER_DAY;
	const noRetryWorkers = Math.max(
		1,
		Math.ceil(
			(s.headroom * s.peakMultiplier * noRetryMeanSlot) / s.slotsPerWorker,
		),
	);
	const noRetryServers = Math.max(
		1,
		Math.ceil(noRetryWorkers / s.workersPerServer),
	);
	const retryServers = servers - noRetryServers;

	const evidencePerAttempt = s.shots * s.captureBytes;
	const retentionDays =
		(1 - s.failureRate) * s.successRetentionDays +
		s.failureRate * s.failureRetentionDays;
	const evidenceRetainedBytes =
		attemptsPerDay * evidencePerAttempt * retentionDays;
	const evidenceWrittenBytesMonth =
		attemptsPerDay * DAYS_PER_MONTH * evidencePerAttempt;
	const transferBytesPerMonth = evidenceRetainedBytes * s.readRatio;
	const browserTrafficBytesPerMonth =
		attemptsPerDay * DAYS_PER_MONTH * s.browserBytesPerAttempt;
	const retryEvidenceRetainedBytes =
		retryAttemptsPerDay * evidencePerAttempt * retentionDays;
	const retryTransferBytesPerMonth =
		retryEvidenceRetainedBytes * s.readRatio;

	const dbOpsPerDay =
		logicalRunsPerDay * DB_OPS_PER_RUN +
		attemptsPerDay * DB_OPS_PER_ATTEMPT +
		attemptsPerDay * executionSeconds * LEASE_PULSE_OPS_PER_SECOND;
	const dbGrowthBytes =
		attemptsPerDay * DB_ROW_BYTES * s.historyRetentionDays +
		logicalRunsPerDay * RUN_ROW_BYTES * s.historyRetentionDays;

	const estimatedMaxAttemptsPerDay =
		(provisionedSlots * SECONDS_PER_DAY) / slotOccupancySeconds;
	const estimatedMaxRunsPerDay = estimatedMaxAttemptsPerDay / attemptsPerRunValue;
	const utilization = attemptsPerDay / estimatedMaxAttemptsPerDay;
	const idleSlotFraction = 1 - meanSlotConcurrency / provisionedSlots;

	const evidenceRetainedGb = evidenceRetainedBytes / BYTES_PER_GB;
	const transferGb = transferBytesPerMonth / BYTES_PER_GB;
	const serverCost =
		s.serverMonthUsd === null ? null : round2(servers * s.serverMonthUsd);
	const databaseCost =
		s.databaseMonthUsd === null ? null : round2(s.databaseMonthUsd);
	const storageCost =
		s.storageGbMonthUsd === null
			? null
			: round2(evidenceRetainedGb * s.storageGbMonthUsd);
	const transferCost =
		s.transferGbUsd === null ? null : round2(transferGb * s.transferGbUsd);
	const fixedCost =
		serverCost === null || databaseCost === null
			? null
			: round2(serverCost + databaseCost);
	const variableCost =
		storageCost === null || transferCost === null
			? null
			: round2(storageCost + transferCost);
	const totalCost =
		fixedCost === null || variableCost === null
			? null
			: round2(fixedCost + variableCost);
	const perThousand = (value) =>
		value === null ? null : round4((1000 * value) / logicalRunsPerMonth);
	const perThousandUsd = {
		servers: perThousand(serverCost),
		database: perThousand(databaseCost),
		fixed: perThousand(fixedCost),
		storage: perThousand(storageCost),
		transfer: perThousand(transferCost),
		variable: perThousand(variableCost),
		total: perThousand(totalCost),
	};

	const workspaces = s.workspaces ?? stores;
	const costPerStoreMonthUsd =
		totalCost === null ? null : round4(totalCost / stores);
	const costPerWorkspaceMonthUsd =
		totalCost === null ? null : round4(totalCost / workspaces);

	const marginalCostPerAttemptUsd =
		s.storageGbMonthUsd === null || s.transferGbUsd === null
			? null
			: round6(
					((evidencePerAttempt * retentionDays) / BYTES_PER_GB) *
						s.storageGbMonthUsd +
						((evidencePerAttempt * retentionDays * s.readRatio) /
							BYTES_PER_GB) *
							s.transferGbUsd,
				);
	const marginalCostPerJourneyUsd =
		marginalCostPerAttemptUsd === null
			? null
			: round6(attemptsPerRunValue * marginalCostPerAttemptUsd);
	const retryCostUsd =
		s.serverMonthUsd === null ||
		s.storageGbMonthUsd === null ||
		s.transferGbUsd === null
			? null
			: round2(
					retryServers * s.serverMonthUsd +
						(retryEvidenceRetainedBytes / BYTES_PER_GB) *
							s.storageGbMonthUsd +
						(retryTransferBytesPerMonth / BYTES_PER_GB) * s.transferGbUsd,
				);

	const storePricing = {
		priceUsd: s.pricePerStoreMonthUsd,
		revenueUsd: null,
		grossMarginUsd: null,
		grossMarginPct: null,
		breakEvenStores: null,
	};
	if (s.pricePerStoreMonthUsd !== null && totalCost !== null) {
		const revenue = round2(stores * s.pricePerStoreMonthUsd);
		const margin = round2(revenue - totalCost);
		const variablePerStore = variableCost / stores;
		storePricing.revenueUsd = revenue;
		storePricing.grossMarginUsd = margin;
		storePricing.grossMarginPct =
			revenue > 0 ? round2((margin / revenue) * 100) : null;
		storePricing.breakEvenStores =
			s.pricePerStoreMonthUsd > variablePerStore
				? Math.ceil(fixedCost / (s.pricePerStoreMonthUsd - variablePerStore))
				: null;
	}
	const execPricing = {
		priceUsd: s.pricePerThousandExecutionsUsd,
		revenueUsd: null,
		grossMarginUsd: null,
		grossMarginPct: null,
		breakEvenUsdPerThousand: null,
	};
	if (s.pricePerThousandExecutionsUsd !== null && totalCost !== null) {
		const revenue = round2(
			(s.pricePerThousandExecutionsUsd * logicalRunsPerMonth) / 1000,
		);
		const margin = round2(revenue - totalCost);
		execPricing.revenueUsd = revenue;
		execPricing.grossMarginUsd = margin;
		execPricing.grossMarginPct =
			revenue > 0 ? round2((margin / revenue) * 100) : null;
		execPricing.breakEvenUsdPerThousand = perThousandUsd.total;
	}

	const slotsByCpu =
		s.serverVcpu !== null && s.vcpuPerSlot !== null
			? Math.floor(s.serverVcpu / s.vcpuPerSlot)
			: null;
	const slotsByMemory =
		s.serverMemoryMb !== null && s.memoryMbPerSlot !== null
			? Math.floor(s.serverMemoryMb / s.memoryMbPerSlot)
			: null;
	const slotsByPids =
		s.serverPids !== null && s.pidsPerSlot !== null
			? Math.floor(s.serverPids / s.pidsPerSlot)
			: null;
	const limitPairs = [
		["cpu", slotsByCpu],
		["memory", slotsByMemory],
		["pids", slotsByPids],
	].filter(([, value]) => value !== null);
	const slotLimit = limitPairs.length
		? Math.min(...limitPairs.map(([, value]) => value))
		: null;
	const bindingConstraint = limitPairs.length
		? limitPairs.find(([, value]) => value === slotLimit)[0]
		: null;
	const slotsFit = slotLimit === null ? null : provisionedSlots <= slotLimit;
	const storageFits =
		s.serverStorageGb === null
			? null
			: evidenceRetainedGb <= s.serverStorageGb;
	const fits =
		slotsFit === false || storageFits === false
			? false
			: slotsFit === true || storageFits === true
				? true
				: null;

	return {
		profile: profile.name,
		executionSeconds,
		stores,
		journeysPerStore: journeys,
		intervalMinutes,
		workspaces,
		runsPerJourneyDay: round3(runsPerJourneyDay),
		logicalRunsPerDay: round3(logicalRunsPerDay),
		logicalRunsPerMonth: round1(logicalRunsPerMonth),
		attemptsPerRun: round6(attemptsPerRunValue),
		attemptsPerDay: round3(attemptsPerDay),
		attemptsPerMonth: round1(attemptsPerDay * DAYS_PER_MONTH),
		retryAttemptsPerDay: round3(retryAttemptsPerDay),
		timeSeconds: {
			effectiveExecutionSecondsPerAttempt: round6(executionSeconds),
			navigationSecondsPerAttempt: round6(navigationSeconds),
			otherExecutionSecondsPerAttempt: round6(otherExecutionSeconds),
			infrastructureSecondsPerAttempt: round6(s.infrastructureSeconds),
			slotOccupancySecondsPerAttempt: round6(slotOccupancySeconds),
			runsPerMinutePerSlot: round4(60 / slotOccupancySeconds),
			infrastructureShare: round6(
				s.infrastructureSeconds / slotBaseSeconds,
			),
			meanBrowserConcurrency: round6(meanBrowserConcurrency),
			meanSlotConcurrency: round6(meanSlotConcurrency),
			peakSlotConcurrency: round6(peakSlotConcurrency),
			provisionedSlotConcurrency: round6(provisionedSlotConcurrency),
			retrySlotSecondsPerDay: round3(
				retryAttemptsPerDay * slotOccupancySeconds,
			),
		},
		topology: {
			workers,
			slotsPerWorker: s.slotsPerWorker,
			workersPerServer: s.workersPerServer,
			servers,
			provisionedSlots,
			browserProcesses: provisionedSlots,
			meanConcurrentBrowsers: round6(meanBrowserConcurrency),
			workerHoursPerMonth: round4(workers * HOURS_PER_MONTH),
			serverHoursPerMonth: round4(servers * HOURS_PER_MONTH),
			retryServers,
		},
		capacity: {
			estimatedMaxAttemptsPerDay: round3(estimatedMaxAttemptsPerDay),
			estimatedMaxRunsPerDay: round3(estimatedMaxRunsPerDay),
			estimatedMaxRunsPerMonth: round1(
				estimatedMaxRunsPerDay * DAYS_PER_MONTH,
			),
			utilization: round6(utilization),
			idleSlotFraction: round6(idleSlotFraction),
			idleSlotsAtMean: round6(provisionedSlots - meanSlotConcurrency),
			basis:
				"arithmetic at full slot occupancy; not a sustainable capacity guarantee",
		},
		resources: {
			evidencePerAttemptBytes: Math.round(evidencePerAttempt),
			evidenceWrittenBytesMonth: Math.round(evidenceWrittenBytesMonth),
			retentionDays: round6(retentionDays),
			evidenceRetainedBytes: Math.round(evidenceRetainedBytes),
			evidenceRetainedGb: round6(evidenceRetainedGb),
			transferBytesPerMonth: Math.round(transferBytesPerMonth),
			browserTrafficBytesPerMonth: Math.round(browserTrafficBytesPerMonth),
			retryEvidenceRetainedBytes: Math.round(retryEvidenceRetainedBytes),
			dbOpsPerDay: round1(dbOpsPerDay),
			dbGrowthBytes: Math.round(dbGrowthBytes),
		},
		costUsd: {
			fixed: {
				servers: serverCost,
				database: databaseCost,
				total: fixedCost,
			},
			variable: {
				storage: storageCost,
				transfer: transferCost,
				total: variableCost,
			},
			total: totalCost,
		},
		retentionCostUsd: storageCost,
		retryCostUsd,
		marginalCostPerAttemptUsd,
		marginalCostPerJourneyUsd,
		perThousandUsd,
		costPerStoreMonthUsd,
		costPerWorkspaceMonthUsd,
		sensitivity: {
			perThousandPerServerMonthUsd: round4(
				(1000 * servers) / logicalRunsPerMonth,
			),
			perThousandPerDatabaseMonthUsd: round4(1000 / logicalRunsPerMonth),
			perThousandPerStorageGbMonthUsd: round4(
				(1000 * evidenceRetainedGb) / logicalRunsPerMonth,
			),
			perThousandPerTransferGbUsd: round4(
				(1000 * transferGb) / logicalRunsPerMonth,
			),
		},
		pricing: {
			byStoreMonth: storePricing,
			byThousandExecutions: execPricing,
		},
		envelope: {
			slotsByCpu,
			slotsByMemory,
			slotsByPids,
			slotLimit,
			bindingConstraint,
			slotsFit,
			storageFits,
			fits,
		},
	};
}

const FORMULAS = [
	"logicalRunsPerDay = stores * journeysPerStore * (1440 / intervalMinutes + manualPerJourneyDay)",
	"attemptsPerRun = (1 - p^(retries+1)) / (1 - p), or retries+1 when p = 1",
	"slotOccupancySeconds = (effectiveExecutionSeconds + infrastructureSeconds) / slotEfficiency",
	"infrastructureSeconds default = 0.344 (hypothesis; excludes queue and client time)",
	"meanSlotConcurrency = attemptsPerDay * slotOccupancySeconds / 86400",
	"peakSlotConcurrency = peakMultiplier * meanSlotConcurrency",
	"workers = max(1, ceil(headroom * peakSlotConcurrency / slotsPerWorker))",
	"servers = max(1, ceil(workers / workersPerServer))",
	"provisionedSlots = servers * workersPerServer * slotsPerWorker",
	"estimatedMaxRunsPerDay = provisionedSlots * 86400 / slotOccupancySeconds / attemptsPerRun",
	"idleSlotFraction = 1 - meanSlotConcurrency / provisionedSlots",
	"evidenceRetainedBytes = attemptsPerDay * shots * captureBytes * ((1 - p) * successRetentionDays + p * failureRetentionDays)",
	"transferBytesPerMonth = evidenceRetainedBytes * readRatio",
	"dbGrowthBytes = historyRetentionDays * (attemptsPerDay * 2048 + logicalRunsPerDay * 900)",
	"fixedCostUsd = round2(servers * serverMonthUsd) + round2(databaseMonthUsd)",
	"variableCostUsd = round2(evidenceRetainedBytes / 1e9 * storageGbMonthUsd) + round2(transferBytesPerMonth / 1e9 * transferGbUsd)",
	"totalCostUsd = fixedCostUsd + variableCostUsd",
	"perThousandUsd = 1000 * componentUsd / logicalRunsPerMonth",
	"costPerStoreMonthUsd = totalCostUsd / stores; costPerWorkspaceMonthUsd = totalCostUsd / workspaces",
	"marginalCostPerAttemptUsd = (evidencePerAttempt * retentionDays / 1e9) * storageGbMonthUsd + (evidencePerAttempt * retentionDays * readRatio / 1e9) * transferGbUsd",
	"marginalCostPerJourneyUsd = attemptsPerRun * marginalCostPerAttemptUsd",
	"retryCostUsd = retryServers * serverMonthUsd + retryEvidenceRetainedBytes / 1e9 * storageGbMonthUsd + retryTransferBytesPerMonth / 1e9 * transferGbUsd",
	"breakEvenStores = ceil(fixedCostUsd / (pricePerStoreMonthUsd - variableCostUsd / stores)) when price > variable cost per store",
	"grossMarginPct = 100 * (revenueUsd - totalCostUsd) / revenueUsd",
];

const fact = (value, unit, basis, note) => ({ value, unit, basis, note });
const priceFact = (value, unit, note) =>
	fact(value, unit, value === null ? "unknown" : "configured", note);
const axis = (values, unit, note) => ({
	value: values.length === 1 ? values[0] : null,
	values: [...values],
	unit,
	basis: "hypothesis",
	note,
});

function observedSummary() {
	return {
		source: OBSERVED.source,
		oneWorkerOneSlotRunsPerMinute: OBSERVED.oneWorkerOneSlotRunsPerMinute,
		oneWorkerTwoSlotsRunsPerMinute:
			OBSERVED.oneWorkerTwoSlotsRunsPerMinute,
		twoWorkersOneSlotRunsPerMinute:
			OBSERVED.twoWorkersOneSlotRunsPerMinute,
		browserTaskLimit: OBSERVED.browserTaskLimit,
		clientCycleSecondsPerRun: round6(
			OBSERVED.clientCycleSecondsPerRun,
		),
		fixtureBrowserSecondsPerAttempt: round6(
			OBSERVED.fixtureBrowserSecondsPerAttempt,
		),
		relativeEfficiencyOneWorkerTwoSlots: round4(
			OBSERVED.relativeEfficiencyOneWorkerTwoSlots,
		),
		relativeEfficiencyTwoWorkersOneSlot: round4(
			OBSERVED.relativeEfficiencyTwoWorkersOneSlot,
		),
		note: "Observed short-burst baselines, not a sustainable capacity guarantee. Two workers / two slots aborted during warm-up at the 192-task limit.",
	};
}

function assumptions(config, s) {
	return {
		profiles: {
			values: config.profiles.map((profile) => profile.name),
			seconds: Object.fromEntries(
				config.profiles.map((profile) => [profile.name, profile.seconds]),
			),
			basis: "hypothesis",
			note: "Modeling scenarios until authorized external measurements exist; synthetic-local mirrors the 1 s local fixture.",
		},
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
			`Schedule frequencies ${SCHEDULE_MINUTES.join(", ")} minutes.`,
		),
		failureRate: fact(
			s.failureRate,
			"probability",
			"hypothesis",
			"Chance one attempt fails; drives retries and differential evidence retention.",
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
		infrastructureSeconds: fact(
			round6(s.infrastructureSeconds),
			"seconds/attempt",
			"hypothesis",
			"Default 0.344 s aligns a 1 s scenario with the 1.344 s burst execution mean. Neither infrastructure nor slot occupancy was isolated in that run.",
		),
		slotEfficiency: fact(
			s.slotEfficiency,
			"fraction",
			"hypothesis",
			"1 assumes no contention. Observed burst relative efficiencies: 0.8974 (1 worker / 2 slots) and 0.7900 (2 workers / 1 slot); 2 workers / 2 slots aborted at the 192-task limit.",
		),
		navigationShare: fact(
			s.navigationShare,
			"fraction",
			"hypothesis",
			"Share of modeled execution attributed to navigation; default 1 treats modeled execution as navigation until per-phase measurements exist.",
		),
		slotsPerWorker: fact(
			s.slotsPerWorker,
			"slots/worker",
			"theoretical",
			"Isolation topology; one slot runs one browser execution at a time.",
		),
		workersPerServer: fact(
			s.workersPerServer,
			"workers/server",
			"theoretical",
			"Whole servers are charged; servers are allocated per modeled row.",
		),
		shots: fact(
			s.shots,
			"screenshots/attempt",
			"theoretical",
			"Evidence captured per attempt.",
		),
		captureBytes: fact(
			s.captureBytes,
			"bytes",
			"hypothesis",
			"Typical PNG size; replace with a measurement when available.",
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
			"Failed evidence retention default; may not be shorter than success retention.",
		),
		historyRetentionDays: fact(
			s.historyRetentionDays,
			"days",
			"theoretical",
			"Run history retention default; bounds database growth.",
		),
		readRatio: fact(
			s.readRatio,
			"fraction",
			"hypothesis",
			"Share of retained evidence read per month; drives transfer cost.",
		),
		browserBytesPerAttempt: fact(
			s.browserBytesPerAttempt,
			"bytes/attempt",
			"hypothesis",
			"Unbilled browser ingress; reported for network planning, never charged.",
		),
		serverMonthUsd: priceFact(
			s.serverMonthUsd,
			"USD/server-month",
			"Allocated monthly cost of one server; null means unknown.",
		),
		databaseMonthUsd: priceFact(
			s.databaseMonthUsd,
			"USD/month",
			"Shared monthly database cost for the modeled row; null means unknown.",
		),
		storageGbMonthUsd: priceFact(
			s.storageGbMonthUsd,
			"USD/GB-month",
			"Retained evidence storage price; null means unknown.",
		),
		transferGbUsd: priceFact(
			s.transferGbUsd,
			"USD/GB",
			"Evidence egress price; null means unknown.",
		),
		pricePerStoreMonthUsd: priceFact(
			s.pricePerStoreMonthUsd,
			"USD/store-month",
			"Configurable revenue price for break-even and margin; null means unset.",
		),
		pricePerThousandExecutionsUsd: priceFact(
			s.pricePerThousandExecutionsUsd,
			"USD/1000 executions",
			"Configurable revenue price for break-even and margin; null means unset.",
		),
		serverVcpu: priceFact(
			s.serverVcpu,
			"vCPU/server",
			"Optional envelope limit; null means not supplied.",
		),
		vcpuPerSlot: priceFact(
			s.vcpuPerSlot,
			"vCPU/slot",
			"Optional envelope limit; null means not supplied.",
		),
		serverMemoryMb: priceFact(
			s.serverMemoryMb,
			"MB/server",
			"Optional envelope limit; null means not supplied.",
		),
		memoryMbPerSlot: priceFact(
			s.memoryMbPerSlot,
			"MB/slot",
			"Optional envelope limit; null means not supplied.",
		),
		serverPids: priceFact(
			s.serverPids,
			"tasks/server",
			"Optional envelope limit; null means not supplied.",
		),
		pidsPerSlot: priceFact(
			s.pidsPerSlot,
			"tasks/slot",
			"Optional envelope limit; null means not supplied.",
		),
		serverStorageGb: priceFact(
			s.serverStorageGb,
			"GB",
			"Optional available storage for retained evidence; null means not supplied.",
		),
		capacityClaim: fact(
			"projection",
			"mode",
			"theoretical",
			"Capacity fields are arithmetic at full slot occupancy, not a sustainable capacity guarantee.",
		),
		pooling: fact(
			"excluded",
			"mode",
			"hypothesis",
			"No capacity is pooled between customers; servers are charged whole.",
		),
	};
}

function buildDocument(config, s) {
	const rows = [];
	for (const profile of config.profiles) {
		for (const stores of config.stores) {
			for (const journeys of config.journeys) {
				for (const intervalMinutes of config.intervalMinutes) {
					rows.push(
						modelRow({ profile, stores, journeys, intervalMinutes }, s),
					);
				}
			}
		}
	}
	const configured = [
		s.serverMonthUsd,
		s.databaseMonthUsd,
		s.storageGbMonthUsd,
		s.transferGbUsd,
		s.pricePerStoreMonthUsd,
		s.pricePerThousandExecutionsUsd,
	].some((value) => value !== null);
	return {
		model: "crp-cost-intelligence",
		version: 1,
		advisory: true,
		observed: observedSummary(),
		profiles: config.profiles.map((profile) => ({
			name: profile.name,
			executionSeconds: profile.seconds,
			note: profile.note,
		})),
		scenario: {
			stores: config.stores,
			journeysPerStore: config.journeys,
			intervalMinutes: config.intervalMinutes,
			profiles: config.profiles.map((profile) => profile.name),
		},
		assumptions: assumptions(config, s),
		formulas: FORMULAS,
		pricing: {
			serverMonthUsd: s.serverMonthUsd,
			databaseMonthUsd: s.databaseMonthUsd,
			storageGbMonthUsd: s.storageGbMonthUsd,
			transferGbUsd: s.transferGbUsd,
			pricePerStoreMonthUsd: s.pricePerStoreMonthUsd,
			pricePerThousandExecutionsUsd: s.pricePerThousandExecutionsUsd,
			basis: configured ? "configured" : "unknown",
		},
		measurementNote:
			"No external commerce or cloud bill was measured here. Prices are unknown unless supplied and no tariffs are invented. Capacity fields are arithmetic projections at full slot occupancy, not a sustainable capacity guarantee. The original capacity calculator is unchanged.",
		rowCount: rows.length,
		rows,
	};
}

const TABLE_COLUMNS = [
	["profile", 15, (r) => r.profile],
	["stores", 6, (r) => String(r.stores)],
	["journ", 5, (r) => String(r.journeysPerStore)],
	["int", 4, (r) => String(r.intervalMinutes)],
	["dur s", 5, (r) => String(r.executionSeconds)],
	["att/d", 10, (r) => fixed(r.attemptsPerDay)],
	["meanSlot", 9, (r) => fixed(r.timeSeconds.meanSlotConcurrency)],
	["peak", 9, (r) => fixed(r.timeSeconds.peakSlotConcurrency)],
	["slots", 5, (r) => String(r.topology.provisionedSlots)],
	["srv", 4, (r) => String(r.topology.servers)],
	["USD/mo", 10, (r) => (r.costUsd.total === null ? "-" : r.costUsd.total.toFixed(2))],
	["USD/1k", 9, (r) => (r.perThousandUsd.total === null ? "-" : r.perThousandUsd.total.toFixed(4))],
	["idle", 6, (r) => `${(r.capacity.idleSlotFraction * 100).toFixed(1)}%`],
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
	["profile", (r) => r.profile],
	["executionSeconds", (r) => r.executionSeconds],
	["stores", (r) => r.stores],
	["journeysPerStore", (r) => r.journeysPerStore],
	["intervalMinutes", (r) => r.intervalMinutes],
	["attemptsPerDay", (r) => r.attemptsPerDay],
	["slotOccupancySecondsPerAttempt", (r) => r.timeSeconds.slotOccupancySecondsPerAttempt],
	["meanSlotConcurrency", (r) => r.timeSeconds.meanSlotConcurrency],
	["peakSlotConcurrency", (r) => r.timeSeconds.peakSlotConcurrency],
	["workers", (r) => r.topology.workers],
	["servers", (r) => r.topology.servers],
	["provisionedSlots", (r) => r.topology.provisionedSlots],
	["estimatedMaxRunsPerDay", (r) => r.capacity.estimatedMaxRunsPerDay],
	["idleSlotFraction", (r) => r.capacity.idleSlotFraction],
	["evidenceRetainedBytes", (r) => r.resources.evidenceRetainedBytes],
	["transferBytesPerMonth", (r) => r.resources.transferBytesPerMonth],
	["dbGrowthBytes", (r) => r.resources.dbGrowthBytes],
	["costFixedUsd", (r) => r.costUsd.fixed.total],
	["costVariableUsd", (r) => r.costUsd.variable.total],
	["costTotalUsd", (r) => r.costUsd.total],
	["usdPerThousandExecutions", (r) => r.perThousandUsd.total],
	["usdPerStoreMonth", (r) => r.costPerStoreMonthUsd],
	["usdPerWorkspaceMonth", (r) => r.costPerWorkspaceMonthUsd],
	["marginalCostPerJourneyUsd", (r) => r.marginalCostPerJourneyUsd],
	["retryCostUsd", (r) => r.retryCostUsd],
	["retentionCostUsd", (r) => r.retentionCostUsd],
	[
		"grossMarginPct",
		(r) =>
			r.pricing.byStoreMonth.grossMarginPct ??
			r.pricing.byThousandExecutions.grossMarginPct,
	],
];

function csvCell(value) {
	return value === null || value === undefined ? "" : String(value);
}

function renderCsv(rows) {
	const lines = [CSV_COLUMNS.map(([name]) => name).join(",")];
	for (const row of rows) {
		lines.push(CSV_COLUMNS.map(([, cell]) => csvCell(cell(row))).join(","));
	}
	return lines.join("\n");
}

function main(argv) {
	let parsed;
	try {
		parsed = parseConfig(argv);
	} catch (err) {
		if (err instanceof UsageError) {
			process.stderr.write(`cost-intelligence: ${err.message}\n`);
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
		process.stdout.write(`${JSON.stringify(doc)}\n`);
		return 0;
	}
	if (parsed.config.format === "table") {
		process.stdout.write(`${renderTable(doc.rows)}\n`);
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
