import type { Job, Result } from "./index.ts";

export type EngineKind = "BROWSER" | "HTTP" | "API" | "HYBRID";
export type WorkerCapabilities = {
	protocol: 1;
	instance: string;
	region?: string;
	engines: readonly EngineKind[];
	capacity: number;
	occupied: number;
};

// Local, transient messages: the payload can contain resolved journey secrets.
export type ExecutionJob = {
	version: 1;
	engine: "BROWSER";
	runId: string;
	attempt: number;
	payload: Job;
};
export type ExecutionResult = {
	version: 1;
	runId: string;
	attempt: number;
	result: Result;
};
export interface ExecutionEngine {
	version: 1;
	execute(job: ExecutionJob, signal: AbortSignal): Promise<ExecutionResult>;
}
export interface ArtifactStorage {
	version: 1;
	put(id: string, png: Buffer): Promise<unknown>;
	get(id: string): Promise<Buffer>;
	remove(id: string): Promise<unknown>;
}
export interface UsageRecorder<Session> {
	version: 1;
	record(
		session: Session,
		usage: {
			runId: string;
			attempt: number;
			browserMs: number;
			bytes: number;
			captures: number;
		},
	): Promise<void>;
}
export interface SchedulingPolicy {
	version: 1;
	dispatch(limit?: number): Promise<number>;
}
export interface QuotaPolicy<Session> {
	version: 1;
	forecast(
		session: Session,
		workspace: string,
	): Promise<{
		periodHours: number;
		runs: number;
		estimatedMs: number;
		warning: boolean;
	}>;
}
