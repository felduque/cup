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

Updated Docker build, real container matrix, 60-minute soak,
staging profile, real infrastructure prices and native review remain
open until evidenced. Do not substitute local smoke tests for these gates.

## Functional closure traceability (baseline `f90e045`)

Rows name the integration point and required proof. A test target is not
evidence until a result is recorded. `COMPLETED` refers only to that row.

| Stage / requirement | Implementation and files | Tests | Status | Acceptance evidence |
| --- | --- | --- | --- | --- |
| C1 Schema compatibility | `packages/database/schema.ts`, `migrate.ts` | `tests/schema.ts` | COMPLETED | 003 admission and repair verified in 57fc68b |
| C1 HTTP/API creation, editing, pause, immutable history | `apps/api/catalog.ts`, `packages/contracts/monitor.ts` | `tests/multi-engine.ts`, `tests/monitor-console.ts` | COMPLETED | Real API save, pause, revision and readback plus visual creation and edit passed |
| C1 Manual and scheduled runs, retries, leases, cancellation | `packages/database/queue.ts`, `apps/worker/{scheduler,loop,runtime}.ts` | `tests/multi-engine.ts`, `tests/network-runtime.ts`, `tests/network-isolation.ts` | COMPLETED | Held Browser slot, zero Browser budget, no Playwright import; worker process retried API and cancelled HTTP |
| C1 Secrets, scope, network restrictions | `packages/automation-engine/{network,egress}.ts`, `packages/database/queue.ts` | E2E-09, `tests/network-{engine,isolation,tls}.ts` | COMPLETED | Separate tests for credential isolation, scoped bearer delivery over local TLS, certificate lifetime thresholds and redirect denial. Test routing only; no live store. |
| C1 Browser compatibility | `apps/worker/adapters.ts` | `tests/e2e.ts` | COMPLETED | Existing visual checkout, incident and recovery passed after integration |
| C2 Hybrid orchestration, segment state and results | `packages/contracts/monitor.ts`, `apps/worker/{execute-monitor,segment-capacity}.ts` | `tests/hybrid.ts`, `tests/hybrid-safety.ts` | COMPLETED | Real checkout, segment deadlines, disabled steps, WARN and capacity contention passed. Visual E2E tracked separately. |
| C2 Conditional execution, limits, replay and correlation | `apps/worker/confirm.ts`, `packages/database/005.sql`, `apps/api/catalog.ts` | `tests/hybrid.ts`, `tests/hybrid-safety.ts` | COMPLETED | Six predicates, graph edit race, cross-workspace rejection, retry and lease replay passed; independent S4/S12 verified. |
| C3 Per-engine reservations and usage | `apps/worker/execute-monitor.ts`, `packages/database/queue.ts`, `apps/api/monitoring.ts` | `tests/engine-accounting.ts`, `tests/accounting-*.ts` | COMPLETED | Independent concurrent admission, retry reconciliation, Hybrid totals and Browser acquisition checks passed |
| C3 FinOps mixed scenarios | `infra/scripts/engine-costs.mjs` | `tests/engine-costs.test.mjs` | COMPLETED | 006ca74, modeled not measured |
| C3 Incidents, recovery, notifications | `apps/worker/{confirm,incidents,alerts}.ts` | `tests/engine-accounting.ts`, `tests/accounting-incidents.ts` | COMPLETED | Explicit parent correlation, disagreement, recovery and maintenance tested. SMTP, Telegram and Discord queued only; no live sends. |
| C4 Four visual builders, previews, activation, editing | `apps/web/app/console/{journeys,journey-editor,monitor-builder}.tsx` | `tests/monitor-console.ts`, `tests/e2e.ts`, `tests/multi-engine.ts` | COMPLETED | Browser, HTTP, API and Hybrid created and run, two-segment preview, typed assertions and conditional edit passed; pause tested through API |
| C4 Filters, coverage, dashboard and timeline | `apps/api/monitoring.ts`, `apps/web/app/console/{monitoring,runs,shared}.tsx` | `tests/monitor-console.ts`, `tests/monitoring.ts` | COMPLETED | English and Spanish, mobile width, theme switch, engine filter and budget panel; [visual evidence](../testing/monitor-console.md) |
| C5 Fixtures | `tests/store.ts` | `tests/monitor-fixtures.test.ts` | COMPLETED | 67e1aca, 9 passed |
| C5 Integrated E2E and lightweight benchmark | `tests/engine-e2e.ts`, `tests/engine-benchmark.ts` | E2E-01–12, four-engine comparison | COMPLETED | [12 process scenarios](../testing/engine-e2e.md) and [55 measured runs](../testing/engine-benchmark.md); 5 expected failures |
| C5 Full regression | `tests/`, `package.json` | TypeScript, JavaScript, integration and visual E2E | COMPLETED | 83 + 67 + 28 + 15 passed, including one enclosing E2E test. Separate TLS test passed. Fleet assertions now distinguish total slots from Browser concurrency. |
| C6 Documentation and independent review | `docs/planning/mvp-01-1c-acceptance.md` | Final suite and review | COMPLETED | [Technical review](mvp-01-1c-acceptance.md#independent-technical-review) of 14 commits, 5 focused checks and typecheck passed; no product blocker |
| C6 Evidence policy | `packages/automation-engine/evidence.ts`, `apps/worker/execute-monitor.ts`, `packages/database/queue.ts` | `tests/evidence.ts`, `tests/engine.test.ts`, `tests/execution-resilience.ts` | COMPLETED | [Pre-generation veto and storage](../testing/evidence-governance.md): 15 original cases and two nested veto regressions passed. Scheduled runs survived missing artifact metadata. |
| C6 Privacy | `apps/api/server.ts`, `apps/worker/alerts.ts`, `packages/automation-engine/policy.ts` | `tests/network-isolation.ts`, `tests/engine-accounting.ts`, `tests/engine.test.ts` | COMPLETED | Credential reference projection, alert canary, exception and bearer redaction |
| C6 Product review | `tests/e2e.ts`, `tests/monitor-console.ts` | Desktop, mobile, English and Spanish | COMPLETED | [15 fixture views](../testing/console-review.md), including validation and empty state |
| C6 Query diagnosis | `tests/dashboard-profile.ts`, `tests/runtime-growth.ts` | 19 queries, 30 comparable samples per scale | COMPLETED | [500k P95 707.282 ms](../testing/dashboard-profile.md); experimental goal missed; no precision change |
| C6 CI preparation | `.github/workflows/`, `infra/scripts/validate-ci.sh` | `tests/ci-validation.test.mjs` | COMPLETED | Seven choice/contract tests passed. [Manual guide](../testing/ci-validation.md). No remote workflow execution. |
| C6 Reproducible local install | `pnpm-lock.yaml`, `apps/web` | Offline frozen install, webpack build, typecheck | COMPLETED | Fresh archive of `6b690f8`, 182 packages reused, no downloads, 3/3 pages |
| C6 Native review of previous slices | Review integration | Native receipt | BLOCKED | Prior STATUS failure and missing agents |
| C6 Growth | `tests/runtime-growth.ts` | 10k, 50k, 100k, 500k, 1M | COMPLETED | 186.57 s in isolated archive; 100 rows removed; [warm reads](mvp-01-1c-acceptance.md#postgresql-history) |
| C6 Compose | `compose.yaml`, `compose.demo.yaml` | `config -q` | COMPLETED | Base and merged demo both validated offline |
| C6 Docker base and Browser | `infra/docker/Dockerfile` | Anonymous ARM64 pull and uncached Browser target | COMPLETED | Node 24 Bookworm Slim downloaded; Browser built in 88 seconds |
| C6 Container runtime | `infra/docker/Dockerfile` | Cold app build, matrix, 60 min | DEFERRED_INFRASTRUCTURE | [Application build stopped at disk guard](mvp-01-1c-acceptance.md#docker-cold-browser-build-passed-application-build-blocked); no startup or soak claim |
