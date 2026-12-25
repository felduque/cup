import assert from "node:assert/strict";
import test from "node:test";
import { limits } from "../packages/automation-engine/resource-sample.mjs";

test("visible ancestors bound headroom, including siblings and fractional CPU", () => {
	const files = {
		"/cpu.max": "150000 100000",
		"/team/cpu.max": "max 100000",
		"/team/job/cpu.max": "80000 100000",
		"/team/pids.max": "192",
		"/team/pids.current": "174",
		"/team/job/pids.max": "96",
		"/team/job/pids.current": "5",
		"/team/job/cgroup.procs": "1\n2",
		"/team/job/memory.max": "max",
		"/team/memory.max": "1000",
		"/team/memory.current": "800",
		"/team/cpu.pressure": "some avg10=12.50 avg60=9.00 total=123",
	};
	const sample = limits("/team/job", (path) => files[path]);
	assert.equal(sample.cores, 0.8);
	assert.equal(sample.taskLimit, 96);
	assert.equal(sample.taskHeadroom, 18);
	assert.equal(sample.tasks, 5);
	assert.equal(sample.processes, 2);
	assert.equal(sample.memoryHeadroom, 200);
	assert.equal(sample.cpuPressurePct, 12.5);
});

test("unknown data never becomes zero consumption or unlimited headroom", () => {
	const result = limits("/", (path) => path === "/pids.max" ? "192" : undefined);
	assert.equal(result.taskHeadroom, null);
	assert.equal(result.memoryHeadroom, null);
	assert.equal(result.cores, null);
	assert.equal(result.cpuPressurePct, null);
	assert.equal(result.processes, null);
});
