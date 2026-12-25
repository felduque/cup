import assert from "node:assert/strict";
import test from "node:test";
import { governor } from "../infra/scripts/governor.mjs";

const sample = {
	at: 1000, cores: 1, availableCores: 1, memoryLimit: 800e6,
	memoryHeadroom: 700e6, freeMemoryBytes: 700e6, taskLimit: 192,
	taskHeadroom: 180, cpuPressurePct: 1, diskBytes: 1e9, active: 0,
};
const read = () => sample;

test("a rejected sample clears previously advertised capacity", () => {
	const gate = governor("fixed", 1, 1, {}, read, read);
	const first = gate.acquire("ready", 3500);
	assert.ok(first.token);
	gate.release(first.token);
	assert.equal(gate.acquire("ready", 3501).reason, "browser_sample_unavailable");
	assert.equal(gate.snapshot().available, 0);
	assert.equal(gate.snapshot().capacity, 0);
	assert.equal(gate.snapshot().limiting, "browser_sample_unavailable");
});

test("administrative limits and the PID safety margin constrain fixed and adaptive modes", () => {
	const fixed = governor("fixed", 2, 2, {}, read, read);
	assert.ok(fixed.acquire("ready", 1000).token);
	assert.equal(fixed.acquire("ready", 1000).reason, "capacity_exhausted:pids");
	const gate = governor("adaptive", 1, 1, {
		configuredSlots: 10, maxSlots: 10, initialSlots: 10, mode: "static",
	}, read, read);
	assert.equal(gate.snapshot().configuredSlots, 1);
	assert.equal(gate.snapshot().adaptiveSlots, 1);
	assert.equal(gate.acquire("ready", 999).reason, "browser_sample_unavailable");
	for (let i = 0; i < 3; i++) gate.feedback(10, 1, true);
	assert.ok(gate.acquire("ready", 1000).token);
	assert.equal(gate.snapshot().lastSample.infrastructureErrors, 3);
	assert.equal(gate.acquire("ready", 1000).reason, "capacity_exhausted:adaptive");
	assert.equal(gate.snapshot().lastSample.infrastructureErrors, 0);
});

test("fixed mode still refuses stale, exhausted and missing browser samples", () => {
	for (const change of [{ at: 0 }, { taskHeadroom: 20 }, { memoryHeadroom: null },
		{ cpuPressurePct: 98 }, { active: 1 }, { taskLimit: null }]) {
		const gate = governor("fixed", 1, 1, {}, () => ({ ...sample, ...change }), read);
		assert.ok(gate.acquire("ready", 3001).reason);
	}
});

test("reserve before awaiting a claim and release on an empty claim", () => {
	const gate = governor("fixed", 1, 1, {}, read, read);
	const first = gate.acquire("ready", 1000);
	assert.ok(first.token);
	assert.ok(gate.acquire("ready", 1000).reason);
	gate.release(first.token);
	assert.ok(gate.acquire("ready", 1000).token);
	assert.throws(() => governor("adaptive", 1, 2, {}));
});
