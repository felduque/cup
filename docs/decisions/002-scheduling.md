# ADR 002 — Keep one transactional scheduling authority

Proposed for 1.1; extends [001](001-stack.md).

`apps/worker/loop.ts` couples due selection to long-running work. Claim decisions serialize under lock 71001. Neither is evidence that SQL itself has exhausted capacity.

Keep PostgreSQL as writer for schedule intent, idempotency, reservations and finalization. Split loops within the same codebase, then canary independent processes. Preserve the invariant that expiry is not permission to replay a stateful action. Reconcile missed slots by intended timestamp.

This keeps one recovery boundary at the cost of contention and WAL. Adding Redis immediately would introduce a second durability boundary; pg-boss would still share database resources. Revisit at [Q or WF](../architecture/scalability-roadmap.md) after contention and crash tests.
