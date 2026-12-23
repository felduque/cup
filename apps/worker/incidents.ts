type State = {
	status: "SUSPECT" | "OPEN" | "RECOVERING" | "RESOLVED" | "DISMISSED";
	cause: string;
	occurrences: number;
	successes: number;
};
export function transition(
	old: State | undefined,
	cause: string | null,
	failures: number,
	recoveries: number,
): State {
	if (cause) {
		const active = old?.status === "OPEN" || old?.status === "RECOVERING";
		const occurrences =
			old && (old.cause === cause || active) ? old.occurrences + 1 : 1;
		return {
			cause,
			occurrences,
			successes: 0,
			status: active || occurrences >= failures ? "OPEN" : "SUSPECT",
		};
	}
	if (!old || old.status === "SUSPECT")
		return {
			status: "DISMISSED",
			cause: old?.cause ?? "",
			occurrences: old?.occurrences ?? 0,
			successes: 0,
		};
	const successes = old.successes + 1;
	return {
		...old,
		successes,
		status: successes >= recoveries ? "RESOLVED" : "RECOVERING",
	};
}
