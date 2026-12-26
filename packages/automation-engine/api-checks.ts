import type { NetworkTask } from "../contracts/monitor.ts";

type Checks = Extract<NetworkTask, { engine: "API" }>["checks"];
const missing = Symbol("missing");

function select(value: unknown, path: (string | number)[]): unknown {
	for (const key of path) {
		if (
			typeof value !== "object" ||
			value === null ||
			Array.isArray(value) !== (typeof key === "number") ||
			!Object.hasOwn(value, key)
		)
			return missing;
		value = (value as Record<string | number, unknown>)[key];
	}
	return value;
}

function matches(document: unknown, rule: Checks[number]) {
	const value = select(document, rule.path);
	if (rule.op === "absent") return value === missing;
	if (value === missing) return false;
	switch (rule.op) {
		case "exists":
			return true;
		case "nonNull":
			return value !== null;
		case "eq":
			return value === rule.value;
		case "ne":
			return value !== rule.value;
		case "gt":
			return typeof value === "number" && value > rule.value;
		case "lt":
			return typeof value === "number" && value < rule.value;
		case "length":
			return Array.isArray(value) && value.length === rule.value;
		case "in":
			return rule.value.some((choice) => value === choice);
		case "type": {
			const type =
				value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
			return type === rule.value;
		}
	}
}

// Body lifetime ends here. No response values or parser exceptions cross the boundary.
export function validateJson(body: Buffer, checks: Checks) {
	let document: unknown;
	try {
		document = JSON.parse(
			new TextDecoder("utf-8", { fatal: true }).decode(body),
		);
	} catch {
		return "API_RESPONSE";
	}
	return checks.every((rule) => matches(document, rule))
		? undefined
		: "API_CONTRACT";
}
