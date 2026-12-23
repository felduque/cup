import assert from "node:assert/strict";
import test from "node:test";
import { harness, client, storeInput, journeyInput } from "./support.ts";

async function discord(
	t: import("node:test").TestContext,
	h: Awaited<ReturnType<typeof harness>>,
) {
	const owner = client(h.origin);
	await owner.post("/auth/sign-up/email", {
		name: "Operator",
		email: "discord@example.test",
		password: crypto.randomUUID(),
	});
	const w = `/w/${(await owner.post("/workspaces", { name: "Notifications" })).id}`;
	const id = "123456789012345678";
	const token = "synthetic-test-only".repeat(3);
	const target = `https://discord.com/api/webhooks/${id}/${token}`;
	const add = (value: string, status = 200) =>
		owner.post(`${w}/channels`, { kind: "DISCORD", target: value }, status);
	for (const invalid of [
		target.replace("discord.com", "discord.com.example.test"),
		target.replace("https:", "http:"),
		`${target}?wait=false`,
		`${target}/extra`,
	])
		await add(invalid, 400);
	const channel = await add(target);
	await add(target, 409);
	const overview = await owner.get(`${w}/overview`);
	assert.deepEqual(overview.channels, [
		{ id: channel.id, kind: "DISCORD", target: id },
	]);
	assert.ok(!JSON.stringify(overview).includes(token));
	const stored = (
		await h.db.query("select token from channels where id=$1", [channel.id])
	).rows[0];
	assert.ok(stored.token && !stored.token.includes(token));
	await owner.post(`${w}/channels/${channel.id}/test`);
	const calls: { url: string; options?: RequestInit }[] = [];
	const original = process.env.CRP_DISCORD_TEST_WEBHOOK_ID;
	delete process.env.CRP_DISCORD_TEST_WEBHOOK_ID;
	t.after(() => {
		if (original === undefined) delete process.env.CRP_DISCORD_TEST_WEBHOOK_ID;
		else process.env.CRP_DISCORD_TEST_WEBHOOK_ID = original;
	});
	t.mock.method(
		globalThis,
		"fetch",
		async (url: string, options: RequestInit) => {
			calls.push({ url: String(url), options });
			return Response.json({ id: "1234" });
		},
	);
	const { deliver } = await import("../apps/worker/alerts.ts");
	await deliver();
	assert.equal(calls.length, 0);
	process.env.CRP_DISCORD_TEST_WEBHOOK_ID = id;
	await h.db.query("update deliveries set next_at=now() where channel_id=$1", [
		channel.id,
	]);
	await deliver();
	assert.equal(calls.length, 1);
	assert.equal(calls[0].url, `${target}?wait=true`);
	assert.equal(calls[0].options?.method, "POST");
	assert.equal(calls[0].options?.redirect, "error");
	assert.deepEqual(JSON.parse(String(calls[0].options?.body)), {
		content: "Commerce Reliability · test notification",
		allowed_mentions: { parse: [] },
	});
	assert.deepEqual(
		(
			await h.db.query(
				"select status,attempts from deliveries where channel_id=$1",
				[channel.id],
			)
		).rows,
		[{ status: "SENT", attempts: 2 }],
	);
}

