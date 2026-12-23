import { execFileSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { Definition } from "../packages/contracts/index.ts";
import { storefront, steps, storeUrl } from "./store.ts";

Object.assign(process.env, { NODE_ENV: "test", CRP_TEST_STORE: "1" });
delete process.env.BROWSER_WS;
const { execute } = await import("../packages/automation-engine/index.ts");
const fixture = await storefront();
// Only collect process IDs and counters. Include Playwright's Chromium descendants.
function sample() {
	const table = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,%cpu="], {
		encoding: "utf8",
	})
		.trim()
		.split("\n")
		.map((s) => s.trim().split(/\s+/).map(Number));
	const ids = new Set([process.pid]);
	let previous = 0;
	while (previous !== ids.size) {
		previous = ids.size;
		for (const [pid, parent] of table) if (ids.has(parent)) ids.add(pid);
	}
	return table
		.filter(([id]) => ids.has(id))
		.reduce((r, [, , rss, cpu]) => ({ rss: r.rss + rss, cpu: r.cpu + cpu }), {
			rss: 0,
			cpu: 0,
		});
}
try {
	for (const concurrency of [1, 2]) {
		let rss = 0,
			cpu = 0,
			count = 0,
			bytes = 0;
		const timer = setInterval(() => {
			const s = sample();
			rss = Math.max(rss, s.rss);
			cpu += s.cpu;
			count++;
		}, 150);
		const start = performance.now();
		try {
			for (let round = 0; round < 3; round++) {
				await Promise.all(
					Array.from({ length: concurrency }, async () => {
						const result = await execute(
							{
								definition: Definition.parse({
									version: 1,
									steps: [...steps, { id: "shot", action: "screenshot" }],
								}),
								baseUrl: storeUrl,
								environment: "staging",
								timezone: "UTC",
								origins: [storeUrl],
								assets: [],
								secrets: {},
							},
							new AbortController().signal,
						);
						if (result.status !== "PASSED")
							throw Error(`${result.status}/${result.error}/${result.stepId}`);
						bytes += result.shots.reduce((s, x) => s + x.png.length, 0);
					}),
				);
			}
		} finally {
			clearInterval(timer);
		}
		console.log(
			JSON.stringify({
				concurrency,
				platform: process.platform,
				cores: availableParallelism(),
				runs: 3 * concurrency,
				elapsedMs: Math.round(performance.now() - start),
				peakRssKiB: rss,
				meanCpuPct: count ? Math.round(cpu / count) : null,
				bytes,
				samples: count,
			}),
		);
	}
} finally {
	fixture.close();
}
