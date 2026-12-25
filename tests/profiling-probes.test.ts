import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { profile, span } from "../packages/automation-engine/profile.ts";

test("disabled profiling passes through synchronous results", () => {
	span("none")();
	assert.equal(profile(undefined, () => 7), 7);
});

test("default clock works with frozen wall time", async () => {
	const saved = Date.now;
	Date.now = () => 0;
	try {
		const times: Record<string, number> = {};
		await profile(times, async () => {
			const end = span("work");
			await delay(20);
			end();
		});
		assert.ok(times.work >= 10);
	} finally {
		Date.now = saved;
	}
});

test("repeated inner spans remain inside the outer interval", () => {
	const times: Record<string, number> = {};
	let now = 0;
	profile(times, () => {
		const outer = span("outer");
		now += 5;
		for (const duration of [2, 3]) {
			const inner = span("inner");
			now += duration;
			inner();
		}
		outer();
	}, () => now);
	assert.deepEqual(times, { outer: 10, inner: 5 });
});

test("late callbacks keep their original profile", () => {
	let now = 0;
	const times: Record<string, number> = {};
	const late = profile(times, () => span("late"), () => now);
	now += 14;
	late();
	assert.equal(times.late, 14);
});

test("dynamic imports preserve isolation even on failure", async () => {
	const a: Record<string, number> = {};
	const b: Record<string, number> = {};
	const run = (times: Record<string, number>, name: string, fail: boolean) =>
		profile(times, async () => {
			const { span: lazySpan } = await import("../packages/automation-engine/profile.ts");
			const end = lazySpan(name);
			await delay(5);
			end();
			if (fail) throw Error("fixture");
		});
	await Promise.all([run(a, "a", false), assert.rejects(run(b, "b", true), /fixture/)]);
	assert.ok(a.a > 0 && b.b > 0);
	assert.equal(a.b, undefined);
	assert.equal(b.a, undefined);
});
