# Scheduling and coverage

PostgreSQL owns the UTC cursor. A save spreads the initial instant over the interval using the journey ID. `dispatch()` processes up to `SCHEDULE_BATCH` (default 25, 1–1,000), one short transaction per due journey. It takes unlocked workspace, store, journey and schedule rows in least-recently-served tenant order. When all eligible rows are locked a poll may return early. Fairness is best effort, not a strict latency guarantee.

`(journey_id,intended_at)` identifies one occurrence. The transaction records intent, attempts admission and advances by an integral number of intervals from the previous cursor, not from processing time. After downtime, one MISSED range stores the oldest instant, count and cadence. Only the newest due slot can run. Count `slot_count`, not rows. Paused/archived monitors are not selected. A changed schedule starts a new cursor.

| Decision | Stored outcome |
|---|---|
| Invalid historical definition | INVALID_CONFIGURATION, quarantine revision; a valid save resets quarantine |
| Period budget or waiting queue full | QUOTA_EXCEEDED or CAPACITY_EXCEEDED |
| Unverified navigation origin, maintenance window, already live | VERIFICATION_EXPIRED, MAINTENANCE, OVERLAP |
| Other policy refusal | SKIPPED |
| Admitted | Linked execution is authoritative for queued/running/terminal status |

Unexpected database errors abort the transaction; polling retries the unchanged cursor. No fabricated measurements before migration. Preview/manual requests never create occurrences. Store availability excludes missing samples and infrastructure failures. Coverage includes missed and denied slots in its denominator. Missing data is unknown, never 100%. See [execution lifecycle](execution-lifecycle.md) and [budgets](quotas.md).

Intent preserves the requested revision number even when a partial restore left that version missing. Only admitted executions require the version foreign key. Coverage follows intended times (including pending checks), independent of execution status filters. Compact gaps are clipped to the selected window.

Retention defaults: 14 days for failed evidence, 3 for successful evidence and 90 for execution history. Keep S3 private; stream only authorized, unexpired objects. Use an orphan sweep and bucket lifecycle as storage and SQL are not a single transaction.

Rank candidate IDs once per batch, interleaving tenant queues. The list is advisory: concurrent schedulers lock and recheck each due row before writing. Cleanup processes at most 25 artifacts and 100 expired executions per cycle, excluding admissions in the current budget window. Monitor backlog; no automatic deletion policy for intent records is introduced here.
