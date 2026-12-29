import { db, type Tx } from "./index.ts";

export const requiredVersions = [1, 2, 3, 4, 5] as const;

// Check the ledger and the runtime dependencies in the same snapshot.
// Never expose database errors, relation names or connection strings to callers.
export async function schemaStatus(connection: Tx | typeof db = db) {
	try {
		const { rows } = await connection.query(`
			select array(select version from migrations order by version) versions,
				to_regclass('workspace_budget') is not null
				and to_regclass('workers') is not null
				and to_regclass('executions') is not null
				and to_regclass('one_confirmation') is not null
				and exists (select from pg_attribute where attrelid=to_regclass('executions')
					and attname='engine' and not attisdropped)
				and exists (select from pg_attribute where attrelid=to_regclass('usage')
					and attname='api_requests' and not attisdropped)
				and to_regclass('occurrences') is not null
				and to_regclass('dashboard_step_drift') is not null
				and exists (select from pg_attribute
					where attrelid=to_regclass('dashboard_steps') and attname='total'
					and atttypid='bigint'::regtype and not attisdropped)
				and exists (select from pg_trigger
					where tgrelid=to_regclass('attempts') and tgname='attempt_step_count'
					and tgenabled in ('O','A')
					and tgfoid=to_regprocedure('maintain_dashboard_steps()')) compatible`);
		const { versions, compatible } = rows[0];
		if (versions.some((v: number, i: number) => v !== requiredVersions[i]))
			return "SCHEMA_INCOMPATIBLE";
		if (versions.length < requiredVersions.length) return "MIGRATIONS_PENDING";
		return compatible ? "READY" : "SCHEMA_INCOMPATIBLE";
	} catch (error) {
		const code = (error as { code?: string })?.code;
		if (code === "42P01") return "MIGRATIONS_PENDING";
		if (code === "42703") return "SCHEMA_INCOMPATIBLE";
		return "DATABASE_UNAVAILABLE";
	}
}
