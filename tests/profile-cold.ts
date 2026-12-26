import assert from "node:assert/strict";
import { Definition } from "../packages/contracts/index.ts";
import { profile } from "../packages/automation-engine/profile.ts";
import { steps, storefront, storeUrl } from "./store.ts";

Object.assign(process.env, { NODE_ENV: "test", CRP_TEST_STORE: "1" });
delete process.env.BROWSER_WS;
const { execute } = await import("../packages/automation-engine/index.ts");
const fixture = await storefront();
try {
	const job = {
		definition: Definition.parse({
			version: 1,
			steps: [...steps, { id: "shot", action: "screenshot" }],
		}),
		baseUrl: storeUrl,
		environment: "staging" as const,
		timezone: "UTC",
		origins: [storeUrl],
		assets: [],
		secrets: {},
	};
	const trials = [];
	for (let i = 0; i < 6; i++) {
		const ms: Record<string, number> = {};
		const start = performance.now();
		const result = await profile(ms, () => execute(job, new AbortController().signal));
		ms.browser = performance.now() - start;
		assert.equal(result.status, "PASSED");
		assert.equal(result.shots.length, 1);
		for (const name of ["launch", "context", "page", "navigation", "steps",
			"capture", "contextClose", "browserClose"])
			assert.ok(ms[name] > 0 && ms[name] <= ms.browser, name);
		assert.ok(ms.navigation + ms.capture <= ms.steps);
		trials.push({ warmup: i === 0, ms });
	}
	console.log(JSON.stringify({ platform: process.platform, node: process.version, trials }, null, 2));
} finally {
	fixture.close();
}
