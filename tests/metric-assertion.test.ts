import assert from "node:assert/strict";
import test from "node:test";
import { assertMetric } from "./metric-assertion.ts";

test("interpolated P95 tolerates adjacent binary64 results", () => {
	const rank = 0.95 * 3;
	assertMetric(20 + (rank - 2) * 10, 28.5);
	assertMetric(28.499999999999996, 28.5);
	assertMetric(28.5, 28.5);
});

test("material errors and non-finite inputs fail", () => {
	for (const bad of [28.50000001, 28, NaN, Infinity, -Infinity]) {
		assert.throws(() => assertMetric(bad, 28.5), assert.AssertionError);
		assert.throws(() => assertMetric(28.5, bad), assert.AssertionError);
	}
});

test("absolute tolerance near zero and relative tolerance below zero", () => {
	assertMetric(0, 0);
	assertMetric(-Number.EPSILON, 0);
	assertMetric(-28.499999999999996, -28.5);
	assert.throws(() => assertMetric(1e-10, 0), assert.AssertionError);
});

test("missing data is distinct from zero", () => {
	assertMetric(null, null);
	assert.throws(() => assertMetric(null, 0), assert.AssertionError);
	assert.throws(() => assertMetric(0, null), assert.AssertionError);
});
