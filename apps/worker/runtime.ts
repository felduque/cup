import { setTimeout as delay } from "node:timers/promises";
import { createServer, connect } from "node:net";
import { once } from "node:events";
import { z } from "zod";
import { db } from "../../packages/database/index.ts";
import { schemaStatus } from "../../packages/database/schema.ts";
import {
	beat,
	identity,
	type Role,
	type State,
	type Worker,
} from "../../packages/database/heartbeat.ts";
import { claim, clean, perform, reconcile } from "./loop.ts";
import { dispatch } from "./scheduler.ts";
import { deliver } from "./alerts.ts";
import { progress } from "./health.ts";
import { profile } from "../../packages/automation-engine/profile.ts";
import type { EngineKind } from "../../packages/contracts/execution.ts";

// The API is not a worker command: it owns its own lifetime in apps/api/main.ts.
export type WorkerRole = Exclude<Role, "api">;

const number = (name: string, fallback: number, max: number) =>
	z.coerce.number().int().min(1).max(max).parse(process.env[name] ?? fallback);

export function configuration(role: WorkerRole) {
	const slots = role === "execution" ? number("WORKER_SLOTS", 1, 8) : 0;
	const concurrency = number("CONCURRENCY", 1, 256);
	if (slots > concurrency)
		throw Error(
			`WORKER_SLOTS (${slots}) cannot exceed CONCURRENCY (${concurrency})`,
		);
	return {
		slots,
		concurrency,
		pollMs: number("EXECUTION_POLL_MS", 1000, 60000),
		reconcileMs: number("RECONCILE_INTERVAL_MS", 2000, 300000),
		scheduleMs: number("SCHEDULE_INTERVAL_MS", 1000, 60000),
		deliveryMs: number("DELIVERY_INTERVAL_MS", 1000, 60000),
		retentionMs: number("RETENTION_INTERVAL_MS", 60000, 3600000),
		drainMs: number("DRAIN_TIMEOUT_MS", 130000, 600000),
	};
}

// The bridge is a transparent pipe, not a pool: every admitted connection gets
// its own upstream launch from the browser service. Admission is bounded by the
// execution slot count so a stalled browser can never accumulate processes.
async function bridge(max: number) {
	let active = 0;
	const server = createServer((client) => {
		if (active >= max) {
			console.error(JSON.stringify({ event: "bridge.rejected", active, max }));
			client.destroy();
			return;
		}
		active++;
		const upstream = connect("/ipc/browser.sock");
		let released = false;
		const release = () => {
			if (released) return;
			released = true;
			active--;
		};
		client
			.on("error", () => upstream.destroy())
			.on("close", () => {
				release();
				upstream.destroy();
			});
		upstream
			.on("error", () => client.destroy())
			.on("close", () => {
				release();
				client.destroy();
			});
		client.pipe(upstream).pipe(client);
	});
	server.unref();
	server.listen(4390, "127.0.0.1");
	await once(server, "listening");
	process.env.BROWSER_WS = "ws://127.0.0.1:4390/session";
	return server;
}

