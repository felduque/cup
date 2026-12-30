import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import test from "node:test";
import { profile } from "../packages/automation-engine/profile.ts";
import { client, harness, journeyInput, storeInput } from "./support.ts";

test("capture governance from admission to retention", {
	timeout: 90000,
}, async (t) => {
	const h = await harness(t);
	const api = client(h.origin);
	const { claim, perform } = await import("../apps/worker/loop.ts");
	await api.post("/auth/sign-up/email", {
		name: "Tester",
		email: "capture@example.test",
		password: crypto.randomUUID(),
	});
	const w = (await api.post("/workspaces", { name: "Capture" })).id;
	const path = `/w/${w}`;
	const storeId = (await api.post(`${path}/stores`, storeInput)).id;
	const domain = (await api.get(`${path}/overview`)).stores[0].domains[0];
	h.fixture.token = domain.token;
	await api.post(`${path}/domains/${domain.id}/verify`);
	const save = async (
		definition: object,
		confirmations: object[] = [],
		minutes: number | null = null,
	) =>
		(
			await api.post(`${path}/journeys`, {
				...journeyInput,
				minutes,
				definition,
				confirmations,
				storeId,
			})
		).id;
	const home = { id: "home", action: "navigate", value: "/checkout" };
	const shot = { id: "shot", action: "screenshot" };
	const fail = { id: "bad", action: "http", value: "404" };
	const v1 = (steps: object[], evidence = true) => ({
		version: 1,
		evidence,
		steps: [home, ...steps],
	});
	const leaf = (journey: object) => ({ engine: "BROWSER", journey });
	const v2 = (steps: object[], evidence = false) => ({
		version: 2,
		evidence,
		task: leaf(v1(steps)),
	});
	const dir = process.env.ARTIFACT_DIR;
	assert.ok(dir);
	const files = async () =>
		(
			await readdir(dir).catch((err) => {
				if (err.code === "ENOENT") return [];
				throw err;
			})
		).sort();
	const run = async (
		id: string,
		expected: string,
		captures = 0,
		engine: "BROWSER" | "HYBRID" | "HTTP" = "BROWSER",
		queued = false,
		until?: string,
	) => {
		const before = await files();
		if (!queued) await api.post(`${path}/journeys/${id}/run`, { until });
		const lease = await claim(undefined, 0, engine);
		assert.ok(lease);
		const times: Record<string, number> = {};
		await profile(times, () => perform(lease));
		const detail = await api.get(`${path}/runs/${lease.id}`);
		assert.equal(detail.run.journey_id, id);
		assert.equal(detail.run.status, expected);
		assert.equal(
			Object.hasOwn(times, "capture"),
			captures > 0,
			"Playwright capture invocation",
		);
		assert.equal(detail.artifacts.length, captures);
		assert.equal(detail.usage.captures, captures);
		assert.equal(
			Number(detail.usage.bytes),
			detail.artifacts.reduce(
				(sum: number, a: { bytes: number }) => sum + Number(a.bytes),
				0,
			),
		);
		assert.equal(
			(await h.db.query("select * from artifacts where run_id=$1", [lease.id]))
				.rowCount,
			captures,
		);
		assert.deepEqual(
			await files(),
			[
				...before,
				...detail.artifacts.map((a: { id: string }) => `${a.id}.png`),
			].sort(),
		);
		return detail;
	};
	await t.test("01 disabled success", async () => {
		await run(await save(v2([])), "PASSED");
	});
	await t.test("02 disabled failure", async () => {
		await run(await save(v2([fail])), "FAILED");
	});
	await t.test("03 explicit capture cannot override monitor", async () => {
		await run(await save(v2([shot])), "PASSED");
	});
	await t.test("04 disabled Hybrid", async () => {
		const definition = {
			version: 2,
			evidence: false,
			task: {
				engine: "HYBRID",
				segments: [
					{ task: { engine: "HTTP", path: "/monitor/ok" } },
					{ task: leaf(v1([shot, fail])) },
				],
			},
		};
		await run(await save(definition), "FAILED", 0, "HYBRID");
	});
	await t.test("05 disabled retries", async () => {
		const detail = await run(
			await save({ ...v2([shot, fail]), retries: 1 }),
			"FAILED",
		);
		assert.equal(detail.attempts.length, 2);
	});
	await t.test("06 secondary cannot relax originating policy", async () => {
		const target = await save(v2([shot], true));
		const id = await save(
			{
				version: 2,
				evidence: false,
				task: { engine: "HTTP", path: "/monitor/ok" },
			},
			[{ when: "ON_SUCCESS", target }],
		);
		await run(id, "PASSED", 0, "HTTP");
		const child = await run(target, "PASSED", 0, "BROWSER", true);
		assert.equal(child.run.kind, "DERIVED");
	});
	await t.test("07 failure-only permits just automatic capture", async () => {
		process.env.CRP_EVIDENCE_MODE = "FAILURES_ONLY";
		const detail = await run(await save(v2([shot, fail], true)), "FAILED", 1);
		assert.equal(detail.artifacts[0].step_id, "bad");
	});
	await t.test("08 explicit only suppresses automatic failure", async () => {
		process.env.CRP_EVIDENCE_MODE = "EXPLICIT";
		const detail = await run(await save(v2([shot, fail], true)), "FAILED", 1);
		assert.equal(detail.artifacts[0].step_id, "shot");
	});
	await t.test("09 missing mandatory mask prevents generation", async () => {
		process.env.CRP_EVIDENCE_MASKS = '["#missing"]';
		await run(await save(v2([shot], true)), "PASSED");
		delete process.env.CRP_EVIDENCE_MASKS;
	});
	await t.test("10 disabled preview leaves no temporary files", async () => {
		process.env.CRP_EVIDENCE_MODE = "NONE";
		await run(
			await save(v1([shot, fail])),
			"PASSED",
			0,
			"BROWSER",
			false,
			"shot",
		);
	});
	await t.test("11 workspace storage veto", async () => {
		process.env.CRP_EVIDENCE_MODE = "ALWAYS";
		await h.db.query("update workspaces set max_bytes=0 where id=$1", [w]);
		try {
			await run(await save(v2([shot], true)), "PASSED");
		} finally {
			await h.db.query(
				"update workspaces set max_bytes=104857600 where id=$1",
				[w],
			);
		}
	});
	const detail = await run(await save(v2([shot], true)), "PASSED", 1);
	const artifact = detail.artifacts[0].id;
	await t.test("12 authorized PNG download", async () => {
		const response = await api.raw(`${path}/artifacts/${artifact}`);
		assert.equal(response.headers.get("content-type"), "image/png");
		assert.equal(
			(await response.arrayBuffer()).byteLength,
			Number(detail.usage.bytes),
		);
	});
	await t.test("13 cross-tenant download denied", async () => {
		const other = (await api.post("/workspaces", { name: "Other" })).id;
		await api.raw(`/w/${other}/artifacts/${artifact}`, 404);
	});
	await t.test(
		"14 v1 default enabled, explicit veto preserved on scheduled run",
		async () => {
			await run(await save({ version: 1, steps: [home, shot] }), "PASSED", 1);
			const id = await save(v1([shot, fail], false), [], 5);
			await h.db.query(
				"update schedules set next_at=now() where journey_id=$1",
				[id],
			);
			await (await import("../apps/worker/scheduler.ts")).dispatch();
			const scheduled = await run(id, "FAILED", 0, "BROWSER", true);
			assert.equal(scheduled.run.kind, "SCHEDULED");
		},
	);
	await t.test("15 expired evidence denied then purged", async () => {
		await h.db.query("update artifacts set expires_at=now()-interval '1 day'");
		await api.raw(`${path}/artifacts/${artifact}`, 404);
		await h.clean();
		assert.deepEqual(await files(), []);
		assert.equal((await h.db.query("select * from artifacts")).rowCount, 0);
	});
	for (const engine of ["BROWSER", "HYBRID"] as const) {
		await t.test(
			`derived confirmation cannot relax ${engine} leaf veto`,
			async () => {
				const target = await save(v2([shot], true));
				const browser = leaf(v1([shot], false));
				const task =
					engine === "BROWSER"
						? browser
						: {
								engine,
								segments: [
									{ task: { engine: "HTTP", path: "/monitor/ok" } },
									{ task: browser },
								],
							};
				const parent = await save({ version: 2, evidence: true, task }, [
					{ when: "ON_SUCCESS", target },
				]);
				await run(parent, "PASSED", 0, engine);
				const child = await run(target, "PASSED", 0, "BROWSER", true);
				assert.equal(child.run.kind, "DERIVED");
			},
		);
	}
});
