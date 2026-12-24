# Worker protocol v1

`packages/contracts/execution.ts` defines the local boundary, not a network API. `apps/worker/adapters.ts` binds it to the existing engine, storage driver and SQL policies. Add optional fields compatibly. A new major version requires dual readers and a drain before switching writers.

| Type | Boundary |
|---|---|
| `ExecutionJob` | Version 1, BROWSER, run ID, attempt ordinal and validated transient payload. Resolve only referenced secrets immediately before execution. Never serialize this in traces or queue metadata. |
| `ExecutionEngine` / `ExecutionResult` | Execute with cancellation signal, return matching identity and result. Reject unsupported protocol/engine and mismatched responses. HTTP, API and HYBRID are reserved names, not runnable implementations. |
| `WorkerCapabilities` | UUID per process, v1, region if set, supported engines, local capacity and occupancy. Each busy slot owns at most one running claim. Fleet and tenant limits may lower actual admission. |
| `ArtifactStorage` | Private UUID objects through existing filesystem or S3 driver. Byte length and attempt remain in PostgreSQL. |
| `UsageRecorder` | Receives the caller's transaction. A fenced attempt updates usage and terminal state together. Do not invoke outside the locked persistence path. |
| `SchedulingPolicy` / `QuotaPolicy` | Dispatch bounded intents and forecast tenant demand. Forecast is not a reservation. Admission enforces locked [budgets](quotas.md). |

The worker retains lease tokens, SQL credentials and object access. Chromium receives only isolated browser configuration, authorized page content and intentional journey input. Do not expose a DevTools port or put database, auth, object-store or provider credentials into Chromium environment variables. `apps/worker/loop.ts:tick` is a compatibility test helper; operational roles must call the individual primitives.

With the application environment set, run `node --import tsx apps/worker/fleet.ts` as an operator for a single JSON snapshot. `free` is healthy local capacity minus the larger of advertised occupancy and live claims per worker, **not** a guarantee of quota or global headroom. `occupied` counts RUNNING rows including detached owners pending recovery. `disconnected` counts non-ready or stale execution records until cleanup. Last success timestamps identify stalled roles. Claim rate is starts in the last minute, p95 acquisition uses the last 15 minutes. Keep the output private.
