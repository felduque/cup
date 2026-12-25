// Feed to the one-shot, networkless container via stdin. No credentials or users.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { networkInterfaces } from "node:os";

assert.ok(
	Object.values(networkInterfaces())
		.flat()
		.every((i) => i.internal),
);
Object.assign(process.env, {
	APP_URL: "https://runtime.example.test",
	DATABASE_URL: "postgres://127.0.0.1:1/unused",
	DATA_KEY: randomBytes(32).toString("hex"),
});
const { db, seal } = await import("./packages/database/index.ts");
const { deliver } = await import("./apps/worker/alerts.ts");
const workspace_id = randomUUID();
for (const transport of ["DISCORD", "TELEGRAM"]) {
	const discord = transport === "DISCORD";
	const target = discord ? "12345678901234567" : "12345";
	const secret = randomBytes(24).toString("hex");
	const token = seal(
		secret,
		discord ? `${workspace_id}:discord:${target}` : `${workspace_id}:telegram`,
	);
	const body = "Local receiver";
	let received = 0;
	let sent = false;
	db.query = async (sql, args) => {
		if (sql.startsWith("with candidate"))
			return {
				rows: [
					{
						transport,
						kind: "TEST",
						workspace_id,
						target,
						token,
						body,
						id: 1,
						claim: "local",
					},
				],
			};
		assert.deepEqual(args, [1, "local", "SENT"]);
		sent = true;
	};
	globalThis.fetch = async (url, options) => {
		assert.ok(
			url ===
				(discord
					? `https://discord.com/api/webhooks/${target}/${secret}?wait=true`
					: `https://api.telegram.org/bot${secret}/sendMessage`),
		);
		assert.equal(options.method, "POST");
		assert.equal(options.redirect, "error");
		assert.deepEqual(
			JSON.parse(options.body),
			discord
				? { content: body, allowed_mentions: { parse: [] } }
				: { chat_id: target, text: body },
		);
		received++;
		return Response.json(discord ? { id: "local" } : { ok: true });
	};
	await deliver();
	assert.equal(received, 1);
	assert.ok(sent);
	console.log(`${transport}: one request intercepted and acknowledged`);
}
await db.end();
