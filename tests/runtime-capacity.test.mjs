import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

const run = (options = {}) =>
	JSON.parse(
		execFileSync(process.execPath, [
			"infra/scripts/capacity.mjs",
			"--runtime",
			JSON.stringify(options),
		]),
	);
test("runtime projections use observed browser time without implying a price or sustainable capacity", () => {
	const model = run();
	assert.deepEqual(
		model.rows.map((r) => r.stores),
		[10, 50, 100, 500, 1000],
	);
	assert.equal(model.browserSecondsPerAttempt, 6173 / 6000);
	assert.equal(model.rows[0].logicalRunsPerDay, 4800);
	assert.equal(model.rows[0].perThousandUsd, null);
	assert.equal(model.rows[0].servers, null);
});
test("shared workers use one server budget and retries increase storage", () => {
	const options = {
		workersPerServer: 2,
		slotsPerWorker: 2,
		serverMonthUsd: 72,
		storageGbMonthUsd: 0,
		workspaceCount: 2,
	};
	const base = run(options).rows[0];
	assert.equal(base.servers, 1);
	assert.equal(base.perThousandUsd, 0.5);
	assert.equal(base.perWorkspaceUsd, 36);
	const retry = run({ ...options, failureRate: 0.5, retries: 1 }).rows[0];
	assert.equal(retry.attemptsPerDay, 7200);
	assert.equal(
		retry.evidenceWrittenBytesMonth,
		1.5 * base.evidenceWrittenBytesMonth,
	);
});
