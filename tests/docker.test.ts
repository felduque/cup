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
	for (const k of ["browser", "worker", "db", "migrate"])
		assert.equal(s[k].ports, undefined);
	for (const k of ["worker", "api", "browser", "db"]) {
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
	assert.equal(s.browser.environment, undefined);
	assert.deepEqual(
		s.browser.volumes.map((v: { target: string }) => v.target),
		["/ipc"],
	);
	assert.equal(s.api.environment.NODE_ENV, "production");
	assert.deepEqual(s.api.tmpfs, ["/tmp:size=64m,mode=1777"]);
	assert.ok(existsSync("infra/docker/init-db.sql"));
	assert.equal(s.worker.environment.NODE_ENV, "production");
	assert.match(s.worker.healthcheck.test.join(" "), /\/tmp\/crp-worker-ready/);
	assert.deepEqual(s.migrate.profiles, ["ops"]);
	assert.equal(s.worker.environment.CRP_TEST_STORE, undefined);
	assert.equal(s.api.environment.CRP_TEST_STORE, undefined);
	assert.equal(s.mail, undefined);
	assert.ok(!JSON.stringify(s).includes("docker.sock"));
	assert.ok(
		!readFileSync("infra/docker/Dockerfile", "utf8").includes("--no-sandbox"),
	);
});
test("demo keeps the production browser boundary and uses only local mail", {
	skip: !available,
}, () => {
	const { services: s } = config(true);
	assert.equal(s.browser.network_mode, "none");
	for (const k of ["api", "worker"]) {
		assert.equal(s[k].environment.NODE_ENV, "test");
		assert.equal(s[k].environment.CRP_TEST_STORE, "1");
		assert.equal(s[k].environment.SMTP_URL, "smtp://mail:1025");
		assert.equal(s[k].environment.S3_BUCKET, "");
	}
	assert.equal(s.mail.ports[0].host_ip, "127.0.0.1");
	assert.equal(s.worker.environment.CRP_BROWSER_IPC, "1");
});
