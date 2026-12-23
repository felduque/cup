import assert from "node:assert/strict";
import test from "node:test";
import { resolvePolicy } from "../packages/automation-engine/policy.ts";
import { Definition, type Job } from "../packages/contracts/index.ts";
import { storeUrl, steps } from "./store.ts";

test("only local staging can run the fixture and real purchase controls remain forbidden", () => {
	const runtime = {
		nodeEnv: "test",
		testStore: true,
		stagingOrigins: new Set<string>(),
	};
	const job: Job = {
		baseUrl: storeUrl,
		environment: "staging",
		timezone: "UTC",
		origins: [],
		assets: [],
		secrets: {},
		definition: Definition.parse({ version: 1, steps }),
	};
	const permitted = resolvePolicy(job, runtime);
	assert.ok(
		permitted.ok &&
			permitted.policy.testFixture &&
			permitted.policy.mode === "full",
	);
	assert.equal(resolvePolicy(job, { ...runtime, testStore: false }).ok, false);
	assert.equal(
		resolvePolicy(job, { ...runtime, nodeEnv: "production" }).ok,
		false,
	);
	assert.equal(
		resolvePolicy({ ...job, environment: "production" }, runtime).ok,
		false,
	);
	for (const name of ["Place order", "Pay now", "Confirm purchase"]) {
		const definition = Definition.parse({
			version: 1,
			steps: [
				...steps,
				{
					id: "transaction",
					action: "click",
					locator: { by: "role", value: "button", name },
				},
			],
		});
		const blocked = resolvePolicy({ ...job, definition }, runtime);
		assert.ok(!blocked.ok && blocked.failure === "SECURITY_POLICY_VIOLATION");
	}
});
