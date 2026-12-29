import assert from "node:assert/strict";
import test from "node:test";
import {
	newMonitor,
	engines,
	newLeaf,
	MonitorDefinition,
	parseStatuses,
	checkPath,
	monitor,
} from "../apps/web/app/lib/monitor-editor.ts";
import { defaultFilters, overviewPath } from "../apps/web/app/lib/api.ts";

test("engine defaults, boundaries and filter encoding stay valid", () => {
	for (const engine of engines) {
		const draft = newMonitor(engine);
		assert.equal(MonitorDefinition.safeParse(draft).success, true);
		assert.equal(monitor(draft)?.task.engine, engine);
	}
	assert.throws(() => newLeaf("HYBRID" as never));
	assert.deepEqual(checkPath("01.0.9999.10000"), ["01", 0, 9999, 10000]);
	for (const status of ["", "099", "600", "200-", "500-400", "200,,300"])
		assert.throws(() => parseStatuses(status), /Invalid HTTP status/);
	assert.deepEqual(parseStatuses("100,599,200-200"), [100, 599, [200, 200]]);
	for (const engine of ["", ...engines]) {
		const path = overviewPath("w", { ...defaultFilters, engine });
		assert.equal(path.includes("engine="), engine !== "");
	}
});

test("the console creates valid network and hybrid drafts without changing Browser v1", () => {
	for (const engine of ["HTTP", "API", "HYBRID"] as const) {
		const draft = newMonitor(engine);
		assert.equal(monitor(draft)?.task.engine, engine);
	}
	assert.equal(monitor({ version: 1 }), null);
	assert.equal(
		monitor({ version: 2, task: { engine: "HTTP", path: "//private" } }),
		null,
	);
});
test("visual controls preserve typed array indexes and status ranges", () => {
	assert.deepEqual(checkPath("products.0.price"), ["products", 0, "price"]);
	assert.deepEqual(parseStatuses("200, 301-303"), [200, [301, 303]]);
	assert.throws(() => parseStatuses("500-400"));
	assert.throws(() => parseStatuses("bad"));
});
test("engine filters are optional and encoded in overview requests", () => {
	assert.equal(overviewPath("w", defaultFilters).includes("engine="), false);
	assert.match(
		overviewPath("w", { ...defaultFilters, engine: "HYBRID" }),
		/engine=HYBRID/,
	);
});
