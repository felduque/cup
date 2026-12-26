export function governor(mode: string, slots: number, fleet: number, options: object): {
	acquire(state: string): { reason: string; token?: undefined } | { token: string; reason: null };
	release(token: string): boolean;
	feedback(ms: number, pending: number | undefined, failed: boolean): void;
	snapshot(): {
		capacity: number;
		reserved: number;
		available: number;
		limiting: string | null;
		lastSample: Record<string, unknown> | null;
		lastDecision: Record<string, unknown> | null;
	};
};
