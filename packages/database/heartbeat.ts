import { z } from "zod";

// The workers table distinguishes roles by exact value; anything else is a
// programming error, not an operational state.
export const roles = [
	"execution",
	"scheduler",
	"notification",
	"retention",
	"api",
] as const;
export type Role = (typeof roles)[number];
export const states = ["ready", "draining", "stopped"] as const;
export type State = (typeof states)[number];

const capacity = z.int().min(0).max(8);
const region = z.string().trim().min(1).max(64).optional();
const capabilities: Record<Role, string[]> = {
	execution: ["BROWSER"],
	scheduler: [],
	notification: [],
	retention: [],
	api: ["HTTP"],
};

export type Worker = {
	id: string;
	role: Role;
	capacity: number;
	occupied: number;
	protocol: 1;
	capabilities: string[];
	region: string | null;
};

// Identity is per process, never shared between replicas. Capacity is the
// number of independent claim slots this process exposes; only execution
// claims work, so every other role advertises zero.
export function identity(role: Role, slots = 0): Worker {
	const exact = z.enum(roles).parse(role);
	return {
		id: crypto.randomUUID(),
		role: exact,
		capacity: exact === "execution" ? capacity.parse(slots) : 0,
		occupied: 0,
		protocol: 1,
		capabilities: capabilities[role],
		region: region.parse(process.env.CRP_REGION || undefined) ?? null,
	};
}

// Upsert liveness and identity state. `progress` records durable evidence that
// this process finished a cycle; the API uses it so a listening-but-stalled
// execution worker cannot satisfy readiness.
export async function beat(
	worker: Worker,
	state: State,
	occupied = worker.occupied,
	progress = false,
) {
	const { db } = await import("./index.ts");
	await db.query(
		`insert into workers(id,seen,rss,role,state,capacity,occupied,protocol,capabilities,region,last_success)
		values($1,now(),$2,$3,$4,$5,$6,$7,$8,$9,case when $10 then now() end)
		on conflict(id) do update set seen=now(),rss=excluded.rss,role=excluded.role,
		state=excluded.state,capacity=excluded.capacity,occupied=excluded.occupied,
		protocol=excluded.protocol,capabilities=excluded.capabilities,region=excluded.region,
		last_success=case when $10 then now() else workers.last_success end`,
		[
			worker.id,
			process.memoryUsage().rss,
			worker.role,
			state,
			worker.capacity,
			occupied,
			worker.protocol,
			worker.capabilities,
			worker.region,
			progress,
		],
	);
}
