import assert from "node:assert/strict";
import test, { after } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { storefront, storeUrl } from "./store.ts";

const environment: Record<string, string | undefined> = process.env;
const previousNodeEnv = environment.NODE_ENV;
environment.NODE_ENV = "test";
after(() => {
	if (previousNodeEnv === undefined) delete environment.NODE_ENV;
	else environment.NODE_ENV = previousNodeEnv;
});

const productBody = '{"price":10,"currency":"USD","stock":true}';
const htmlType = "text/html; charset=utf-8";
const jsonType = "application/json; charset=utf-8";
const textType = "text/plain; charset=utf-8";

async function read(origin: string, path: string, init?: RequestInit) {
	const response = await fetch(`${origin}${path}`, {
		redirect: "manual",
		...init,
	});
	return {
		status: response.status,
		contentType: response.headers.get("content-type"),
		cache: response.headers.get("cache-control"),
		location: response.headers.get("location"),
		body: await response.text(),
	};
}

function aborted(error: unknown) {
	return ["TimeoutError", "AbortError"].includes((error as Error).name);
}

test("serves HTTP status and HTML scenarios under /monitor", async (t) => {
	const fixture = await storefront(0);
	t.after(() => fixture.close());
	assert.match(fixture.url, /^http:\/\/127\.0\.0\.1:\d+$/);
	const cases = [
		[
			"/monitor/ok",
			200,
			htmlType,
			"<!doctype html><h1>Healthy storefront</h1><p>In stock</p>",
		],
		["/monitor/missing", 404, textType, "Not found"],
		["/monitor/error", 500, textType, "Internal error"],
		[
			"/monitor/unexpected",
			200,
			htmlType,
			"<!doctype html><h1>Maintenance</h1><p>Unexpected content</p>",
		],
		[
			"/monitor/empty-catalog",
			200,
			htmlType,
			"<!doctype html><h1>Catalog</h1><p>No products</p>",
		],
		[
			"/monitor/frontend/broken",
			200,
			htmlType,
			"<!doctype html><title>Broken frontend</title><h1>Storefront broken</h1><script>throw Error('fixture frontend failure')</script>",
		],
		["/monitor/checkout", 503, textType, "Checkout unavailable"],
	] as const;
	for (const [path, status, contentType, body] of cases) {
		const result = await read(fixture.url, path);
		assert.equal(result.status, status, path);
		assert.equal(result.contentType, contentType, path);
		assert.equal(result.cache, "no-store", path);
		assert.equal(result.body, body, path);
	}
});

test("serves valid, invalid and semantically wrong JSON scenarios", async (t) => {
	const fixture = await storefront(0);
	t.after(() => fixture.close());
	const valid = await read(fixture.url, "/monitor/product");
	assert.equal(valid.status, 200);
	assert.equal(valid.contentType, jsonType);
	assert.equal(valid.cache, "no-store");
	assert.equal(valid.body, productBody);
	assert.deepEqual(JSON.parse(valid.body), {
		price: 10,
		currency: "USD",
		stock: true,
	});

	const invalid = await read(fixture.url, "/monitor/invalid-json");
	assert.equal(invalid.status, 200);
	assert.equal(invalid.contentType, jsonType);
	assert.equal(invalid.body, '{"price":');
	assert.throws(() => JSON.parse(invalid.body));

	const missing = await read(fixture.url, "/monitor/missing-property");
	assert.equal(missing.status, 200);
	const missingBody = JSON.parse(missing.body);
	assert.deepEqual(missingBody, { currency: "USD", stock: true });
	assert.equal("price" in missingBody, false);

	const wrongPrice = await read(fixture.url, "/monitor/wrong-price");
	assert.equal(wrongPrice.status, 200);
	const wrongBody = JSON.parse(wrongPrice.body);
	assert.deepEqual(wrongBody, { price: 12, currency: "USD", stock: true });

	const soldOut = await read(fixture.url, "/monitor/sold-out");
	assert.equal(soldOut.status, 200);
	const soldBody = JSON.parse(soldOut.body);
	assert.deepEqual(soldBody, { price: 10, currency: "USD", stock: false });

	const brokenApi = await read(fixture.url, "/monitor/api/broken");
	assert.equal(brokenApi.status, 500);
	assert.equal(brokenApi.contentType, jsonType);
	assert.deepEqual(JSON.parse(brokenApi.body), {
		error: "api unavailable",
	});
});

