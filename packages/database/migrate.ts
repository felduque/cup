import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { getMigrations } from "better-auth/db/migration";
import { auth } from "../../apps/api/auth.ts";
import { db, tx } from "./index.ts";
import { requiredVersions, schemaStatus } from "./schema.ts";

export async function migrate() {
	await tx(async (c) => {
		await c.query("select pg_advisory_xact_lock(71000)");
		await c.query(
			"create table if not exists migrations(version int primary key,applied_at timestamptz default now())",
		);
		const status = await schemaStatus(c);
		if (status === "READY") return;
		if (status !== "MIGRATIONS_PENDING") throw Error(status);
		for (const version of requiredVersions) {
			if (
				(await c.query("select 1 from migrations where version=$1", [version]))
					.rowCount
			)
				continue;
			if (version === 1)
				await (await getMigrations(auth.options)).runMigrations();
			await c.query(
				await readFile(new URL(`./00${version}.sql`, import.meta.url), "utf8"),
			);
			await c.query("insert into migrations(version) values($1)", [version]);
		}
		if ((await schemaStatus(c)) !== "READY") throw Error("SCHEMA_INCOMPATIBLE");
	}).catch(() => {
		throw Error("MIGRATION_FAILED");
	});
}
if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	try {
		await migrate();
	} finally {
		await db.end();
	}
}
