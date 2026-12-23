import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import EmbeddedPostgres from "embedded-postgres";

if (!process.send) throw Error("Use pnpm dev");
const { password } = JSON.parse(await readFile(".local/config", "utf8"));
const pg = new EmbeddedPostgres({
	databaseDir: resolve(".local/pg"),
	port: 54391,
	user: "postgres",
	password,
	persistent: true,
	authMethod: "scram-sha-256",
	postgresFlags: ["-h", "127.0.0.1", "-k", "/tmp"],
	onLog: () => {},
});
if (!existsSync(".local/pg/PG_VERSION")) await pg.initialise();
await pg.start();
if (process.connected) {
	process.once("disconnect", () => void pg.stop());
	process.send("ready");
} else await pg.stop();
