# ADR 005 — Separate durable intent from capacity and observations

Accepted for 1.1A. Extends ADRs 002–004.

The old loop advanced from dispatch time, did not persist denials, and serialized claim decisions fleet-wide. Missing checks could produce apparent 100% coverage. A worker holding a slow browser also delayed alerting and scheduling.

Record one occurrence per current slot and one counted range per gap. Keep request-key dedupe and active-journey uniqueness. Use database slot locks and per-tenant serialization instead of one global advisory lock. Record reservations on executions and derive outstanding time from status and actual usage; no external queue or double-write. Reject stale attempts; expiry is not permission to replay.

The cost is extra indexed writes and contention within each tenant. Candidate ranking is batched; only locked, revalidated rows can advance. Admission can skip a busy tenant temporarily. Keep separate operational processes and one cold browser per occupied slot. Changing commercial quotas does not increase physical capacity. See [measurements](../testing/execution-benchmarks.md) and [rollback](../architecture/execution-lifecycle.md).
