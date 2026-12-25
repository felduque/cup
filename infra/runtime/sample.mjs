import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

assert.ok(!existsSync(".git") && existsSync(".runtime-archive"));
const project = readFileSync(".runtime-project", "utf8").trim();
assert.match(project, /^cup11a1-[a-f0-9]{12}$/);
const socket = [
	`${process.env.HOME}/.docker/run/docker.sock`,
	"/var/run/docker.sock",
].find(existsSync);
assert.ok(socket);
const docker = (...args) =>
	execFileSync("docker", ["--host", `unix://${socket}`, ...args], {
		encoding: "utf8",
		timeout: 15000,
		env: { PATH: process.env.PATH, HOME: process.env.HOME },
	}).trim();
const ids = docker(
	"ps",
	"--filter",
	`label=com.docker.compose.project=${project}`,
	"-q",
).split("\n");
assert.ok(ids.length >= 8 && ids.every((id) => /^[a-f0-9]{12}$/.test(id)));
const mib = (value) => {
	const match = value.trim().match(/^([\d.]+)([kKMGT]?i?B)$/);
	assert.ok(match);
	const bytes = {
		B: 1,
		kB: 1000,
		KB: 1000,
		MB: 1e6,
		GB: 1e9,
		KiB: 1024,
		MiB: 1048576,
		GiB: 1073741824,
	}[match[2]];
	assert.ok(bytes);
	return Math.round(((Number(match[1]) * bytes) / 1048576) * 1000) / 1000;
};
const [phase, seconds, interval = "5"] = process.argv.slice(2);
assert.ok(
	/^[a-z0-9-]+$/.test(phase) &&
		+seconds > 0 &&
		+seconds <= 4000 &&
		+interval >= 2,
);
const start = Date.now();
do {
	const now = Date.now();
	const freeKiB = Number(
		execFileSync("df", ["-k", "."], { encoding: "utf8" })
			.trim()
			.split("\n")
			.at(-1)
			.split(/\s+/)[3],
	);
	assert.ok(freeKiB > 1572864, "disk guard");
	const services = {};
	const rows = docker("stats", "--no-stream", "--format", "{{json .}}", ...ids);
	for (const line of rows.split("\n")) {
		const r = JSON.parse(line);
		assert.ok(r.Name.startsWith(`${project}-`));
		const name = r.Name.slice(project.length + 1).replace(/-1$/, "");
		const [used, limit] = r.MemUsage.split("/").map(mib);
		services[name] = [
			Number.parseFloat(r.CPUPerc),
			used,
			+r.PIDs,
			...r.BlockIO.split("/").map(mib),
			...r.NetIO.split("/").map(mib),
			limit,
		];
	}
	const pg = JSON.parse(
		execFileSync("sh", ["infra/runtime/local.sh", "sql"], {
			encoding: "utf8",
			timeout: 12000,
			input: `select json_build_array(
		(select count(*) from pg_stat_activity where datname=current_database()),
		count(*) filter(where status='QUEUED'),
		coalesce(max(extract(epoch from now()-queued_at)) filter(where status='QUEUED'),0),
		count(*) filter(where status='RUNNING'),count(*) filter(where status='RUNNING' and lease_until<=now()),
		(select coalesce(sum(pending_ms),0) from workspace_budget),
		count(*) filter(where finished_at is not null),count(*) filter(where status='INFRA_ERROR'))
		from executions;`,
		}),
	);
	const tree = docker("top", `${project}-browser-1`, "-eo", "pid,comm")
		.split("\n")
		.slice(1);
	const chromium = tree.filter((p) => /chrome|headless/i.test(p)).length;
	console.log(
		JSON.stringify({
			phase,
			t: Math.round((now - start) / 1000),
			services,
			pg,
			chromium,
			freeKiB,
		}),
	);
	if (Date.now() - start >= +seconds * 1000) break;
	await delay(Math.max(0, +interval * 1000 - (Date.now() - now)));
} while (Date.now() - start < +seconds * 1000);
