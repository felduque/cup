// A closing browser still consumes capacity. Transfer its reservation to at
// most one successor, and only after the old process has actually stopped.
export function admissionGate(limit) {
	let available = limit;
	const closing = new Set();
	return {
		async acquire() {
			if (available > 0) {
				available--;
				return true;
			}
			const [pending] = closing;
			if (!pending) return false;
			closing.delete(pending);
			return pending;
		},
		async release(stopped) {
			const pending = stopped.then(
				() => true,
				() => false,
			);
			closing.add(pending);
			const confirmed = await pending;
			if (closing.delete(pending) && confirmed) available++;
			return confirmed;
		},
	};
}
