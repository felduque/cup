// Local synthetic origins only. Not a production browser provider.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { chromium } from "playwright";

let hits = 0;
const fixture = createServer((req, res) => {
	if (req.url === "/cached") {
		res.setHeader("Cache-Control", "private, max-age=3600");
		res.end(String(++hits));
	} else if (req.url === "/worker.js") {
		res.setHeader("Content-Type", "application/javascript");
		res.end("self.addEventListener('fetch', () => {});");
	} else if (req.url === "/download") {
		res.setHeader("Content-Disposition", 'attachment; filename="fixture.txt"');
		res.end("fixture");
	} else if (req.url === "/session") {
		res.end(req.headers.cookie ? "signed-in" : "anonymous");
	} else {
		res.setHeader("Content-Type", "text/html");
		res.end('<a href="/download">file</a>');
	}
}).listen(0, "127.0.0.1");
await once(fixture, "listening");
const origin = `http://127.0.0.1:${fixture.address().port}`;

function footprint(servers) {
	const ids = new Set(servers.map((s) => s.process().pid));
	const rows = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,%cpu="], {
		encoding: "utf8",
	}).trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number));
	let size;
	do {
		size = ids.size;
		for (const [pid, parent] of rows) if (ids.has(parent)) ids.add(pid);
	} while (ids.size !== size);
	const tree = rows.filter(([pid]) => ids.has(pid));
	const threads = process.platform === "darwin"
		? execFileSync("ps", ["-M", "-p", [...ids].join(",")], { encoding: "utf8" })
			.trim().split("\n").length - 1
		: null;
	return {
		processes: tree.length, threads,
		rssKiB: tree.reduce((sum, row) => sum + row[2], 0),
		cpuPct: tree.reduce((sum, row) => sum + row[3], 0),
	};
}

async function exercise(browser, i) {
	const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
	try {
		const page = await context.newPage();
		await page.goto(origin);
		assert.deepEqual(await context.cookies(), []);
		const before = hits;
		const state = await page.evaluate(async () => ({
			local: localStorage.length,
			session: sessionStorage.length,
			dbs: (await indexedDB.databases()).length,
			auth: await (await fetch("/session")).text(),
			cache: await (await fetch("/cached")).text(),
			geo: (await navigator.permissions.query({ name: "geolocation" })).state,
		}));
		assert.deepEqual(state, {
			local: 0, session: 0, dbs: 0, auth: "anonymous", cache: String(before + 1), geo: "prompt",
		});
		await context.grantPermissions(["geolocation"], { origin });
		await page.evaluate(async (value) => {
			// biome-ignore lint/suspicious/noDocumentCookie: exercise a storefront's synchronous cookie write with a numeric fixture value.
			document.cookie = `test=${value}`;
			localStorage.test = value;
			sessionStorage.test = value;
			await new Promise((resolve, reject) => {
				const request = indexedDB.open("test", 1);
				request.onsuccess = () => { request.result.close(); resolve(); };
				request.onerror = reject;
			});
			await navigator.serviceWorker.register("/worker.js").catch(() => {});
			await fetch("/cached");
		}, String(i));
		assert.equal(await page.evaluate(async () => (await fetch("/session")).text()), "signed-in");
		assert.equal(hits, before + 1);
		assert.equal(context.serviceWorkers().length, 0);
		const [download] = await Promise.all([page.waitForEvent("download"), page.locator("a").click()]);
		assert.ok(await download.failure());
	} finally {
		await context.close();
	}
	assert.equal(browser.contexts().length, 0);
}

async function measure(mode, count) {
	const servers = [];
	const observations = [];
	async function launch() {
		const start = performance.now();
		const server = await chromium.launchServer({ chromiumSandbox: true, host: "127.0.0.1" });
		servers.push(server);
		const launched = performance.now();
		const browser = await chromium.connect(server.wsEndpoint());
		return { browser, launch: launched - start, connect: performance.now() - launched };
	}
	try {
		const pool = [];
		for (let i = 0; i < 6; i++) {
			const index = i % count;
			const fresh = !pool[index];
			pool[index] ??= await launch();
			const entry = pool[index];
			const start = performance.now();
			await exercise(entry.browser, i);
			const contextMs = performance.now() - start;
			const retained = footprint(servers);
			let closeMs = null;
			if (mode === "cold") {
				const closing = performance.now();
				await servers[0].close();
				servers.pop();
				pool.pop();
				closeMs = performance.now() - closing;
			}
			observations.push({
				contextMs, retained, closeMs, launchMs: fresh ? entry.launch : null,
				connectMs: fresh ? entry.connect : null,
			});
		}
		return { mode, observations };
	} finally {
		await Promise.all(servers.map((s) => s.close()));
	}
}

try {
	const results = [];
	for (const [mode, count] of [["cold", 1], ["persistent", 1], ["workspace-pair", 2]])
		results.push(await measure(mode, count));
	console.log(JSON.stringify({ platform: process.platform, results }, null, 2));
} finally {
	fixture.close();
}
