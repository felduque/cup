import test from "node:test";
import assert from "node:assert/strict";
import { harness, client } from "./support.ts";

test("reset links are single-use, revoke existing sessions and keep profile", async (t) => {
	const h = await harness(t);
	const a = client(h.origin);
	const input = {
		name: "Operator",
		email: "reset@example.test",
		password: "reset-only-password-401",
	};
	await a.post("/auth/sign-up/email", input);
	await a.post("/auth/update-user", { name: "Operator Two" });
	const before = h.mail.length;
	const rejected = await fetch(`${h.origin}/api/auth/request-password-reset`, {
		method: "POST",
		headers: { origin: h.origin, "content-type": "application/json" },
		body: JSON.stringify({
			email: input.email,
			redirectTo: "https://outside.example/",
		}),
		redirect: "manual",
	});
	assert.ok(
		[400, 403].includes(rejected.status),
		`External reset redirect returned ${rejected.status}`,
	);
	assert.equal(h.mail.length, before);
	await a.post("/auth/request-password-reset", {
		email: input.email,
		redirectTo: `${h.origin}/`,
	});
	const token = h.mail.at(-1)?.match(/reset-password\/([\w-]+)/)?.[1];
	assert.ok(token);
	const change = { token, newPassword: "other-test-password-706" };
	await a.post("/auth/reset-password", change);
	await a.get("/me", 401);
	await a.post("/auth/reset-password", change, 400);
	await a.post("/auth/sign-in/email", {
		...input,
		password: change.newPassword,
	});
	assert.equal((await a.get("/me")).user.name, "Operator Two");
});
