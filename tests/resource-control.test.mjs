import assert from "node:assert/strict";
import test from "node:test";
import { createController } from "../infra/scripts/resource-control.mjs";

const merge = (base, overrides = {}) => {
	const out = { ...base };
	for (const [key, value] of Object.entries(overrides)) {
		out[key] =
			value && typeof value === "object" && !Array.isArray(value) && base[key]
				? merge(base[key], value)
				: value;
	}
	return out;
};

const config = (overrides = {}) => {
	const merged = merge(
		{
			mode: "adaptive",
			configuredSlots: 8,
			minSlots: 1,
			maxSlots: 8,
			initialSlots: 8,
			staticSlots: 8,
			slotCost: { cpuCores: 1, memoryBytes: 1000, threads: 10 },
			margins: { cpu: 0, memory: 0, pids: 0 },
			storage: { minFreeBytes: 500 },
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
				windowMs: 100,
				cooldownMs: 0,
				recoveryMs: 0,
				pressureWindows: 1,
				recoveryWindows: 2,
				stepDown: 1,
				stepUp: 1,
			},
		},
		overrides,
	);
	if (
		overrides.configuredSlots !== undefined &&
		overrides.staticSlots === undefined
	)
		merged.staticSlots = overrides.configuredSlots;
	return merged;
};

const sample = (overrides = {}) =>
	merge(
		{
			worker: { state: "ready" },
			slots: { healthy: 8, occupied: 0 },
			cpu: { availableCores: 8, pressurePct: 10 },
			memory: {
				limitBytes: 10000,
				availableBytes: 8000,
				pressurePct: 10,
			},
			pids: { limit: 100, current: 0 },
			storage: { freeBytes: 10000 },
			latency: { acquireMs: 10 },
			errors: { infrastructure: 0 },
			work: { pending: 1 },
			browsers: { active: 0 },
		},
		overrides,
	);

const quiet = sample();

test("budget rejects above the memory cap and counts every reservation", () => {
	const c = createController(config());
	const limited = sample({ memory: { availableBytes: 4000 } });
	const tokens = [];
	for (let i = 0; i < 4; i++) {
		const result = c.acquire(limited, i);
		assert.equal(result.reason, null);
		assert.equal(typeof result.token, "string");
		tokens.push(result.token);
	}
	const rejected = c.acquire(limited, 4);
	assert.equal("token" in rejected, false);
	assert.equal(rejected.reason, "capacity_exhausted:memory");
	assert.equal(c.snapshot().reserved, 4);
	assert.equal(c.snapshot().limiting, "memory");
	assert.equal(c.release(tokens[0]), true);
	assert.equal(c.acquire(limited, 5).reason, null);
	assert.equal(c.release(tokens[0]), false);
	assert.equal(c.release("unknown"), false);
});

test("cpu, pids, healthy slots and storage caps are enforced before admission", () => {
	const cpu = createController(
		config({
			configuredSlots: 8,
			maxSlots: 8,
			initialSlots: 8,
			margins: { cpu: 0.25 },
		}),
	);
	const cpuSample = sample({
		slots: { healthy: 8 },
		cpu: { availableCores: 4 },
		memory: { availableBytes: 8000 },
		pids: { current: 0 },
	});
	for (let i = 0; i < 3; i++) assert.equal(cpu.acquire(cpuSample, i).reason, null);
	assert.equal(cpu.acquire(cpuSample, 3).reason, "capacity_exhausted:cpu");

	const pids = createController(config());
	const pidSample = sample({ pids: { current: 50 } });
	for (let i = 0; i < 5; i++) assert.equal(pids.acquire(pidSample, i).reason, null);
	assert.equal(pids.acquire(pidSample, 5).reason, "capacity_exhausted:pids");

	const healthy = createController(config());
	const healthySample = sample({ slots: { healthy: 2 } });
	assert.equal(healthy.acquire(healthySample, 0).reason, null);
	assert.equal(healthy.acquire(healthySample, 1).reason, null);
	assert.equal(
		healthy.acquire(healthySample, 2).reason,
		"capacity_exhausted:healthy_slots",
	);

	const storage = createController(config());
	const lowStorage = sample({ storage: { freeBytes: 499 } });
	const rejected = storage.acquire(lowStorage, 0);
	assert.equal("token" in rejected, false);
	assert.equal(rejected.reason, "storage_below_reserve");
	assert.equal(storage.snapshot().reserved, 0);
});

