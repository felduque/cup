import { pathToFileURL } from "node:url";
import { db } from "../../packages/database/index.ts";

/** Operator-only aggregate. Do not attach fleet identities to a tenant response. */
export async function fleet() {
	const { rows: processes } =
		await db.query(`select w.id,w.role,w.state,w.capacity,w.occupied,
		w.seen,w.last_success,w.region,w.protocol,w.capabilities,w.rss,
		w.seen>now()-interval '45 seconds' and w.state='ready' and w.last_success>now()-interval '180 seconds' healthy,
		(select count(*)::int from executions e where e.status='RUNNING' and e.owner_id=w.id) claims
		from workers w order by w.role,w.id`);
	const runners = processes.filter((w) => w.role === "execution");
	const live = runners.filter((w) => w.healthy);
	const {
		rows: [queue],
	} = await db.query(`select
		count(*) filter(where status='QUEUED')::int depth,
		extract(epoch from now()-min(queued_at) filter(where status='QUEUED'))::float oldest_seconds,
		count(*) filter(where status='RUNNING')::int running,
		count(*) filter(where status='RUNNING' and lease_until<=now())::int expired,
		count(*) filter(where started_at>=now()-interval '1 minute')::int claims_per_minute,
		percentile_cont(0.95) within group(order by acquisition_ms)
			filter(where started_at>=now()-interval '15 minutes') claim_p95_ms
		from executions where status in ('RUNNING','QUEUED') or started_at>=now()-interval '15 minutes'`);
	const free = live.reduce(
		(sum, w) => sum + Math.max(0, w.capacity - Math.max(w.occupied, w.claims)),
		0,
	);
	return {
		protocol: 1,
		healthy: live.length,
		disconnected: runners.length - live.length,
		free,
		occupied: queue.running,
		queue,
		processes,
	};
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	try {
		console.log(JSON.stringify(await fleet()));
	} finally {
		await db.end();
	}
}
