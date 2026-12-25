import { chromium } from "playwright";
import { connect, createServer } from "node:net";
import { unlink } from "node:fs/promises";
import { renameSync, writeFileSync } from "node:fs";
import { admissionGate } from "./admission.mjs";

// Admission is positional so the container needs no environment (and therefore
// no credentials). Default stays one session; the count must match the
// execution slot count passed by Compose.
const admission = Number(process.argv[2] ?? 1);
if (!Number.isInteger(admission) || admission < 1 || admission > 8)
	throw Error("Invalid browser admission");

const path = "/ipc/browser.sock";
await unlink(path).catch((err) => {
	if (err.code !== "ENOENT") throw err;
});
function launch() {
	return chromium.launchServer({
		chromiumSandbox: true,
		host: "127.0.0.1",
		wsPath: "/session",
		timeout: 12000,
		env: { HOME: "/tmp", PATH: "/usr/bin:/bin", LANG: "C.UTF-8" },
	});
}
// Bind the readiness socket only after a genuine sandboxed launch. Do not
// retain or share the probe process with a tenant.
const startup = await launch();
await startup.close();
const gate = admissionGate(admission);
let active = 0;
if (["fixed", "adaptive"].includes(process.env.CRP_GOVERNOR)) {
	const { sampleResources } = await import("./resource-sample.mjs");
	function publish() {
		const path = "/ipc/resources.json";
		try {
			const data = { ...sampleResources(), active };
			writeFileSync(`${path}.tmp`, JSON.stringify(data), { mode: 0o600 });
			renameSync(`${path}.tmp`, path);
		} catch {
			console.error(JSON.stringify({ event: "browser.sample_failed" }));
		}
	}
	publish();
	setInterval(publish, 1000).unref();
}
createServer(async (client) => {
	// Bounded admission: excess connections are rejected, never queued into an
	// unbounded pile of browser processes. There is no pool: each admitted
	// connection gets its own fresh, sandboxed launch that is killed on close.
	const abort = new AbortController();
	client.on("error", () => client.destroy()).on("close", () => abort.abort());
	if (!(await gate.acquire())) {
		console.error(
			JSON.stringify({ event: "browser.rejected", admission }),
		);
		client.destroy();
		return;
	}
	active++;
	let browser;
	let launchMs;
	try {
		if (abort.signal.aborted) return;
		const start = performance.now();
		browser = await launch();
		launchMs = performance.now() - start;
		if (abort.signal.aborted) return;
		const upstream = connect(
			Number(new URL(browser.wsEndpoint()).port),
			"127.0.0.1",
		);
		upstream
			.on("error", () => client.destroy())
			.on("close", () => client.destroy());
		client.pipe(upstream).pipe(client);
		// Hold the launch for exactly as long as this connection lives, then kill
		// it. A run may legitimately take longer than any fixed timer, so the
		// connection is the only lifetime bound; admission caps the process count.
		await new Promise((resolve) => {
			abort.signal.addEventListener("abort", resolve, { once: true });
		});
		upstream.destroy();
	} catch {
		console.error(JSON.stringify({ event: "browser.launch_failed" }));
	} finally {
		client.destroy();
		const closing = performance.now();
		if (!(await gate.release(browser ? browser.kill() : Promise.resolve()))) {
			console.error(JSON.stringify({ event: "browser.cleanup_failed" }));
			process.exit(1);
		}
		active--;
		if (browser && process.env.CRP_PROFILE === "1")
			console.log(JSON.stringify({
				event: "browser.profile", launchMs, releaseMs: performance.now() - closing,
			}));
	}
}).listen(path);
