// Pure, worker-local resource budget and conservative adaptive admission policy.
// It performs no I/O and never reads a clock: callers pass Linux/container
// samples and a monotonic nowMs. Authoritative configuration, database locks,
// tenant quotas, fleet slots and sidecar browser admission remain unchanged.

const DEFAULTS = {
	mode: "adaptive",
	configuredSlots: 1,
	minSlots: 1,
	maxSlots: 1,
	initialSlots: 1,
	staticSlots: 1,
	slotCost: {
		cpuCores: 0.5,
		memoryBytes: 134217728,
		threads: 24,
	},
	margins: { cpu: 0.1, memory: 0.15, pids: 0.1 },
	storage: { minFreeBytes: 268435456 },
	thresholds: {
		cpuPressurePct: 70,
		cpuRecoveryPct: 50,
		memoryPressurePct: 70,
		memoryRecoveryPct: 50,
		pidsPressurePct: 80,
		pidsRecoveryPct: 60,
		acquireMs: 5000,
		acquireRecoveryMs: 2000,
		infraErrors: 2,
	},
	adaptive: {
		windowMs: 30000,
		cooldownMs: 30000,
		recoveryMs: 60000,
		pressureWindows: 1,
		recoveryWindows: 3,
		stepDown: 1,
		stepUp: 1,
	},
};

const SECTIONS = [
	"slotCost",
	"margins",
	"storage",
	"thresholds",
	"adaptive",
];

function configError(message) {
	const error = new TypeError(`Invalid resource control config: ${message}`);
	error.code = "ERR_RESOURCE_CONFIG";
	return error;
}

const finite = (value) => typeof value === "number" && Number.isFinite(value);
const integer = (value) => Number.isInteger(value);

function normalizeConfig(input) {
	if (input === undefined) input = {};
	if (input === null || typeof input !== "object" || Array.isArray(input))
		throw configError("config must be an object");
	const config = { ...DEFAULTS, ...input };
	for (const name of SECTIONS) {
		const provided = input[name];
		if (
			provided !== undefined &&
			(provided === null ||
				typeof provided !== "object" ||
				Array.isArray(provided))
		)
			throw configError(`${name} must be an object`);
		config[name] = { ...DEFAULTS[name], ...(provided ?? {}) };
	}
	if (!["adaptive", "static"].includes(config.mode))
		throw configError("mode must be adaptive or static");
	const slots = [
		["configuredSlots", 1, 256],
		["minSlots", 0, 256],
		["maxSlots", 0, 256],
		["initialSlots", 0, 256],
		["staticSlots", 0, 256],
	];
	for (const [name, low, high] of slots) {
		if (!integer(config[name]) || config[name] < low || config[name] > high)
			throw configError(`${name} must be an integer in ${low}..${high}`);
	}
	if (config.configuredSlots < 1)
		throw configError("configuredSlots must be at least 1");
	if (config.minSlots > config.initialSlots)
		throw configError("minSlots cannot exceed initialSlots");
	if (config.initialSlots > config.maxSlots)
		throw configError("initialSlots cannot exceed maxSlots");
	if (config.maxSlots > config.configuredSlots)
		throw configError("maxSlots cannot exceed configuredSlots");
	if (config.staticSlots > config.configuredSlots)
		throw configError("staticSlots cannot exceed configuredSlots");
	if (!finite(config.slotCost.cpuCores) || config.slotCost.cpuCores <= 0)
		throw configError("slotCost.cpuCores must be positive");
	if (
		!finite(config.slotCost.memoryBytes) ||
		config.slotCost.memoryBytes <= 0
	)
		throw configError("slotCost.memoryBytes must be positive");
	if (!finite(config.slotCost.threads) || config.slotCost.threads <= 0)
		throw configError("slotCost.threads must be positive");
	for (const name of ["cpu", "memory", "pids"]) {
		const value = config.margins[name];
		if (!finite(value) || value < 0 || value > 1)
			throw configError(`margins.${name} must be within 0..1`);
	}
	if (
		!finite(config.storage.minFreeBytes) ||
		config.storage.minFreeBytes < 0
	)
		throw configError("storage.minFreeBytes must be non-negative");
	const t = config.thresholds;
	for (const name of [
		"cpuPressurePct",
		"cpuRecoveryPct",
		"memoryPressurePct",
		"memoryRecoveryPct",
		"pidsPressurePct",
		"pidsRecoveryPct",
	]) {
		if (!finite(t[name]) || t[name] < 0 || t[name] > 100)
			throw configError(`thresholds.${name} must be within 0..100`);
	}
	if (t.cpuRecoveryPct > t.cpuPressurePct)
		throw configError("thresholds.cpuRecoveryPct cannot exceed pressure");
	if (t.memoryRecoveryPct > t.memoryPressurePct)
		throw configError("thresholds.memoryRecoveryPct cannot exceed pressure");
	if (t.pidsRecoveryPct > t.pidsPressurePct)
		throw configError("thresholds.pidsRecoveryPct cannot exceed pressure");
	if (!finite(t.acquireMs) || t.acquireMs < 0)
		throw configError("thresholds.acquireMs must be non-negative");
	if (
		!finite(t.acquireRecoveryMs) ||
		t.acquireRecoveryMs < 0 ||
		t.acquireRecoveryMs > t.acquireMs
	)
		throw configError(
			"thresholds.acquireRecoveryMs must be within 0..acquireMs",
		);
	if (!integer(t.infraErrors) || t.infraErrors < 0)
		throw configError("thresholds.infraErrors must be a non-negative integer");
	const a = config.adaptive;
	if (!finite(a.windowMs) || a.windowMs <= 0)
		throw configError("adaptive.windowMs must be positive");
	if (!finite(a.cooldownMs) || a.cooldownMs < 0)
		throw configError("adaptive.cooldownMs must be non-negative");
	if (!finite(a.recoveryMs) || a.recoveryMs < 0)
		throw configError("adaptive.recoveryMs must be non-negative");
	for (const name of [
		"pressureWindows",
		"recoveryWindows",
		"stepDown",
		"stepUp",
	]) {
		if (!integer(a[name]) || a[name] < 1)
			throw configError(`adaptive.${name} must be a positive integer`);
	}
	return config;
}

