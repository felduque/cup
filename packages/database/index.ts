import pg from "pg";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";
export type Tx = pg.PoolClient;
export function required(key: string) {
	return z.string().min(1).parse(process.env[key]);
}
export const origin = new URL(required("APP_URL")).origin;
export const fixture =
	process.env.NODE_ENV === "test" && process.env.CRP_TEST_STORE === "1"
		? "http://127.0.0.1:4319"
		: null;
if (process.env.NODE_ENV === "production" && !origin.startsWith("https://"))
	throw Error("Require HTTPS");
export const db = new pg.Pool({
	connectionString: required("DATABASE_URL"),
	max: 8,
	connectionTimeoutMillis: 5000,
	options:
		"-c timezone=UTC -c statement_timeout=15000 -c idle_in_transaction_session_timeout=30000",
});
db.on("error", () => console.error(JSON.stringify({ event: "db.disconnect" })));
export async function tx<T>(fn: (c: Tx) => Promise<T>) {
	const c = await db.connect();
	try {
		await c.query("BEGIN");
		const result = await fn(c);
		await c.query("COMMIT");
		return result;
	} catch (e) {
		await c.query("ROLLBACK").catch(() => {});
		throw e;
	} finally {
		c.release();
	}
}
export class Problem extends Error {
	constructor(
		public status: number,
		message: string,
	) {
		super(message);
	}
}
export function ensure(
	ok: unknown,
	status = 404,
	message = "Not found",
): asserts ok {
	if (!ok) throw new Problem(status, message);
}
function dataKey() {
	return Buffer.from(
		z
			.string()
			.regex(/^[a-f0-9]{64}$/i)
			.parse(required("DATA_KEY")),
		"hex",
	);
}
// Keyless roles never need plaintext. Keep fail-fast validation elsewhere.
const key = ["scheduler", "retention"].includes(process.env.CRP_ROLE ?? "")
	? null
	: dataKey();
export function seal(value: string, scope: string) {
	if (!key) throw Error("Role cannot seal values");
	const iv = randomBytes(12);
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	cipher.setAAD(Buffer.from(scope));
	const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
	return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}
export function open(value: string, scope: string) {
	if (!key) throw Error("Role cannot open values");
	const b = Buffer.from(value, "base64");
	const cipher = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
	cipher.setAAD(Buffer.from(scope));
	cipher.setAuthTag(b.subarray(12, 28));
	return Buffer.concat([
		cipher.update(b.subarray(28)),
		cipher.final(),
	]).toString("utf8");
}
