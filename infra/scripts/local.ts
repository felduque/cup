import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fork, spawn } from "node:child_process";
import { SMTPServer } from "smtp-server";
import { storefront } from "../../tests/store.ts";

if (process.env.NODE_ENV === "production")
	throw Error("Local test environment only");
if (!existsSync("apps/web/out/index.html")) throw Error("Run pnpm build first");
await mkdir(".local", { recursive: true, mode: 0o700 });
const key = () => randomBytes(32).toString("hex");
if (!existsSync(".local/config")) {
	await writeFile(
		".local/config",
		JSON.stringify({ password: key(), data: key(), auth: key() }),
		{ mode: 0o600, flag: "wx" },
	);
}
const config = JSON.parse(await readFile(".local/config", "utf8"));
Object.assign(process.env, {
	APP_URL: "http://127.0.0.1:4300",
	HOST: "127.0.0.1",
	PORT: "4300",
	NODE_ENV: "test",
	CRP_TEST_STORE: "1",
	DATABASE_URL: `postgres://postgres:${config.password}@127.0.0.1:54391/postgres`,
	DATA_KEY: config.data,
	BETTER_AUTH_SECRET: config.auth,
	SMTP_URL: "smtp://127.0.0.1:4323",
	MAIL_FROM: "demo@example.test",
	ARTIFACT_DIR: resolve(".local/artifacts"),
	S3_BUCKET: "",
	BROWSER_WS: "",
	CRP_STAGING_ORIGINS: "",
});
// Keep the embedded server's exit hook out of the API process. Drain the
// worker and HTTP pool before closing the private lifetime channel.
const pg = fork("infra/scripts/local-db.mjs", [], {
	detached: true,
	execArgv: [],
	env: {
		NODE_ENV: "test",
		PATH: process.env.PATH,
		HOME: process.env.HOME,
		TMPDIR: process.env.TMPDIR,
	},
});
const stopped = new Promise<void>((resolve) =>
	pg.once("exit", () => resolve()),
);
await Promise.race([
	new Promise<void>((resolve) => pg.once("message", () => resolve())),
	stopped.then(() => {
		throw Error("Local database failed to start");
	}),
]);
const store = await storefront();
const smtp = new SMTPServer({
	disabledCommands: ["AUTH", "STARTTLS"],
	onData(stream, _session, cb) {
		let text = "";
		stream.on("data", (chunk) => {
			text += chunk;
		});
		stream.on("end", async () => {
			try {
				await writeFile(`.local/mail-${crypto.randomUUID()}.eml`, text, {
					mode: 0o600,
				});
				cb();
			} catch {
				cb(Error("Mailbox unavailable"));
			}
		});
	},
});
smtp.listen(4323, "127.0.0.1");
const { migrate } = await import("../../packages/database/migrate.ts");
const { db } = await import("../../packages/database/index.ts");
await migrate();
const { app } = await import("../../apps/api/server.ts");
const api = app().listen(4300, "127.0.0.1");
// One process per role, exactly like Compose: a failing scheduler or notifier
// must not take the browser executor down with it.
const roles = ["execution", "scheduler", "notification", "retention"] as const;
const workers = roles.map((role) =>
	spawn(
		process.execPath,
		["--import", "tsx", "apps/worker/main.ts", role],
		{ stdio: "inherit" },
	),
);
const workersStopped = Promise.all(
	workers.map(
		(worker) => new Promise<void>((resolve) => worker.once("exit", () => resolve())),
	),
);
console.log(
	"Local only: http://127.0.0.1:4300 · store http://127.0.0.1:4319 · mailbox .local",
);
const sync = setInterval(async () => {
	store.token = await readFile(".local/token", "utf8")
		.then((s) => s.trim())
		.catch(() => "");
	store.mode = await readFile(".local/mode", "utf8")
		.then((s) => s.trim())
		.catch(() => "ok");
}, 500);
let closing = false;
async function close() {
	if (closing) return;
	closing = true;
	clearInterval(sync);
	for (const worker of workers) worker.kill("SIGTERM");
	api.close();
	api.closeAllConnections();
	await workersStopped;
	store.close();
	smtp.close();
	await db.end();
	if (pg.connected) pg.disconnect();
	await stopped;
}
pg.once("exit", () => {
	if (!closing) {
		process.exitCode = 1;
		void close();
	}
});
process.once("SIGINT", close);
process.once("SIGTERM", close);
for (const worker of workers)
	worker.once("exit", () => {
		if (!closing) {
			process.exitCode = 1;
			void close();
		}
	});
