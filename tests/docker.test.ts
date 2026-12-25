import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { createServer } from "node:net";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { identity } from "../packages/database/heartbeat.ts";

test("demo rejects extra arguments before setup and checks clean build inputs", async (t) => {
	const root = mkdtempSync(`${tmpdir()}/crp-demo-`);
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const script = "infra/scripts/compose-demo.sh";
	mkdirSync(`${root}/infra/scripts`, { recursive: true });
	copyFileSync(script, `${root}/${script}`);
	writeFileSync(`${root}/docker`, "#!/bin/sh\necho invoked >> calls\n", {
		mode: 0o700,
	});
	const run = (...args: string[]) =>
		spawnSync("sh", [script, ...args], {
			cwd: root,
			encoding: "utf8",
			env: { NODE_ENV: "test", HOME: root, PATH: `${root}:/usr/bin:/bin` },
		});
	for (const args of [["up", "--dry-run"], ["stop", "worker"], [""]]) {
		const result = run(...args);
		assert.equal(result.status, 2);
		assert.match(result.stderr, /Usage:/);
		assert.equal(result.stdout, "");
		assert.ok(!existsSync(`${root}/.local`) && !existsSync(`${root}/calls`));
	}
	const incomplete = run("check");
	assert.equal(incomplete.status, 1);
	assert.match(incomplete.stderr, /Missing build input: package.json/);
	assert.ok(!existsSync(`${root}/calls`));
	for (const file of [
		"package.json",
		"pnpm-workspace.yaml",
		"pnpm-lock.yaml",
		"tsconfig.json",
		"apps/web/package.json",
		"packages/automation-engine/package.json",
		"packages/contracts/package.json",
	]) {
		mkdirSync(dirname(`${root}/${file}`), { recursive: true });
		copyFileSync(file, `${root}/${file}`);
	}
	mkdirSync(`${root}/.docker/run`, { recursive: true });
	const socket = createServer().listen(`${root}/.docker/run/docker.sock`);
	t.after(() => {
		socket.close();
	});
	await once(socket, "listening");
	const checked = run("check");
	assert.equal(checked.status, 0, checked.stderr);
	assert.equal(readFileSync(`${root}/calls`, "utf8"), "invoked\n");
	assert.equal(statSync(`${root}/.local/docker`).mode & 0o777, 0o700);
	assert.equal(statSync(`${root}/.local/docker/store`).mode & 0o777, 0o711);
});

const docker = existsSync(
	"/Applications/Docker.app/Contents/Resources/bin/docker",
)
	? "/Applications/Docker.app/Contents/Resources/bin/docker"
	: "docker";
