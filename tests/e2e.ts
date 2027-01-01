import { chromium } from "playwright";
import test from "node:test";
import assert from "node:assert/strict";
import { harness } from "./support.ts";
import { steps, storeUrl } from "./store.ts";
import { verifyLifecycle } from "./acceptance.ts";
import { checkoutBrowser } from "./e2e-browser.ts";

test("visual checkout monitor, incident and automatic recovery", {
	timeout: 120000,
}, async (t) => {
	const h = await harness(t);
	const options = checkoutBrowser(
		process.platform,
		process.env.GITHUB_ACTIONS,
		process.env.GITHUB_WORKFLOW,
	);
	const browser = await chromium.launch(options);
	console.info(`Checkout browser: ${options.channel ?? "chromium"} ${browser.version()}, sandbox required`);
	t.after(() => browser.close());
	const page = await browser.newPage({ locale: "en-US" });
	page.setDefaultTimeout(7000);
	const errors: string[] = [];
	page.on("pageerror", (err) => errors.push(err.name));
	const visit = async (route: string) => {
		await page.goto(`${h.origin}/#/${route}`);
	};
	const field = (label: string) => page.getByLabel(label, { exact: true });
	const capture = async (name: string) => {
		await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
		assert.ok(
			await page.evaluate(
				() => document.documentElement.scrollWidth <= window.innerWidth,
			),
			`${name} overflows`,
		);
		if (process.env.CRP_SCREENSHOTS)
			await page.screenshot({
				animations: "disabled",
				path: `${process.env.CRP_SCREENSHOTS}/${name}.png`,
				fullPage: true,
			});
	};
	const click = (name: string) =>
		page.getByRole("button", { name, exact: true }).first().click();
	const link = (name: string) =>
		page.getByRole("link", { name, exact: true }).first().click();
	const save = async (name: string, path: RegExp) => {
		const reply = page.waitForResponse(
			(r) => r.request().method() === "POST" && path.test(r.url()),
		);
		await click(name);
		const res = await reply;
		assert.equal(res.status(), 200, `${name} returned ${res.status()}`);
		return res.json();
	};
	try {
		await visit("register");
		await field("Full name").fill("Demo operator");
		await field("Work email").fill("visual@example.test");
		const password = crypto.randomUUID();
		await field("Password").fill(password);
		await field("Confirm new password").fill(password);
		await click("Create account");
		await field("Workspace name").fill("Alpine operations");
		await click("Create workspace");
		await page.waitForURL(/#\/dashboard/);
		await visit("stores");
		await link("New store");
		await field("Store name").fill("Alpine");
		await field("Environment").selectOption("staging");
		await field("Storefront URL").fill(storeUrl);
		await save("Save store", /\/stores$/);
		const challenge = await page
			.getByText(/crp-[0-9a-f-]{36}/)
			.first()
			.textContent();
		const token = challenge?.match(/crp-[0-9a-f-]{36}/)?.[0];
		assert.ok(token);
		h.fixture.token = token;
		await save("Verify domain", /\/verify$/);
		await page.getByText("Verified", { exact: true }).first().waitFor();
		await visit("channels");
		await field("Channel type").selectOption("DISCORD");
		const webhook = field("Discord webhook URL");
		assert.equal(await webhook.getAttribute("type"), "password");
		await webhook.fill(
			"https://discord.com/api/webhooks/123456789012345678/synthetic-token-never-submitted-to-discord",
		);
		await field("Channel type").selectOption("TELEGRAM");
		assert.equal(await field("Telegram chat ID").inputValue(), "");
		assert.equal(await field("Access token").inputValue(), "");
		await field("Channel type").selectOption("SMTP");
		assert.equal(await field("Destination email").inputValue(), "");
		await capture("notification-settings");
		await field("Destination email").fill("alerts@example.test");
		await save("Add channel", /\/channels$/);
		await visit("journeys");
		await page.getByText("No journeys yet", { exact: true }).first().waitFor();
		await capture("empty-journeys");
		await link("New journey");
		await field("Journey name").fill("Purchase path");
		await field("Run schedule").selectOption("scheduled");
		await field("Frequency").selectOption("5");
		const journey = await save("Create journey", /\/journeys$/);
		await page.waitForURL(/\/edit$/);
		const scheduleRow = async () =>
			(
				await h.db.query(
					"select j.active,p.minutes from journeys j left join schedules p on p.journey_id=j.id where j.id=$1",
					[journey.id],
				)
			).rows[0];
		assert.deepEqual(await scheduleRow(), { active: true, minutes: 5 });
		for (const step of steps.slice(1)) {
			if (!step.locator) throw Error("Fixture locator missing");
			await field("Action").first().selectOption(step.action);
			await click("Add step");
			await field("Locator strategy").last().selectOption(step.locator.by);
			await field("Locator value").last().fill(step.locator.value);
			if (step.locator.name)
				await page
					.getByLabel(/^Accessible name/)
					.last()
					.fill(step.locator.name);
			if (step.timeoutMs)
				await field("Step timeout (ms)").last().fill(String(step.timeoutMs));
		}
		await save("Save revision", /\/journeys\/[\w-]+$/);
		assert.deepEqual(await scheduleRow(), { active: true, minutes: 5 });
		await page.reload();
		await field("Run schedule").waitFor();
		await field("Run schedule").selectOption("paused");
		assert.equal(await field("Frequency").inputValue(), "5");
		await save("Save revision", /\/journeys\/[\w-]+$/);
		assert.deepEqual(await scheduleRow(), { active: false, minutes: 5 });
		await page.reload();
		await field("Run schedule").waitFor();
		assert.equal(await field("Run schedule").inputValue(), "paused");
		assert.equal(await field("Frequency").inputValue(), "5");
		await visit(`journeys/${journey.id}`);
		await page
			.getByText(
				"Automatic runs are paused and the cadence is kept. Run now still works.",
				{ exact: true },
			)
			.first()
			.waitFor();
		assert.equal(
			await page.getByRole("button", { name: "Run now", exact: true }).isEnabled(),
			true,
		);
		await visit(`journeys/${journey.id}/edit`);
		await field("Run schedule").waitFor();
		await field("Run schedule").selectOption("manual");
		assert.equal(await page.getByLabel("Frequency", { exact: true }).count(), 0);
		await save("Save revision", /\/journeys\/[\w-]+$/);
		assert.deepEqual(await scheduleRow(), { active: true, minutes: null });
		await page.reload();
		await field("Run schedule").waitFor();
		assert.equal(await field("Run schedule").inputValue(), "manual");
		await field("Run schedule").selectOption("scheduled");
		await field("Frequency").selectOption("5");
		await save("Save revision", /\/journeys\/[\w-]+$/);
		assert.deepEqual(await scheduleRow(), { active: true, minutes: 5 });
		await visit(`journeys/${journey.id}`);
		await page.getByText("Scheduled", { exact: true }).first().waitFor();
		await save("Run now", /\/run$/);
		await page.waitForURL(/#\/runs\//);
		const { failed, incident } = await verifyLifecycle(h, page);
		await visit(`runs/${failed.id}`);
		await page
			.getByRole("img", { name: /Evidence:/ })
			.first()
			.waitFor();
		await capture("run-detail");
		await visit(`incidents/${incident.id}`);
		await page.getByText("Timeline", { exact: true }).waitFor();
		await capture("incident-detail");
		await visit("dashboard");
		await page.reload();
		await page
			.getByText("Operational signals", { exact: true })
			.first()
			.waitFor();
		await page.getByText("Consumption", { exact: true }).first().waitFor();
		await page
			.getByText(/^50(?:\.0+)?%$/)
			.first()
			.waitFor();
		assert.deepEqual(errors, []);
	} catch (err) {
		console.error(
			page.url().split("#")[1],
			(await page.locator("body").innerText())
				.replace(/crp-[\w-]+/g, "[challenge]")
				.slice(-800),
			errors,
		);
		throw err;
	}
});
