import assert from "node:assert/strict";
import test from "node:test";
import { profile, span } from "../packages/automation-engine/profile.ts";

test("parallel executions keep nested and repeated spans separate, including failures", async () => {
	let now = 0;
	const run = (fail: boolean) => {
		const times: Record<string, number> = {};
		const task = profile(times, async () => {
			const finish = span("browser");
			try {
				await Promise.resolve();
				const step = span("steps");
				now += 3;
				step();
				const second = span("steps");
				now += 2;
				second();
				if (fail) throw Error("fixture");
			} finally {
				finish();
			}
		}, () => now);
		return { times, task };
	};
	const a = run(false);
	const b = run(true);
	await Promise.all([a.task, assert.rejects(b.task, /fixture/)]);
	assert.deepEqual(a.times, { browser: 5, steps: 5 });
	assert.deepEqual(b.times, { browser: 10, steps: 5 });
	span("steps")();
	assert.equal(b.times.steps, 5);
});
