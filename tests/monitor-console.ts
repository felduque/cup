import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { chromium } from "playwright";
import { harness } from "./support.ts";
import { steps, storeUrl } from "./store.ts";

test("visual multi-engine checkout, confirmation, history and bilingual dashboard", {
	timeout: 120000,
}, async (t) => {
	const h = await harness(t);
	const browser = await chromium.launch({ chromiumSandbox: true });
	t.after(() => browser.close());
	const page = await browser.newPage({
		locale: "en-US",
		timezoneId: "America/Los_Angeles",
	});
	page.setDefaultTimeout(8000);
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.name));
	const field = (label: string) =>
		[
			"Monitor type",
			"Comparison",
			"Copy Browser steps from this store",
			"Target journey",
			"Run when",
		].includes(label)
			? page.getByRole("combobox", { name: label, exact: true })
			: page.getByLabel(label, { exact: true });
	const click = (name: string) =>
		page.getByRole("button", { name, exact: true }).first().click();
	const link = (name: string) =>
		page.getByRole("link", { name, exact: true }).first().click();
	const visit = (route: string) => page.goto(`${h.origin}/#/${route}`);
	async function save(name: string, endpoint: RegExp) {
		const response = page.waitForResponse(
			(r) => r.request().method() === "POST" && endpoint.test(r.url()),
		);
		await click(name);
		const result = await response;
		assert.equal(result.status(), 200, name);
		return result.json();
	}
	const screenshot = async (name: string) => {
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
	const create = async (engine: string, name: string) => {
		await visit("journeys");
		await link("New journey");
		await field("Monitor type").first().selectOption(engine);
		await field("Journey name").fill(name);
	};
	async function commit() {
		const saved = await save("Create journey", /\/journeys$/);
		await page.waitForURL(new RegExp(`journeys/${saved.id}(/edit)?$`));
		return saved.id as string;
	}
	const scheduleRow = async (id: string) =>
		(
			await h.db.query(
				"select j.active,p.minutes from journeys j left join schedules p on p.journey_id=j.id where j.id=$1",
				[id],
			)
		).rows[0];
	async function finish(id: string, expected = "PASSED") {
		for (let i = 0; i < 100; i++) {
			const row = (
				await h.db.query("select * from executions where id=$1", [id])
			).rows[0];
			if (row && !["QUEUED", "RUNNING"].includes(row.status)) {
				assert.equal(row.status, expected, `${row.engine}: ${row.error}`);
				return row;
			}
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		assert.fail(`No terminal result: ${id}`);
	}
	const run = async (expected = "PASSED") => {
		const { id } = await save("Run now", /\/run$/);
		await page.waitForURL(/#\/runs\//);
		const result = await finish(id, expected);
		await page.reload();
		await page.getByText("Step outcomes", { exact: true }).waitFor();
		return result;
	};
	try {
		await visit("register");
		await field("Full name").fill("Local operator");
		await field("Work email").fill("monitor@example.test");
		const password = crypto.randomUUID();
		await field("Password").fill(password);
		await field("Confirm new password").fill(password);
		await click("Create account");
		await field("Workspace name").fill("Local operations");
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
		await visit("dashboard");
		await page.getByText("Runs measured", { exact: true }).waitFor();
		assert.equal(
			await page
				.locator("article")
				.filter({ hasText: /^Availability/ })
				.locator(".stat-value")
				.innerText(),
			"No data",
		);
		assert.equal(await page.getByText("No reliability data yet").count(), 0);
		for (const role of ["execution", "scheduler"]) {
			const child = spawn(
				process.execPath,
				["--import", "tsx", "apps/worker/main.ts", role],
				{
					env: {
						...process.env,
						SCHEDULE_INTERVAL_MS: "100",
						EXECUTION_POLL_MS: "100",
					},
					stdio: "ignore",
				},
			);
			t.after(async () => {
				if (child.exitCode !== null || child.signalCode !== null) return;
				const exit = once(child, "exit");
				child.kill("SIGTERM");
				await exit;
			});
		}
		await create("HTTP", "Storefront");
		await field("Request path").fill("//invalid.test");
		await page
			.getByText(
				"Check the highlighted fields, response rules and segment order.",
				{ exact: true },
			)
			.first()
			.waitFor();
		await screenshot("http-validation");
		await field("Request path").fill("/monitor/ok");
		await screenshot("http-editor");
		const http = await commit();
		assert.deepEqual(await scheduleRow(http), { active: true, minutes: null });
		assert.equal((await run()).engine, "HTTP");
		await create("API", "Product");
		await field("Request path").fill("/monitor/product");
		await click("Add API check");
		await field("Property path (products.0.price)").fill("price");
		await field("Comparison").selectOption("gt");
		await field("Expected value").fill("0");
		for (const [op, value] of [
			["ne", "10"],
			["eq", "USD"],
			["in", "USD"],
		]) {
			await click("Add API check");
			await field("Property path (products.0.price)")
				.last()
				.fill(op === "ne" ? "price" : "currency");
			await field("Comparison").last().selectOption(op);
			await field("Expected value").last().fill(value);
		}
		await screenshot("api-editor");
		const api = await commit();
		const saved = (
			await h.db.query(
				"select definition from versions where journey_id=$1 and revision=1",
				[api],
			)
		).rows[0];
		assert.deepEqual(
			saved.definition.task.checks.map((c: { value: unknown }) => c.value),
			[0, "10", "USD", ["USD"]],
		);
		assert.equal((await run()).engine, "API");
		await create("BROWSER", "Cart");
		await screenshot("new-monitor");
		const cart = await commit();
		for (const step of steps.slice(1)) {
			assert.ok(step.locator);
			await field("Action").first().selectOption(step.action);
			await click("Add step");
			await field("Locator strategy").last().selectOption(step.locator.by);
			await field("Locator value").last().fill(step.locator.value);
			if (step.locator.name)
				await page
					.getByLabel(/^Accessible name/)
					.last()
					.fill(step.locator.name);
		}
		await screenshot("browser-editor");
		await save("Save revision", /\/journeys\/[\w-]+$/);
		await visit(`journeys/${cart}`);
		assert.equal((await run()).engine, "BROWSER");
		await create("HYBRID", "Full checkout");
		await field("Request path").nth(0).fill("/monitor/ok");
		await field("Request path").nth(1).fill("/monitor/product");
		for (const [i, property] of ["stock", "price"].entries()) {
			await click("Add API check");
			await field("Property path (products.0.price)").nth(i).fill(property);
		}
		await field("Comparison").last().selectOption("gt");
		await click("Add segment · BROWSER");
		await field("Copy Browser steps from this store").selectOption(cart);
		const evidence = page.getByRole("checkbox", {
			name: "Evidence",
			exact: true,
		});
		assert.equal(await evidence.isChecked(), false);
		await evidence.check();
		await evidence.uncheck();
		await page.evaluate(() => window.scrollTo(0, 0));
		await screenshot("hybrid-editor");
		const hybrid = await commit();
		await field("Preview through segment").selectOption("2");
		const preview = await run();
		assert.equal(preview.kind, "PREVIEW");
		assert.equal(
			(
				await h.db.query("select browser_launches from usage where run_id=$1", [
					preview.id,
				])
			).rows[0].browser_launches,
			0,
		);
		await visit(`journeys/${hybrid}`);
		const checkout = await run();
		assert.equal(checkout.engine, "HYBRID");
		await page.getByText("3 · BROWSER", { exact: false }).first().waitFor();
		await screenshot("hybrid-timeline");
		await visit(`journeys/${http}`);
		await link("Edit definition");
		await field("Run schedule").selectOption("scheduled");
		await field("Frequency").selectOption("5");
		await field("Request path").fill("/monitor/error");
		await click("Add confirmation");
		await field("Target journey").selectOption(api);
		await field("Run when").selectOption("ON_FAILURE");
		await screenshot("conditional-editor");
		await save("Save revision", /\/journeys\/[\w-]+$/);
		assert.deepEqual(await scheduleRow(http), { active: true, minutes: 5 });
		const failure = await run("FAILED");
		assert.equal(failure.revision, 2);
		const children = await h.db.query(
			"select id from executions where parent_id=$1",
			[failure.id],
		);
		assert.equal(children.rowCount, 1);
		assert.equal(
			(await finish(children.rows[0].id)).correlation,
			"ENGINE_DISCREPANCY",
		);
		await visit(`journeys/${http}/edit`);
		await field("Run schedule").waitFor();
		await field("Run schedule").selectOption("paused");
		assert.equal(await field("Frequency").inputValue(), "5");
		await save("Save revision", /\/journeys\/[\w-]+$/);
		assert.deepEqual(await scheduleRow(http), { active: false, minutes: 5 });
		await page.waitForURL(`**/#/journeys/${http}`);
		await visit(`journeys/${http}/edit`);
		await field("Run schedule").waitFor();
		assert.equal(await field("Run schedule").inputValue(), "paused");
		assert.equal(await field("Frequency").inputValue(), "5");
		await field("Run schedule").selectOption("manual");
		await save("Save revision", /\/journeys\/[\w-]+$/);
		assert.deepEqual(await scheduleRow(http), { active: true, minutes: null });
		await page.waitForURL(`**/#/journeys/${http}`);
		await visit(`journeys/${http}/edit`);
		await field("Run schedule").waitFor();
		assert.equal(await field("Run schedule").inputValue(), "manual");
		assert.equal(await page.getByLabel("Frequency", { exact: true }).count(), 0);
		await visit("runs");
		await page
			.getByRole("heading", { name: "Runs", exact: true })
			.first()
			.waitFor();
		await page.locator(`a.row-link[href="#/runs/${checkout.id}"]`).waitFor();
		const refresh = page.getByRole("button", { name: "Refresh", exact: true });
		assert.equal(await refresh.count(), 1);
		await screenshot("run-history");
		await visit("dashboard");
		const filtered = page.waitForResponse(
			(r) => r.url().includes("overview?") && r.url().includes("engine=HYBRID"),
		);
		await field("Monitor type").first().selectOption("HYBRID");
		const response = await filtered;
		assert.equal(response.status(), 200);
		const snapshot = await response.json();
		assert.equal(snapshot.metrics.measured, 1);
		assert.ok(snapshot.metrics.total > snapshot.metrics.measured);
		await page.getByText("Request budget", { exact: true }).waitFor();
		await page
			.getByText(/Workspace quotas/)
			.first()
			.waitFor();
		await page
			.locator("article")
			.filter({ hasText: "Runs measured" })
			.locator(".stat-value")
			.filter({ hasText: /^1$/ })
			.waitFor();
		assert.equal(await refresh.count(), 1);
		assert.equal(await page.getByText("Active stores · workspace").count(), 1);
		const bucket = new Date(snapshot.metrics.series[0].at);
		const utcDate = new Intl.DateTimeFormat("en-US", {
			timeZone: "UTC",
			dateStyle: "medium",
		}).format(bucket);
		assert.ok(
			(
				await page.locator(".trend-chart title").first().textContent()
			)?.startsWith(utcDate),
		);
		await screenshot("engine-dashboard");
		const failedOnly = page.waitForResponse(
			(r) => r.url().includes("overview?") && r.url().includes("status=FAILED"),
		);
		await field("Run list status").selectOption("FAILED");
		const failureSnapshot = await (await failedOnly).json();
		assert.deepEqual(failureSnapshot.runs, []);
		assert.equal(failureSnapshot.metrics.success, snapshot.metrics.success);
		assert.equal(failureSnapshot.metrics.measured, 1);
		assert.deepEqual(
			failureSnapshot.consumption.network,
			snapshot.consumption.network,
		);
		await page
			.getByRole("button", { name: /^Theme:/ })
			.first()
			.click();
		await click("Language: Español");
		await page
			.getByText("Presupuesto de solicitudes", { exact: true })
			.waitFor();
		await page
			.getByText(/Cuotas del espacio de trabajo/)
			.first()
			.waitFor();
		await page.setViewportSize({ width: 390, height: 844 });
		await visit(`journeys/${hybrid}/edit`);
		await field("Ruta de la solicitud").first().waitFor();
		await page.evaluate(() => window.scrollTo(0, 0));
		assert.equal(
			await page.evaluate(
				() => document.documentElement.scrollWidth <= window.innerWidth,
			),
			true,
		);
		await screenshot("hybrid-mobile-es");
		assert.deepEqual(errors, []);
	} catch (error) {
		console.error(
			page.url().split("#")[1],
			errors,
			(await page.locator("body").innerText())
				.replace(/crp-[\w-]+/g, "[challenge]")
				.slice(-600),
		);
		throw error;
	}
});
