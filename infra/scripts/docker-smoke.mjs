import assert from "node:assert/strict";
import { execute } from "./packages/automation-engine/index.ts";
import { Definition } from "./packages/contracts/index.ts";
import { steps, storeUrl } from "./tests/store.ts";

assert.equal(process.env.NODE_ENV, "test");
assert.equal(process.env.CRP_TEST_STORE, "1");
assert.equal(process.env.CRP_BROWSER_IPC, "1");
// This probe has a separate environment from the worker's PID 1.
process.env.BROWSER_WS = "ws://127.0.0.1:4390/session";
const result = await execute(
	{
		baseUrl: storeUrl,
		environment: "staging",
		timezone: "UTC",
		origins: [storeUrl],
		assets: [],
		secrets: {},
		definition: Definition.parse({ version: 1, steps }),
	},
	new AbortController().signal,
);
assert.equal(
	result.status,
	"PASSED",
	`Browser probe failed at ${result.stepId ?? "startup"}: ${result.error}`,
);
assert.equal(result.steps.length, steps.length);
console.log("\nIsolated Chromium: 7 checkout steps passed.");
