import { createServer } from "node:http";
import { once } from "node:events";
export const storeUrl = "http://127.0.0.1:4319";
export async function storefront() {
	const state = { mode: "ok", token: "" };
	const server = createServer(async (req, res) => {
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
		res.setHeader("Content-Type", "text/html; charset=utf-8");
		const fixture = path?.match(/^\/runtime\/(2|10|30)$/);
		if (fixture && process.env.NODE_ENV === "test") {
			const ms = Number(fixture[1]) * 1000 - 750;
			res.end(
				`<!doctype html><body><script>setTimeout(() => document.body.textContent = "Ready", ${ms})</script></body>`,
			);
			return;
		}
		if (state.mode === "slow") await new Promise((r) => setTimeout(r, 8000));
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
	server.listen(4319, "127.0.0.1");
	await once(server, "listening");
	return Object.assign(state, {
		close: () => {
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
