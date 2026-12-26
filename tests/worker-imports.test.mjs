import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

test("loading worker roles does not load Chromium automation before execution", () => {
	const output = execFileSync(process.execPath, [
		"--import", "tsx", "tests/worker-imports.mjs", "sample",
	], {
		encoding: "utf8",
		env: {
			PATH: process.env.PATH, TMPDIR: process.env.TMPDIR,
			APP_URL: "http://127.0.0.1", DATABASE_URL: "postgres://127.0.0.1:1/test",
			DATA_KEY: "aa".repeat(32),
		},
	});
	assert.equal(JSON.parse(output).playwright, false);
});

test("unsupported jobs fail protocol validation before loading Playwright", () => {
	const output = execFileSync(process.execPath, [
		"--import", "tsx", "--input-type=module", "-e", `
			import assert from "node:assert/strict";
			import { createRequire } from "node:module";
			const { browser } = await import("./apps/worker/adapters.ts");
			await assert.rejects(browser.execute({ version: 2, engine: "BROWSER" },
				new AbortController().signal), /Unsupported execution protocol/);
			console.log(Object.keys(createRequire(import.meta.url).cache)
				.some((path) => path.includes("/playwright-core/")));
		`,
	], {
		encoding: "utf8",
		env: {
			PATH: process.env.PATH, TMPDIR: process.env.TMPDIR,
			APP_URL: "http://127.0.0.1", DATABASE_URL: "postgres://127.0.0.1:1/test",
			DATA_KEY: "aa".repeat(32),
		},
	});
	assert.equal(output.trim(), "false");
});
