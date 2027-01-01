import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const choices = [
	"docker-smoke",
	"integration",
	"multimotor-e2e",
	"concurrency",
	"sustained-load",
	"database-growth",
	"full-validation",
];

const read = (path) => readFileSync(`${root}/${path}`, "utf8");

function functionBody(name) {
	const source = read("infra/scripts/validate-ci.sh");
	const match = source.match(
		new RegExp(`^${name}\\(\\) \\{\\n([\\s\\S]*?)^\\}`, "m"),
	);
	assert.ok(match, `${name} must be defined in infra/scripts/validate-ci.sh`);
	return match[1];
}

function optionsBlock(yaml) {
	const match = yaml.match(/options:\n((?:[ \t]+-[ \t]+\S+\n?)+)/);
	assert.ok(match, "workflow_dispatch choice must list options");
	return match[1]
		.trim()
		.split(/\n/)
		.map((line) => line.replace(/^[ \t]*-[ \t]+/, "").trim());
}

function actionRefs(yaml) {
	return [...yaml.matchAll(/^\s+uses:\s+(\S+)\s*$/gm)].map((m) => m[1]);
}

test("only the focused CI and manual validation workflows exist", () => {
	assert.deepEqual(readdirSync(`${root}/.github/workflows`).sort(), [
		"ci.yml",
		"validation.yml",
	]);
});