test("observed running slots extend the resource ceiling without double-counting pending claims", () => {
	const c = createController(config());
	const running = sample({
		slots: { healthy: 8, occupied: 2 },
		memory: { limitBytes: 10000, availableBytes: 4000 },
	});
	for (let i = 0; i < 6; i++) assert.equal(c.acquire(running, i).reason, null);
	assert.equal(c.acquire(running, 6).reason, "capacity_exhausted:memory");
	assert.equal(c.snapshot().reserved, 6);
});

test("worker state and missing or invalid metrics reject conservatively", () => {
	const c = createController(config());
	assert.equal(
		c.acquire(sample({ worker: { state: "draining" } }), 0).reason,
		"worker_not_ready",
	);
	const missingMemory = sample();
	delete missingMemory.memory.availableBytes;
	const missing = c.acquire(missingMemory, 0);
	assert.equal(missing.reason, "missing_metric:memory.availableBytes");
	assert.equal("token" in missing, false);
	const missingPids = sample();
	delete missingPids.pids.limit;
	assert.equal(
		c.acquire(missingPids, 0).reason,
		"missing_metric:pids.limit",
	);
	const invalid = c.acquire(sample({ pids: { limit: 0 } }), 0);
	assert.equal(invalid.reason, "invalid_metric:pids.limit");
	assert.equal(c.snapshot().reserved, 0);
});

test("static fallback uses staticSlots without resource metrics but keeps optional guards", () => {
	const c = createController(
		config({
			mode: "static",
			configuredSlots: 4,
			maxSlots: 4,
			initialSlots: 4,
			staticSlots: 2,
		}),
	);
	assert.equal(c.acquire({}, 0).reason, null);
	assert.equal(c.acquire(undefined, 0).reason, null);
	assert.equal(c.acquire({}, 0).reason, "capacity_exhausted:static");
	assert.equal(c.snapshot().reserved, 2);
	assert.equal(c.release(c.snapshot().reservations[0].token), true);
	assert.equal(
		c.acquire({ worker: { state: "stopped" } }, 0).reason,
		"worker_not_ready",
	);
	assert.equal(
		c.acquire({ storage: { freeBytes: 499 } }, 0).reason,
		"storage_below_reserve",
	);
	assert.equal(c.acquire({ slots: { healthy: 0 } }, 0).reason.startsWith("capacity_exhausted:"), true);
});

test("adaptive reduction is progressive, respects cooldown and never cancels reservations", () => {
	const c = createController(
		config({
			configuredSlots: 4,
			maxSlots: 4,
			initialSlots: 4,
			adaptive: { windowMs: 100, cooldownMs: 500, pressureWindows: 1 },
		}),
	);
	const tokens = [0, 1, 2, 3].map((i) => c.acquire(quiet, i).token);
	const pressured = sample({ cpu: { pressurePct: 90 } });
	c.observe(pressured, 0);
	c.observe(pressured, 100);
	assert.equal(c.snapshot().adaptiveSlots, 3);
	assert.equal(c.snapshot().reserved, 4);
	assert.equal(c.acquire(quiet, 100).reason, "capacity_exhausted:adaptive");
	c.observe(pressured, 200);
	assert.equal(c.snapshot().adaptiveSlots, 3);
	c.observe(pressured, 600);
	assert.equal(c.snapshot().adaptiveSlots, 2);
	assert.equal(c.snapshot().reserved, 4);
	c.release(tokens[0]);
	c.release(tokens[1]);
	c.release(tokens[2]);
	assert.equal(c.acquire(quiet, 601).reason, null);
	assert.equal(c.acquire(quiet, 602).reason, "capacity_exhausted:adaptive");
});

test("pressure signals require observation windows and honor hysteresis", () => {
	const pressured = (parts) => {
		const c = createController(config());
		const s = sample(parts);
		c.observe(s, 0);
		c.observe(s, 100);
		return c.snapshot().adaptiveSlots;
	};
	assert.equal(pressured({ cpu: { pressurePct: 70 } }), 7);
	assert.equal(pressured({ memory: { pressurePct: 70 } }), 7);
	assert.equal(pressured({ pids: { current: 80 } }), 7);
	assert.equal(pressured({ latency: { acquireMs: 5000 } }), 7);
	assert.equal(pressured({ errors: { infrastructure: 3 } }), 7);

	const windows = createController(
		config({ adaptive: { pressureWindows: 2 } }),
	);
	const hot = sample({ cpu: { pressurePct: 90 } });
	windows.observe(hot, 0);
	windows.observe(hot, 100);
	assert.equal(windows.snapshot().adaptiveSlots, 8);
	windows.observe(hot, 200);
	assert.equal(windows.snapshot().adaptiveSlots, 7);

	const band = createController(config());
	const between = sample({ cpu: { pressurePct: 60 } });
	for (let t = 0; t <= 500; t += 100) band.observe(between, t);
	assert.equal(band.snapshot().adaptiveSlots, 8);
});

