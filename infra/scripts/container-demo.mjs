import { readFile } from "node:fs/promises";

const role = process.argv[2];
const roles = ["api", "execution"];
if (
	process.env.NODE_ENV !== "test" ||
	process.env.CRP_TEST_STORE !== "1" ||
	!roles.includes(role)
)
	throw Error("This entry point is restricted to the local demo");

// Only the API (verification) and the execution role (browsing) need the single
// demo fixture; scheduler, notification and retention run the plain worker CLI.
const store =
	role === "api" || role === "execution"
		? await (await import("../../tests/store.ts")).storefront()
		: undefined;
async function refresh() {
	if (!store) return;
	for (const key of ["token", "mode"]) {
		store[key] = await readFile(`/demo/${key}`, "utf8")
			.then((value) => value.trim())
			.catch((error) => {
				if (error.code === "ENOENT") return "";
				throw error;
			});
	}
}
await refresh();
const sync = setInterval(refresh, 500);
sync.unref();
if (store)
	for (const signal of ["SIGTERM", "SIGINT"])
		process.once(signal, store.close);
if (role === "execution") await import("../../apps/worker/main.ts");
else await import("../../apps/api/main.ts");
