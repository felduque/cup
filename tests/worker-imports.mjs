import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

// Compare imports in fresh processes. No role is started and no DB is opened.
if (process.argv[2] === "sample") {
	const start = performance.now();
	const require = createRequire(import.meta.url);
	await import("../apps/worker/runtime.ts");
	const paths = Object.keys(require.cache);
	console.log(JSON.stringify({
		importMs: performance.now() - start,
		playwright: paths.some((path) => path.includes("/playwright-core/")),
		...process.memoryUsage(),
	}));
} else {
	const samples = [];
	for (let i = 0; i < 5; i++) {
		const output = execFileSync(process.execPath, [
			"--import", "tsx", "tests/worker-imports.mjs", "sample",
		], {
			encoding: "utf8",
			env: {
				PATH: process.env.PATH, TMPDIR: process.env.TMPDIR,
				DATA_KEY: "aa".repeat(32),
				APP_URL: "http://127.0.0.1", DATABASE_URL: "postgres://127.0.0.1:1/test",
			},
		});
		samples.push(JSON.parse(output));
	}
	console.log(JSON.stringify({ node: process.version, platform: process.platform, samples }, null, 2));
}
