import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { executeNetwork } from "../packages/automation-engine/network.ts";
import { MonitorDefinition } from "../packages/contracts/monitor.ts";
import { TEST_ORIGIN } from "../packages/automation-engine/policy.ts";

test("network engines enforce assertions, deadlines and origin scope without Chromium", async (t) => {
	const seen: string[] = [];
	const server = createServer((req, res) => {
		seen.push(`${req.method} ${req.url}`);
		if (req.url === "/loop")
			return res.writeHead(302, { location: "/loop" }).end();
		if (req.url === "/userinfo")
			return res
				.writeHead(302, { location: "http://u:p@127.0.0.1:4319/json" })
				.end();
		if (req.url === "/303")
			return res.writeHead(303, { location: "/echo" }).end();
		if (req.url === "/big") return res.end("x".repeat(1048577));
		if (req.url === "/header")
			return res.writeHead(200, { "x-big": "x".repeat(20000) }).end();
		if (req.url === "/gzip")
			return res.writeHead(200, { "content-encoding": "gzip" }).end("x");
		if (req.url === "/slow") return;
		if (req.url === "/redirect")
			return res.writeHead(302, { location: "/json" }).end();
		if (req.url === "/denied")
			return res.writeHead(302, { location: "http://127.0.0.1:1/" }).end();
		if (req.url === "/json") {
			res.setHeader("content-type", "application/json");
			return res.end('{"price":5,"private":"sensitive"}');
		}
		res.setHeader("content-type", "text/html; charset=UTF-8");
		res.end("<html>Product</html>");
	});
	server.listen(4319, "127.0.0.1");
	await once(server, "listening");
	t.after(() => {
		server.closeAllConnections();
		server.close();
	});
	Object.assign(process.env, { NODE_ENV: "test", CRP_TEST_STORE: "1" });
	const run = (
		task: object,
		signal = new AbortController().signal,
		timeout = 2000,
		options: Partial<
			Pick<Parameters<typeof executeNetwork>[1], "origin" | "credential">
		> = {},
	) => {
		const d = MonitorDefinition.parse({
			version: 2,
			task: { engine: "HTTP", path: "/", ...task },
		});
		if (
			d.version !== 2 ||
			d.task.engine === "BROWSER" ||
			d.task.engine === "HYBRID"
		)
			throw Error("Invalid fixture");
		return executeNetwork(d.task, {
			origin: TEST_ORIGIN,
			...options,
			signal,
			deadline: Date.now() + timeout,
		});
	};
	const html = await run({
		html: true,
		contains: ["Product"],
		contentType: "text/html",
	});
	assert.equal(html.status, "PASSED");
	assert.equal(html.metrics.bytes, 20);
	assert.equal(html.metrics.hops[0].reused, false);
	assert.equal((await run({ method: "HEAD" })).metrics.bytes, 0);
	for (const task of [
		{ excludes: ["Product"] },
		{ minBytes: 30 },
		{ statuses: [404] },
	])
		assert.equal((await run(task)).error, "ASSERTION_FAILED");
	const api = { engine: "API", path: "/redirect", redirects: 1 };
	const response = await run(api);
	assert.equal(response.status, "PASSED");
	assert.equal(response.metrics.hops.length, 2);
	assert.equal(JSON.stringify(response).includes("sensitive"), false);
	assert.equal(
		(await run({ ...api, checks: [{ path: ["price"], op: "lt", value: 1 }] }))
			.reason,
		"API_CONTRACT",
	);
	assert.equal(
		(await run({ path: "/denied", redirects: 1 })).error,
		"SECURITY_POLICY_VIOLATION",
	);
	assert.equal(
		(await run({ path: "/slow" }, undefined, 40)).status,
		"TIMED_OUT",
	);
	assert.equal((await run({}, AbortSignal.abort())).status, "CANCELLED");
	for (const path of ["/userinfo", "/loop"]) {
		const blocked = await run({ path, redirects: 5 });
		assert.equal(blocked.error, "SECURITY_POLICY_VIOLATION");
		assert.equal(blocked.status, "INFRA_ERROR");
	}
	assert.equal(seen.filter((s) => s === "GET /loop").length, 6);
	assert.equal((await run({ path: "/big" })).error, "INFRASTRUCTURE_ERROR");
	assert.equal((await run({ path: "/gzip" })).reason, "ENCODING");
	assert.equal((await run({ path: "/header" })).error, "NETWORK_ERROR");
	assert.equal((await run({ minTlsDays: 1 })).reason, "TLS");
	assert.equal(
		(await run({ path: "/303", method: "HEAD", redirects: 1 })).status,
		"PASSED",
	);
	assert.equal(seen.at(-1), "HEAD /echo");
	const secretId = "3f0c1f5e-8a2b-4c3d-9e4f-5a6b7c8d9e0f";
	const secured = { ...api, auth: { kind: "bearer", secretId } };
	const before = seen.length;
	for (const origin of ["https://127.0.0.1", "http://127.0.0.1:4320"])
		assert.equal(
			(await run({}, undefined, 2000, { origin })).error,
			"SECURITY_POLICY_VIOLATION",
		);
	assert.equal((await run(secured)).error, "SECURITY_POLICY_VIOLATION");
	const plain = await run(secured, undefined, 2000, {
		credential: { origin: TEST_ORIGIN, secretId, value: "probe-secret" },
	});
	assert.equal(plain.error, "SECURITY_POLICY_VIOLATION");
	assert.equal(JSON.stringify(plain).includes("probe-secret"), false);
	assert.equal(seen.length, before);
	process.env.CRP_TEST_STORE = "0";
	assert.equal((await run({})).error, "SECURITY_POLICY_VIOLATION");
});
