#!/usr/bin/env node
// Advisory multi-engine (Browser vs HTTP/API) FinOps companion to cost-intelligence.
//
// Standalone and read-only: reuses the profiles, units and formulas of
// infra/scripts/cost-intelligence.mjs (unchanged) and adds the S9 scenarios:
// 100/75/50/25/10% Browser mixes, independent engine cadences, additional
// conditional-check consumption and deltas against a 100% Browser baseline.
//
// Unknown remains unknown: every engine measurement and price defaults to null.
// Deltas, costs and functional coverage stay null until the needed real values
// are supplied; nothing is estimated from a missing measurement.
//
// Formulas (per row; p = failureRate, A = attemptsPerRun):
//   baselineRunsPerDay = stores * journeys * (1440 / browserInterval + manual)
//   baselineAttemptsPerDay = baselineRunsPerDay * A
//   browserRunsPerDay = baselineRunsPerDay * browserShare
//   httpRunsPerDay = stores * journeys * httpShare * (1440 / httpInterval + manual)
//   conditionalChecksPerDay = browserRunsPerDay * conditionalChecksPerBrowserRun
//   httpTotalAttemptsPerDay = httpRunsPerDay * A + conditionalChecksPerDay
//   slotOccupancySeconds = (executionSeconds + infrastructureSeconds) / slotEfficiency
//   meanSlotConcurrency = (browserAttempts * browserSlot + httpTotalAttempts * httpSlot) / 86400
//   servers = max(1, ceil(max(1, ceil(headroom * peakMultiplier * mean / slotsPerWorker)) / workersPerServer))
//   evidenceRetainedBytes = browserAttempts * shots * captureBytes * retentionDays
//   fixedCostUsd = round2(servers * serverMonthUsd) + round2(databaseMonthUsd)
//   variableCostUsd = round2(evidenceGb * storageGbMonthUsd) + round2(evidenceGb * readRatio * transferGbUsd)
//   totalCostUsd = fixedCostUsd + variableCostUsd
//   browserSecondsSavedPerDay = (baselineAttempts - browserAttempts) * browserExecutionSeconds
//   chromiumLaunchesSavedPerDay = baselineAttempts - browserAttempts
//   transferVariationBytesPerMonth = (scenarioBrowserBytes - baselineBrowserBytes) + httpTotalAttempts * 30 * httpBytes
//   cpuVariationSecondsPerDay = (scenarioBrowserAttempts - baselineAttempts) * browserCpu + httpTotalAttempts * httpCpu
//   memoryVariationMbSecondsPerDay = (scenarioBrowserSeconds - baselineBrowserSeconds) * browserMemoryMb
//                                    + httpTotalAttempts * httpExecutionSeconds * httpMemoryMb
//   coverageMaintained = true only for httpShare = 0; otherwise unknown (null)
import process from "node:process";

const EXIT_USAGE = 2;
const SECONDS_PER_DAY = 86400;
const BYTES_PER_GB = 1e9;
const DAYS_PER_MONTH = 30;
const MAX_RETRIES = 3;
const STORES = [1000];
const JOURNEYS = [5];
const SCHEDULE_MINUTES = [5, 15, 30, 60];
const NETWORK_MINUTES = [1, 2, 5, 10, 15, 30, 60, 360, 720, 1440];
const DEFAULT_MIXES = [1, 0.75, 0.5, 0.25, 0.1];
const DEFAULT_BROWSER_INTERVALS = [15];
const DEFAULT_HTTP_INTERVALS = [5, 15];
const FORMATS = ["json", "table", "csv"];

const PROFILES = [
	{ name: "synthetic-local", seconds: 1, note: "Synthetic local fixture; modeled 1 second." },
	{ name: "optimized-store", seconds: 5, note: "Optimized commerce; modeled 5 seconds." },
	{ name: "standard-store", seconds: 10, note: "Standard commerce; modeled 10 seconds." },
	{ name: "complex-store", seconds: 30, note: "Complex commerce; modeled 30 seconds." },
];
const PROFILE_NAMES = PROFILES.map((profile) => profile.name);

const DEFAULTS = {
	failureRate: 0.02,
	retries: 0,
	peakMultiplier: 2,
	headroom: 1.3,
	manualPerJourneyDay: 0,
	infrastructureSeconds: 0.344,
	slotEfficiency: 1,
	slotsPerWorker: 1,
	workersPerServer: 1,
	shots: 5,
	captureBytes: 120000,
	successRetentionDays: 3,
	failureRetentionDays: 14,
	readRatio: 0.2,
	browserBytesPerAttempt: 2000000,
	conditionalChecks: 0,
	httpSeconds: null,
	httpBytes: null,
	httpCpuSeconds: null,
	httpMemoryMb: null,
	browserCpuSeconds: null,
	browserMemoryMb: null,
	serverMonthUsd: null,
	databaseMonthUsd: null,
	storageGbMonthUsd: null,
	transferGbUsd: null,
};

