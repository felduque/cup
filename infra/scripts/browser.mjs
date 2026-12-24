import { chromium } from "playwright";
import { connect, createServer } from "node:net";
import { unlink } from "node:fs/promises";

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
let active = 0;
createServer(async (client) => {
	// Bounded admission: excess connections are rejected, never queued into an
	// unbounded pile of browser processes. There is no pool: each admitted
	// connection gets its own fresh, sandboxed launch that is killed on close.
	if (active >= admission) {
		console.error(
			JSON.stringify({ event: "browser.rejected", active, admission }),
		);
		client.destroy();
		return;
	}
	active++;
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
		await browser?.kill().catch(() => {});
		active--;
	}
}).listen(path);
