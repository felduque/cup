import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { client, journeyInput, storeInput } from "./support.ts";

assert.ok(!existsSync(".git") && existsSync(".runtime-archive"));
assert.match(
	readFileSync(".runtime-project", "utf8").trim(),
	/^cup11a1-[0-9a-f]{12}$/,
);
const phase = process.argv[2];
assert.ok(["soak", "burst", "cancel", "fixtures", "crash"].includes(phase));
const concurrency = Number(process.argv[3] ?? 1);
assert.ok(
	Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 4,
);
const api = client("http://127.0.0.1:20430");
await api.post(
	"/auth/sign-in/email",
	JSON.parse(readFileSync(".local/account.json", "utf8")),
);
const home = { id: "home", action: "navigate", value: "/" };
const shot = { id: "png", action: "screenshot" };
const miss = {
	id: "missing",
	action: "visible",
	locator: { by: "text", value: "Absent fixture label" },
	timeoutMs: 1400,
};
const definitions: Record<string, object> = {
	dynamic: journeyInput.definition,
	capture: { version: 1, steps: [...journeyInput.definition.steps, shot] },
	failure: { version: 1, steps: [home, miss] },
	timeout: {
		version: 1,
		timeoutMs: 1500,
		steps: [
			home,
			{
				id: "deadline",
				action: "condition",
				locator: { by: "css", value: "h1" },
				value: "Never ready",
				timeoutMs: 6000,
			},
		],
	},
};
if (phase === "fixtures" || phase === "crash") {
	for (const duration of [2, 10, 30]) {
		definitions[`${duration}s`] = {
			version: 1,
			steps: [
				{ ...home, value: `/runtime/${duration}`, timeoutMs: 30000 },
				{ ...miss, locator: { by: "text", value: "Ready" }, timeoutMs: 30000 },
			],
		};
	}
}
const lanes: { path: string; jobs: Record<string, string> }[] = [];
for (let i = 0; i < concurrency; i++) {
	const { id } = await api.post("/workspaces", {
		name: `Load ${phase} ${Date.now()} ${i}`,
	});
	const path = `/w/${id}`;
	const storeId = (await api.post(`${path}/stores`, storeInput)).id;
	const domain = (await api.get(`${path}/overview`)).stores[0].domains[0];
	writeFileSync(".local/docker/store/token", domain.token, { mode: 0o644 });
	await delay(900);
	await api.post(`${path}/domains/${domain.id}/verify`);
	const jobs: Record<string, string> = {};
	for (const [name, definition] of Object.entries(definitions)) {
		const j = await api.post(`${path}/journeys`, {
			...journeyInput,
			storeId,
			name,
			minutes: null,
			definition,
		});
		jobs[name] = `${path}/journeys/${j.id}/run`;
	}
	lanes.push({ path, jobs });
}
const start = Date.now();
function guard() {
	const disk = Number(
		execFileSync("df", ["-k", "."], { encoding: "utf8" })
			.trim()
			.split("\n")
			.at(-1)
			?.split(/\s+/)[3],
	);
	assert.ok(disk > 1572864, "disk guard");
	if (process.platform === "darwin") {
		const free = execFileSync("memory_pressure", ["-Q"], {
			encoding: "utf8",
		}).match(/free percentage: (\d+)/);
		assert.ok(free && Number(free[1]) >= 15, "memory guard");
	}
}
async function batch(name: string, index: number) {
	guard();
	const began = Date.now();
	const results = await Promise.all(
		lanes.map(async ({ path, jobs }, lane) => {
			const { id } = await api.post(jobs[name]);
			let cancelled = false;
			while (Date.now() - began < 65000) {
				await delay(250);
				const { run, artifacts } = await api.get(`${path}/runs/${id}`);
				if (phase === "cancel" && run.status === "RUNNING" && !cancelled) {
					await delay(300);
					await api.post(`${path}/runs/${id}/cancel`);
					cancelled = true;
				}
				if (!run.finished_at) continue;
				return {
					lane,
					status: run.status,
					ms: run.duration_ms,
					queueMs: Date.parse(run.started_at) - Date.parse(run.queued_at),
					attempts: run.attempts,
					bytes: artifacts.reduce(
						(n: number, a: { bytes: number }) => n + a.bytes,
						0,
					),
				};
			}
			throw Error("Excessive backlog or stalled execution");
		}),
	);
	console.log(
		JSON.stringify({
			phase,
			index,
			name,
			t: Date.now() - start,
			wallMs: Date.now() - began,
			results,
		}),
	);
	for (const r of results) {
		const expected =
			phase === "cancel"
				? "CANCELLED"
				: name === "failure"
					? "FAILED"
					: name === "timeout"
						? "TIMED_OUT"
						: "PASSED";
		assert.equal(r.status, expected);
		assert.ok(r.queueMs < 15000, "queue guard");
	}
}
if (phase === "crash") {
	assert.equal(concurrency, 1);
	const [{ path, jobs }] = lanes;
	for (const service of ["worker", "browser"]) {
		guard();
		const { id } = await api.post(jobs["30s"]);
		const deadline = Date.now() + 75000;
		const get = async () => (await api.get(`${path}/runs/${id}`)).run;
		while ((await get()).status === "QUEUED" && Date.now() < deadline)
			await delay(250);
		await delay(2000);
		assert.equal((await get()).status, "RUNNING");
		// Let the HTTP client process idle-socket closes during Compose readiness.
		await promisify(execFile)(
			"sh",
			["infra/runtime/local.sh", "crash", service],
			{
				timeout: 60000,
			},
		);
		let result = await get();
		while (!result.finished_at && Date.now() < deadline) {
			await delay(1000);
			result = await get();
		}
		console.log(
			JSON.stringify({
				service,
				status: result.status,
				ms: result.duration_ms,
				attempts: result.attempts,
			}),
		);
		assert.equal(result.status, "INFRA_ERROR");
		await batch("dynamic", 0);
	}
} else if (phase === "soak") {
	// Stay below the default 500-run daily cap in a single workspace.
	const hour = process.env.CUP_SOAK_MINUTES === "60";
	const duration = hour ? 3600000 : 1800000;
	const cadence = hour ? 8000 : 6000;
	for (let i = 0; Date.now() - start < duration; i++) {
		const tick = Date.now();
		await batch(i % 2 ? "failure" : "capture", i);
		await delay(Math.max(0, cadence - (Date.now() - tick)));
	}
} else if (phase === "cancel") await batch("failure", 0);
else {
	await batch("dynamic", -1);
	for (let i = 0; i < 3; i++)
		for (const name of phase === "fixtures"
			? Object.keys(definitions)
			: ["dynamic", "capture", "failure"])
			await batch(name, i);
}
