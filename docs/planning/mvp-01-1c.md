# CUP 1.1C — local development plan

Start from `a086fa4`. Local approval does not clear staging or production.
Keep one Browser worker and slot, isolated Chromium per run, pool and adaptive
concurrency off. No external traffic, purchases, messages, push or merge.

## Delivery and exit checks

1. **Schema prerequisite.** Share the migration list between the controlled
   migrator and a read-only process gate. Exercise empty, populated, pending
   003, repeated, incompatible, failed and repaired databases. Check API traffic,
   readiness and each worker role before dispatch.
2. **Versioned monitors.** Keep journey identity and immutable Browser versions.
   Add discriminated definitions and engine lookup, not parallel schedulers.
   Verify round trips, old snapshots, manual and scheduled runs and RBAC.
3. **Network engines.** Share pinned, authorized GET/HEAD transport. Defer POST:
   no verified staging-only policy. Bound headers, redirects, decoded bytes,
   assertions and wall time. Test JSON operators, TLS and destination checks,
   scoped secret references, cancellation and redacted results on local fixtures.
4. **Hybrid and confirmation.** Coordinate sequential segments under one run,
   leasing Browser only when needed. Bound derived checks by tenant, ancestry,
   depth, count, deadline, budget, deduplication and cooldown. Test six predicates,
   conflicting evidence, recovery, maintenance and notification deduplication.
5. **Capacity and accounting.** Partition admission by engine and tenant while
   preserving transaction locks and occurrence coverage. Verify fairness,
   retries, worker recovery, reconciliation and no duplicate segment charges.
   Model 100/75/50/25/10% Browser mixes with independent cadences and triggers.
6. **Console.** Exercise bilingual accessible creation, validation, previews,
   activation, filters and segment timelines. Reuse dashboard facts; separate
   latency distributions. Check both themes and existing Browser editor.
7. **Evidence.** Run lint, typecheck, unit and standalone regression tests,
   serial integration, E2E, build and available Docker checks. Compare equivalent
   fixture coverage, process/DB resources, transfer, latency, throughput, failures
   and slot time. Report unavailable readings as unknown, not zero.
8. **Acceptance.** Record results, commits, limitations and independent review
   in `mvp-01-1c-acceptance.md`. Decide 1.1D and staging separately.

## Carry-over gates

Updated Docker build, real container matrix, 60-minute soak, million-run
growth, staging profile, real infrastructure prices and native review remain
open until evidenced. Do not substitute local smoke tests for these gates.
