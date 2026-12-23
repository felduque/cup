# Scheduling and recovery

Store the next UTC instant in PostgreSQL. Frequencies are 5, 15, 30, 60, 360, 720 or 1440 minutes. Up to 20 seconds of initial jitter spreads saves. A live worker takes one due schedule using `SKIP LOCKED`, advances it from now and enqueues transactionally. Missed slots are coalesced rather than replayed. A workspace minimum pauses faster schedules. A partial unique index prevents simultaneous active rows for one journey.

Manual runs receive a one-minute priority advantage. Send an optional UUID `Idempotency-Key` on a run POST. One SQL advisory lock serializes short claim transactions across workers; concurrency is bounded globally and per workspace. Each process runs one browser job at a time. More replicas require separate isolated browser sockets. Daily run count and measured browser time limits gate new jobs. Parallel jobs may overshoot the time budget before accounting.

The claim token fences writes. The worker renews a 45-second lease and checks cancellation once per second. On expiry a different worker records an infrastructure failure rather than replaying a possibly irreversible step. The schedule survives. A cancelled queued run never launches. Configured retries use exponential delay inside the total budget; keep retries off for stateful flows without a cleanup policy.

Retention defaults: failed evidence 14 days, successful evidence 3 days, run history 90 days. Workers clean batches every minute. Object writes and SQL are not a distributed transaction: orphan checks and a bucket lifecycle policy are recommended. S3 must be private; the API streams objects after scope and expiry checks, without issuing public URLs.

Success = passed / measured runs. Observed availability uses scheduled samples only. Coverage is the fraction of terminal scheduled **executions** yielding a site measurement, not the fraction of all desired time slots. Skipped slots (e.g. quota or unverified domains) are logged but not counted. Missing samples return null. Preview, cancelled and infrastructure outcomes do not measure the store.