function get(object, path) {
	let value = object;
	for (const key of path.split(".")) {
		if (value === null || typeof value !== "object") return undefined;
		value = value[key];
	}
	return value;
}

function readNumber(object, path, { int = false, min, above } = {}) {
	const value = get(object, path);
	if (value === undefined || value === null) return { missing: true };
	if (
		!finite(value) ||
		(int && !integer(value)) ||
		(min !== undefined && value < min) ||
		(above !== undefined && value <= above)
	)
		return { invalid: true };
	return { value };
}

function readWorker(sample) {
	const state = get(sample, "worker.state");
	if (state === undefined || state === null)
		return { ok: false, reason: "missing_metric:worker.state" };
	if (typeof state !== "string" || state.length === 0)
		return { ok: false, reason: "invalid_metric:worker.state" };
	if (state !== "ready") return { ok: false, reason: "worker_not_ready" };
	return { ok: true };
}

// Effective resource capacity from total limits and observed running slots.
function evaluateResources(config, sample) {
	const worker = readWorker(sample);
	if (!worker.ok) return worker;
	const fields = [
		["slots.healthy", { int: true, min: 0 }],
		["cpu.availableCores", { above: 0 }],
		["memory.limitBytes", { above: 0 }],
		["memory.availableBytes", { min: 0 }],
		["pids.limit", { int: true, above: 0 }],
		["pids.current", { int: true, min: 0 }],
		["storage.freeBytes", { min: 0 }],
	];
	const value = {};
	for (const [path, options] of fields) {
		const result = readNumber(sample, path, options);
		if (result.missing) return { ok: false, reason: `missing_metric:${path}` };
		if (result.invalid) return { ok: false, reason: `invalid_metric:${path}` };
		value[path] = result.value;
	}
	const occupiedRead = readNumber(sample, "slots.occupied", {
		int: true,
		min: 0,
	});
	if (occupiedRead.invalid)
		return { ok: false, reason: "invalid_metric:slots.occupied" };
	const occupied = occupiedRead.value ?? 0;
	const { slotCost, margins } = config;
	const cpuCap = Math.floor(
		(value["cpu.availableCores"] * (1 - margins.cpu)) / slotCost.cpuCores,
	);
	const memoryHeadroom = Math.floor(
		(Math.min(value["memory.availableBytes"], value["memory.limitBytes"]) -
			value["memory.limitBytes"] * margins.memory) /
			slotCost.memoryBytes,
	);
	const memoryCap = occupied + Math.max(0, memoryHeadroom);
	const pidHeadroom = Math.floor(
		(value["pids.limit"] * (1 - margins.pids) - value["pids.current"]) /
			slotCost.threads,
	);
	const pidCap = occupied + Math.max(0, pidHeadroom);
	const storageLow =
		value["storage.freeBytes"] < config.storage.minFreeBytes;
	const caps = [
		["healthy_slots", value["slots.healthy"]],
		["cpu", cpuCap],
		["memory", memoryCap],
		["pids", pidCap],
		["storage", storageLow ? 0 : Infinity],
	];
	let slots = Infinity;
	let limiting = null;
	for (const [name, cap] of caps) {
		if (cap < slots) {
			slots = cap;
			limiting = name;
		}
	}
	return {
		ok: true,
		slots: Math.max(0, slots),
		limiting,
		limits: {
			healthySlots: value["slots.healthy"],
			cpu: cpuCap,
			memory: memoryCap,
			pids: pidCap,
		},
	};
}

