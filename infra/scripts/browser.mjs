import { chromium } from "playwright";
import { connect, createServer } from "node:net";
import { unlink } from "node:fs/promises";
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
let busy = false;
createServer(async (client) => {
	if (busy) {
		client.destroy();
		return;
	}
	busy = true;
	const abort = new AbortController();
	client.on("error", () => client.destroy()).on("close", () => abort.abort());
	let browser;
	try {
		browser = await launch();
		if (abort.signal.aborted) return;
		const upstream = connect(
			Number(new URL(browser.wsEndpoint()).port),
			"127.0.0.1",
		);
		upstream
			.on("error", () => client.destroy())
			.on("close", () => client.destroy());
		client.pipe(upstream).pipe(client);
		await new Promise((resolve) => {
			const timer = setTimeout(() => client.destroy(), 130000);
			abort.signal.addEventListener(
				"abort",
				() => {
					clearTimeout(timer);
					resolve();
				},
				{ once: true },
			);
		});
		upstream.destroy();
	} catch {
		console.error(JSON.stringify({ event: "browser.launch_failed" }));
	} finally {
		client.destroy();
		await browser?.kill().catch(() => {});
		busy = false;
	}
}).listen(path);
