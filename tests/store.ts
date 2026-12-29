import { createServer } from "node:http";
import { once } from "node:events";

export const storeUrl = "http://127.0.0.1:4319";

const htmlType = "text/html; charset=utf-8";
const jsonType = "application/json; charset=utf-8";
const textType = "text/plain; charset=utf-8";
const productBody = JSON.stringify({ price: 10, currency: "USD", stock: true });

type FixtureReply = { status: number; contentType: string; body: string };

const monitorReplies: Record<string, FixtureReply> = {
	"/monitor/ok": {
		status: 200,
		contentType: htmlType,
		body: "<!doctype html><h1>Healthy storefront</h1><p>In stock</p>",
	},
	"/monitor/missing": { status: 404, contentType: textType, body: "Not found" },
	"/monitor/error": {
		status: 500,
		contentType: textType,
		body: "Internal error",
	},
	"/monitor/unexpected": {
		status: 200,
		contentType: htmlType,
		body: "<!doctype html><h1>Maintenance</h1><p>Unexpected content</p>",
	},
	"/monitor/product": { status: 200, contentType: jsonType, body: productBody },
	"/monitor/invalid-json": {
		status: 200,
		contentType: jsonType,
		body: '{"price":',
	},
	"/monitor/missing-property": {
		status: 200,
		contentType: jsonType,
		body: '{"currency":"USD","stock":true}',
	},
	"/monitor/wrong-price": {
		status: 200,
		contentType: jsonType,
		body: '{"price":12,"currency":"USD","stock":true}',
	},
	"/monitor/sold-out": {
		status: 200,
		contentType: jsonType,
		body: '{"price":10,"currency":"USD","stock":false}',
	},
	"/monitor/empty-catalog": {
		status: 200,
		contentType: htmlType,
		body: "<!doctype html><h1>Catalog</h1><p>No products</p>",
	},
	"/monitor/frontend/broken": {
		status: 200,
		contentType: htmlType,
		body: "<!doctype html><title>Broken frontend</title><h1>Storefront broken</h1><script>throw Error('fixture frontend failure')</script>",
	},
	"/monitor/api/broken": {
		status: 500,
		contentType: jsonType,
		body: '{"error":"api unavailable"}',
	},
	"/monitor/checkout": {
		status: 503,
		contentType: textType,
		body: "Checkout unavailable",
	},
};