// Static fallback ignores resource metrics and adaptation; optional worker,
// healthy-slot and storage guards still apply when the caller supplies them.
function evaluateStatic(config, sample) {
	const state = get(sample, "worker.state");
	if (state !== undefined && state !== null) {
		if (typeof state !== "string" || state.length === 0)
			return { ok: false, reason: "invalid_metric:worker.state" };
		if (state !== "ready") return { ok: false, reason: "worker_not_ready" };
	}
	let slots = Math.min(config.configuredSlots, config.staticSlots);
	let limiting = "static";
	const healthy = readNumber(sample, "slots.healthy", { int: true, min: 0 });
	if (healthy.invalid)
		return { ok: false, reason: "invalid_metric:slots.healthy" };
	if (healthy.value !== undefined && healthy.value < slots) {
		slots = healthy.value;
		limiting = "healthy_slots";
	}
	const free = readNumber(sample, "storage.freeBytes", { min: 0 });
	if (free.invalid)
		return { ok: false, reason: "invalid_metric:storage.freeBytes" };
	if (free.value !== undefined && free.value < config.storage.minFreeBytes)
		return { ok: true, slots: 0, limiting: "storage", limits: {} };
	return { ok: true, slots, limiting, limits: {} };
}

function summarizeSample(sample) {
	if (sample === null || typeof sample !== "object") return null;
	const num = (path) => {
		const result = readNumber(sample, path);
		return result.value ?? null;
	};
	const state = get(sample, "worker.state");
	return {
		workerState: typeof state === "string" ? state : null,
		healthySlots: num("slots.healthy"),
		occupiedSlots: num("slots.occupied"),
		cpuAvailableCores: num("cpu.availableCores"),
		cpuPressurePct: num("cpu.pressurePct"),
		memoryLimitBytes: num("memory.limitBytes"),
		memoryAvailableBytes: num("memory.availableBytes"),
		memoryPressurePct: num("memory.pressurePct"),
		pidLimit: num("pids.limit"),
		pidCurrent: num("pids.current"),
		storageFreeBytes: num("storage.freeBytes"),
		acquireMs: num("latency.acquireMs"),
		infrastructureErrors: num("errors.infrastructure"),
		pendingJobs: num("work.pending"),
		activeBrowsers: num("browsers.active"),
	};
}

function emptyWindow(startMs) {
	return {
		startMs,
		samples: 0,
		maxCpuPressure: null,
		maxMemoryPressure: null,
		maxPidsUsage: null,
		maxAcquireMs: null,
		infraErrors: 0,
		missing: [],
		lastPending: null,
		lastSample: null,
	};
}

function noteMissing(window, name) {
	if (!window.missing.includes(name)) window.missing.push(name);
}

