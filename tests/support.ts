import type { TestContext } from "node:test";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { SMTPServer } from "smtp-server";
import EmbeddedPostgres from "embedded-postgres";
import assert from "node:assert/strict";
import { storefront, steps, storeUrl } from "./store.ts";
export const storeInput = {
	name: "Alpine",
	url: storeUrl,
	timezone: "UTC",
	active: true,
	environment: "staging",
};
export const journeyInput = {
	name: "Purchase path",
	description: "",
	active: true,
	minutes: 5,
	definition: { version: 1, steps },
};
export function client(origin: string) {
	let cookie = "";
	async function raw(path: string, status = 200, body?: unknown, key?: string) {
		const headers = new Headers({
			origin,
			cookie,
			"content-type": "application/json",
		});
		if (key) headers.set("Idempotency-Key", key);
		const res = await fetch(`${origin}/api${path}`, {
			method: body === undefined ? "GET" : "POST",
			headers,
			body: JSON.stringify(body),
		});
		assert.equal(res.status, status, `${path} returned ${res.status}`);
		const cookies = res.headers.getSetCookie();
		if (cookies.length) cookie = cookies.map((c) => c.split(";")[0]).join("; ");
		return res;
	}
	return {
		get: async (path: string, status = 200) => (await raw(path, status)).json(),
		post: async (path: string, body: unknown = {}, status = 200) =>
			(await raw(path, status, body)).json(),
		raw,
	};
}
export async function harness(t: TestContext, beforeMigration?: () => Promise<void>) {
	const root = await mkdtemp(join(tmpdir(), "crp-"));
	const password = randomBytes(24).toString("hex");
	const origin = "http://127.0.0.1:4320";
	const port = Number(process.env.CRP_TEST_PG_PORT ?? 54389);
	assert(Number.isInteger(port) && port > 1023 && port <= 65535);
	Object.assign(process.env, {
		NODE_ENV: "test",
		CRP_TEST_STORE: "1",
		APP_URL: origin,
		DATABASE_URL: `postgres://postgres:${password}@127.0.0.1:${port}/postgres`,
		SMTP_URL: "smtp://127.0.0.1:4321",
		MAIL_FROM: "test@example.test",
		DATA_KEY: randomBytes(32).toString("hex"),
		BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
		ARTIFACT_DIR: join(root, "shots"),
		S3_BUCKET: "",
		BROWSER_WS: "",
	});
	const pg = new EmbeddedPostgres({
		databaseDir: join(root, "pg"),
		port,
		user: "postgres",
		password,
		persistent: true,
		authMethod: "scram-sha-256",
		postgresFlags: ["-h", "127.0.0.1", "-k", "/tmp"],
		onLog: () => {},
	});
	await pg.initialise();
	await pg.start();
	const fixture = await storefront();
	const mail: string[] = [];
	const smtp = new SMTPServer({
		disabledCommands: ["STARTTLS", "AUTH"],
		onData(stream, _session, cb) {
			let body = "";
			stream.on("data", (chunk) => {
				body += chunk;
			});
			stream.on("end", () => {
				mail.push(body.replace(/=\r?\n/g, "").replaceAll("=3D", "="));
				cb();
			});
		},
	});
	smtp.listen(4321, "127.0.0.1");
	const { db } = await import("../packages/database/index.ts");
	let http: import("node:http").Server | undefined;
	t.after(async () => {
		http?.close();
		http?.closeAllConnections();
		smtp.close();
		fixture.close();
		await db.end();
		await pg.stop();
		await rm(root, { recursive: true, force: true });
	});
	const { migrate } = await import("../packages/database/migrate.ts");
	await beforeMigration?.();
	await migrate();
	await migrate();
	const { app } = await import("../apps/api/server.ts");
	http = app().listen(4320, "127.0.0.1");
	await once(http, "listening");
	return {
		origin,
		mail,
		fixture,
		db,
		tick: async () => (await import("../apps/worker/loop.ts")).tick(),
		clean: async () => (await import("../apps/worker/loop.ts")).clean(),
		restart: async () => {
			await pg.stop();
			await pg.start();
		},
	};
}
