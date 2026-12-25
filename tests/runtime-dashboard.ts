import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { chromium } from "playwright";
import { client } from "./support.ts";

assert.ok(!existsSync(".git") && existsSync(".runtime-archive"));
const { email, password } = JSON.parse(
	readFileSync(".local/account.json", "utf8"),
);
const base = "http://127.0.0.1:20430";
const owner = client(base);
await owner.post("/auth/sign-in/email", { email, password });
const workspace = (await owner.get("/me")).workspaces.find(
	(w: { name: string }) => w.name === "Runtime",
);
assert.ok(workspace);
const path = `/w/${workspace.id}`;
const failed = (await owner.get(`${path}/overview?status=FAILED`)).runs[0];
assert.ok(failed);
{
	const { artifacts } = await owner.get(`${path}/runs/${failed.id}`);
	const stranger = client(base);
	await stranger.post("/auth/sign-up/email", {
		name: "Isolation",
		email: `${crypto.randomUUID()}@example.test`,
		password: crypto.randomUUID(),
	});
	const other = (await stranger.post("/workspaces", { name: "Isolation" })).id;
	await stranger.get(`${path}/overview`, 403);
	await stranger.raw(`${path}/artifacts/${artifacts[0].id}`, 403);
	await stranger.raw(`/w/${other}/artifacts/${artifacts[0].id}`, 404);
	console.log(
		JSON.stringify({
			foreignWorkspaceDenied: true,
			foreignEvidenceHidden: true,
		}),
	);
}
const browser = await chromium.launch({ chromiumSandbox: true });
try {
	const page = await browser.newPage({ locale: "en-US" });
	page.setDefaultTimeout(15000);
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(e.name));
	await page.goto("http://127.0.0.1:20430/#/login");
	await page.locator("#login-email").fill(email);
	await page.locator("#login-password").fill(password);
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	await page.waitForURL(/#\/dashboard/);
	for (const name of ["Operational signals", "Consumption"])
		await page.getByText(name, { exact: true }).first().waitFor();
	assert.deepEqual(errors, []);
	console.log(JSON.stringify({ dashboard: true, panels: 2, errors: 0 }));
} finally {
	await browser.close();
}