function accumulate(window, sample) {
	window.samples++;
	window.lastSample = sample;
	const percent = (path, name, setter) => {
		const result = readNumber(sample, path);
		if (result.missing || result.invalid || result.value < 0 || result.value > 100) {
			noteMissing(window, name);
			return;
		}
		setter(result.value);
	};
	percent("cpu.pressurePct", "cpu.pressurePct", (value) => {
		window.maxCpuPressure =
			window.maxCpuPressure === null
				? value
				: Math.max(window.maxCpuPressure, value);
	});
	percent("memory.pressurePct", "memory.pressurePct", (value) => {
		window.maxMemoryPressure =
			window.maxMemoryPressure === null
				? value
				: Math.max(window.maxMemoryPressure, value);
	});
	const limit = readNumber(sample, "pids.limit", { int: true, above: 0 });
	const current = readNumber(sample, "pids.current", { int: true, min: 0 });
	if (limit.missing || limit.invalid || current.missing || current.invalid) {
		noteMissing(window, "pids");
	} else {
		const usage = (current.value / limit.value) * 100;
		window.maxPidsUsage =
			window.maxPidsUsage === null
				? usage
				: Math.max(window.maxPidsUsage, usage);
	}
	const acquire = readNumber(sample, "latency.acquireMs", { min: 0 });
	if (acquire.missing || acquire.invalid) {
		noteMissing(window, "latency.acquireMs");
	} else {
		window.maxAcquireMs =
			window.maxAcquireMs === null
				? acquire.value
				: Math.max(window.maxAcquireMs, acquire.value);
	}
	const errors = readNumber(sample, "errors.infrastructure", {
		int: true,
		min: 0,
	});
	if (errors.missing || errors.invalid) {
		noteMissing(window, "errors.infrastructure");
	} else {
		window.infraErrors += errors.value;
	}
	const pending = readNumber(sample, "work.pending", { int: true, min: 0 });
	if (pending.missing || pending.invalid) {
		noteMissing(window, "work.pending");
	} else {
		window.lastPending = pending.value;
	}
}

