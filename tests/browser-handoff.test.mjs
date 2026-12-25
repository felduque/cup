import assert from "node:assert/strict";
import test from "node:test";
import { admissionGate } from "../infra/scripts/admission.mjs";

test("one successor can wait for teardown without overlapping browser processes", async () => {
	const gate = admissionGate(1);
	assert.equal(await gate.acquire(), true);
	assert.equal(await gate.acquire(), false);
	const stopped = Promise.withResolvers();
	const cleanup = gate.release(stopped.promise);
	let started = false;
	const next = gate.acquire().then((ok) => {
		started = ok;
	});
	assert.equal(await gate.acquire(), false);
	assert.equal(started, false);
	stopped.resolve();
	await Promise.all([cleanup, next]);
	assert.equal(started, true);
	assert.equal(await gate.acquire(), false);
	await gate.release(Promise.resolve());
	assert.equal(await gate.acquire(), true);
});

test("failed teardown does not release an unconfirmed browser slot", async () => {
	const gate = admissionGate(1);
	assert.equal(await gate.acquire(), true);
	await gate.release(Promise.reject(Error("kill failed")));
	assert.equal(await gate.acquire(), false);
});

test("competing successors share neither a reservation nor a failed release", async () => {
	for (const fail of [false, true]) {
		const gate = admissionGate(2);
		assert.deepEqual(
			await Promise.all([gate.acquire(), gate.acquire(), gate.acquire()]),
			[true, true, false],
		);
		const stopped = Promise.withResolvers();
		const closing = gate.release(stopped.promise);
		const racers = Promise.all(Array.from({ length: 5 }, () => gate.acquire()));
		if (fail) stopped.reject(Error("kill failed"));
		else stopped.resolve();
		assert.equal(await closing, !fail);
		assert.equal((await racers).filter(Boolean).length, fail ? 0 : 1);
		assert.equal(await gate.acquire(), false);
	}
});
