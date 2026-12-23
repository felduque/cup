import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { writeFile, unlink } from "node:fs/promises";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { client, journeyInput, storeInput } from "./support.ts";

// Only target a fresh acceptance stack on this dedicated loopback port.
const base = "http://127.0.0.1:44317";
const directory = ".local/docker/store";

test("container API, worker, isolated browser, private PNG and SMTP outbox", {
	timeout: 100_000,
}, async (t) => {
	assert.equal(process.env.CRP_DISPOSABLE_STACK, "crp-accept-d605");
	assert.equal((await fetch(`${base}/ready`)).status, 200);
	assert.equal((await fetch(base)).status, 200);
	for (const key of ["mode", "token"]) {
		assert.ok(!existsSync(`${directory}/${key}`), "Use a clean test fixture");
	}
	const api = client(base);
	await api.post("/auth/sign-up/email", {
		email: `${crypto.randomUUID()}@example.test`,
		name: "Container acceptance",
		password: crypto.randomUUID(),
	});
	const w = `/w/${(await api.post("/workspaces", { name: "QA" })).id}`;
	const overview = () => api.get(`${w}/overview`);
	const storeId = (await api.post(`${w}/stores`, storeInput)).id;
	const domain = (await overview()).stores[0].domains[0];
	for (const [key, value] of [
		["mode", "ok"],
		["token", domain.token],
	]) {
		const path = `${directory}/${key}`;
		await writeFile(path, value, { flag: "wx", mode: 0o644 });
		t.after(() => unlink(path));
	}
	await api.post(`${w}/channels`, { kind: "SMTP", target: "qa@example.test" });
	const journey = await api.post(`${w}/journeys`, { ...journeyInput, storeId });
	const run = async (status: string) => {
		const { id } = await api.post(`${w}/journeys/${journey.id}/run`);
		for (let i = 0; i < 100; i++) {
			const result = await api.get(`${w}/runs/${id}`);
			if (result.run.finished_at) {
				assert.equal(result.run.status, status, result.run.error);
				return result;
			}
			await delay(200);
		}
		assert.fail("No terminal run after 20 seconds");
	};
	// The demo processes reload their own loopback challenge every 500ms.
	await delay(650);
	await api.post(`${w}/domains/${domain.id}/verify`);
	assert.equal((await run("PASSED")).attempts[0].steps.length, 7);
	await writeFile(`${directory}/mode`, "missing");
	await delay(650);
	const failure = await run("FAILED");
	assert.equal(failure.run.step_id, "product");
	const png = await api.raw(`${w}/artifacts/${failure.artifacts[0].id}`);
	assert.equal(
		Buffer.from(await png.arrayBuffer())
			.subarray(1, 4)
			.toString(),
		"PNG",
	);
	await run("FAILED");
	assert.equal((await overview()).incidents[0].status, "OPEN");
	await writeFile(`${directory}/mode`, "ok");
	await delay(650);
	await run("PASSED");
	await run("PASSED");
	for (let i = 0; i < 30; i++) {
		const { incidents, deliveries } = await overview();
		assert.equal(incidents[0].status, "RESOLVED");
		if (
			deliveries.length === 2 &&
			deliveries.every((d: { status: string }) => d.status === "SENT")
		)
			return;
		await delay(200);
	}
	assert.fail("Expected two successful SMTP deliveries");
});