export function createController(input) {
	const config = normalizeConfig(input);
	const { thresholds: t, adaptive: a } = config;
	const reservations = new Map();
	let window = emptyWindow(null);
	const state = {
		limit:
			config.mode === "static"
				? Math.min(config.configuredSlots, config.staticSlots)
				: config.initialSlots,
		windowStartMs: null,
		lastChangeMs: null,
		lastReductionMs: null,
		pressureStreak: 0,
		cleanStreak: 0,
		lastDecision: null,
		lastReason: null,
		lastSample: null,
		lastBudget: null,
		sequence: 0,
		counters: { admitted: 0, rejected: 0, released: 0 },
	};

	const assertNow = (nowMs) => {
		if (!finite(nowMs)) throw new RangeError("nowMs must be a finite number");
	};

	const budgetFor = (sample) => {
		if (config.mode === "static") return evaluateStatic(config, sample);
		const resources = evaluateResources(config, sample);
		if (!resources.ok) return resources;
		const adaptiveBinds = state.limit <= resources.slots;
		return {
			ok: true,
			capacity: Math.min(state.limit, resources.slots),
			limiting: adaptiveBinds ? "adaptive" : resources.limiting,
			resourceSlots: resources.slots,
			resourceLimiting: resources.limiting,
			limits: resources.limits,
		};
	};

	const recordBudget = (budget) => {
		state.lastBudget = budget.ok
			? {
					ok: true,
					capacity: budget.capacity ?? budget.slots,
					limiting: budget.limiting,
					resourceSlots: budget.resourceSlots ?? null,
					resourceLimiting: budget.resourceLimiting ?? null,
					limits: { ...(budget.limits ?? {}) },
				}
			: {
					ok: false,
					capacity: 0,
					limiting: "unavailable",
					resourceSlots: null,
					resourceLimiting: null,
					limits: {},
					reason: budget.reason,
				};
	};

	const reject = (reason) => {
		state.lastReason = reason;
		state.counters.rejected++;
		return { reason };
	};

	const snapshot = () => {
		const capacity = state.lastBudget?.capacity ?? 0;
		const reserved = reservations.size;
		return {
			mode: config.mode,
			configuredSlots: config.configuredSlots,
			minSlots: config.minSlots,
			maxSlots: config.maxSlots,
			adaptiveSlots: state.limit,
			capacity,
			limiting: state.lastBudget?.limiting ?? null,
			reserved,
			available: Math.max(0, capacity - reserved),
			lastReason: state.lastReason,
			lastDecision: state.lastDecision ? { ...state.lastDecision } : null,
			window: {
				startedAtMs: state.windowStartMs,
				samples: window.samples,
				pressureStreak: state.pressureStreak,
				recoveryStreak: state.cleanStreak,
				missingSignals: [...window.missing],
			},
			reservations: [...reservations.values()].map((entry) => ({
				...entry,
			})),
			counters: { ...state.counters },
			lastSample: state.lastSample ? { ...state.lastSample } : null,
		};
	};

	const evaluateWindow = (nowMs) => {
		if (window.samples === 0) return;
		const pressuredReasons = [];
		if (
			window.maxCpuPressure !== null &&
			window.maxCpuPressure >= t.cpuPressurePct
		)
			pressuredReasons.push("cpu");
		if (
			window.maxMemoryPressure !== null &&
			window.maxMemoryPressure >= t.memoryPressurePct
		)
			pressuredReasons.push("memory");
		if (
			window.maxPidsUsage !== null &&
			window.maxPidsUsage >= t.pidsPressurePct
		)
			pressuredReasons.push("pids");
		if (window.maxAcquireMs !== null && window.maxAcquireMs >= t.acquireMs)
			pressuredReasons.push("acquire");
		if (window.infraErrors > t.infraErrors) pressuredReasons.push("infra_errors");
		const pressured = pressuredReasons.length > 0;
		const complete = window.missing.length === 0;
		const clean =
			complete &&
			window.maxCpuPressure !== null &&
			window.maxCpuPressure < t.cpuRecoveryPct &&
			window.maxMemoryPressure !== null &&
			window.maxMemoryPressure < t.memoryRecoveryPct &&
			window.maxPidsUsage !== null &&
			window.maxPidsUsage < t.pidsRecoveryPct &&
			window.maxAcquireMs !== null &&
			window.maxAcquireMs < t.acquireRecoveryMs &&
			window.infraErrors <= t.infraErrors &&
			window.lastPending !== null &&
			window.lastPending > 0;
		const cooldownOk =
			state.lastChangeMs === null || nowMs - state.lastChangeMs >= a.cooldownMs;
		if (pressured) {
			state.cleanStreak = 0;
			state.pressureStreak++;
			if (
				state.pressureStreak >= a.pressureWindows &&
				cooldownOk &&
				state.limit > config.minSlots
			) {
				const from = state.limit;
				state.limit = Math.max(config.minSlots, state.limit - a.stepDown);
				state.pressureStreak = 0;
				state.lastChangeMs = nowMs;
				state.lastReductionMs = nowMs;
				state.lastDecision = {
					action: "reduce",
					from,
					to: state.limit,
					atMs: nowMs,
					reason: pressuredReasons.join(","),
				};
			}
			return;
		}
		state.pressureStreak = 0;
		if (!clean || state.limit >= config.maxSlots) {
			state.cleanStreak = 0;
			return;
		}
		const resources = evaluateResources(config, window.lastSample);
		if (!resources.ok) {
			state.cleanStreak = 0;
			return;
		}
		const ceiling = Math.min(
			config.maxSlots,
			config.configuredSlots,
			resources.slots,
		);
		if (ceiling <= state.limit) {
			state.cleanStreak = 0;
			return;
		}
		state.cleanStreak++;
		const recoveryOk =
			state.lastReductionMs === null ||
			nowMs - state.lastReductionMs >= a.recoveryMs;
		if (state.cleanStreak >= a.recoveryWindows && cooldownOk && recoveryOk) {
			const from = state.limit;
			state.limit = Math.min(ceiling, state.limit + a.stepUp);
			state.cleanStreak = 0;
			state.lastChangeMs = nowMs;
			state.lastDecision = {
				action: "increase",
				from,
				to: state.limit,
				atMs: nowMs,
				reason: "clean",
			};
		}
	};

	return {
		observe(sample, nowMs) {
			assertNow(nowMs);
			state.lastSample = summarizeSample(sample);
			if (config.mode === "static") {
				recordBudget(evaluateStatic(config, sample));
				return snapshot();
			}
			if (state.windowStartMs === null) {
				state.windowStartMs = nowMs;
				window = emptyWindow(nowMs);
			} else if (nowMs - state.windowStartMs >= a.windowMs) {
				evaluateWindow(nowMs);
				state.windowStartMs = nowMs;
				window = emptyWindow(nowMs);
			}
			accumulate(window, sample);
			recordBudget(budgetFor(sample));
			return snapshot();
		},

		acquire(sample, nowMs) {
			assertNow(nowMs);
			const budget = budgetFor(sample);
			recordBudget(budget);
			state.lastSample = summarizeSample(sample);
			if (!budget.ok) return reject(budget.reason);
			const capacity = Math.max(0, budget.capacity ?? budget.slots);
			if (reservations.size >= capacity) {
				const reason =
					budget.limiting === "storage"
						? "storage_below_reserve"
						: `capacity_exhausted:${budget.limiting}`;
				return reject(reason);
			}
			const token = `reservation-${++state.sequence}`;
			reservations.set(token, { token, acquiredAtMs: nowMs });
			state.lastReason = null;
			state.counters.admitted++;
			return { token, reason: null };
		},

		release(token) {
			if (!reservations.delete(token)) return false;
			state.counters.released++;
			return true;
		},

		snapshot,
	};
}
