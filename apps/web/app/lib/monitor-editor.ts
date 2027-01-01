import {
	MonitorDefinition,
	Confirmations,
	networkFrequencies,
	type MonitorTask,
	type Confirmation,
} from "../../../../packages/contracts/monitor";
import { createDefinition, sealDefinition } from "./editor";
export {
	MonitorDefinition,
	Confirmations,
	networkFrequencies,
	type Confirmation,
};
export type V2 = Extract<MonitorDefinition, { version: 2 }>;
export type Leaf = Exclude<MonitorTask, { engine: "HYBRID" }>;
export const engines = ["BROWSER", "HTTP", "API", "HYBRID"] as const;

export function monitor(value: unknown) {
	const result = MonitorDefinition.safeParse(value);
	return result.success && result.data.version === 2 ? result.data : null;
}

export function newMonitor(engine: MonitorTask["engine"]): V2 {
	const task =
		engine === "BROWSER"
			? { engine, journey: sealDefinition(createDefinition()) }
			: engine === "HYBRID"
				? {
						engine,
						segments: ["HTTP", "API"].map((engine) => ({
							task: { engine, path: "/" },
						})),
					}
				: { engine, path: "/" };
	const definition = MonitorDefinition.parse({ version: 2, task });
	if (definition.version !== 2) throw Error("Invalid version");
	return definition;
}
export function newLeaf(engine: Leaf["engine"]): Leaf {
	const { task } = newMonitor(engine);
	if (task.engine === "HYBRID") throw Error("Nested hybrid");
	return task;
}
export function checkPath(path: string) {
	return path === ""
		? []
		: path
				.split(".")
				.map((part) => (/^(0|[1-9]\d*)$/.test(part) ? Number(part) : part));
}
export function parseStatuses(value: string) {
	const statuses = value.split(",").map((part) => {
		if (!/^\d{3}(-\d{3})?$/.test(part.trim()))
			throw Error("Invalid HTTP status");
		const [a, b] = part.trim().split("-").map(Number);
		return b === undefined ? a : [a, b];
	});
	const parsed = monitor({
		version: 2,
		task: { engine: "HTTP", path: "/", statuses },
	});
	if (parsed?.task.engine !== "HTTP") throw Error("Invalid HTTP status");
	return parsed.task.statuses;
}
