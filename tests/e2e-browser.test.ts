import assert from "node:assert/strict";
import test from "node:test";
import { checkoutBrowser } from "./e2e-browser.ts";

test("normal Linux CI uses installed Chrome with the sandbox required", () => {
	assert.deepEqual(checkoutBrowser("linux", "true", "ci"), {
		channel: "chrome",
		chromiumSandbox: true,
	});
});

test("local and manual checkout tests retain sandboxed Playwright Chromium", () => {
	const defaults = { chromiumSandbox: true };
	assert.deepEqual(checkoutBrowser("linux", undefined, undefined), defaults);
	assert.deepEqual(checkoutBrowser("darwin", "true", "ci"), defaults);
	assert.deepEqual(checkoutBrowser("linux", "true", "validation"), defaults);
	for (const [platform, actions, workflow] of [
		["win32", "true", "ci"],
		["linux", "false", "ci"],
		["linux", "TRUE", "ci"],
		["linux", "true", "CI"],
		["linux", "true", ""],
	] as const) {
		assert.deepEqual(checkoutBrowser(platform, actions, workflow), defaults);
	}
});
