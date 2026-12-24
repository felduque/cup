# Execution resilience — local evidence

Run the integration files serially with a disposable PostgreSQL cluster and loopback storefront. Never point these tests at the demo or a shared database. They change clocks in rows, kill child processes, restart PostgreSQL and temporarily rename tables. The fixtures keep external notifications disabled. See [the plan](../planning/mvp-01-1a.md) for the acceptance groups.

## Probe index

The numbers below index the probes in this repository. A probe is not a pass until its test has run on the integrated revision.

| # | Failure or race | Observable invariant | Test under `tests/` |
|---:|---|---|---|
| 1 | Concurrent dispatch | Six admitted slots, 18 earlier missed intervals, no extra admissions on replay | execution.ts |
| 2 | Claim contention | Two global slots, two distinct tenants | execution.ts |
| 3 | Duplicate local poll | Six callers for the same worker slot get exactly one claim and no SQL error | execution.ts |
| 4 | Saturated execution processes | Two distinct owners running, third request waits | execution-resilience.ts |
| 5 | Lease expires before or during browser work | Expired claim cannot append attempts; reservation released | execution.ts |
| 6 | Last budget reservation | One admission, one 429; cancellation frees the estimate | execution.ts |
| 7 | Repeated completion | A second perform call cannot append an attempt | execution.ts |
| 8 | Invalid or missing revision | No invalid execution; healthy work progresses; corrected revision runs | legacy-dispatch.ts |
| 9 | Worker death | Kill a real child; recover the expired claim | background.ts |
| 10 | PostgreSQL restart | Both executors report fresh progress and process a later request | execution-resilience.ts |
| 11 | Delivery storage unavailable | Delivery fails while healthy checks without delivery intents finish | execution-resilience.ts |
| 12 | Evidence storage metadata unavailable | Cleanup fails while checks requiring no evidence finish | execution-resilience.ts |
| 13 | Delayed scheduling | Compact gaps preserve intended count and window boundaries | execution.ts, legacy-dispatch.ts |
| 14 | Maintenance, overlap, verification loss | Distinct reasons, no linked execution | execution.ts |
| 15 | Cancellation race | One queued cancellation wins; cancellation before browser start adds no attempt | execution-resilience.ts, execution.ts |
| 16 | No measurements or denied slots | Null when empty; measured fraction independent of status filters | integration.ts, legacy-dispatch.ts |
| 17 | Concurrent idempotency key and replay | Same ID even after completion; one new attempt | execution-resilience.ts |
| 18 | Usage overrun, retention and downstream effects | Actual time exceeds tiny estimate, bounded cleanup, incident and delivery checks | execution.ts, integration.ts |

## Limits

`execution-resilience.ts` also starts the scheduler, notification and retention entrypoints with only the required application secrets, waits for successful cycles, then verifies another three scheduled completions. SIGTERM must leave all five worker identities (two execution replicas plus the three auxiliary roles) stopped and API readiness at 503.

An expired lease fences database writes, not external actions already sent. An unavailable delivery table can still block finalization when an incident requires an outbox write; that transaction must not silently lose the notification. Likewise, missing artifact metadata cannot be ignored on a run with captures. These tests do not simulate a production network partition or prove provider-side exactly-once delivery.