const HELP = `engine-costs — advisory multi-engine (Browser vs HTTP/API) FinOps companion

Usage
  node infra/scripts/engine-costs.mjs [options]

Standalone companion to infra/scripts/cost-intelligence.mjs (unchanged). It reuses the same
profiles, units and formulas to model the S9 Browser / HTTP/API mixes, independent engine
cadences, additional conditional-check consumption and deltas against a 100% Browser
baseline. Advisory only. No prices or measurements are invented; unknown remains unknown
here: an unsupplied measurement, price or functional coverage stays null, never estimated.
Capacity fields are arithmetic at full slot occupancy, not a sustainable capacity guarantee.

Mixes (S9)
  --mix <p[,p]>                 Browser share as percent or fraction: 100% Browser, 75%,
                                50%, 25%, 10%; HTTP/API is the remainder (default all five)

Workload and cadences (reused units)
  --profile <name[,name]>       synthetic-local (1s), optimized-store (5s),
                                standard-store (10s), complex-store (30s) (default all)
  --stores <n[,n]>              stores in the model                    (default 1000)
  --journeys <n[,n]>            journeys per store                    (default 5)
  --browser-interval <m[,m]>    Browser cadence minutes, one of ${SCHEDULE_MINUTES.join(", ")} (default 15)
  --http-interval <m[,m]>       HTTP/API cadence minutes, one of ${NETWORK_MINUTES.join(", ")} (default 5, 15)
  --conditional-checks <n>      additional conditional checks (HTTP/API) per Browser run (default 0)
  --failure-rate <p|p%>         chance one attempt fails              (default 2%)
  --retries <0..${MAX_RETRIES}>              retries per run                      (default 0)
  --peak-multiplier <x>         peak over the daily mean              (default 2)
  --headroom <x>                provisioning over peak, at least 1    (default 1.3)
  --manual-per-journey-day <n>  manual runs per journey per day       (default 0)
  --infrastructure-seconds <s>  assumed per-attempt overhead          (default 0.344, not measured)
  --slot-efficiency <0..1]      slot throughput factor                (default 1)
  --slots-per-worker <n>        slots per worker                      (default 1)
  --workers-per-server <n>      workers per server                    (default 1)

Evidence (reused units)
  --shots <n>                   screenshots per Browser attempt       (default 5)
  --capture-bytes <size>        bytes per screenshot, B|KB|MB|GB      (default 120000)
  --success-retention <d>       successful evidence retention days    (default 3)
  --failure-retention <d>       failed evidence retention days        (default 14)
  --read-ratio <0..1>           share of retained evidence read       (default 0.2)
  --browser-bytes <size>        Browser ingress bytes per attempt     (default 2000000)

Engine measurements (null unless supplied; unknown stays unknown)
  --http-seconds <s>            measured HTTP/API execution seconds per attempt
  --http-bytes <size>           measured HTTP/API transfer bytes per attempt
  --http-cpu-seconds <s>        measured CPU seconds per HTTP/API attempt
  --http-memory-mb <size>       measured memory held per HTTP/API attempt
  --browser-cpu-seconds <s>     measured CPU seconds per Browser attempt
  --browser-memory-mb <size>    measured memory held per Browser attempt

Configurable prices (no defaults; null means unknown)
  --server-month-usd <usd>      allocated monthly cost of one server
  --database-month-usd <usd>    shared monthly database cost for the modeled row
  --storage-gb-month-usd <usd>  USD per GB-month of retained Browser evidence
  --transfer-gb-usd <usd>       USD per GB of evidence egress

Output
  --format <json|table|csv>     output shape                         (default json)
  --help, -h                    this text

Presentation
  Browser second savings, Chromium launch savings, transfer / CPU / memory variation,
  estimated costs when all four prices and the needed measurements exist, and whether
  functional coverage is maintained (known true only for the 100% Browser mix; mixed
  scenarios cannot claim Browser functional parity from this model).

Examples
  node infra/scripts/engine-costs.mjs --help
  node infra/scripts/engine-costs.mjs --profile standard-store --stores 10 --journeys 10 --mix 100%,75%,50%,25%,10% --browser-interval 15m --http-interval 5m,15m --format table
  node infra/scripts/engine-costs.mjs --profile standard-store --stores 10 --journeys 10 --mix 75% --http-seconds 2 --http-bytes 500KB --server-month-usd 72 --database-month-usd 18 --storage-gb-month-usd 0.023 --transfer-gb-usd 0.09`;

class UsageError extends Error {}

function fail(message) {
	throw new UsageError(message);
}

function roundTo(value, digits) {
	const factor = 10 ** digits;
	return Math.round((value + Number.EPSILON) * factor) / factor;
}

