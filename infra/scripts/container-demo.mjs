import { readFile } from "node:fs/promises";
import { storefront } from "../../tests/store.ts";

const role = process.argv[2];
if (
	process.env.NODE_ENV !== "test" ||
	process.env.CRP_TEST_STORE !== "1" ||
	!["api", "worker"].includes(role)
)
	throw Error("This entry point is restricted to the local demo");

// Verification and execution share a challenge but have separate loopbacks.
const store = await storefront();
async function refresh() {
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
setInterval(refresh, 500).unref();
if (role === "worker") {
	process.once("SIGTERM", store.close);
	process.once("SIGINT", store.close);
	await import("../../apps/worker/main.ts");
} else {
	await import("../../apps/api/main.ts");
}
