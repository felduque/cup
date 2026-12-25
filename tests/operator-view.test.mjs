import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("operator display accepts selected counters only and distinguishes missing cost", () => {
	const input = [
		JSON.stringify({ protocol: 1, healthy: 1, processes: [{ id: "private" }] }),
		JSON.stringify({ event: "execution.profile", ms: { occupancy: 1500, browser: 1000 } }),
		JSON.stringify({ event: "capacity.sample", configured: 2, occupied: 1,
			available: 0, restricted: 1, limiting: "pids", lastSample: {
				pidCurrent: 113, pidLimit: 192, activeBrowsers: 1, cpuPressurePct: 15,
				memoryAvailableBytes: 104857600, secret: "private",
			} }),
		"11111111-1111-1111-1111-111111111111|3|1|0|120|1200|100|3000|0|",
		"not JSON private",
	].join("\n");
	for (const lang of ["en", "es"]) {
		const { stdout, stderr, status } = spawnSync(process.execPath,
			["infra/runtime/operator-view.mjs", lang], { input, encoding: "utf8" });
		assert.equal(status, 0, stderr);
		assert.equal(stderr, "");
		assert.match(stdout, lang === "en" ? /Workers/ : /Trabajadores/);
		assert.match(stdout, /113\/192/);
		assert.match(stdout, /1500/);
		assert.match(stdout, /pids/);
		assert.match(stdout, /11111111-1111-1111-1111-111111111111.*—/);
		assert.doesNotMatch(stdout, /private/);
	}
});
