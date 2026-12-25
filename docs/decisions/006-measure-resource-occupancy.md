# ADR 006 — Separate resource admission from commercial quotas

Experimental, local 1.1B only. Extends ADRs 003 and 005.

Four Chromium launches exhausted the browser container's 192 tasks even
though memory remained available. A worker's own process counters do not
describe that container. A client batch duration includes idle polling and
queue time and cannot identify either resource's service time.

Keep PostgreSQL as the authority for tenant and fleet limits. In the
disposable single-worker overlay, reserve locally before claiming and
sample the sidecar separately. Temporary pressure leaves work queued;
confirmed engine failures retain their normal infrastructure status. Keep
browser admission through process teardown. A local reservation does not
coordinate independent workers. Do not enable this mode on a shared sidecar.

Retain cold browsers for customer traffic. Local context reuse saved launch
time but retained process memory and did not establish equivalent isolation.
Require a dedicated steady-state comparison before changing the default.
Keep projections hypothetical until actual occupancy and prices are available.
Rollback: remove experimental overlay settings, recreate the isolated pair
after drain, and use a single cold slot. No database migration is involved.