export async function storefront(port = 4319) {
	const state = {
		mode: "ok",
		token: "",
		recovered: false,
		flakyRequests: 0,
		responseBytes: 0,
	};
	const timers = new Set<ReturnType<typeof setTimeout>>();
	const sleep = (ms: number) =>
		new Promise<void>((resolve) => {
			const timer = setTimeout(() => {
				timers.delete(timer);
				resolve();
			}, ms);
			timers.add(timer);
		});
	const server = createServer(async (req, res) => {
		// Measure fixture HTTP responses including headers, not client requests.
		const socket = req.socket;
		const before = socket.bytesWritten;
		res.once("finish", () => {
			state.responseBytes += socket.bytesWritten - before;
		});
		const path = req.url;
		res.setHeader("Cache-Control", "no-store");
		if (path === "/.well-known/crp.txt") {
			res.end(state.token);
			return;
		}
		if (path === "/favicon.ico") {
			res.writeHead(204).end();
			return;
		}
		res.setHeader("Content-Type", htmlType);
		const fixture = path?.match(/^\/runtime\/(2|10|30)$/);
		if (fixture && process.env.NODE_ENV === "test") {
			const ms = Number(fixture[1]) * 1000 - 750;
			res.end(
				`<!doctype html><body><script>setTimeout(() => document.body.textContent = "Ready", ${ms})</script></body>`,
			);
			return;
		}
		const monitorPath = path?.split("?")[0];
		if (
			process.env.NODE_ENV === "test" &&
			monitorPath?.startsWith("/monitor/")
		) {
			const reply = monitorReplies[monitorPath];
			if (reply) {
				res.setHeader("Content-Type", reply.contentType);
				res.writeHead(reply.status).end(reply.body);
				return;
			}
			if (monitorPath === "/monitor/redirect") {
				res.writeHead(302, { Location: "/monitor/product" }).end();
				return;
			}
			if (monitorPath === "/monitor/slow") {
				await sleep(300);
				if (!res.destroyed) {
					res.setHeader("Content-Type", jsonType);
					res.writeHead(200).end(productBody);
				}
				return;
			}
			if (monitorPath === "/monitor/timeout") {
				await sleep(30_000);
				if (!res.destroyed) {
					res.setHeader("Content-Type", jsonType);
					res.writeHead(200).end(productBody);
				}
				return;
			}
			if (monitorPath === "/monitor/flaky") {
				state.flakyRequests += 1;
				if (state.flakyRequests % 2 === 1) {
					res.setHeader("Content-Type", textType);
					res.writeHead(500).end("Intermittent failure");
				} else {
					res.setHeader("Content-Type", jsonType);
					res.writeHead(200).end(productBody);
				}
				return;
			}
			if (monitorPath === "/monitor/recovery") {
				if (state.recovered) {
					res.setHeader("Content-Type", jsonType);
					res.writeHead(200).end(productBody);
				} else {
					res.setHeader("Content-Type", textType);
					res.writeHead(500).end("Unavailable");
				}
				return;
			}
		}
		if (state.mode === "slow") await sleep(8000);
		if (state.mode === "500") {
			res.writeHead(500).end("Unavailable");
			return;
		}
		const pages: Record<string, string> = {
			"/": `<h1>Catalog</h1>${state.mode === "missing" ? "" : `<a href="/product">${state.mode === "renamed" ? "Rucksack" : "Backpack"}</a>`}`,
			"/product": `<h1>Backpack</h1>${state.mode === "sold" ? "Sold out" : "<p>In stock</p><button onclick=\"sessionStorage.cart=1;location.href='/cart'\">Add to cart</button>"}`,
			"/cart": `<h1>Cart</h1><div></div><script>if(sessionStorage.cart)document.querySelector("div").innerHTML='Backpack × 1 <a href="/checkout">Checkout</a>'</script>`,
			"/checkout": `<h1>Test checkout</h1><label>Delivery address<input></label><button onclick="location.href='/complete'">Test order</button>`,
			"/complete": "Test complete",
		};
		if (state.mode === "checkout" && path === "/checkout") {
			res.writeHead(500).end("Checkout failed");
			return;
		}
		res.end(
			`<!doctype html><title>Test store</title>${state.mode === "js" ? "<script>throw Error('fixture')</script>" : ""}${pages[path ?? "/"] ?? "Not found"}`,
		);
	});
	server.listen(port, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	const listening =
		typeof address === "object" && address ? address.port : port;
	return Object.assign(state, {
		url: `http://127.0.0.1:${listening}`,
		close: () => {
			for (const timer of timers) clearTimeout(timer);
			timers.clear();
			server.close();
			server.closeAllConnections();
		},
	});
}
export const steps = [
	{ id: "home", action: "navigate", value: "/" },
	{
		id: "product",
		action: "click",
		locator: { by: "role", value: "link", name: "Backpack" },
		timeoutMs: 1500,
	},
	{
		id: "stock",
		action: "visible",
		locator: { by: "text", value: "In stock" },
	},
	{
		id: "add",
		action: "click",
		locator: { by: "role", value: "button", name: "Add to cart" },
	},
	{
		id: "cart",
		action: "visible",
		locator: { by: "text", value: "Backpack × 1" },
	},
	{
		id: "checkout",
		action: "click",
		locator: { by: "role", value: "link", name: "Checkout" },
	},
	{
		id: "form",
		action: "visible",
		locator: { by: "label", value: "Delivery address" },
	},
];