export async function start(role: WorkerRole) {
	const config = configuration(role);
	progress(role, false);
	const status = await schemaStatus();
	if (status !== "READY") throw Error(status);
	const mode = process.env.CRP_GOVERNOR;
	const guard = role === "execution" && mode && mode !== "off"
		? (await import("../../infra/scripts/governor.mjs")).governor(
			mode, config.slots, config.concurrency,
			JSON.parse(process.env.CRP_RESOURCE_OPTIONS || "{}"),
		)
		: undefined;
	const worker: Worker = identity(role, config.slots);
	const lanes = role === "execution" ? [
		{engine:"HTTP" as const,count:number("HTTP_SLOTS",1,8)},
		{engine:"API" as const,count:number("API_SLOTS",1,8)},
		{engine:"HYBRID" as const,count:number("HYBRID_SLOTS",1,8)},
	] : [];
	for (const lane of lanes) {
		worker.capabilities = [...worker.capabilities,lane.engine];
		worker.capacity += lane.count;
	}
	let state: State = "ready";
	let stopping = false;
	let occupied = 0;
	const loops: Promise<void>[] = [];
	const log = (event: string, extra: Record<string, unknown> = {}) =>
		console.log(JSON.stringify({ event, role, worker: worker.id, ...extra }));
	const failure = (event: string) =>
		console.error(
			JSON.stringify({ event: `${role}.${event}`, role, worker: worker.id }),
		);
	// A failed cycle is visible in the role's own probe; it never terminates the
	// process, because database, browser and email failures are expected states.
	const mark = async (ok: boolean) => {
		progress(role, ok);
		if (!ok) return;
		await beat(worker, state, occupied, true).catch(() =>
			failure("heartbeat"),
		);
	};
	const run = (task: Promise<void>, event: string) => {
		loops.push(
			task.catch(() => {
				failure(event);
			}),
		);
	};
	// Sleep in short slices so a drain does not wait out a long retention or
	// reconcile interval. In-flight work still finishes; only idle time is cut.
	const nap = async (ms: number) => {
		const until = Date.now() + ms;
		while (!stopping && Date.now() < until)
			await delay(Math.max(0, Math.min(100, until - Date.now())));
	};
	const every = (ms: number, task: () => Promise<void>) =>
		run(
			(async () => {
				while (!stopping) {
					await task();
					await nap(ms);
				}
			})(),
			"loop",
		);
	async function slot(index: number, engine: EngineKind = "BROWSER") {
		const governor = engine==="BROWSER" ? guard : undefined;
		const enabled = process.env.CRP_PROFILE === "1";
		let released = performance.now();
		while (!stopping) {
			const reservation = governor?.acquire(state);
			if (reservation?.reason) {
				log("capacity.deferred", { slot: index, reason: reservation.reason });
				await nap(config.pollMs);
				continue;
			}
			let idle: boolean;
			try {
				idle = await attempt();
			} finally {
				if (reservation?.token) governor?.release(reservation.token);
			}
			if (idle) await nap(config.pollMs);
		}

		async function attempt() {
			let lease: Awaited<ReturnType<typeof claim>>;
			const times: Record<string, number> | undefined = enabled ? {} : undefined;
			const poll = performance.now();
			try {
				lease = await profile(times, () => claim(worker.id, index,engine));
			} catch {
				failure("claim");
				governor?.feedback(performance.now() - poll, undefined, true);
				await mark(false);
				return true;
			}
			const acquired = performance.now();
			await mark(true);
			if (!lease) {
				governor?.feedback(acquired - poll, 0, false);
				return true;
			}
			occupied++;
			log("execute", { slot: index, engine, execution: lease.id });
			const execution = performance.now();
			const job = lease;
			try {
				try {
					await profile(times, () => perform(job));
				} finally {
					if (times) times.execution = performance.now() - execution;
				}
				if (governor) {
					try {
						const { rows } = await db.query(
							`select status='INFRA_ERROR' failed,
							exists(select 1 from executions where status='QUEUED') pending
							from executions where id=$1`, [job.id],
						);
						governor.feedback(acquired - poll, Number(rows[0]?.pending ?? false), rows[0]?.failed ?? true);
					} catch {
						governor.feedback(acquired - poll, undefined, true);
						failure("capacity.feedback");
					}
				}
				await mark(true);
			} catch {
				governor?.feedback(acquired - poll, undefined, true);
				failure("perform");
				await mark(false);
			} finally {
				occupied--;
				const end = performance.now();
				if (times) {
					times.acquisition = acquired - poll;
					times.idle = poll - released;
					times.nextAcquisition = acquired - released;
					times.occupancy = end - acquired;
					times.nonBrowser = times.occupancy - (times.browser ?? 0);
					log("execution.profile", { slot: index, execution: job.id, ms: times });
				}
				released = end;
			}
			return false;
		}
	}

	log("role.start", {
		slots: config.slots,
		concurrency: config.concurrency,
		region: worker.region,
		protocol: worker.protocol,
	});
	await beat(worker, state, occupied).catch(() => failure("heartbeat"));
	// Start unhealthy: the probe only passes after a real cycle succeeds.
	progress(role, false);

	const liveness = setInterval(() => {
		if (guard && !stopping) {
			const { capacity, reserved, available, limiting, lastSample, lastDecision } = guard.snapshot();
			log("capacity.sample", {
				configured: config.slots, occupied, reserved, available,
				restricted: config.slots - capacity, limiting, lastSample, lastDecision,
			});
		}
		if (!stopping)
			beat(worker, state, occupied).catch(() => failure("heartbeat"));
	}, 10000);

	if (role === "execution") {
		if (
			process.env.NODE_ENV === "production" ||
			process.env.CRP_BROWSER_IPC === "1"
		)
			await bridge(config.slots);
		for (let index = 0; index < config.slots; index++)
			run(slot(index), "slot");
		for (const lane of lanes)
			for (let index=0; index<lane.count; index++) run(slot(index,lane.engine),"slot");
		run(
			(async () => {
				while (!stopping) {
					try {
						const expired = await reconcile();
						await mark(true);
						if (expired) log("reconcile", { expired });
					} catch {
						failure("reconcile");
						await mark(false);
					}
					await nap(config.reconcileMs);
				}
			})(),
			"reconcile",
		);
	} else if (role === "scheduler")
		every(config.scheduleMs, async () => {
			try {
				const processed = await dispatch();
				await mark(true);
				if (processed) log("dispatch", { processed });
			} catch {
				failure("dispatch");
				await mark(false);
			}
		});
	else if (role === "notification")
		every(config.deliveryMs, async () => {
			try {
				await deliver();
				await mark(true);
			} catch {
				failure("deliver");
				await mark(false);
			}
		});
	else
		every(config.retentionMs, async () => {
			try {
				await clean();
				await mark(true);
			} catch {
				failure("retention");
				await mark(false);
			}
		});

	return {
		worker,
		async stop() {
			if (stopping) return;
			stopping = true;
			clearInterval(liveness);
			state = "draining";
			progress(role, false);
			await beat(worker, state, occupied).catch(() => failure("heartbeat"));
			await Promise.race([
				Promise.allSettled(loops),
				delay(config.drainMs).then(() => failure("drain_timeout")),
			]);
			await beat(worker, "stopped", 0)
				.catch(() => failure("heartbeat"))
				.then(() => db.end());
			log("role.drained", { occupied });
		},
	};
}
