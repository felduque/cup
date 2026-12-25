# Execution lifecycle and recovery

`Journey → versions(journey,revision) → schedules → occurrences → executions → attempts(run,number)`. Steps remain ordered JSON on the attempt; artifacts use attempt number and step ID. `usage.run_id` is unique. Manual/preview requests skip schedule intent, with optional tenant-scoped UUID `Idempotency-Key` while history exists. The partial `one_live` index rules out overlapping runs of one journey.

Claim a numbered fleet slot with `FOR UPDATE SKIP LOCKED`, recheck availability, lock one eligible workspace, then re-read tenant and store capacity before moving QUEUED → RUNNING. Active partial unique indexes guard fleet slots and `(owner_id,owner_slot)`. Use identical `CONCURRENCY` (1–256, default 1) across replicas. Drain before changing it; a larger local value can otherwise expose additional slots. The per-store `slot_limit` defaults to one. Manual checks get one minute of priority within a workspace.

The UUID claim token is a fresh generation. Renew every second for 45 seconds using database time. Before a browser attempt check the claim and cancellation; commit only the expected attempt ordinal on a live claim. Recheck expiry after object I/O. The final transition, usage, incident update and delivery intents commit together. Actual provider delivery remains at least once in the presence of ambiguous acknowledgements. Objects and SQL cannot commit atomically; sweep orphaned private objects after a grace period. Upload inside the transaction remains a tenant contention risk.

Queued cancellation never starts a browser. Running cancellation aborts on renewal and is checked at persistence. Reconciliation locks up to 50 expired claims per pass and marks them INFRA_ERROR or CANCELLED rather than replaying a potentially irreversible action. Retries of eligible site failures share the original deadline and execution identity. No exactly-once guarantee for external actions.

## Migration and rollback

Duplicate polls for the same owner and local slot use a nonblocking transaction lock before selecting fleet capacity. The key combines a hash of the normalized owner UUID and the slot number. Collisions can defer a poll, not grant a claim. Active unique indexes remain authoritative.

Back up database, keys and private artifacts together. Stop scheduling and API writes, drain queued/running jobs and stop old workers. Apply the normal migration command twice against a disposable restored copy first; confirm versions 1 and 2, unchanged historical rows and 256 fleet slot keys. `002.sql` is additive; it does not synthesize historical occurrences. The migration lock 71000 remains; the old global claim lock 71001 is removed. Never mix worker protocols.

For binary rollback, stop writers and drain, restore prior images with expanded columns intact and original daily policy. The old binary cannot record coverage or enforce new budgets. Mark the rollback interval unknown; do not delete version 2 or reapply it. Use a tested point-in-time restore only if required and separately authorized. This is a procedure, not evidence of a production restore.