const round2 = (value) => roundTo(value, 2);
const round3 = (value) => roundTo(value, 3);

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
		fail(`${label} expects a size such as 120KB or 104857600, received "${raw}"`);
	const factor = BYTE_UNITS[match[2].toLowerCase()];
	if (!factor)
		fail(`${label} unit "${match[2]}" is unsupported; use B, KB, MB or GB`);
	const bytes = Math.round(Number(match[1]) * factor);
	if (bytes <= 0) fail(`${label} must be greater than zero`);
	return bytes;
}

function parseMegabytes(raw, label) {
	const text = String(raw).trim();
	if (/^\d+(?:\.\d+)?$/.test(text)) {
		const mb = Number(text);
		if (!(mb > 0)) fail(`${label} must be greater than zero, received "${raw}"`);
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
	if (!(value > 0)) fail(`${label} must be greater than zero, received "${raw}"`);
	return value;
}

function parseInterval(raw, allowed) {
	const minutes = parseSuffixed(raw, "--interval", ["", "m"], 1);
	if (!allowed.includes(minutes)) {
		fail(
			`--interval must be one of ${allowed.join(", ")} minutes, received "${raw}"`,
		);
	}
	return minutes;
}

function parseFailureRate(raw) {
	const text = String(raw).trim();
	const percent = text.endsWith("%");
	const value = parseNumber(percent ? text.slice(0, -1) : text, "--failure-rate");
	const rate = percent ? value / 100 : value;
	if (!(rate >= 0 && rate <= 1)) {
		fail(
			`--failure-rate must be between 0 and 1 or 0% and 100%, received "${raw}"`,
		);
	}
	return rate;
}

function parseMix(raw) {
	const text = String(raw).trim();
	const percent = text.endsWith("%");
	const value = parseNumber(percent ? text.slice(0, -1) : text, "--mix");
	const share = percent ? value / 100 : value;
	if (!(share >= 0 && share <= 1)) {
		fail(`--mix must be between 0% and 100% or 0 and 1, received "${raw}"`);
	}
	return share;
}

function parseCsv(raw, label) {
	const parts = String(raw)
		.split(",")
		.map((part) => part.trim())
		.filter(Boolean);
	if (!parts.length) fail(`${label} needs at least one value`);
	return parts;
}

function parseList(raw, label, parse, sort = (a, b) => a - b) {
	const values = [...new Set(parseCsv(raw, label).map(parse))];
	if (!values.length) fail(`${label} needs at least one value`);
	return values.sort(sort);
}

function splitInline(arg) {
	const at = arg.indexOf("=");
	return at < 0 ? [arg, undefined] : [arg.slice(0, at), arg.slice(at + 1)];
}

function parseConfig(argv) {
	const config = {
		profiles: [...PROFILES],
		stores: [...STORES],
		journeys: [...JOURNEYS],
		mixes: [...DEFAULT_MIXES],
		browserIntervals: [...DEFAULT_BROWSER_INTERVALS],
		httpIntervals: [...DEFAULT_HTTP_INTERVALS],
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
			case "--mix":
				config.mixes = parseList(value(), flag, parseMix, (a, b) => b - a);
				break;
			case "--browser-interval":
				config.browserIntervals = parseList(value(), flag, (raw) => parseInterval(raw, SCHEDULE_MINUTES));
				break;
			case "--http-interval":
				config.httpIntervals = parseList(value(), flag, (raw) => parseInterval(raw, NETWORK_MINUTES));
				break;
			case "--conditional-checks":
				s.conditionalChecks = parsePositive(value(), flag, { allowZero: true });
				break;
			case "--http-seconds":
				s.httpSeconds = parsePositive(value(), flag, { allowZero: true });
				break;
			case "--http-bytes":
				s.httpBytes = parseBytes(value(), flag);
				break;
			case "--http-cpu-seconds":
				s.httpCpuSeconds = parsePositive(value(), flag, { allowZero: true });
				break;
			case "--http-memory-mb":
				s.httpMemoryMb = parseMegabytes(value(), flag);
				break;
			case "--browser-cpu-seconds":
				s.browserCpuSeconds = parsePositive(value(), flag, { allowZero: true });
				break;
			case "--browser-memory-mb":
				s.browserMemoryMb = parseMegabytes(value(), flag);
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
				s.manualPerJourneyDay = parsePositive(value(), flag, { allowZero: true });
				break;
			case "--infrastructure-seconds":
				s.infrastructureSeconds = parsePositive(value(), flag, { allowZero: true });
				break;
			case "--slot-efficiency":
				s.slotEfficiency = parseNumber(value(), flag);
				if (!(s.slotEfficiency > 0 && s.slotEfficiency <= 1))
					fail("--slot-efficiency must be greater than zero and at most 1");
				break;
			case "--slots-per-worker":
				s.slotsPerWorker = parsePositive(value(), flag, { integer: true });
				break;
			case "--workers-per-server":
				s.workersPerServer = parsePositive(value(), flag, { integer: true });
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
				s.storageGbMonthUsd = parsePositive(value(), flag, { allowZero: true });
				break;
			case "--transfer-gb-usd":
				s.transferGbUsd = parsePositive(value(), flag, { allowZero: true });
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

// A term is unknown (null) only when its coefficient is non-zero and its rate is
// missing. A zero coefficient contributes an exact zero, never a guess.
function weightedTerm(coefficient, rate) {
	if (coefficient === 0) return 0;
	if (rate === null) return null;
	return coefficient * rate;
}

function sumTerms(...terms) {
	let total = 0;
	for (const term of terms) {
		if (term === null) return null;
		total += term;
	}
	return total;
}

function serversFor(meanSlotConcurrency, s) {
	const peak = s.peakMultiplier * meanSlotConcurrency;
	const workers = Math.max(
		1,
		Math.ceil((s.headroom * peak) / s.slotsPerWorker),
	);
	return Math.max(1, Math.ceil(workers / s.workersPerServer));
}

function costTotalUsd(servers, evidenceRetainedBytes, s) {
	if (servers === null) return null;
	if (
		s.serverMonthUsd === null ||
		s.databaseMonthUsd === null ||
		s.storageGbMonthUsd === null ||
		s.transferGbUsd === null
	) {
		return null;
	}
	const fixed =
		round2(servers * s.serverMonthUsd) + round2(s.databaseMonthUsd);
	const evidenceGb = evidenceRetainedBytes / BYTES_PER_GB;
	const transferGb = (evidenceRetainedBytes * s.readRatio) / BYTES_PER_GB;
	const variable =
		round2(evidenceGb * s.storageGbMonthUsd) +
		round2(transferGb * s.transferGbUsd);
	return round2(fixed + variable);
}

function modelRow(cell, s) {
	const {
		profile,
		stores,
		journeys,
		browserIntervalMinutes,
		httpIntervalMinutes,
		browserShare,
	} = cell;
	const httpShare = 1 - browserShare;
	const executionSeconds = profile.seconds;
	const httpExecutionSeconds = s.httpSeconds;
	const browserSlotSeconds =
		(executionSeconds + s.infrastructureSeconds) / s.slotEfficiency;
	const httpSlotSeconds =
		httpExecutionSeconds === null
			? null
			: (httpExecutionSeconds + s.infrastructureSeconds) / s.slotEfficiency;
	const attemptMultiplier = attemptsPerRun(s.failureRate, s.retries);
	const browserCadence =
		1440 / browserIntervalMinutes + s.manualPerJourneyDay;
	const httpCadence = 1440 / httpIntervalMinutes + s.manualPerJourneyDay;

	const baselineRunsPerDay = stores * journeys * browserCadence;
	const baselineAttemptsPerDay = baselineRunsPerDay * attemptMultiplier;
	const browserRunsPerDay = baselineRunsPerDay * browserShare;
	const browserAttemptsPerDay = browserRunsPerDay * attemptMultiplier;
	const httpRunsPerDay = stores * journeys * httpShare * httpCadence;
	const httpAttemptsPerDay = httpRunsPerDay * attemptMultiplier;
	const conditionalChecksPerDay = browserRunsPerDay * s.conditionalChecks;
	const httpTotalAttemptsPerDay =
		httpAttemptsPerDay + conditionalChecksPerDay;

	const retentionDays =
		(1 - s.failureRate) * s.successRetentionDays +
		s.failureRate * s.failureRetentionDays;
	const evidencePerAttempt = s.shots * s.captureBytes;
	const baselineEvidence =
		baselineAttemptsPerDay * evidencePerAttempt * retentionDays;
	const scenarioEvidence =
		browserAttemptsPerDay * evidencePerAttempt * retentionDays;
	const baselineBrowserBytesMonth =
		baselineAttemptsPerDay * DAYS_PER_MONTH * s.browserBytesPerAttempt;
	const scenarioBrowserBytesMonth =
		browserAttemptsPerDay * DAYS_PER_MONTH * s.browserBytesPerAttempt;

	const baselineMeanSlotSeconds =
		(baselineAttemptsPerDay * browserSlotSeconds) / SECONDS_PER_DAY;
	const baselineServers = serversFor(baselineMeanSlotSeconds, s);
	let scenarioServers = null;
	if (httpTotalAttemptsPerDay === 0) {
		const mean =
			(browserAttemptsPerDay * browserSlotSeconds) / SECONDS_PER_DAY;
		scenarioServers = serversFor(mean, s);
	} else if (httpSlotSeconds !== null) {
		const mean =
			(browserAttemptsPerDay * browserSlotSeconds +
				httpTotalAttemptsPerDay * httpSlotSeconds) /
			SECONDS_PER_DAY;
		scenarioServers = serversFor(mean, s);
	}

	const browserSecondsSavedPerDay =
		(baselineAttemptsPerDay - browserAttemptsPerDay) * executionSeconds;
	const launchesSavedPerDay =
		baselineAttemptsPerDay - browserAttemptsPerDay;
	const browserSlotSecondsSavedPerDay =
		(baselineAttemptsPerDay - browserAttemptsPerDay) * browserSlotSeconds;

	const httpBytesMonth =
		s.httpBytes === null ? null : s.httpBytes * DAYS_PER_MONTH;
	const transferBytesPerMonth = sumTerms(
		weightedTerm(
			browserAttemptsPerDay - baselineAttemptsPerDay,
			DAYS_PER_MONTH * s.browserBytesPerAttempt,
		),
		weightedTerm(httpTotalAttemptsPerDay, httpBytesMonth),
	);
	const cpuSecondsPerDay = sumTerms(
		weightedTerm(
			browserAttemptsPerDay - baselineAttemptsPerDay,
			s.browserCpuSeconds,
		),
		weightedTerm(httpTotalAttemptsPerDay, s.httpCpuSeconds),
	);
	const httpMemorySecondsRate =
		httpExecutionSeconds === null || s.httpMemoryMb === null
			? null
			: httpExecutionSeconds * s.httpMemoryMb;
	const memoryMbSecondsPerDay = sumTerms(
		weightedTerm(
			(browserAttemptsPerDay - baselineAttemptsPerDay) * executionSeconds,
			s.browserMemoryMb,
		),
		weightedTerm(httpTotalAttemptsPerDay, httpMemorySecondsRate),
	);

	const baselineCostUsd = costTotalUsd(
		baselineServers,
		baselineEvidence,
		s,
	);
	const scenarioCostUsd = costTotalUsd(scenarioServers, scenarioEvidence, s);
	const costSavingsUsd =
		baselineCostUsd === null || scenarioCostUsd === null
			? null
			: round2(baselineCostUsd - scenarioCostUsd);

	const httpSecondsPerDay =
		httpTotalAttemptsPerDay === 0
			? 0
			: httpExecutionSeconds === null
				? null
				: httpTotalAttemptsPerDay * httpExecutionSeconds;
	const maintained = httpShare === 0 ? true : null;
	const basis =
		httpShare === 0
			? "All journeys stay on Browser; the baseline functional surface is unchanged. Conditional checks only add coverage."
			: "HTTP/API journeys change the verification surface; functional parity with Browser is unknown until measured outside this model.";

	return {
		profile: profile.name,
		executionSeconds,
		stores,
		journeysPerStore: journeys,
		browserIntervalMinutes,
		httpIntervalMinutes,
		browserShare,
		httpShare,
		mixLabel: `${Math.round(browserShare * 100)}% browser / ${Math.round(httpShare * 100)}% HTTP/API`,
		baseline: {
			browserRunsPerDay: round3(baselineRunsPerDay),
			browserAttemptsPerDay: round3(baselineAttemptsPerDay),
			browserSecondsPerDay: round3(
				baselineAttemptsPerDay * executionSeconds,
			),
			chromiumLaunchesPerDay: round3(baselineAttemptsPerDay),
			browserBytesPerMonth: Math.round(baselineBrowserBytesMonth),
			evidenceRetainedBytes: Math.round(baselineEvidence),
			servers: baselineServers,
		},
		scenario: {
			browser: {
				journeys: round3(journeys * browserShare),
				runsPerDay: round3(browserRunsPerDay),
				attemptsPerDay: round3(browserAttemptsPerDay),
				secondsPerDay: round3(browserAttemptsPerDay * executionSeconds),
				launchesPerDay: round3(browserAttemptsPerDay),
				bytesPerMonth: Math.round(scenarioBrowserBytesMonth),
				evidenceRetainedBytes: Math.round(scenarioEvidence),
			},
			http: {
				journeys: round3(journeys * httpShare),
				runsPerDay: round3(httpRunsPerDay),
				attemptsPerDay: round3(httpAttemptsPerDay),
				conditionalChecksPerDay: round3(conditionalChecksPerDay),
				totalAttemptsPerDay: round3(httpTotalAttemptsPerDay),
				executionSecondsPerAttempt: httpExecutionSeconds,
				slotOccupancySecondsPerAttempt:
					httpSlotSeconds === null ? null : round3(httpSlotSeconds),
				secondsPerDay:
					httpSecondsPerDay === null ? null : round3(httpSecondsPerDay),
			},
			servers: scenarioServers,
		},
		savings: {
			browserSecondsPerDay: round3(browserSecondsSavedPerDay),
			browserSecondsPerMonth: round3(
				browserSecondsSavedPerDay * DAYS_PER_MONTH,
			),
			chromiumLaunchesPerDay: round3(launchesSavedPerDay),
			chromiumLaunchesPerMonth: round3(
				launchesSavedPerDay * DAYS_PER_MONTH,
			),
			browserSlotSecondsPerDay: round3(browserSlotSecondsSavedPerDay),
		},
		variation: {
			transferBytesPerMonth:
				transferBytesPerMonth === null
					? null
					: Math.round(transferBytesPerMonth),
			cpuSecondsPerDay:
				cpuSecondsPerDay === null ? null : round3(cpuSecondsPerDay),
			memoryMbSecondsPerDay:
				memoryMbSecondsPerDay === null
					? null
					: round3(memoryMbSecondsPerDay),
		},
		conditional: {
			perBrowserRun: s.conditionalChecks,
			checksPerDay: round3(conditionalChecksPerDay),
		},
		costUsd: {
			baseline: baselineCostUsd,
			scenario: scenarioCostUsd,
			savings: costSavingsUsd,
		},
		coverage: {
			maintained,
			basis,
		},
	};
}

const FORMULAS = [
	"baselineRunsPerDay = stores * journeys * (1440 / browserIntervalMinutes + manualPerJourneyDay)",
	"baselineAttemptsPerDay = baselineRunsPerDay * attemptsPerRun",
	"attemptsPerRun = (1 - p^(retries+1)) / (1 - p), or retries+1 when p = 1",
	"browserRunsPerDay = baselineRunsPerDay * browserShare",
	"httpRunsPerDay = stores * journeys * httpShare * (1440 / httpIntervalMinutes + manualPerJourneyDay)",
	"conditionalChecksPerDay = browserRunsPerDay * conditionalChecksPerBrowserRun",
	"httpTotalAttemptsPerDay = httpRunsPerDay * attemptsPerRun + conditionalChecksPerDay",
	"slotOccupancySeconds = (executionSeconds + infrastructureSeconds) / slotEfficiency",
	"meanSlotConcurrency = (browserAttempts * browserSlotSeconds + httpTotalAttempts * httpSlotSeconds) / 86400",
	"servers = max(1, ceil(max(1, ceil(headroom * peakMultiplier * mean / slotsPerWorker)) / workersPerServer))",
	"evidenceRetainedBytes = browserAttempts * shots * captureBytes * ((1 - p) * successRetentionDays + p * failureRetentionDays)",
	"fixedCostUsd = round2(servers * serverMonthUsd) + round2(databaseMonthUsd)",
	"variableCostUsd = round2(evidenceRetainedBytes / 1e9 * storageGbMonthUsd) + round2(evidenceRetainedBytes * readRatio / 1e9 * transferGbUsd)",
	"totalCostUsd = fixedCostUsd + variableCostUsd",
	"browserSecondsSavedPerDay = (baselineAttemptsPerDay - browserAttemptsPerDay) * browserExecutionSeconds",
	"chromiumLaunchesSavedPerDay = baselineAttemptsPerDay - browserAttemptsPerDay",
	"browserSlotSecondsSavedPerDay = (baselineAttemptsPerDay - browserAttemptsPerDay) * browserSlotSeconds",
	"transferVariationBytesPerMonth = (scenarioBrowserBytes - baselineBrowserBytes) + httpTotalAttemptsPerDay * 30 * httpBytesPerAttempt",
	"cpuVariationSecondsPerDay = (scenarioBrowserAttempts - baselineAttempts) * browserCpuSecondsPerAttempt + httpTotalAttemptsPerDay * httpCpuSecondsPerAttempt",
	"memoryVariationMbSecondsPerDay = (scenarioBrowserSeconds - baselineBrowserSeconds) * browserMemoryMbPerAttempt + httpTotalAttemptsPerDay * httpExecutionSeconds * httpMemoryMbPerAttempt",
	"coverageMaintained = true only when httpShare = 0; otherwise unknown (null)",
];

const fact = (value, unit, basis, note) => ({ value, unit, basis, note });
const priceFact = (value, unit, note) =>
	fact(value, unit, value === null ? "unknown" : "configured", note);

function assumptions(config, s) {
	const measurement = (value, unit, note) =>
		fact(value, unit, value === null ? "unknown" : "measured", note);
	return {
		profiles: {
			values: config.profiles.map((profile) => profile.name),
			seconds: Object.fromEntries(
				config.profiles.map((profile) => [profile.name, profile.seconds]),
			),
			basis: "hypothesis",
			note: "Same modeled execution seconds as cost-intelligence.",
		},
		stores: fact(config.stores, "stores", "grid", "Grid axis."),
		journeysPerStore: fact(
			config.journeys,
			"journeys",
			"grid",
			"Journeys split between engines by browserShare.",
		),
		mixes: fact(
			config.mixes.map((browserShare) => ({
				browserShare,
				httpShare: 1 - browserShare,
			})),
			"fraction",
			"scenario",
			"Browser share of journeys; HTTP/API takes the remainder.",
		),
		browserIntervalMinutes: fact(
			config.browserIntervals,
			"minutes",
			"scenario",
			"Browser cadence; independent of HTTP/API cadence.",
		),
		httpIntervalMinutes: fact(
			config.httpIntervals,
			"minutes",
			"scenario",
			"HTTP/API cadence; independent of Browser cadence.",
		),
		conditionalChecksPerBrowserRun: fact(
			s.conditionalChecks,
			"checks/browser-run",
			"scenario",
			"Additional conditional HTTP/API checks; they add consumption and never count as savings.",
		),
		failureRate: fact(s.failureRate, "probability", "hypothesis", "Chance one attempt fails; drives retries and evidence retention."),
		retries: fact(s.retries, "retries", "hypothesis", `Journey contract caps retries at ${MAX_RETRIES}.`),
		peakMultiplier: fact(s.peakMultiplier, "x mean", "hypothesis", "Peak over the daily mean."),
		headroom: fact(s.headroom, "x peak", "hypothesis", "Provisioning margin over peak."),
		manualPerJourneyDay: fact(s.manualPerJourneyDay, "runs/journey/day", "hypothesis", "Manual and preview runs share workers."),
		infrastructureSeconds: fact(round3(s.infrastructureSeconds), "seconds/attempt", "hypothesis", "Same 0.344 s default as cost-intelligence; not measured."),
		slotEfficiency: fact(s.slotEfficiency, "fraction", "hypothesis", "1 assumes no contention."),
		slotsPerWorker: fact(s.slotsPerWorker, "slots/worker", "theoretical", "Isolation topology."),
		workersPerServer: fact(s.workersPerServer, "workers/server", "theoretical", "Whole servers are charged."),
		shots: fact(s.shots, "screenshots/attempt", "theoretical", "Browser evidence captured per attempt."),
		captureBytes: fact(s.captureBytes, "bytes", "hypothesis", "Typical PNG size; replace with a measurement."),
		successRetentionDays: fact(s.successRetentionDays, "days", "theoretical", "Successful Browser evidence retention."),
		failureRetentionDays: fact(s.failureRetentionDays, "days", "theoretical", "Failed Browser evidence retention."),
		readRatio: fact(s.readRatio, "fraction", "hypothesis", "Share of retained evidence read per month."),
		browserBytesPerAttempt: fact(s.browserBytesPerAttempt, "bytes/attempt", "hypothesis", "Browser ingress; reported for network transfer variation."),
		httpSeconds: measurement(s.httpSeconds, "seconds/attempt", "Measured HTTP/API execution seconds; null means unknown."),
		httpBytes: measurement(s.httpBytes, "bytes/attempt", "Measured HTTP/API transfer bytes; null means unknown."),
		httpCpuSeconds: measurement(s.httpCpuSeconds, "cpu-seconds/attempt", "Measured CPU per HTTP/API attempt; null means unknown."),
		httpMemoryMb: measurement(s.httpMemoryMb, "MB/attempt", "Measured memory held per HTTP/API attempt; null means unknown."),
		browserCpuSeconds: measurement(s.browserCpuSeconds, "cpu-seconds/attempt", "Measured CPU per Browser attempt; null means unknown."),
		browserMemoryMb: measurement(s.browserMemoryMb, "MB/attempt", "Measured memory held per Browser attempt; null means unknown."),
		serverMonthUsd: priceFact(s.serverMonthUsd, "USD/server-month", "Allocated monthly cost of one server; null means unknown."),
		databaseMonthUsd: priceFact(s.databaseMonthUsd, "USD/month", "Shared monthly database cost; null means unknown."),
		storageGbMonthUsd: priceFact(s.storageGbMonthUsd, "USD/GB-month", "Browser evidence storage price; null means unknown."),
		transferGbUsd: priceFact(s.transferGbUsd, "USD/GB", "Evidence egress price; null means unknown."),
		capacityClaim: fact("projection", "mode", "theoretical", "Capacity fields are arithmetic at full slot occupancy, not a sustainable capacity guarantee."),
		pooling: fact("excluded", "mode", "hypothesis", "No capacity is pooled between customers; servers are charged whole."),
	};
}

function buildDocument(config, s) {
	const rows = [];
	for (const profile of config.profiles) {
		for (const stores of config.stores) {
			for (const journeys of config.journeys) {
				for (const browserShare of config.mixes) {
					for (const browserIntervalMinutes of config.browserIntervals) {
						for (const httpIntervalMinutes of config.httpIntervals) {
							rows.push(
								modelRow(
									{
										profile,
										stores,
										journeys,
										browserIntervalMinutes,
										httpIntervalMinutes,
										browserShare,
									},
									s,
								),
							);
						}
					}
				}
			}
		}
	}
	const priced = [
		s.serverMonthUsd,
		s.databaseMonthUsd,
		s.storageGbMonthUsd,
		s.transferGbUsd,
	].some((value) => value !== null);
	const measured = [
		s.httpSeconds,
		s.httpBytes,
		s.httpCpuSeconds,
		s.httpMemoryMb,
		s.browserCpuSeconds,
		s.browserMemoryMb,
	].some((value) => value !== null);
	return {
		model: "crp-engine-costs",
		version: 1,
		advisory: true,
		companion: "cost-intelligence",
		profiles: config.profiles.map((profile) => ({
			name: profile.name,
			executionSeconds: profile.seconds,
			note: profile.note,
		})),
		scenario: {
			stores: config.stores,
			journeysPerStore: config.journeys,
			browserIntervalMinutes: config.browserIntervals,
			httpIntervalMinutes: config.httpIntervals,
			mixes: config.mixes.map((browserShare) => ({
				browserShare,
				httpShare: 1 - browserShare,
			})),
			conditionalChecksPerBrowserRun: s.conditionalChecks,
		},
		assumptions: assumptions(config, s),
		formulas: FORMULAS,
		pricing: {
			serverMonthUsd: s.serverMonthUsd,
			databaseMonthUsd: s.databaseMonthUsd,
			storageGbMonthUsd: s.storageGbMonthUsd,
			transferGbUsd: s.transferGbUsd,
			basis: priced ? "configured" : "unknown",
			measurements: {
				httpSeconds: s.httpSeconds,
				httpBytes: s.httpBytes,
				httpCpuSeconds: s.httpCpuSeconds,
				httpMemoryMb: s.httpMemoryMb,
				browserCpuSeconds: s.browserCpuSeconds,
				browserMemoryMb: s.browserMemoryMb,
				basis: measured ? "partially-configured" : "unknown",
			},
		},
		measurementNote:
			"No external commerce, cloud bill or engine resource measurement was taken here. No prices or measurements are invented: unsupplied values are unknown (null) and deltas or costs that depend on them stay null. Functional coverage is only claimed for the 100% Browser mix; mixed HTTP/API scenarios report unknown parity. Capacity fields are arithmetic projections at full slot occupancy, not a sustainable capacity guarantee. The original cost-intelligence calculator is unchanged.",
		rowCount: rows.length,
		rows,
	};
}

const TABLE_COLUMNS = [
	["profile", 15, (r) => r.profile],
	["mix", 7, (r) => `${Math.round(r.browserShare * 100)}/${Math.round(r.httpShare * 100)}`],
	["brInt", 5, (r) => String(r.browserIntervalMinutes)],
	["htInt", 5, (r) => String(r.httpIntervalMinutes)],
	["saved s/d", 10, (r) => fixed(r.savings.browserSecondsPerDay)],
	["launch/d", 9, (r) => fixed(r.savings.chromiumLaunchesPerDay)],
	["xfer B/mo", 13, (r) => nullCell(r.variation.transferBytesPerMonth, "int")],
	["cpu s/d", 10, (r) => nullCell(r.variation.cpuSecondsPerDay, "fixed")],
	["mem MBs/d", 11, (r) => nullCell(r.variation.memoryMbSecondsPerDay, "fixed")],
	["USD save", 9, (r) => nullCell(r.costUsd.savings, "money")],
	["cov", 7, (r) => (r.coverage.maintained === true ? "yes" : "unknown")],
];

function fixed(value) {
	if (Number.isInteger(value)) return String(value);
	return value.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

function nullCell(value, kind) {
	if (value === null || value === undefined) return "-";
	if (kind === "money") return value.toFixed(2);
	if (kind === "int") return String(Math.round(value));
	return fixed(value);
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
	["browserIntervalMinutes", (r) => r.browserIntervalMinutes],
	["httpIntervalMinutes", (r) => r.httpIntervalMinutes],
	["browserShare", (r) => r.browserShare],
	["httpShare", (r) => r.httpShare],
	["baselineBrowserAttemptsPerDay", (r) => r.baseline.browserAttemptsPerDay],
	["browserAttemptsPerDay", (r) => r.scenario.browser.attemptsPerDay],
	["httpTotalAttemptsPerDay", (r) => r.scenario.http.totalAttemptsPerDay],
	["conditionalChecksPerDay", (r) => r.conditional.checksPerDay],
	["browserSecondsSavedPerDay", (r) => r.savings.browserSecondsPerDay],
	["chromiumLaunchesSavedPerDay", (r) => r.savings.chromiumLaunchesPerDay],
	["browserSlotSecondsSavedPerDay", (r) => r.savings.browserSlotSecondsPerDay],
	["transferVariationBytesPerMonth", (r) => r.variation.transferBytesPerMonth],
	["cpuVariationSecondsPerDay", (r) => r.variation.cpuSecondsPerDay],
	["memoryVariationMbSecondsPerDay", (r) => r.variation.memoryMbSecondsPerDay],
	["costBaselineUsd", (r) => r.costUsd.baseline],
	["costScenarioUsd", (r) => r.costUsd.scenario],
	["costSavingsUsd", (r) => r.costUsd.savings],
	["coverageMaintained", (r) => r.coverage.maintained],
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
			process.stderr.write(`engine-costs: ${err.message}\n`);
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
