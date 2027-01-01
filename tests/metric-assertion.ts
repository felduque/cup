import assert from "node:assert/strict";

// Only for derived binary64 metrics, never counts or published monetary rounding.
export function assertMetric(actual: number | null, expected: number | null) {
	if (actual === null || expected === null)
		return assert.equal(actual, expected);
	assert.ok(
		Number.isFinite(actual) && Number.isFinite(expected),
		`Non-finite metric: ${actual}, ${expected}`,
	);
	// Allow rounding in rank, interpolation and conversion; floor the scale
	// at one unit to avoid a vanishing absolute tolerance around zero.
	const tolerance =
		8 * Number.EPSILON * Math.max(1, Math.abs(expected), Math.abs(actual));
	assert.ok(
		Math.abs(actual - expected) <= tolerance,
		`Expected ${expected} ± ${tolerance}, received ${actual}`,
	);
}
