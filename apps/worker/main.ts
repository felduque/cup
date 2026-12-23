import { setTimeout as delay } from "node:timers/promises";
import { db } from "../../packages/database/index.ts";
import { tick, heartbeat, clean } from "./loop.ts";
import { connect, createServer } from "node:net";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
if (
	process.env.NODE_ENV === "production" ||
	process.env.CRP_BROWSER_IPC === "1"
) {
	const bridge = createServer((client) => {
		const socket = connect("/ipc/browser.sock");
		client
			.on("error", () => socket.destroy())
			.on("close", () => socket.destroy());
		socket
			.on("error", () => client.destroy())
			.on("close", () => client.destroy());
		client.pipe(socket).pipe(client);
	});
	bridge.listen(4390, "127.0.0.1").unref();
	await once(bridge, "listening");
	process.env.BROWSER_WS = "ws://127.0.0.1:4390/session";
}
const failure = () =>
	console.error(JSON.stringify({ event: "worker.failure" }));
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"])
	process.once(signal, () => {
		stopping = true;
	});
const health = setInterval(() => heartbeat().catch(failure), 10000);
// A database heartbeat is liveness, not proof that this container made progress.
function progress(ok: boolean) {
	if (process.env.CRP_WORKER_PROBE === "1")
		writeFileSync("/tmp/crp-worker-ready", ok ? String(Date.now()) : "0");
}
progress(false);
let nextClean = 0;
while (!stopping) {
	let ok = false;
	try {
		await tick();
		ok = true;
	} catch {
		failure();
	}
	if (nextClean < Date.now()) {
		try {
			await clean();
			nextClean = Date.now() + 60000;
		} catch {
			ok = false;
			failure();
		}
	}
	progress(ok);
	await delay(1000);
}
clearInterval(health);
await db.end();
