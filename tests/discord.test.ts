import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";

Object.assign(process.env, {
	NODE_ENV: "test",
	APP_URL: "http://127.0.0.1:4400",
	DATABASE_URL: "postgres://127.0.0.1:1/unused",
	DATA_KEY: randomBytes(32).toString("hex"),
	BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
	SMTP_URL: "smtp://127.0.0.1:1025",
	MAIL_FROM: "operator@example.test",
});
const { db, seal } = await import("../packages/database/index.ts");
const { deliver } = await import("../apps/worker/alerts.ts");

test("Discord restricts test sends, suppresses mentions and retries rejected deliveries", async (t) => {
	const id = "123456789012345678";
	const token = seal("synthetic".repeat(6), `workspace:discord:${id}`);
	const delivery = {
		transport: "DISCORD",
		workspace_id: "workspace",
		target: id,
		kind: "TEST",
		body: "@everyone".repeat(300),
		token,
		attempts: 1,
	};
	let status: string | undefined;
	let response = Response.json({ id: "1234" });
	const send = t.mock.method(
		globalThis,
		"fetch",
		async (_url: string, options: RequestInit) => {
			const body = JSON.parse(String(options.body));
			assert.deepEqual(body.allowed_mentions, { parse: [] });
			assert.equal(body.content.length, 2000);
			return response;
		},
	);
	t.mock.method(db, "query", async (sql: string, values: string[]) => {
		if (sql.startsWith("update deliveries")) status = values[2];
		return { rows: [delivery] };
	});
	const previous = process.env.CRP_DISCORD_TEST_WEBHOOK_ID;
	t.after(() => {
		if (previous === undefined) delete process.env.CRP_DISCORD_TEST_WEBHOOK_ID;
		else process.env.CRP_DISCORD_TEST_WEBHOOK_ID = previous;
	});
	process.env.CRP_DISCORD_TEST_WEBHOOK_ID = "999999999999999999";
	await deliver();
	assert.equal(status, "QUEUED");
	process.env.CRP_DISCORD_TEST_WEBHOOK_ID = id;
	delivery.kind = "OPEN";
	await deliver();
	delivery.kind = "TEST";
	delivery.workspace_id = "other";
	await deliver();
	assert.equal(send.mock.callCount(), 0);
	delivery.workspace_id = "workspace";
	await deliver();
	assert.equal(status, "SENT");
	response = Response.json({});
	await deliver();
	assert.equal(status, "QUEUED");
	delivery.attempts = 4;
	response = new Response(null, { status: 403 });
	await deliver();
	assert.equal(status, "FAILED");
	assert.equal(send.mock.callCount(), 3);
});
