import { readFileSync } from "node:fs";
import { sampleResources } from "../../packages/automation-engine/resource-sample.mjs";
import { createController } from "./resource-control.mjs";

function browserSample() {
	try {
		return JSON.parse(readFileSync("/ipc/resources.json", "utf8"));
	} catch {
		return null;
	}
}

// Local overlay only: one execution worker owns the sidecar. The DB and
// sidecar still enforce independent hard limits and teardown fencing.
export function governor(mode, slots, fleet, options = {}, read = browserSample,
	local = () => sampleResources("/data")) {
	if (!["fixed", "adaptive"].includes(mode) || fleet !== slots)
		throw Error("Resource control requires fixed/adaptive mode and a dedicated worker");
	const controller = createController({
		...options,
		mode: "adaptive", configuredSlots: slots, maxSlots: slots,
		staticSlots: 1,
		minSlots: mode === "fixed" ? slots : 1,
		initialSlots: mode === "fixed" ? slots : 1,
		slotCost: { cpuCores: 0.35, memoryBytes: 192 * 1024 ** 2, threads: 84, ...options.slotCost },
	});
	let latency;
	let pending;
	let errors = 0;
	let unavailable;
	function defer(reason) {
		unavailable = reason;
		// A missing observation must also break the clean recovery streak.
		controller.observe({}, performance.now());
		return { reason };
	}
	return {
		feedback(ms, queued, failed) {
			latency = ms;
			pending = queued;
			if (failed) errors++;
		},
		acquire(state, wall = Date.now()) {
			const b = read();
			if (!b || !Number.isFinite(b.at) || wall < b.at || wall - b.at > 2500)
				return defer("browser_sample_unavailable");
			if (!Number.isInteger(b.active) || b.active < 0 || b.active >= slots)
				return defer("browser_busy");
			const w = local();
			if (!(w.taskHeadroom >= 8 && w.memoryHeadroom >= 32 * 1024 ** 2 && w.availableCores > 0))
				return defer("worker_headroom");
			if (b.cpuPressurePct >= 90 || w.cpuPressurePct >= 90)
				return defer("cpu_pressure");
			unavailable = undefined;
			const sample = {
				worker: { state },
				// Do not credit a lagging sample for an in-flight launch.
				slots: { healthy: slots },
				browsers: { active: b.active },
				cpu: { availableCores: b.cores == null ? null : b.availableCores, pressurePct: b.cpuPressurePct },
				memory: {
					limitBytes: b.memoryLimit,
					availableBytes: b.memoryHeadroom == null ? null : b.freeMemoryBytes,
					pressurePct: b.memoryLimit && b.memoryHeadroom != null
						? 100 * (1 - b.memoryHeadroom / b.memoryLimit) : null,
				},
				pids: {
					limit: b.taskLimit,
					current: b.taskHeadroom == null ? null : b.taskLimit - b.taskHeadroom,
				},
				storage: { freeBytes: w.diskBytes },
				latency: { acquireMs: latency },
				errors: { infrastructure: errors },
				work: { pending },
			};
			const now = performance.now();
			controller.observe(sample, now);
			errors = 0;
			return controller.acquire(sample, now);
		},
		release: controller.release,
		snapshot() {
			const snapshot = controller.snapshot();
			return unavailable ? { ...snapshot, limiting: unavailable, capacity: 0, available: 0 } : snapshot;
		},
	};
}
