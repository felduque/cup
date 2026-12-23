# MVP 01 · local acceptance report

**Decision: the native and Docker checkout scenarios passed. Do not deploy.** A separate legacy-dispatch regression fails. No production network, service or reverse proxy was changed.

## Architecture and tradeoffs

Next 16 / React 19 exports a static client with 24 hash routes. Express and Better Auth use the same origin. A PostgreSQL-backed scheduler, leased worker, private evidence store, incident transaction and delivery outbox support Playwright outside HTTP. The [stack decision](../decisions/001-stack.md) favors fewer services on a small host; [database](../architecture/database.md) and [engine](../architecture/automation-engine.md) detail boundaries and tradeoffs. Browser setup is independent of the web framework.

## Reproduce

Use [the README](../../README.md) with Node 24+, a clean non-root workspace and free loopback ports. Run `pnpm build`, then `pnpm e2e` without the demo running. No seed login or universal password exists. The UI test registers `visual@example.test` with a fresh disposable password; the manual demo requires a new account. `.local` contains private test data and must not be shared.

## Scenario evidence

| Acceptance item | Observed evidence |
|---|---|
| ✓ Register, create workspace, register staging store | `tests/e2e.ts` uses browser form controls and session cookies. |
| ✓ Verify store, add test channel | Challenge is read from the UI, served by the test store and checked through the API. Local SMTP is configured through the console. |
| ✓ Build seven steps visually | Navigate, click product, check stock, add to cart, check quantity, checkout, locate delivery field. No order submitted. |
| ✓ Run manually and schedule every five minutes | The saved five-minute frequency, revision and seven successful results are asserted in `tests/acceptance.ts`. |
| ✓ Inject failure and attribute the failed step | The storefront removes the product link. The second stable step ID matches the failure. Authorized PNG is fetched and its signature checked. |
| ✓ Confirm incident, send notification | No visible incident after one failure, one open after two, one OPEN mail received. |
| ✓ Recover automatically | The link returns. One success moves to RECOVERING; two resolve the same incident. A second mail contains RECOVERED. |
| ✓ History, evidence, dashboard | Four incident events, five runs, 60% success, 50% scheduled availability and 100% measured coverage for this fixture. The UI loads the screenshot, timeline and dashboard. |

The UI test advances **only the persisted due timestamp** to avoid a 20-minute wait and calls the actual worker tick. Separate integration coverage starts and kills an OS worker process, ages its lease in test SQL, restarts it and verifies infrastructure classification followed by a successful new run.

## Checks and limitations

- Production Next export, strict typecheck and lint of authored source passed. 47 engine, contract, editor and transition tests; 3 integration tests; one browser acceptance test. Initial REDs included missing modules and the loopback primary policy. The initial post-build check flagged generated bundles and a benchmark typing error, both corrected. The dev launcher started twice in disposable storage with readiness 200 and clean shutdown.
- [Local benchmark](../testing/benchmarks.md): 27 paths across three passes, single and dual concurrency. These are engine measurements, not capacity guarantees. Worker RSS is sampled separately by heartbeat.
- No validation of external DNS TXT records, Telegram, S3, authenticated production SMTP, Caddy, backups, rollback or sustained five-minute cadence. No claim of browser crash injection, full mobile/locale accessibility validation or exact real-world availability. No external credentials used.
- Docker follow-up: two Compose regressions passed (49 component tests overall). Both deployment models built on Linux/arm64, Docker 29.10.2 and Compose 5.8.1. A disposable PostgreSQL 18 container accepted a non-admin application login and retained data across restart. The first browser probe failed at `sys_chroot`; adding only `SYS_CHROOT` to the browser fixed startup without disabling the sandbox. Docker inspection confirmed network `none`, user `1000:1000`, read-only root and no privileged mode.
- `tests/docker-flow.ts` passed on the separate acceptance stack: real API, worker IPC, seven-step Chromium path, private PNG retrieval, two failed and three successful runs, automatic incident opening/recovery and two SMTP deliveries. After restart PostgreSQL still reported five executions, two artifacts and two sent deliveries. An independent production-mode rehearsal applied migrations twice, confirmed all four services healthy and checked browser IPC without fixtures. The `.env.example` write was denied; the variables are documented in the [runbook](../deployment/production.md).
- Remaining debt: production isolation checks, per-tenant abuse controls, skipped-slot accounting, historical pagination beyond the capped incident/delivery windows, multiple simultaneous causes per journey, longer resource soak, external delivery fault injection and object-store cleanup reconciliation. No claim of exactly-once external notification.
- Recommendation: resolve the deployment and security gates, repeat tests on an isolated Linux staging host, measure the full stack and verify restore before adding any future product scope. No AI features, commerce transactions or billing are included.

## Independent verification

An isolated pass exercised 18 UI views, tenant boundaries, private-address checks, schedule claims, usage limits, retention, retries, SMTP and database restart. It identified two important defects: an external password-reset destination could receive a token, and the UI/API accepted unsupported role names or invalid scroll values. Both were reproduced. Root-only authentication redirects and shared definition checks now reject those inputs. Five targeted tests passed after correction, followed by a fresh build and 51 passing tests.

Operational limitations: raising a workspace's minimum frequency can suspend existing faster schedules without changing their active badge. Expired verification also prevents dispatch. Check challenge age, scheduled times and worker skip logs, not just the dashboard count. There is no dedicated warning banner for these conditions yet. Changing an existing journey's associated store is rejected as not found; create a separate journey instead.

### Open blocker: invalid stored definition

The independent recheck confirmed both the role/scroll save guard and the reset redirect fix. It also found a new failure when previously persisted data does not meet the stricter validation. `node_modules/.bin/tsx --test tests/legacy-dispatch.ts` **fails** in an isolated database. This is a separate negative test in addition to the 51 passing tests above. `packages/database/queue.ts` throws a validation error; `apps/worker/loop.ts` handles domain problems but rethrows that error, rolling back the due-time advance. The oldest invalid revision can therefore block other journeys. No real stored revision was changed in the probe. Required follow-up: isolate invalid jobs without editing history, report a configuration failure and demonstrate that the healthy schedule continues.
