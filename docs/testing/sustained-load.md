# Sustained validation — 60 minutes pending

The [previous run](soak-test.md) established only the offered 10/min for
30 minutes on one cold slot. Preserve that trace as a control. Two slots
remain a burst result, not a pilot recommendation.

Use an isolated project following [container validation](container-validation.md).
Check free disk and memory before starting, then sample the idle stack,
original short matrix and post-load idle periods. Do not co-run database
growth or scheduler tests. Compare staging and baseline separately. Reject
stale resource samples, PID limit events, OOM, queue stalls or unconfirmed
browser teardown before increasing load.

The original paced script is **not** an hour-long mixed fault test. A valid
hour must include intentional failure, timeout, slow checks, cancellation,
worker recovery, pressure, recycling, captures, persistence and local delivery.
Compare final worker claims, usage keys, reservations, incident counts,
live descendants, contexts, connections and pending jobs against the expected
outcomes. Two concatenated short reports are not proof of continuity.
