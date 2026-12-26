import assert from "node:assert/strict";
import test from "node:test";
import { MonitorDefinition } from "../packages/contracts/monitor.ts";
import { validateJson } from "../packages/automation-engine/api-checks.ts";

function validate(body: string, checks: unknown[]) {
	const d = MonitorDefinition.parse({
		version: 2,
		task: { engine: "API", path: "/catalog", checks },
	});
	if (d.version !== 2 || d.task.engine !== "API")
		throw Error("Invalid fixture");
	return validateJson(Buffer.from(body), d.task.checks);
}

test("JSON checks evaluate typed own properties, arrays and missing values", () => {
	const body =
		'{"items":[{"price":14,"available":true}],"currency":"USD","note":null}';
	const price = ["items", 0, "price"];
	const rules = [
		{ path: [], op: "type", value: "object" },
		{ path: ["items"], op: "length", value: 1 },
		{ path: ["items", 0, "available"], op: "eq", value: true },
		{ path: ["currency"], op: "in", value: ["EUR", "USD"] },
		{ path: ["note"], op: "exists" },
		{ path: ["constructor"], op: "absent" },
		{ path: price, op: "gt", value: 0 },
		{ path: price, op: "lt", value: 15 },
		{ path: price, op: "ne", value: "14" },
		{ path: price, op: "nonNull" },
	];
	assert.equal(validate(body, rules), undefined);
	for (const bad of [
		{ path: ["note"], op: "nonNull" },
		{ path: ["unknown"], op: "ne", value: 0 },
		{ path: price, op: "gt", value: 14 },
		{ path: ["items", "length"], op: "exists" },
		{ path: ["currency"], op: "gt", value: 0 },
	])
		assert.equal(validate(body, [...rules, bad]), "API_CONTRACT");
});

test("invalid JSON fails even without assertions and never echoes response content", () => {
	assert.equal(validate("private data", []), "API_RESPONSE");
	assert.equal(
		validate("null", [{ path: [], op: "type", value: "null" }]),
		undefined,
	);
});