test("pairs healthy and faulty APIs and frontends independently", async (t) => {
	const fixture = await storefront(0);
	t.after(() => fixture.close());
	const healthyApi = await read(fixture.url, "/monitor/product");
	const brokenFrontend = await read(fixture.url, "/monitor/frontend/broken");
	assert.equal(healthyApi.status, 200);
	assert.equal(healthyApi.body, productBody);
	assert.equal(brokenFrontend.status, 200);
	assert.match(
		brokenFrontend.body,
		/throw Error\('fixture frontend failure'\)/,
	);
	const brokenApi = await read(fixture.url, "/monitor/api/broken");
	const healthyFrontend = await read(fixture.url, "/monitor/ok");
	assert.equal(brokenApi.status, 500);
	assert.equal(healthyFrontend.status, 200);
	assert.match(healthyFrontend.body, /<h1>Healthy storefront<\/h1>/);
});

test("redirects /monitor/redirect to the product fixture", async (t) => {
	const fixture = await storefront(0);
	t.after(() => fixture.close());
	const redirect = await read(fixture.url, "/monitor/redirect");
	assert.equal(redirect.status, 302);
	assert.equal(redirect.location, "/monitor/product");
	assert.equal(redirect.cache, "no-store");
	const followed = await fetch(`${fixture.url}/monitor/redirect`);
	assert.equal(followed.status, 200);
	assert.equal(followed.redirected, true);
	assert.equal(new URL(followed.url).pathname, "/monitor/product");
	assert.equal(await followed.text(), productBody);
});

test("simulates a slow response and a timeout", async (t) => {
	const fixture = await storefront(0);
	t.after(() => fixture.close());
	const slowStarted = Date.now();
	const slow = await read(fixture.url, "/monitor/slow");
	const slowElapsed = Date.now() - slowStarted;
	assert.equal(slow.status, 200);
	assert.equal(slow.contentType, jsonType);
	assert.equal(slow.body, productBody);
	assert.ok(slowElapsed >= 250, `slow fixture returned after ${slowElapsed}ms`);
	assert.ok(slowElapsed < 5000, `slow fixture took ${slowElapsed}ms`);

	const timeoutStarted = Date.now();
	await assert.rejects(
		fetch(`${fixture.url}/monitor/timeout`, {
			signal: AbortSignal.timeout(100),
		}),
		aborted,
	);
	assert.ok(Date.now() - timeoutStarted < 5000);
});

test("simulates intermittent failures and recovery", async (t) => {
	const fixture = await storefront(0);
	t.after(() => fixture.close());
	const first = await read(fixture.url, "/monitor/flaky");
	assert.equal(first.status, 500);
	assert.equal(first.contentType, textType);
	assert.equal(first.body, "Intermittent failure");
	const second = await read(fixture.url, "/monitor/flaky");
	assert.equal(second.status, 200);
	assert.equal(second.contentType, jsonType);
	assert.equal(second.body, productBody);
	const third = await read(fixture.url, "/monitor/flaky");
	assert.equal(third.status, 500);
	assert.equal(third.body, "Intermittent failure");

	const down = await read(fixture.url, "/monitor/recovery");
	assert.equal(down.status, 500);
	assert.equal(down.body, "Unavailable");
	fixture.recovered = true;
	const up = await read(fixture.url, "/monitor/recovery");
	assert.equal(up.status, 200);
	assert.equal(up.contentType, jsonType);
	assert.equal(up.body, productBody);
});

test("gates monitor routes to NODE_ENV=test and keeps loopback origin", async (t) => {
	const fixture = await storefront(0);
	t.after(() => fixture.close());
	assert.match(fixture.url, /^http:\/\/127\.0\.0\.1:\d+$/);
	environment.NODE_ENV = "production";
	try {
		const product = await read(fixture.url, "/monitor/product");
		assert.equal(product.status, 200);
		assert.equal(product.contentType, htmlType);
		assert.equal(
			product.body,
			"<!doctype html><title>Test store</title>Not found",
		);
		const timeout = await read(fixture.url, "/monitor/timeout");
		assert.equal(timeout.status, 200);
		assert.equal(
			timeout.body,
			"<!doctype html><title>Test store</title>Not found",
		);
	} finally {
		environment.NODE_ENV = "test";
	}
	const enabled = await read(fixture.url, "/monitor/product");
	assert.equal(enabled.status, 200);
	assert.equal(enabled.contentType, jsonType);
	assert.equal(enabled.body, productBody);
});

