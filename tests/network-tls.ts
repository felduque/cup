import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import dns from "node:dns/promises";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { executeNetwork } from "../packages/automation-engine/network.ts";
import { MonitorDefinition } from "../packages/contracts/monitor.ts";

test("local HTTPS fixture receives scoped bearer and enforces certificate lifetime", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "cup-tls-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(
		join(dir, "cert.cnf"),
		`[req]
distinguished_name=dn
prompt=no
x509_extensions=extensions
[dn]
CN=store.test
[extensions]
subjectAltName=DNS:store.test
`,
	);
	execFileSync(
		"openssl",
		[
			"req",
			"-x509",
			"-newkey",
			"rsa:2048",
			"-nodes",
			"-days",
			"3",
			"-config",
			"cert.cnf",
			"-keyout",
			"key.pem",
			"-out",
			"cert.pem",
		],
		{ cwd: dir, stdio: "pipe" },
	);
	const cert = readFileSync(join(dir, "cert.pem"));
	const value = crypto.randomUUID();
	const seen: boolean[] = [];
	const server = https.createServer(
		{ key: readFileSync(join(dir, "key.pem")), cert },
		(req, res) => {
			seen.push(req.headers.authorization === `Bearer ${value}`);
			if (req.url === "/away")
				return res.writeHead(302, { location: "https://other.test/" }).end();
			res
				.writeHead(200, { "content-type": "application/json" })
				.end('{"ok":true}');
		},
	);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => {
		server.close();
		t.mock.restoreAll();
		syncBuiltinESMExports();
	});
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	// Substitute routing only in this test process. Never dial a resolved
	// address; use the real TLS handshake, hostname check and monitor headers.
	const request = https.request;
	t.mock.method(
		https,
		"request",
		(
			options: https.RequestOptions,
			callback: (res: IncomingMessage) => void,
		) => {
			assert.equal(options.hostname, "store.test");
			return request(
				{
					...options,
					hostname: "127.0.0.1",
					lookup: undefined,
					port: address.port,
					ca: cert,
				},
				callback,
			);
		},
	);
	t.mock.method(dns, "lookup", async () => [
		{ address: "93.184.216.34", family: 4 },
	]);
	syncBuiltinESMExports();
	const origin = "https://store.test";
	const secretId = crypto.randomUUID();
	async function run(minTlsDays: number, path = "/") {
		const d = MonitorDefinition.parse({
			version: 2,
			task: {
				engine: "API",
				path,
				minTlsDays,
				redirects: 1,
				auth: { kind: "bearer", secretId },
			},
		});
		assert.ok(d.version === 2 && d.task.engine === "API");
		const result = await executeNetwork(d.task, {
			origin,
			credential: { origin, secretId, value },
			deadline: Date.now() + 3000,
			signal: new AbortController().signal,
		});
		assert.equal(JSON.stringify(result).includes(value), false);
		return result;
	}
	assert.equal((await run(1)).status, "PASSED");
	assert.equal((await run(7)).reason, "TLS");
	assert.equal((await run(1, "/away")).error, "SECURITY_POLICY_VIOLATION");
	assert.deepEqual(seen, [true, true, true]);
});
