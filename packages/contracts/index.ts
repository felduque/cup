import { z } from "zod";

export const actions = [
	"navigate",
	"click",
	"fill",
	"select",
	"check",
	"uncheck",
	"press",
	"scroll",
	"wait",
	"condition",
	"text",
	"visible",
	"url",
	"attribute",
	"http",
	"screenshot",
] as const;
export const locators = [
	"role",
	"text",
	"label",
	"placeholder",
	"testId",
	"css",
] as const;
export const frequencies = [5, 15, 30, 60, 360, 720, 1440];
const id = z.string().regex(/^[\w-]{1,64}$/);
const short = z.string().trim().min(1).max(200);
const roles = new Set([
	"alert",
	"alertdialog",
	"application",
	"article",
	"banner",
	"blockquote",
	"button",
	"caption",
	"cell",
	"checkbox",
	"code",
	"columnheader",
	"combobox",
	"complementary",
	"contentinfo",
	"definition",
	"deletion",
	"dialog",
	"directory",
	"document",
	"emphasis",
	"feed",
	"figure",
	"form",
	"generic",
	"grid",
	"gridcell",
	"group",
	"heading",
	"img",
	"insertion",
	"link",
	"list",
	"listbox",
	"listitem",
	"log",
	"main",
	"marquee",
	"math",
	"meter",
	"menu",
	"menubar",
	"menuitem",
	"menuitemcheckbox",
	"menuitemradio",
	"navigation",
	"none",
	"note",
	"option",
	"paragraph",
	"presentation",
	"progressbar",
	"radio",
	"radiogroup",
	"region",
	"row",
	"rowgroup",
	"rowheader",
	"scrollbar",
	"search",
	"searchbox",
	"separator",
	"slider",
	"spinbutton",
	"status",
	"strong",
	"subscript",
	"superscript",
	"switch",
	"tab",
	"table",
	"tablist",
	"tabpanel",
	"term",
	"textbox",
	"time",
	"timer",
	"toolbar",
	"tooltip",
	"tree",
	"treegrid",
	"treeitem",
]);
export const Step = z
	.strictObject({
		id,
		action: z.enum(actions),
		enabled: z.boolean().default(true),
		locator: z
			.strictObject({
				by: z.enum(locators),
				value: short,
				name: short.optional(),
			})
			.optional(),
		value: z.string().max(512).optional(),
		attribute: short.optional(),
		secretId: z.uuid().optional(),
		timeoutMs: z.int().min(250).max(30000).default(6000),
	})
	.superRefine((s, ctx) => {
		const fail = (message: string) => ctx.addIssue({ code: "custom", message });
		if (s.locator?.by === "role" && !roles.has(s.locator.value))
			fail(
				"Use a role such as button or link. Enter the label under Accessible name.",
			);
		if (
			s.action === "scroll" &&
			s.value !== undefined &&
			(!/^-?\d+$/.test(s.value) || Math.abs(Number(s.value)) > 20000)
		)
			fail("Use a whole pixel count between -20000 and 20000");
		if (
			!["navigate", "screenshot", "url", "http", "scroll"].includes(s.action) &&
			!s.locator
		)
			fail("Select a target");
		if (
			[
				"navigate",
				"select",
				"press",
				"condition",
				"text",
				"url",
				"attribute",
				"http",
			].includes(s.action) &&
			!s.value
		)
			fail("Provide a value");
		if (s.action === "attribute" && !s.attribute) fail("Provide an attribute");
		if (s.action === "fill" ? !s.secretId || s.value !== undefined : s.secretId)
			fail("Fill requires a secret reference only");
		if (
			s.action === "navigate" &&
			(!/^(?:\/(?!\/)|https:\/\/)/.test(s.value ?? "") ||
				/[\\?#@\s]/.test(s.value ?? ""))
		)
			fail("Use a clean HTTPS URL or path");
		if (s.action === "http" && !/^[1-5]\d\d$/.test(s.value ?? ""))
			fail("Use an HTTP status");
		if (
			s.action === "press" &&
			!/^(Enter|Tab|Escape|Space|ArrowDown|ArrowUp)$/.test(s.value ?? "")
		)
			fail("Unsupported key");
	});
export const Definition = z
	.strictObject({
		version: z.literal(1),
		steps: z.array(Step).min(1).max(50),
		device: z.enum(["desktop", "mobile"]).default("desktop"),
		locale: z.enum(["en-US", "es-ES"]).default("en-US"),
		width: z.int().min(320).max(1920).optional(),
		height: z.int().min(320).max(1200).optional(),
		timeoutMs: z.int().min(1000).max(120000).default(45000),
		retries: z.int().min(0).max(3).default(0),
		evidence: z.boolean().default(true),
	})
	.refine(
		(d) =>
			new Set(d.steps.map((s) => s.id)).size === d.steps.length &&
			d.steps.find((s) => s.enabled)?.action === "navigate",
		"Unique IDs and an initial navigation required",
	);
export type Definition = z.infer<typeof Definition>;
export type Step = z.infer<typeof Step>;
export type Job = {
	definition: Definition;
	baseUrl: string;
	timezone: string;
	environment: "production" | "staging";
	origins: string[];
	assets: string[];
	secrets: Record<string, string>;
};
export type Failure =
	| "ELEMENT_NOT_FOUND"
	| "TIMEOUT"
	| "ASSERTION_FAILED"
	| "NAVIGATION_FAILED"
	| "HTTP_ERROR"
	| "NETWORK_ERROR"
	| "JAVASCRIPT_ERROR"
	| "BROWSER_CRASH"
	| "INVALID_CONFIGURATION"
	| "SECURITY_POLICY_VIOLATION"
	| "INFRASTRUCTURE_ERROR"
	| "CANCELLED";
export type Result = {
	browserAcquired?:boolean;
	status: "PASSED" | "FAILED" | "TIMED_OUT" | "INFRA_ERROR" | "CANCELLED";
	error?: Failure;
	message?: string;
	stepId?: string;
	steps: {
		id: string;
		durationMs: number;
		status: string;
		error?: Failure;
		url?: string;
		http?: number;
	}[];
	diagnostics: string[];
	shots: { stepId: string; png: Buffer }[];
};