test("close rejects pending timeout requests and stops serving", async () => {
	const fixture = await storefront(0);
	assert.match(fixture.url, /^http:\/\/127\.0\.0\.1:\d+$/);
	try {
		const pending = fetch(`${fixture.url}/monitor/timeout`);
		pending.catch(() => {});
		await delay(50);
		fixture.close();
		await assert.rejects(pending);
		await delay(50);
		await assert.rejects(fetch(`${fixture.url}/monitor/ok`));
	} finally {
		fixture.close();
	}
});

test("preserves existing storefront routes, modes, token and defaults", async (t) => {
	const fixture = await storefront(0);
	t.after(() => fixture.close());
	assert.match(fixture.url, /^http:\/\/127\.0\.0\.1:\d+$/);
	assert.equal(storeUrl, "http://127.0.0.1:4319");

	const favicon = await fetch(`${fixture.url}/favicon.ico`);
	assert.equal(favicon.status, 204);
	assert.equal(await favicon.text(), "");
	assert.equal(
		(await read(fixture.url, "/.well-known/crp.txt")).body,
		"",
	);
	fixture.token = "verify-token";
	assert.equal(
		(await read(fixture.url, "/.well-known/crp.txt")).body,
		"verify-token",
	);

	const pages = [
		[
			"/",
			"<!doctype html><title>Test store</title><h1>Catalog</h1><a href=\"/product\">Backpack</a>",
		],
		[
			"/product",
			"<!doctype html><title>Test store</title><h1>Backpack</h1><p>In stock</p><button onclick=\"sessionStorage.cart=1;location.href='/cart'\">Add to cart</button>",
		],
		[
			"/cart",
			"<!doctype html><title>Test store</title><h1>Cart</h1><div></div><script>if(sessionStorage.cart)document.querySelector(\"div\").innerHTML='Backpack × 1 <a href=\"/checkout\">Checkout</a>'</script>",
		],
		[
			"/checkout",
			"<!doctype html><title>Test store</title><h1>Test checkout</h1><label>Delivery address<input></label><button onclick=\"location.href='/complete'\">Test order</button>",
		],
		["/complete", "<!doctype html><title>Test store</title>Test complete"],
	] as const;
	for (const [path, body] of pages) {
		const page = await read(fixture.url, path);
		assert.equal(page.status, 200, path);
		assert.equal(page.contentType, htmlType, path);
		assert.equal(page.cache, "no-store", path);
		assert.equal(page.body, body, path);
	}

	const runtime = await read(fixture.url, "/runtime/2");
	assert.equal(runtime.status, 200);
	assert.equal(
		runtime.body,
		'<!doctype html><body><script>setTimeout(() => document.body.textContent = "Ready", 1250)</script></body>',
	);

	fixture.mode = "missing";
	assert.equal(
		(await read(fixture.url, "/")).body,
		"<!doctype html><title>Test store</title><h1>Catalog</h1>",
	);
	fixture.mode = "renamed";
	assert.match((await read(fixture.url, "/")).body, /Rucksack/);
	fixture.mode = "sold";
	assert.equal(
		(await read(fixture.url, "/product")).body,
		"<!doctype html><title>Test store</title><h1>Backpack</h1>Sold out",
	);
	fixture.mode = "js";
	assert.equal(
		(await read(fixture.url, "/")).body,
		"<!doctype html><title>Test store</title><script>throw Error('fixture')</script><h1>Catalog</h1><a href=\"/product\">Backpack</a>",
	);
	fixture.mode = "checkout";
	const checkoutFailure = await read(fixture.url, "/checkout");
	assert.equal(checkoutFailure.status, 500);
	assert.equal(checkoutFailure.body, "Checkout failed");
	fixture.mode = "500";
	const unavailable = await read(fixture.url, "/");
	assert.equal(unavailable.status, 500);
	assert.equal(unavailable.body, "Unavailable");

	fixture.mode = "slow";
	const slowStarted = Date.now();
	await assert.rejects(
		fetch(`${fixture.url}/`, { signal: AbortSignal.timeout(100) }),
		aborted,
	);
	assert.ok(Date.now() - slowStarted < 5000);
	fixture.mode = "ok";
});
