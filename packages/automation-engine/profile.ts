import { AsyncLocalStorage } from "node:async_hooks";

type Clock = () => number;
type Times = Record<string, number>;
const current = new AsyncLocalStorage<{ times: Times; now: Clock }>();
const noop = () => {};

export function profile<T>(
	times: Times | undefined,
	run: () => T,
	now: Clock = () => performance.now(),
): T {
	return times ? current.run({ times, now }, run) : run();
}

// Inclusive totals by phase, not additive across nested phases.
export function span(name: string) {
	const scope = current.getStore();
	if (!scope) return noop;
	const { times, now } = scope;
	const start = now();
	return () => {
		times[name] = (times[name] ?? 0) + (now() - start);
	};
}