test("account, tenant isolation, ownership, immutable versions and durable dispatch", async (t) => {
	const h = await harness(t);
	const a = client(h.origin),
		b = client(h.origin);
	const input = {
		name: "Operator",
		email: "owner@example.test",
		password: "local-only-password-401",
	};
	await a.post("/auth/sign-up/email", input);
	await a.post("/auth/sign-out");
	await a.get("/me", 401);
	await a.post("/auth/sign-in/email", input);
	await b.post("/auth/sign-up/email", {
		...input,
		email: "second@example.test",
	});
	const verify = h.mail
		.at(-1)
		?.match(/http:\/\/127\.0\.0\.1:4320\/api\/auth\/verify-email\S+/)?.[0];
	assert.ok(verify);
	await fetch(verify, { redirect: "manual" });
	h.mail.length = 0;
	const w = `/w/${(await a.post("/workspaces", { name: "North" })).id}`;
	const other = `/w/${(await b.post("/workspaces", { name: "South" })).id}`;
	await b.get(`${w}/overview`, 403);
	await b.post(`${w}/stores`, storeInput, 403);
	await b.post(`${w}/members`, { email: input.email, role: "ADMIN" }, 403);
	const empty = await a.get(`${w}/overview`);
	for (const key of ["success", "availability", "coverage"])
		assert.equal(empty.metrics[key], null);
	assert.deepEqual(empty.metrics.series, []);
	const storeId = (await a.post(`${w}/stores`, storeInput)).id;
	await a.post(
		`${w}/stores`,
		{ ...storeInput, url: "http://169.254.169.254" },
		400,
	);
	await b.post(`${other}/stores/${storeId}/archive`, {}, 404);
	await b.post(`${w}/stores/${storeId}/archive`, {}, 403);
	const overview = () => a.get(`${w}/overview`);
	const domain = (await overview()).stores[0].domains[0];
	const create = { ...journeyInput, storeId };
	for (const step of [
		{ id: "wrong", action: "click", locator: { by: "role", value: "Sign in" } },
		{ id: "invalid", action: "scroll", value: "abc" },
	]) {
		await a.post(
			`${w}/journeys`,
			{
				...create,
				definition: {
					version: 1,
					steps: [{ id: "home", action: "navigate", value: "/" }, step],
				},
			},
			400,
		);
	}
	assert.deepEqual((await overview()).journeys, []);
	await a.post(
		`${w}/journeys`,
		{
			...create,
			definition: {
				version: 1,
				steps: [
					{ id: "away", action: "navigate", value: "https://example.org/" },
				],
			},
		},
		400,
	);
	const journey = (await a.post(`${w}/journeys`, create)).id;
	const run = `${w}/journeys/${journey}/run`;
	await a.post(run, {}, 409);
	await a.post(`${w}/domains/${domain.id}/verify`, {}, 409);
	h.fixture.token = domain.token;
	await a.post(`${w}/domains/${domain.id}/verify`);
	await b.post(`${other}/domains/${domain.id}/verify`, {}, 404);
	const id = (await a.post(run)).id;
	await a.post(run, {}, 409);
	await b.get(`${other}/runs/${id}`, 404);
	await a.post(`${w}/journeys/${journey}`, {
		...create,
		definition: { ...create.definition, device: "mobile" },
	});
	assert.equal((await a.get(`${w}/runs/${id}`)).definition.device, "desktop");
	await a.post(`${w}/runs/${id}/cancel`);
	assert.equal((await overview()).runs[0].status, "CANCELLED");
	await a.post(`${w}/members`, {
		email: "second@example.test",
		role: "VIEWER",
	});
	await b.get(`${w}/overview`);
	await b.post(run, {}, 403);
	assert.equal((await overview()).metrics.availability, null);
	await a.post(`${w}/channels`, { kind: "SMTP", target: "sink@example.test" });
	const tick = async () => {
		await h.db.query("update schedules set next_at=now()-interval '1 second'");
		await Promise.all([h.tick(), h.tick()]);
		return (await overview()).runs[0];
	};
	for (const n of [1, 2]) {
		h.fixture.mode = "missing";
		const failed = await tick();
		assert.equal(failed.status, "FAILED");
		assert.equal(failed.step_id, "product");
		const detail = await a.get(`${w}/runs/${failed.id}`);
		assert.equal(detail.artifacts.length, 1);
		const artifact = detail.artifacts[0].id;
		await b.raw(`${other}/artifacts/${artifact}`, 404);
		assert.equal(
			(await a.raw(`${w}/artifacts/${artifact}`)).headers.get("content-type"),
			"image/png",
		);
		assert.equal((await overview()).incidents.length, n - 1);
	}
	const incident = (await overview()).incidents[0];
	assert.equal(incident.status, "OPEN");
	await a.post(`${w}/incidents/${incident.id}/ack`);
	assert.ok((await a.get(`${w}/incidents/${incident.id}`)).incident.ack_at);
	assert.equal(h.mail.length, 1);
	h.fixture.mode = "ok";
	assert.equal((await tick()).status, "PASSED");
	assert.equal((await overview()).incidents[0].status, "RECOVERING");
	assert.equal((await tick()).status, "PASSED");
	const state = await overview();
	assert.equal(state.incidents[0].status, "RESOLVED");
	assert.equal(state.metrics.availability, 50);
	assert.equal(state.metrics.total, 5);
	assert.equal(h.mail.length, 2);
	await h.db.query("update artifacts set expires_at=now()-interval '1 day'");
	await h.clean();
	assert.equal((await overview()).metrics.total, 5);
	assert.equal((await h.db.query("select * from artifacts")).rowCount, 0);
	const interrupted = (await a.post(run)).id;
	await h.db.query(
		"update executions set status='RUNNING',lease_until=now()-interval '1 second' where id=$1",
		[interrupted],
	);
	await h.tick();
	assert.equal(
		(await a.get(`${w}/runs/${interrupted}`)).run.status,
		"INFRA_ERROR",
	);
	assert.equal((await overview()).metrics.availability, 50);
	h.fixture.mode = "slow";
	const running = (await a.post(run)).id;
	const pending = h.tick();
	const { setTimeout: delay } = await import("node:timers/promises");
	for (
		let i = 0;
		i < 50 && (await a.get(`${w}/runs/${running}`)).run.status === "QUEUED";
		i++
	)
		await delay(50);
	await a.post(`${w}/runs/${running}/cancel`);
	await pending;
	assert.equal((await a.get(`${w}/runs/${running}`)).run.status, "CANCELLED");
	await h.restart();
	assert.equal((await overview()).incidents[0].status, "RESOLVED");
	await h.db.query("update workspaces set daily_runs=1 where id=$1", [
		state.workspace.id,
	]);
	assert.equal((await a.post(run, {}, 429)).error, "Daily limit reached");
	await t.test(
		"Discord keeps the webhook private and uses the test delivery queue",
		(sub) => discord(sub, h),
	);
});
