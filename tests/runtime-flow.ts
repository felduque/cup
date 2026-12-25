import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { client, journeyInput, storeInput } from "./support.ts";

assert.ok(!existsSync(".git") && existsSync(".runtime-archive"));
assert.match(
	readFileSync(".runtime-project", "utf8").trim(),
	/^cup11a1-[0-9a-f]{12}$/,
);
const restore = process.env.RUNTIME_COPY === "restore";
const base = `http://127.0.0.1:${restore ? 20432 : 20430}`;
const api = client(base);
const dir = ".local/docker/store";
const inbox = "http://127.0.0.1:20431/api/v1";
const identity = ".local/account.json";
const credentials = existsSync(identity)
	? JSON.parse(readFileSync(identity, "utf8"))
	: {
			email: `${crypto.randomUUID()}@example.test`,
			password: crypto.randomUUID(),
		};
const log = (event: string, values: object = {}) =>
	console.log(JSON.stringify({ event, ...values }));
async function until<T>(fn: () => Promise<T>, timeout = 30000, interval = 500) {
	const start = Date.now();
	do {
		const value = await fn();
		if (value) return value;
		await delay(interval);
	} while (Date.now() - start < timeout);
	throw Error("Runtime condition timed out");
}
assert.equal((await fetch(`${base}/ready`)).status, 200);
if (!existsSync(identity)) {
	assert.ok(!restore);
	writeFileSync(identity, JSON.stringify(credentials), {
		mode: 0o600,
		flag: "wx",
	});
	await api.post("/auth/sign-up/email", {
		...credentials,
		name: "Runtime operator",
	});
} else await api.post("/auth/sign-in/email", credentials);
if (!(await api.get("/me")).user.emailVerified) {
	assert.ok(!restore);
	const message = await until(async () => {
		const { messages } = await (await fetch(`${inbox}/messages`)).json();
		return messages.find(
			(m: { Subject: string }) => m.Subject === "Verify your email",
		);
	});
	const { Text } = await (await fetch(`${inbox}/message/${message.ID}`)).json();
	const verification = new URL(Text.trim());
	assert.ok(
		verification.origin === base &&
			verification.pathname === "/api/auth/verify-email",
	);
	const response = await fetch(verification, { redirect: "manual" });
	assert.ok([200, 302, 303].includes(response.status));
	await api.post("/auth/sign-in/email", credentials);
	assert.equal((await api.get("/me")).user.emailVerified, true);
}
log("verified");
const workspace =
	(await api.get("/me")).workspaces.find(
		(w: { name: string }) => w.name === "Runtime",
	) ?? (await api.post("/workspaces", { name: "Runtime" }));
const w = `/w/${workspace.id}`;
const overview = () => api.get(`${w}/overview`);
const mode = async (value: string) => {
	writeFileSync(`${dir}/mode`, value, { mode: 0o644 });
	await delay(800);
};
const checkEvidence = async (id: string) => {
	const png = await api.raw(`${w}/artifacts/${id}`);
	const bytes = Buffer.from(await png.arrayBuffer());
	assert.equal(bytes.subarray(1, 4).toString(), "PNG");
	assert.equal((await fetch(`${base}/api${w}/artifacts/${id}`)).status, 401);
	log("private_png", { bytes: bytes.length });
};
if (restore) {
	const o = await overview();
	assert.equal(o.incidents[0].status, "RESOLVED");
	const failed = o.runs.find((r: { status: string }) => r.status === "FAILED");
	await checkEvidence(
		(await api.get(`${w}/runs/${failed.id}`)).artifacts[0].id,
	);
	assert.equal(
		o.deliveries.filter((d: { status: string }) => d.status === "SENT").length,
		2,
	);
	log("restored", { runs: o.metrics.total, deliveries: o.deliveries.length });
} else {
	await mode("ok");
	const storeId =
		(await overview()).stores[0]?.id ??
		(await api.post(`${w}/stores`, storeInput)).id;
	const domain = (await overview()).stores[0].domains[0];
	if (!domain.verified) {
		writeFileSync(`${dir}/token`, domain.token, { mode: 0o644 });
		await delay(900);
		await api.post(`${w}/domains/${domain.id}/verify`);
	}
	if (!(await overview()).channels.length)
		await api.post(`${w}/channels`, {
			kind: "SMTP",
			target: "runtime@example.test",
		});
	const journey =
		(await overview()).journeys[0] ??
		(await api.post(`${w}/journeys`, { ...journeyInput, storeId }));
	const run = async (status: string) => {
		const { id } = await api.post(`${w}/journeys/${journey.id}/run`);
		const result = await until(async () => {
			const r = await api.get(`${w}/runs/${id}`);
			return r.run.finished_at && r;
		});
		log("manual", {
			status: result.run.status,
			ms: result.run.duration_ms,
			attempts: result.attempts.length,
		});
		assert.equal(result.run.status, status);
		return result;
	};
	assert.equal((await run("PASSED")).attempts[0].steps.length, 7);
	const start = Date.now();
	const scheduled = await until(
		async () =>
			(await overview()).runs.find(
				(r: { kind: string; status: string }) =>
					r.kind === "SCHEDULED" && r.status === "PASSED",
			),
		340000,
		3000,
	);
	log("scheduled", {
		waitMs: Date.now() - start,
		durationMs: scheduled.duration_ms,
	});
	await mode("missing");
	const failure = await run("FAILED");
	await checkEvidence(failure.artifacts[0].id);
	await run("FAILED");
	assert.equal((await overview()).incidents[0].status, "OPEN");
	await mode("ok");
	await run("PASSED");
	await run("PASSED");
	const o = await until(async () => {
		const data = await overview();
		return (
			data.deliveries.filter((d: { status: string }) => d.status === "SENT")
				.length === 2 && data
		);
	});
	assert.equal(o.incidents[0].status, "RESOLVED");
	assert.ok(o.consumption.actual.browser_ms > 0 && o.metrics.total >= 6);
	const { messages } = await (await fetch(`${inbox}/messages`)).json();
	for (const state of ["OPEN", "RECOVERED"])
		assert.equal(
			messages.filter((m: { Subject: string }) => m.Subject.endsWith(state))
				.length,
			1,
		);
	log("resolved", {
		runs: o.metrics.total,
		deliveries: o.deliveries.length,
		coverage: o.metrics.coverage,
		browserMs: o.consumption.actual.browser_ms,
	});
}
