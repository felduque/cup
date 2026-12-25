import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { chromium } from "playwright";

assert.ok(!existsSync(".git") && existsSync(".runtime-archive"));
const { email, password } = JSON.parse(
	readFileSync(".local/account.json", "utf8"),
);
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
