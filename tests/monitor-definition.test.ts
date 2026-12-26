import assert from "node:assert/strict";
import test from "node:test";
import { Definition } from "../packages/contracts/index.ts";
import {
	MonitorDefinition,
	resolveEngine,
} from "../packages/contracts/monitor.ts";

const legacy = {
	version: 1,
	steps: [{ id: "home", action: "navigate", value: "/" }],
};
const http = { engine: "HTTP", path: "/health" };
const api = {
	engine: "API",
	path: "/product",
	checks: [{ path: ["price"], op: "gt", value: 0 }],
};
const browser = { engine: "BROWSER", journey: legacy };
const hybrid = {
	engine: "HYBRID",
	segments: [http, api, browser].map((task) => ({ task })),
};

test("legacy browser snapshots remain unchanged and select browser", () => {
	const registry = { BROWSER: 1, API: 2, HTTP: 3, HYBRID: 4 };
	const snapshot = JSON.stringify(legacy);
	const parsed = MonitorDefinition.parse(legacy);
	assert.deepEqual(parsed, Definition.parse(legacy));
	assert.equal(resolveEngine(parsed, registry), 1);
	assert.equal(JSON.stringify(legacy), snapshot);
});

test("v2 definitions select their engine and round trip with bounded defaults", () => {
	for (const task of [http, api, browser, hybrid]) {
		const parsed = MonitorDefinition.parse({ version: 2, task });
		assert.equal(
			resolveEngine(parsed, {
				BROWSER: "BROWSER",
				HTTP: "HTTP",
				API: "API",
				HYBRID: "HYBRID",
			}),
			task.engine,
		);
		assert.deepEqual(
			MonitorDefinition.parse(JSON.parse(JSON.stringify(parsed))),
			parsed,
		);
	}
});

test("reject nested coordinators, raw credentials, arbitrary expressions and unbounded plans", () => {
	for (const task of [
		{ ...http, path: "//other.example" },
		{ ...http, headers: { authorization: "raw" } },
		{ ...api, method: "POST" },
		{ ...api, checks: [{ op: "eval", path: ["price"], value: "true" }] },
		{ ...api, checks: Array(100).fill(api.checks[0]) },
		{ ...api, method: "HEAD" },
		{ ...hybrid, segments: [{ task: hybrid }, { task: api }] },
		{ ...hybrid, segments: Array(100).fill({ task: api }) },
	])
		assert.equal(
			MonitorDefinition.safeParse({ version: 2, task }).success,
			false,
		);
});
