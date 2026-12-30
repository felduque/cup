# Draft PR #6 — Hybrid monitoring, conditional execution and evidence controls

Local review text only. Base: `test/mvp-1.1a-runtime-validation`. Head:
`feat/mvp-1.1c-hybrid-monitoring`. Continue the existing draft, not a new
deployment or merge request. The recorded base `d5624ac` has the same tree
as merge base `a086fa4`. The previous remote draft head was `a1f77ef`.

## Product change

Check availability and product contracts without launching Chromium. Run
the full shopping path only when required. Inspect a single execution,
its segment outcomes, costs and related confirmations in English or Spanish.
The [visual guide](../testing/console-review.md) uses only local fixtures.

- HTTP and API: pinned authorized destinations, bounded GET/HEAD and
  redirect checks. API assertions are typed; credentials are scoped to the
  destination. No production checkout, arbitrary script or response archive.
- Browser: retain v1 definitions, immutable revisions and one isolated
  Chromium slot by default. No pool or adaptive concurrency.
- Hybrid: sequential leaf tasks under one execution with per-segment
  capacity, deadlines and usage. A confirmation uses explicit causal IDs,
  deduplication, cooldown and graph bounds. Conflicting evidence does not
  overwrite the original failure or trigger duplicate delivery.
- Reuse Express, Next.js, the scheduler, worker roles, direct SQL and
  PostgreSQL transactional admission, leases and fencing. No new service.

## Migration and compatibility

1. Back up PostgreSQL and evidence storage consistently. Confirm restoration
   on disposable resources. Drain writers and stop admission.
2. Run the explicit application migrator once (`npm run migrate`) in the
   intended isolated environment. It checks the ledger under an advisory
   lock and applies missing versions in order: `001` → `002` → `003` →
   `004` (lanes, billing, scoped secrets) → `005` (conditional relationships,
   segment slots and indexes). Never run an old worker against v2 jobs.
3. Require schema readiness before serving traffic. Verify Browser history,
   scoped probes, scheduled execution and reconciliation with controlled
   fixtures. C6 adds no new database migration.

See [evidence policy](../testing/evidence-governance.md). Disabled evidence
blocks explicit steps as well as automatic failure capture, including old
v1 `false` revisions on future runs. The v1 default stays enabled and the
v2 default stays disabled. Run responses redact credential handles. Stored
definitions and historical artifacts are not retroactively changed.

## Evidence for review

- [Acceptance and test totals](mvp-01-1c-acceptance.md) and
  [12 process cases](../testing/engine-e2e.md). New coverage checks real
  PNG generation, authorization, retention, disk and usage records.
- [Engine comparison](../testing/engine-benchmark.md): ten HTTP checks
  avoided ten Browser launches for the same status check. Five completed
  Hybrid checkouts still required five launches.
- [Database profile](../testing/dashboard-profile.md): 30 warm calls per
  scale. At 500k, P50 452 ms, P95 707 ms. The experimental 300 ms target
  is not met. No approximate percentile or production SQL change.
- [CI contract](../testing/ci-validation.md): normal checks separated from
  seven manual choices. No remote workflow run or deployment requested.

## Review order and risks

This draft exceeds the normal review budget. Review by coherent commit
groups under its existing size exception, not as a single undifferentiated
diff. The following are review boundaries, not new branches or PRs.

1. Schema and network prerequisites through `f90e045`, then `803c425`.
2. Hybrid and confirmation `f80749e`, accounting `2357ffd`.
3. Console `0d58f5c`, process acceptance `6b690f8` and baseline `a1f77ef`.
4. Privacy `6187ac3`, profiling `4439152`, manual CI `01b994a`,
   console verification `7676148`, inherited vetoes `a084199` and
   artifact metadata outage handling `6247e59`. Final regression: 220/220.

Watch for retry overcharging, stale claims, cross-workspace evidence
access, empty selectors, schema skew and high-volume dashboard latency.
Check the operational gates in the acceptance report before enabling
any staging pilot. Local test results are not native review receipts.

## Rollback

Disable capture on all workers first if privacy is in question. Pause
admission, drain or cancel outstanding jobs, reconcile reservations and
preserve an audit copy. For a UI-only regression, restore a compatible
console while retaining the v2 reader. For incompatible runtime/schema
changes restore the matching database and artifact backup to an isolated
target, verify migration ledger, tenant history and object references, then
switch the complete compatible release together. Reconcile runs since
the snapshot before resuming. Do not drop columns or replay notifications
blindly. No rollback or restore of a real environment is authorized here.

## Reviewer checklist

- [ ] Inspect `004`/`005`, readiness and backup/restore evidence.
- [ ] Verify tenant, destination, secret and evidence boundaries.
- [ ] Check capacity, causal limits, retries, cancellation and one usage row.
- [ ] Walk through all builders, history, incident and recovery screenshots.
- [ ] Check final test totals, infrastructure limits and dashboard diagnostics.
- [ ] Confirm CI permissions, disposal, timeouts and manual-only expensive jobs.
- [ ] Keep Draft until independent review and operational gates are resolved.
