# Execution engine selection

`packages/contracts/monitor.ts` validates immutable revisions saved through
the journey routes. HTTP and API use the same admission, occurrence, lease,
attempt and completion transactions as Browser. See [ADR 007](../decisions/007-versioned-monitor-tasks.md).

Drain all old processes before applying `004.sql` with `pnpm migrate`. Older
readers reject the new ledger. Roll back using a matching database snapshot
and binaries, not by editing migration history. Existing v1 rows remain Browser.

`HTTP_SLOTS` and `API_SLOTS` set per-process counts (1–8, default 1).
`HTTP_CONCURRENCY` and `API_CONCURRENCY` cap each fleet lane (1–256, default 1).
Use identical fleet limits across replicas. Each lane observes tenant and store
limits independently. Shared logical run and queue budgets still apply.
Network requests reserve the maximum redirects and retries and settle using
actual hops. They consume no Browser time. API secrets are created by passing
`storeId` to the existing secrets route; they require a verified HTTPS origin,
are encrypted with the workspace and origin as context and cannot be used
as Browser secrets. Existing unbound Browser secrets cannot authenticate APIs.

### Hybrid and conditional runs (migration 005)

Drain old claimants before migration. A Hybrid coordinator uses its own lane
(`HYBRID_SLOTS` and `HYBRID_CONCURRENCY`, both default 1). Each enabled leaf
borrows the corresponding fleet and local slot only during its segment.
Waiting counts against both deadlines. `STOP` skips subsequent segments;
`WARN` retains failed evidence and allows `ON_FAILURE` handling. Preview
`until` is a one-based segment number. Attempts store ordered segment results,
not bodies or credentials. The logical run owns all usage and retries.

`confirmations` on a journey revision is an array of up to three distinct
workspace targets. Each rule has `target`, `when`, `cooldown` (seconds,
60–86400) and `maxDepth` (1–3, default 1). Use `ON_SUCCESS`, `ON_FAILURE`,
`ON_TIMEOUT`, `ON_ASSERTION_FAILED`, `ON_HTTP_STATUS` (include `status`),
or `ON_RESPONSE_TIME_EXCEEDED` (configure `maxResponseMs` on the probe).
Graph edits serialize per workspace. Final non-preview outcomes can enqueue
active monitors through normal admission, at most once per root and target,
up to six descendants in five minutes. A mismatch does not rewrite the
parent. Read `related`, `usage` and `attempts` from the run detail route.

| Definition | Registry entry | Scope |
| --- | --- | --- |
| v1 `steps` | BROWSER | Existing validation and defaults |
| v2 Browser task | BROWSER | A nested v1 journey |
| v2 HTTP task | HTTP | A relative path on the verified store |
| v2 API task | API | HTTP request plus declarative JSON assertions |
| v2 hybrid task | HYBRID | 2–12 ordered segments, at least two engines |

Example: `{"version":2,"task":{"engine":"API","path":"/product","checks":[{"path":["price"],"op":"gt","value":0}]}}`.

The outer timeout bounds an attempt. Segments do not grant additional retries
or extend the deadline. A valid shape does not establish destination ownership
or permission to read a secret. Those checks must occur before execution.