test("recovery is gradual, needs pending work and complete clean metrics, and respects the resource ceiling", () => {
	const ramp = createController(
		config({
			configuredSlots: 4,
			maxSlots: 4,
			initialSlots: 1,
			adaptive: { windowMs: 100, recoveryWindows: 2 },
		}),
	);
	ramp.observe(quiet, 0);
	ramp.observe(quiet, 100);
	assert.equal(ramp.snapshot().adaptiveSlots, 1);
	ramp.observe(quiet, 200);
	assert.equal(ramp.snapshot().adaptiveSlots, 2);
	for (let t = 300; t <= 1000; t += 100) ramp.observe(quiet, t);
	assert.equal(ramp.snapshot().adaptiveSlots, 4);
	assert.equal(ramp.snapshot().adaptiveSlots <= 4, true);

	const idle = createController(
		config({
			configuredSlots: 4,
			maxSlots: 4,
			initialSlots: 1,
			adaptive: { windowMs: 100, recoveryWindows: 1 },
		}),
	);
	const noWork = sample({ work: { pending: 0 } });
	for (let t = 0; t <= 300; t += 100) idle.observe(noWork, t);
	assert.equal(idle.snapshot().adaptiveSlots, 1);

	const missing = createController(
		config({
			configuredSlots: 4,
			maxSlots: 4,
			initialSlots: 1,
			adaptive: { windowMs: 100, recoveryWindows: 1 },
		}),
	);
	const noPressure = sample();
	delete noPressure.cpu.pressurePct;
	for (let t = 0; t <= 300; t += 100) missing.observe(noPressure, t);
	assert.equal(missing.snapshot().adaptiveSlots, 1);

	const capped = createController(
		config({
			configuredSlots: 4,
			maxSlots: 4,
			initialSlots: 2,
			adaptive: { windowMs: 100, recoveryWindows: 1 },
		}),
	);
	const threeSlots = sample({ memory: { availableBytes: 3000 } });
	for (let t = 0; t <= 500; t += 100) capped.observe(threeSlots, t);
	assert.equal(capped.snapshot().adaptiveSlots, 3);
});

test("invalid configuration is rejected with a distinct config error", () => {
	const invalid = (overrides) =>
		assert.throws(
			() => createController(config(overrides)),
			(error) => error.code === "ERR_RESOURCE_CONFIG",
		);
	invalid({ configuredSlots: 0 });
	invalid({ minSlots: 5, maxSlots: 4, initialSlots: 4 });
	invalid({ maxSlots: 9, configuredSlots: 8 });
	invalid({ mode: "dynamic" });
	invalid({ staticSlots: 9 });
	invalid({ slotCost: { memoryBytes: 0 } });
	invalid({ margins: { memory: 1.5 } });
	invalid({ thresholds: { cpuRecoveryPct: 80, cpuPressurePct: 70 } });
});

test("acquire is synchronous, deterministic and snapshot is an isolated copy", () => {
	const c = createController(config());
	const first = c.acquire(quiet, 0);
	assert.deepEqual(Object.keys(first).sort(), ["reason", "token"]);
	assert.equal(first.reason, null);
	assert.equal(first.token, "reservation-1");
	c.release(first.token);
	assert.equal(c.acquire(quiet, 1).token, "reservation-2");
	const snap = c.snapshot();
	assert.equal(snap.mode, "adaptive");
	assert.equal(snap.reserved, 1);
	assert.equal(snap.capacity, 8);
	assert.equal(snap.available, 7);
	assert.equal(snap.reservations.length, 1);
	snap.reservations.push({ token: "tampered" });
	snap.reservations[0].token = "tampered";
	assert.equal(c.snapshot().reservations.length, 1);
	assert.equal(c.snapshot().reservations[0].token, "reservation-2");
	assert.throws(() => c.acquire(quiet, Number.NaN), RangeError);
});