test("normal CI is a lightweight, reproducible, least-privilege gate", () => {
	const yaml = read(".github/workflows/ci.yml");
	assert.match(yaml, /^on:\n/m);
	assert.match(yaml, /^ {2}push:\n/m);
	assert.match(yaml, /^ {2}pull_request:\n/m);
	assert.doesNotMatch(yaml, /workflow_dispatch:/);
	assert.doesNotMatch(yaml, /pull_request_target:/);
	assert.match(yaml, /^permissions:\n {2}contents: read$/m);
	assert.doesNotMatch(yaml, /^\s+\w+:\s*write\s*$/m);
	assert.match(
		yaml,
		/^concurrency:\n {2}group: .*github\.workflow.*github\.ref.*\n {2}cancel-in-progress: true$/m,
	);
	assert.match(yaml, /persist-credentials: false/);
	const refs = actionRefs(yaml);
	assert.ok(refs.length >= 4, "CI must pin its actions");
	for (const ref of refs) {
		assert.match(
			ref,
			/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@(?:v\d+|[0-9a-f]{40})$/,
			`untrusted action reference: ${ref}`,
		);
	}
	assert.ok(refs.includes("actions/checkout@v4"));
	assert.ok(refs.includes("pnpm/action-setup@v4"));
	assert.ok(refs.includes("actions/setup-node@v4"));
	assert.match(yaml, /version: 10\.34\.10/);
	assert.match(yaml, /node-version: "24"/);
	assert.match(yaml, /cache: pnpm/);
	assert.match(yaml, /run: pnpm install --frozen-lockfile\s*$/m);
	assert.match(yaml, /playwright install --with-deps chromium --only-shell/);
	assert.match(yaml, /sh infra\/scripts\/validate-ci\.sh static/);
	assert.match(yaml, /sh infra\/scripts\/validate-ci\.sh ci/);
	const timeouts = [...yaml.matchAll(/timeout-minutes:\s*(\d+)/g)].map((m) =>
		Number(m[1]),
	);
	assert.ok(timeouts.length >= 1);
	assert.ok(timeouts.every((value) => value > 0 && value <= 360));
	for (const heavy of [
		"compose-demo",
		"runtime-load",
		"runtime-growth",
		"sustained-load",
		"database-growth",
	]) {
		assert.ok(!yaml.includes(heavy), `normal CI must not run ${heavy}`);
	}
	for (const line of yaml.split("\n")) {
		if (/^\s+run:/.test(line)) assert.doesNotMatch(line, /\$\{\{/);
	}
	assert.doesNotMatch(yaml, /secrets\.|\$\{\{\s*secrets/);
	assert.doesNotMatch(yaml, /github\.head_ref|github\.event\./);
});

test("normal CI command list reuses the repository gates", () => {
	const body = functionBody("run_ci");
	for (const command of [
		"npm run lint",
		"npm run typecheck",
		"npm test",
		"node --test tests/*.test.mjs",
		"npm run build",
		"npm run integration",
		"npm run test:tls",
		"node_modules/.bin/tsx --test tests/e2e.ts",
	]) {
		assert.ok(body.includes(command), `run_ci must run: ${command}`);
	}
	assert.ok(
		body.indexOf("npm run build") < body.indexOf("tests/e2e.ts"),
		"the web export must precede the browser E2E",
	);
	assert.match(functionBody("ensure_web"), /npm run build/);
});

test("workflow_dispatch exposes exactly the seven S9 choices", () => {
	const yaml = read(".github/workflows/validation.yml");
	assert.match(yaml, /^on:\n {2}workflow_dispatch:\n/m);
	for (const trigger of [
		"push",
		"pull_request",
		"schedule",
		"pull_request_target",
	]) {
		assert.doesNotMatch(yaml, new RegExp(`^  ${trigger}:`, "m"));
	}
	assert.match(yaml, /type: choice/);
	assert.match(yaml, /required: true/);
	assert.match(yaml, /default: integration/);
	assert.deepEqual(optionsBlock(yaml), choices);
	assert.match(yaml, /^permissions:\n {2}contents: read$/m);
	assert.doesNotMatch(yaml, /^\s+\w+:\s*write\s*$/m);
	assert.match(
		yaml,
		/^concurrency:\n {2}group: .*github\.workflow.*github\.ref.*\n {2}cancel-in-progress: true$/m,
	);
	for (const choice of choices) {
		assert.ok(
			yaml.includes(`if: inputs.choice == '${choice}'`),
			`missing selector for ${choice}`,
		);
		assert.ok(
			yaml.includes(`run: sh infra/scripts/validate-ci.sh ${choice}`),
			`missing command for ${choice}`,
		);
	}
	const timeouts = [...yaml.matchAll(/timeout-minutes:\s*(\d+)/g)].map((m) =>
		Number(m[1]),
	);
	assert.ok(timeouts.length >= choices.length + 1);
	assert.ok(timeouts.every((value) => value > 0 && value <= 360));
	assert.ok(actionRefs(yaml).includes("actions/upload-artifact@v4"));
	assert.match(yaml, /path: ci-results\/\s*$/m);
	assert.match(yaml, /retention-days: 7\s*$/m);
	assert.match(yaml, /if-no-files-found: ignore/);
	assert.ok(!yaml.match(/path: ci-results\//)[0].includes(".local"));
	for (const line of yaml.split("\n")) {
		if (/^\s+run:/.test(line)) assert.doesNotMatch(line, /\$\{\{/);
	}
	assert.doesNotMatch(yaml, /secrets\.|\$\{\{\s*secrets/);
	assert.doesNotMatch(yaml, /github\.head_ref|github\.event\./);
	assert.doesNotMatch(yaml, /^\s+environment:/m);
	assert.doesNotMatch(yaml, /\b(?:ssh|scp|rsync|terraform|kubectl|helm)\b/);
	assert.doesNotMatch(yaml, /docker\s+(?:push|login)/);
});

test("each manual choice reuses measured scripts and disposable fixtures", () => {
	assert.match(functionBody("run_docker_smoke"), /prepare_runtime/);
	const prepare = functionBody("prepare_runtime");
	for (const command of ["init", "check", "start", "smoke", "isolation"])
		assert.ok(prepare.includes(`runtime/local.sh ${command}`));
	assert.match(prepare, /docker build --no-cache/);
	assert.doesNotMatch(read("infra/scripts/validate-ci.sh"), /crp-demo|down -v/);
	assert.match(functionBody("run_integration"), /npm run integration/);
	const e2e = functionBody("run_multimotor_e2e");
	assert.match(e2e, /--test-concurrency=1/);
	assert.match(e2e, /tests\/monitor-console\.ts/);
	assert.match(e2e, /tests\/engine-e2e\.ts/);
	const matrix = functionBody("run_matrix_cell");
	for (const part of [
		"infra/runtime/local.sh matrix",
		"sample.mjs burst 35 3",
		"tests/runtime-load.ts burst",
		"infra/runtime/report.mjs",
	]) {
		assert.ok(matrix.includes(part), `concurrency must reuse ${part}`);
	}
	const concurrency = functionBody("run_concurrency");
	assert.match(concurrency, /A1 A 1/);
	assert.match(concurrency, /B2 B 2/);
	assert.match(concurrency, /C2 C 2/);
	assert.doesNotMatch(concurrency, /\b(?:D4|E3)\b/);
	const sustained = functionBody("run_sustained_load");
	assert.match(sustained, /sample\.mjs soak 3620 15/);
	assert.equal(
		[...sustained.matchAll(/tests\/runtime-load\.ts soak 1/g)].length,
		1,
		"sustained-load must run continuously",
	);
	assert.match(sustained, /CUP_SOAK_MINUTES=60/);
	assert.match(sustained, /sample\.mjs cooldown 60 10/);
	const growth = functionBody("run_database_growth");
	assert.match(growth, /CUP_GROWTH=isolated/);
	assert.match(growth, /tests\/runtime-growth\.ts/);
	assert.match(growth, /--test-reporter=spec/);
	const runtime = functionBody("prepare_runtime");
	for (const part of [
		"mktemp -d",
		"git archive HEAD",
		".runtime-archive",
		"runtime/local.sh init",
		"infra/docker/Dockerfile",
		"runtime/local.sh start",
		"tests/runtime-flow.ts",
	]) {
		assert.ok(runtime.includes(part), `runtime setup must reuse ${part}`);
	}
	const full = functionBody("run_full_validation");
	for (const call of [
		"run_ci",
		"run_multimotor_e2e",
		"run_database_growth",
		"run_docker_smoke",
		"prepare_runtime",
		"run_concurrency",
		"run_sustained_load",
		"run_crash",
	]) {
		assert.ok(full.includes(call), `full-validation must include ${call}`);
	}
	const crash = functionBody("run_crash");
	assert.match(crash, /tests\/runtime-load\.ts crash 1/);
	assert.match(crash, /RUNTIME_MATRIX=A/);
	const pkg = JSON.parse(read("package.json"));
	assert.match(pkg.scripts.integration, /tests\/execution-resilience\.ts/);
	assert.match(pkg.scripts.integration, /tests\/background\.ts/);
	const script = read("infra/scripts/validate-ci.sh");
	assert.match(script, /^set -eu$/m);
	assert.match(script, /trap cleanup EXIT/);
	assert.match(functionBody("cleanup"), /runtime\/local\.sh stop/);
	const written = [...script.matchAll(/\$RESULTS\/([\w.-]+)/g)].map(
		(m) => m[1],
	);
	assert.ok(written.length >= 8);
	for (const name of new Set(written)) {
		assert.match(name, /^[A-Za-z0-9.-]+\.jsonl$/);
		assert.doesNotMatch(name, /local|key|account|env|dump|log/i);
	}
});

test("manual choices reject bad input before side effects", () => {
	for (const args of [[], ["unknown"], ["docker-smoke", "extra"]]) {
		const result = spawnSync("sh", ["infra/scripts/validate-ci.sh", ...args], {
			cwd: root,
			encoding: "utf8",
		});
		assert.equal(
			result.status,
			2,
			`expected usage failure for ${args.join(" ")}`,
		);
		assert.equal(result.stdout, "");
		assert.match(result.stderr, /Usage:/);
	}
});

test("CI validation guide documents resources, choices and limits", () => {
	const docs = read("docs/testing/ci-validation.md");
	assert.match(
		docs,
		/\|\s*Mode\s*\|\s*CPU\s*\|\s*RAM\s*\|\s*Disk\s*\|\s*Minutes\s*\|/,
	);
	for (const choice of choices) assert.ok(docs.includes(choice), choice);
	assert.match(docs, /workflow_dispatch/);
	assert.match(docs, /No remote workflow run/);
	assert.match(docs, /sustained-load[\s\S]*continuous 60-minute/);
});
