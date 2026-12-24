import { writeFileSync } from "node:fs";
import type { Role } from "../../packages/database/heartbeat.ts";

// Each process reports on its own work. A database heartbeat proves the pool is
// open; this probe proves the role completed a cycle. Compose checks one file
// per role, so a broken sibling can never mask or invalidate another role.
export const probePath = (role: Role) => `/tmp/crp-${role}-ready`;

// The probe is opt-in so native development and test runs never share /tmp
// state with a container. `0` marks a failed cycle until the next success.
export function progress(role: Role, ok: boolean) {
	if (process.env.CRP_WORKER_PROBE !== "1") return;
	try {
		writeFileSync(probePath(role), ok ? String(Date.now()) : "0", {
			mode: 0o600,
		});
	} catch {
		// An unwritable /tmp belongs to the container runtime, not the role's
		// work; log nothing here and keep the cycle running.
	}
}