function config(demo = false) {
	const secret = () => randomBytes(32).toString("hex");
	const args = ["compose", "--env-file", "/dev/null", "-f", "compose.yaml"];
	if (demo) args.push("-f", "compose.demo.yaml");
	args.push("--profile", "ops", "config", "--format", "json");
	return JSON.parse(
		execFileSync(docker, args, {
			encoding: "utf8",
			env: {
				NODE_ENV: "test",
				PATH: process.env.PATH,
				HOME: process.env.HOME,
				DOCKER_HOST: "unix:///var/run/docker.sock",
				POSTGRES_PASSWORD: secret(),
				DB_PASSWORD: secret(),
				DATA_KEY: secret(),
				BETTER_AUTH_SECRET: secret(),
				APP_URL: demo
					? "http://127.0.0.1:4300"
					: "https://monitor.example.test",
				SMTP_URL: demo ? "smtp://mail:1025" : "smtps://mail.example.test",
				MAIL_FROM: "test@example.test",
			},
		}),
	);
}
const available = (() => {
	try {
		execFileSync(docker, ["compose", "version"], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
})();
test("production Compose keeps PostgreSQL private and Chromium networkless", {
	skip: !available,
}, () => {
	const { services: s, networks } = config();
	assert.equal(networks.data.internal, true);
	assert.deepEqual(Object.keys(s.db.networks), ["data"]);
	assert.deepEqual(
		s.api.ports.map((p: { host_ip: string; published: string }) => [
			p.host_ip,
			p.published,
		]),
		[["127.0.0.1", "4300"]],
	);
	for (const k of [
		"browser",
		"worker",
		"scheduler",
		"notification",
		"retention",
		"db",
		"migrate",
	])
		assert.equal(s[k].ports, undefined);
	for (const k of [
		"worker",
		"scheduler",
		"notification",
		"retention",
		"api",
		"browser",
		"db",
	]) {
		assert.ok(s[k].healthcheck && s[k].mem_limit && s[k].cpus);
		assert.equal(s[k].restart, "unless-stopped");
	}
	assert.equal(s.browser.network_mode, "none");
	assert.equal(s.browser.user, "1000:1000");
	assert.equal(s.browser.privileged, undefined);
	assert.deepEqual(s.browser.cap_add, ["SYS_CHROOT"]);
	for (const key of ["api", "worker", "migrate", "browser"]) {
		assert.deepEqual(s[key].cap_drop, ["ALL"]);
		if (key !== "browser") assert.equal(s[key].cap_add, undefined);
	}
	for (const key of ["scheduler", "notification", "retention"]) {
		assert.deepEqual(s[key].cap_drop, ["ALL"]);
		assert.equal(s[key].cap_add, undefined);
	}
	assert.equal(s.browser.environment, undefined);
	assert.deepEqual(
		s.browser.volumes.map((v: { target: string }) => v.target),
		["/ipc"],
	);
	assert.equal(s.api.environment.NODE_ENV, "production");
	assert.deepEqual(s.api.tmpfs, ["/tmp:size=64m,mode=1777"]);
	assert.ok(existsSync("infra/docker/init-db.sql"));
	assert.equal(s.worker.environment.NODE_ENV, "production");
	assert.match(
		s.worker.healthcheck.test.join(" "),
		/\/tmp\/crp-execution-ready/,
	);
	assert.deepEqual(s.migrate.profiles, ["ops"]);
	assert.equal(s.worker.environment.CRP_TEST_STORE, undefined);
	assert.equal(s.api.environment.CRP_TEST_STORE, undefined);
	assert.equal(s.mail, undefined);
	assert.ok(!JSON.stringify(s).includes("docker.sock"));
	assert.ok(
		!readFileSync("infra/docker/Dockerfile", "utf8").includes("--no-sandbox"),
	);
});
test("each execution role runs as its own process on one image with its own envelope", {
	skip: !available,
}, () => {
	const { services: s } = config();
	// [service, role, probe window ms, smallest allowed envelope]
	const roles = [
		["worker", "execution", "180000"],
		["scheduler", "scheduler", "60000"],
		["notification", "notification", "120000"],
		["retention", "retention", "180000"],
	] as const;
	for (const [name, role, window] of roles) {
		const service = s[name];
		assert.ok(service, `${name} must be its own service`);
		assert.equal(service.build.dockerfile, "infra/docker/Dockerfile");
		assert.equal(service.build.target, "service");
		assert.deepEqual(service.command, [
			"node",
			"--import",
			"tsx",
			"apps/worker/main.ts",
			role,
		]);
		assert.equal(service.environment.CRP_ROLE, role);
		assert.equal(service.environment.NODE_ENV, "production");
		assert.equal(service.environment.CRP_WORKER_PROBE, "1");
		assert.equal(service.restart, "unless-stopped");
		assert.ok(service.cpus && service.mem_limit && service.pids_limit);
		assert.equal(service.ports, undefined);
		const probe = service.healthcheck.test.join(" ");
		assert.ok(
			probe.includes(`/tmp/crp-${role}-ready`),
			`${name} must report its own progress probe: ${probe}`,
		);
		assert.ok(
			probe.includes(`<${window}`),
			`${name} must bound its own probe window: ${probe}`,
		);
	}
	// Only the execution role owns slots, the browser bridge and evidence writes.
	assert.equal(s.worker.environment.WORKER_SLOTS, "1");
	assert.deepEqual(Object.keys(s.worker.depends_on).sort(), [
		"browser",
		"db",
	]);
	assert.deepEqual(
		s.worker.volumes.map((v: { target: string }) => v.target),
		["/data", "/ipc"],
	);
	for (const name of ["scheduler", "notification", "retention"])
		assert.equal(s[name].depends_on.browser, undefined);
	assert.equal(s.notification.volumes, undefined);
	assert.deepEqual(
		s.retention.volumes.map((v: { target: string }) => v.target),
		["/data"],
	);
	// Auxiliary roles must not need the execution role's envelope.
	for (const name of ["worker", "scheduler", "notification", "retention"])
		assert.equal(s[name].environment.BETTER_AUTH_SECRET, undefined);
	for (const name of ["scheduler", "retention"]) {
		assert.equal(s[name].environment.DATA_KEY, undefined);
		assert.equal(s[name].environment.SMTP_URL, undefined);
	}
	for (const name of ["scheduler", "notification"])
		assert.equal(s[name].environment.AWS_SECRET_ACCESS_KEY, undefined);
	assert.equal(s.worker.environment.SMTP_URL, undefined);
	assert.ok(Number(s.scheduler.mem_limit) < Number(s.worker.mem_limit));
	assert.ok(Number(s.notification.mem_limit) < Number(s.worker.mem_limit));
	assert.ok(Number(s.retention.mem_limit) < Number(s.worker.mem_limit));
});
test("API owns an instance identity and drains its pool and sockets", () => {
	const api = readFileSync("apps/api/main.ts", "utf8");
	assert.match(api, /CRP_INSTANCE_ID/, "the API must expose its instance ID");
	assert.match(api, /"api\.ready"/);
	assert.match(api, /"api\.draining"/);
	assert.match(api, /SIGTERM/);
	assert.match(api, /closeAllConnections/, "a stalled client must not block drain");
	assert.match(api, /db\.end/, "the API pool must be closed after drain");
});
test("readiness depends on a fresh execution worker rather than any role", () => {
	const server = readFileSync("apps/api/server.ts", "utf8");
	assert.match(server, /role\s*=\s*'execution'/);
	assert.match(server, /state\s*=\s*'ready'/);
	assert.match(server, /last_success/, "liveness alone cannot satisfy readiness");
});
test("workers expose the exact role vocabulary and protocol identity", () => {
	const sql = readFileSync("packages/database/002.sql", "utf8");
	for (const fragment of [
		"role text NOT NULL DEFAULT 'execution'",
		"state text NOT NULL DEFAULT 'ready'",
		"capacity int NOT NULL DEFAULT 1",
		"occupied int NOT NULL DEFAULT 0",
		"protocol int NOT NULL DEFAULT 1",
		"capabilities text[] NOT NULL DEFAULT ARRAY['BROWSER']",
		"region text",
		"last_success timestamptz",
	])
		assert.ok(sql.includes(fragment), `002.sql must keep ${fragment}`);
	const heartbeat = readFileSync("packages/database/heartbeat.ts", "utf8");
	assert.match(
		heartbeat,
		/"execution",\s*"scheduler",\s*"notification",\s*"retention",\s*"api"/,
	);
});
test("worker identity rejects unknown roles and only execution claims slots", () => {
	const execution = identity("execution", 3);
	assert.equal(execution.capacity, 3);
	assert.deepEqual(execution.capabilities, ["BROWSER"]);
	assert.equal(execution.protocol, 1);
	assert.equal(execution.occupied, 0);
	assert.equal(execution.region, null);
	for (const role of [
		"scheduler",
		"notification",
		"retention",
		"api",
	] as const) {
		assert.equal(
			identity(role, 4).capacity,
			0,
			`${role} must not advertise claim slots`,
		);
	}
	assert.deepEqual(identity("api").capabilities, ["HTTP"]);
	assert.equal(identity("scheduler").capabilities.length, 0);
	assert.throws(() => identity("execution", 9), "slots stay bounded 1..8");
	assert.throws(() => identity("reviewer" as never), "unknown roles must fail");
});
test("the browser admits one fresh sandbox launch per connection under a bound", () => {
	const browser = readFileSync("infra/scripts/browser.mjs", "utf8");
	assert.ok(
		!browser.includes("let busy ="),
		"a single-session lock cannot serve independently claimed slots",
	);
	assert.match(browser, /browser\.rejected/, "excess admission must be logged");
	assert.ok(!browser.includes("--no-sandbox"));
	const compose = readFileSync("compose.yaml", "utf8");
	assert.match(
		compose,
		/packages\/automation-engine\/browser\.mjs",\s*"\$\{WORKER_SLOTS:-1\}"/,
		"Compose must pass the slot count to the browser as a positional bound",
	);
});
test("worker entry point rejects an unknown role before connecting", () => {
	const result = spawnSync(
		process.execPath,
		["--import", "tsx", "apps/worker/main.ts", "reviewer"],
		{
			encoding: "utf8",
			env: { NODE_ENV: "test", PATH: process.env.PATH, HOME: process.env.HOME },
			timeout: 30000,
		},
	);
	assert.equal(result.status, 2);
	assert.equal(result.stdout, "");
	assert.match(result.stderr, /worker\.invalid_role/);
});
test("demo keeps the production browser boundary and uses only local mail", {
	skip: !available,
}, () => {
	const { services: s } = config(true);
	assert.equal(s.browser.network_mode, "none");
	for (const k of [
		"api",
		"worker",
		"scheduler",
		"notification",
		"retention",
	]) {
		assert.equal(s[k].environment.NODE_ENV, "test");
		assert.equal(s[k].environment.CRP_TEST_STORE, "1");
		assert.equal(s[k].environment.SMTP_URL, "smtp://mail:1025");
		assert.equal(s[k].environment.S3_BUCKET, "");
		assert.equal(s[k].build.target, "demo");
	}
	assert.equal(s.mail.ports[0].host_ip, "127.0.0.1");
	assert.equal(s.worker.environment.CRP_BROWSER_IPC, "1");
	assert.deepEqual(s.worker.command, [
		"node",
		"--import",
		"tsx",
		"infra/scripts/container-demo.mjs",
		"execution",
	]);
});
