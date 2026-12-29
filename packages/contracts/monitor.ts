import { z } from "zod";
import type { EngineKind } from "./execution.ts";
import { Definition } from "./index.ts";

const text = z.string().min(1).max(256);
const scalar = z.union([text, z.number(), z.boolean(), z.null()]);
const path = z
	.array(z.union([z.string().min(1).max(64), z.int().min(0).max(9999)]))
	.max(12);
const check = z.discriminatedUnion("op", [
	z.strictObject({ path, op: z.enum(["exists", "absent", "nonNull"]) }),
	z.strictObject({ path, op: z.enum(["eq", "ne"]), value: scalar }),
	z.strictObject({ path, op: z.enum(["gt", "lt"]), value: z.number() }),
	z.strictObject({
		path,
		op: z.literal("length"),
		value: z.int().nonnegative(),
	}),
	z.strictObject({
		path,
		op: z.literal("in"),
		value: z.array(scalar).min(1).max(20),
	}),
	z.strictObject({
		path,
		op: z.literal("type"),
		value: z.enum(["string", "number", "boolean", "array", "object", "null"]),
	}),
]);

const status = z.int().min(100).max(599);
const header = z
	.string()
	.min(1)
	.max(256)
	.regex(/^[\x20-\x7e]+$/);
const bytes = z.int().min(0).max(1_048_576);
const request = {
	method: z.enum(["GET", "HEAD"]).default("GET"),
	// The verified store supplies the origin; query parameters are separate.
	path: z
		.string()
		.max(1024)
		.regex(/^\/(?!\/)[a-zA-Z0-9._~/%-]*$/),
	query: z
		.array(
			z.strictObject({
				name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/),
				value: text,
			}),
		)
		.max(16)
		.default([]),
	headers: z
		.strictObject({
			accept: header.optional(),
			"accept-language": header.optional(),
		})
		.default({}),
	redirects: z.int().min(0).max(5).default(0),
	statuses: z
		.array(
			z.union([
				status,
				z.tuple([status, status]).refine(([min, max]) => min <= max),
			]),
		)
		.min(1)
		.max(16)
		.default([[200, 299]]),
	contentType: header.optional(),
	expectedHeaders: z
		.array(
			z.strictObject({
				name: z.enum([
					"content-type",
					"content-language",
					"cache-control",
					"x-content-type-options",
				]),
				value: header,
			}),
		)
		.max(8)
		.default([]),
	maxResponseMs: z.int().positive().max(120000).optional(),
	minTlsDays: z.int().min(0).max(365).optional(),
};

const http = z
	.strictObject({
		engine: z.literal("HTTP"),
		...request,
		contains: z.array(text).max(12).default([]),
		excludes: z.array(text).max(12).default([]),
		html: z.boolean().default(false),
		minBytes: bytes.default(0),
		maxBytes: bytes.default(1_048_576),
	})
	.refine(
		(t) =>
			t.minBytes <= t.maxBytes &&
			(t.method === "GET" ||
				!(t.contains.length || t.excludes.length || t.html || t.minBytes)),
	);

const api = z
	.strictObject({
		engine: z.literal("API"),
		...request,
		auth: z
			.strictObject({
				kind: z.enum(["bearer", "x-api-key"]),
				secretId: z.uuid(),
			})
			.optional(),
		checks: z.array(check).max(32).default([]),
	})
	.refine((t) => t.method === "GET" || !t.checks.length);

const browser = z.strictObject({
	engine: z.literal("BROWSER"),
	journey: Definition,
});
const segment = z.strictObject({
	enabled: z.boolean().default(true),
	timeoutMs: z.int().min(1000).max(120000).optional(),
	task: z.discriminatedUnion("engine", [http, api, browser]),
	when: z.enum(["ALWAYS", "ON_SUCCESS", "ON_FAILURE"]).default("ALWAYS"),
	onFailure: z.enum(["STOP", "WARN"]).default("STOP"),
});
const hybrid = z
	.strictObject({
		engine: z.literal("HYBRID"),
		segments: z.array(segment).min(2).max(12),
	})
	.refine(
		(t) =>
			t.segments.find((s) => s.enabled)?.when === "ALWAYS" &&
			new Set(t.segments.filter((s) => s.enabled).map((s) => s.task.engine))
				.size > 1,
	);

export const MonitorDefinition = z.discriminatedUnion("version", [
	Definition,
	z.strictObject({
		version: z.literal(2),
		task: z.discriminatedUnion("engine", [http, api, browser, hybrid]),
		timeoutMs: z.int().min(1000).max(120000).default(45000),
		retries: z.int().min(0).max(3).default(0),
		evidence: z.boolean().default(false),
	}),
]);
export type MonitorDefinition = z.infer<typeof MonitorDefinition>;
export type MonitorTask = Extract<MonitorDefinition, { version: 2 }>["task"];
export type NetworkTask = Extract<MonitorTask, { engine: "HTTP" | "API" }>;
export const Confirmations = z
	.array(
		z
			.strictObject({
				target: z.uuid().transform((id) => id.toLowerCase()),
				when: z.enum([
					"ON_SUCCESS",
					"ON_FAILURE",
					"ON_TIMEOUT",
					"ON_ASSERTION_FAILED",
					"ON_HTTP_STATUS",
					"ON_RESPONSE_TIME_EXCEEDED",
				]),
				status: status.optional(),
				cooldown: z.int().min(60).max(86400).default(300),
				maxDepth: z.int().min(1).max(3).default(1),
			})
			.refine(
				(r) => (r.when === "ON_HTTP_STATUS") === (r.status !== undefined),
			),
	)
	.max(3)
	.refine((rules) => new Set(rules.map((r) => r.target)).size === rules.length);
export type Confirmation = z.infer<typeof Confirmations>[number];
export const networkFrequencies = [1, 2, 5, 10, 15, 30, 60, 360, 720, 1440];

export function tasksOf(d: MonitorDefinition) {
	if (d.version === 1) return [{ engine: "BROWSER" as const, journey: d }];
	return d.task.engine === "HYBRID"
		? d.task.segments.map((s) => s.task)
		: [d.task];
}

export function browserSteps(d: MonitorDefinition) {
	return tasksOf(d).flatMap((t) =>
		t.engine === "BROWSER" ? t.journey.steps : [],
	);
}

export function resolveEngine<T>(
	definition: MonitorDefinition,
	registry: Record<EngineKind, T>,
): T {
	return registry[
		definition.version === 1 ? "BROWSER" : definition.task.engine
	];
}
