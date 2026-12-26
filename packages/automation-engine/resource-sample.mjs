import { readFileSync, statfsSync } from "node:fs";
import { availableParallelism, freemem } from "node:os";
import { posix } from "node:path";

function read(path) {
	try {
		return readFileSync(path, "utf8").trim();
	} catch {
		return undefined;
	}
}

const count = (text) => /^\d+$/.test(text) && Number.isSafeInteger(Number(text))
	? Number(text) : null;
const min = (a, b) => a === null ? b : b === null ? a : Math.min(a, b);

// Each ancestor can be constrained by siblings. Never subtract a child's
// current usage from an ancestor's limit.
export function limits(path, get) {
	const leaf = posix.resolve("/", path);
	const file = (dir, key) => get(posix.join(dir, key));
	const procs = file(leaf, "cgroup.procs");
	const result = {
		cores: null, cpuPressurePct: null,
		processes: procs === undefined ? null : new Set(procs.split(/\s+/).filter(Boolean)).size,
		tasks: count(file(leaf, "pids.current")),
		memoryBytes: count(file(leaf, "memory.current")),
	};
	for (const [key, prefix] of [["pids", "task"], ["memory", "memory"]]) {
		let limit = null;
		let headroom = null;
		let incomplete = false;
		for (let dir = leaf; ; dir = posix.dirname(dir)) {
			const max = count(file(dir, `${key}.max`));
			if (max !== null) {
				limit = min(limit, max);
				const used = count(file(dir, `${key}.current`));
				if (used === null) incomplete = true;
				else headroom = min(headroom, Math.max(0, max - used));
			}
			if (dir === "/") break;
		}
		result[`${prefix}Limit`] = limit;
		result[`${prefix}Headroom`] = incomplete ? null : headroom;
	}
	for (let dir = leaf; ; dir = posix.dirname(dir)) {
		const [quota, period] = (file(dir, "cpu.max") ?? "").split(/\s+/).map(count);
		if (quota && period) result.cores = min(result.cores, quota / period);
		const pressure = file(dir, "cpu.pressure")?.match(/^some avg10=([\d.]+)/m);
		if (pressure && Number(pressure[1]) <= 100)
			result.cpuPressurePct = Math.max(result.cpuPressurePct ?? 0, Number(pressure[1]));
		if (dir === "/") break;
	}
	return result;
}

export function sampleResources(path = "/tmp") {
	const root = "/sys/fs/cgroup";
	const group = process.platform === "linux"
		? read("/proc/self/cgroup")?.match(/^0::(\/.*)$/m)?.[1] : undefined;
	const data = limits(group ?? "/", (name) => group ? read(root + name) : undefined);
	let diskBytes = null;
	try {
		const fs = statfsSync(path);
		diskBytes = fs.bavail * fs.bsize;
	} catch {
		// An unavailable mount is not evidence of free space.
	}
	return {
		...data,
		platform: process.platform,
		at: Date.now(),
		availableCores: min(data.cores, availableParallelism()),
		freeMemoryBytes: min(data.memoryHeadroom, freemem()),
		diskBytes,
	};
}
