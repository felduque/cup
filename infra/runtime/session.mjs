import assert from "node:assert/strict";
import { chromium } from "playwright";

assert.equal(process.env.NODE_ENV, "test");
assert.equal(process.env.CRP_BROWSER_IPC, "1");
assert.equal(process.env.CRP_TEST_STORE, "1");
for (let run = 0; run < 2; run++) {
	const browser = await chromium.connect("ws://127.0.0.1:4390/session", {
		timeout: 10000,
	});
	try {
		const context = await browser.newContext();
		await context.route("**/*", (route) =>
			route.fulfill({
				contentType: "text/html",
				body: "<p>Local storage fixture</p>",
			}),
		);
		const page = await context.newPage();
		await page.goto("https://session.example.test/");
		assert.equal(
			await page.evaluate(() =>
				[document.cookie, localStorage.length, sessionStorage.length].join(":"),
			),
			":0:0",
		);
		await context.addCookies([
			{
				name: "fixture",
				value: "1",
				url: page.url(),
				secure: true,
				sameSite: "Strict",
			},
		]);
		await page.evaluate(() => {
			localStorage.setItem("fixture", "1");
			sessionStorage.setItem("fixture", "1");
		});
		assert.equal(
			await page.evaluate(() =>
				[document.cookie, localStorage.length, sessionStorage.length].join(":"),
			),
			"fixture=1:1:1",
		);
		await context.close();
	} finally {
		await browser.close();
	}
}
console.log(
	"Two cold IPC sessions: cookie, session and local storage isolated",
);
