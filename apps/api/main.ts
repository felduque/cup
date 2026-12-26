import { randomUUID } from "node:crypto";

// The instance ID is the API's own identity. It is fixed before the server
// module is evaluated so /health can report it and logs can correlate it.
const instance = process.env.CRP_INSTANCE_ID ?? randomUUID();
process.env.CRP_INSTANCE_ID = instance;
const port = Number(process.env.PORT ?? 4300);
const host = process.env.HOST ?? "127.0.0.1";
const log = (event: string, extra: Record<string, unknown> = {}) =>
	console.log(JSON.stringify({ event, instance, ...extra }));

const { app } = await import("./server.ts");
const { db } = await import("../../packages/database/index.ts");
const { schemaStatus } = await import("../../packages/database/schema.ts");
const { beat, identity } = await import("../../packages/database/heartbeat.ts");

// The API registers with the same identity contract as every worker role, but
// it advertises no claim capacity: readiness is about execution workers only.
const worker = { ...identity("api", 0), id: instance };
const server = app().listen(port, host);
let closing = false;
let ready = false;
async function heartbeat() {
	const status = await schemaStatus();
	if (closing) return;
	if (status !== "READY") {
		ready = false;
		return log("api.unavailable", { reason: status });
	}
	if (!ready) log("api.ready", { host, port, protocol: worker.protocol });
	ready = true;
	await beat(worker, "ready", 0, true).catch(() => log("api.heartbeat_failure"));
}
const liveness = setInterval(heartbeat, 10000);
log("api.listening", { host, port, protocol: worker.protocol });
await heartbeat();
async function shutdown(signal: string) {
	if (closing) return;
	closing = true;
	log("api.draining", { signal });
	clearInterval(liveness);
	await beat(worker, "draining", 0).catch(() => log("api.heartbeat_failure"));
	// Stop accepting new work, give in-flight requests a bounded grace period,
	// then force remaining keep-alive sockets so termination is deterministic.
	const closed = new Promise<void>((resolve) => server.close(() => resolve()));
	const deadline = setTimeout(() => server.closeAllConnections(), 10000);
	deadline.unref();
	await closed;
	clearTimeout(deadline);
	await beat(worker, "stopped", 0).catch(() => log("api.heartbeat_failure"));
	await db.end();
	log("api.stopped");
	process.exit(0);
}
for (const signal of ["SIGINT", "SIGTERM"] as const)
	process.once(signal, () => {
		void shutdown(signal);
	});
