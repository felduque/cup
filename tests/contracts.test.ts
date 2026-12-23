import assert from "node:assert/strict";
import test from "node:test";
import { Definition } from "../packages/contracts/index.ts";
import { validateDefinition } from "../apps/web/app/lib/editor.ts";
test("visual validation rejects an accessible name used as a role and nonnumeric scrolling", () => {
	for (const step of [
		{
			id: "target",
			action: "click",
			locator: { by: "role", value: "Sign in" },
		},
		{ id: "move", action: "scroll", value: "abc" },
	]) {
		assert.equal(
			validateDefinition({
				version: 1,
				steps: [{ id: "first", action: "navigate", value: "/" }, step],
			}).valid,
			false,
		);
	}
});
import {
	parseRuntime,
	resolvePolicy,
} from "../packages/automation-engine/policy.ts";

test("the verified primary is accepted, but staging grants cannot cover other interaction origins", () => {
	const runtime = parseRuntime({
		NODE_ENV: "test",
		CRP_TEST_STORE: "1",
		CRP_STAGING_ORIGINS: "https://test.example",
	});
	const baseUrl = "http://127.0.0.1:4319";
	const input = {
		definition: Definition.parse({
			version: 1,
			steps: [{ id: "home", action: "navigate", value: "/" }],
		}),
		timezone: "UTC",
		secrets: {},
		assets: [],
		baseUrl,
		environment: "staging" as const,
		origins: [baseUrl],
	};
	assert.equal(resolvePolicy(input, runtime).ok, true);
	const result = resolvePolicy(
		{
			...input,
			baseUrl: "https://test.example",
			origins: ["https://live.example"],
		},
		runtime,
	);
	assert.ok(!result.ok || result.policy.mode === "readonly");
});

test("v1 rejects executable actions, duplicated IDs and unsafe URLs", () => {
	const first = { id: "home", action: "navigate", value: "/" };
	const valid = { version: 1, steps: [first] };
	assert.equal(Definition.parse(valid).steps[0].id, "home");
	for (const steps of [
		[first, first],
		[{ ...first, value: "javascript:alert(1)" }],
		[first, { id: "2", action: "eval" }],
		[],
	]) {
		assert.equal(Definition.safeParse({ ...valid, steps }).success, false);
	}
});
