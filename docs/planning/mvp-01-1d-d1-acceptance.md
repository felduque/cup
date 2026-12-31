# D1 acceptance — CI recovery and dashboard integrity

**Hosted CI: unverified on the correction.** Both original jobs failed at
`ddaac11`. A green local run is not evidence of hosted recovery. The PR
remains a Draft; D1 authorizes neither publication nor work on D2.

## Failure and correction

[Push](https://github.com/felduque/cup/actions/runs/52890051659) and
[pull request](https://github.com/felduque/cup/actions/runs/52890051682)
each reported a single integration failure in `tests/monitoring.ts:267`:
`operational and consumption read models stay scoped and measurable`.
The returned value, `28.499999999999996`, differs from `28.5` by
`3.552713678800501e-15` ms. Both runs had already passed unit tests.

The four claim samples are 12, 20, 20 and 30 ms. Interpolating with
`20 + (0.95 * 3 - 2) * 10` reproduced the hosted result in JavaScript on
macOS arm64. The local PostgreSQL 18.7 integration fixture had passed with
28.5. The exact cause of the assertion failure is a strict numeric identity
check on an interpolated float8; the logs do not establish an architecture
defect or a particular compiler optimization.

`10d647e` adjusts only test comparisons. Both the interpolation and near-zero
tests failed with strict equality before the fix. Four comparison tests and
two PostgreSQL suites then passed. The audit covered scheduling P50/P95/P99,
claim P50/P95, claim throughput and the lag indicator. Exact checks remain
for integers, nulls, threshold decisions, fixed-price rounding, single-run
identities and nearest-rank samples. See [tolerance and CI trigger policy](../testing/ci-validation.md#d1-recovery-and-duplicate-runs).

## Dashboard checks

The original run-list predicate also selected the rate denominator. Open
incidents were counted from a maximum of 250 rows in both API and UI.
The dashboard showed all executions as measured and applied the browser
timezone to UTC bucket labels. A controlled browser probe showed 9 rather
than 3 measured runs and displayed January 1 UTC as December 31 in Los
Angeles. The dashboard and history also rendered two Refresh controls.

The compiled browser probe now reports 3 measurements, 4 workspace incidents,
one Refresh control, the workspace quota label and January 1 UTC. The run
list still shows previews and confirmations. Neither contributes a second
primary result; their actual resource usage remains visible. Status and
pagination affect only history. Store, journey and logical engine scope the
rates, monitoring and usage, not current inventory or workspace budgets.

The incident query separates scoped and workspace counts from the 250-row
list. OPEN and RECOVERING count even when opened before the window; resolved
intervals must overlap it. Engine attribution follows the first linked run.
The focused PostgreSQL run passed 13/13, including the controlled-clock API
suite. The dashboard stayed at 19 statements. On the same fixture, summed
statement time was 138.7 → 141.5 ms (+2.0%). The incident query rose from
0.076 to 1.764 ms. Exact counting costs more than taking a limited page. The
fixture does not establish performance for large incident histories.

See the [metric matrix](../architecture/metrics-semantics.md) and
[deterministic cases and SQL comparison](../testing/dashboard-consistency.md).

## Scheduling

The old checkbox controlled `active`, not the presence of a schedule.
`minutes = null` removes the schedule; `active` also controls eligibility
as a confirmation target. Manual enqueue checks the store but bypasses
the journey's automatic activation gate.

`666f6cb` replaces the checkbox with one state selector in both editors.
Manual has no recurring job; Scheduled requires a compatible cadence;
Paused preserves the cadence, if any. A legacy inactive monitor without
a cadence remains paused on save. Changing engine no longer silently
clears an incompatible frequency. Six state tests and four existing
editor tests passed. See [operator steps](../testing/monitor-console.md).

## Local regression

| Runner | 1.1C | D1 passed |
|---|---:|---:|
| TypeScript unit | 84 | 94 |
| JavaScript | 74 | 74 |
| PostgreSQL integration | 46 | 55 |
| TLS | 1 | 1 |
| Browser/process E2E | 15 | 15 |
| Total runner entries | 220 | 239 |

No baseline test was removed. The additions are four comparison tests,
six schedule tests and eight dashboard cases plus their enclosing test.
The evidence privacy suite ran in integration. Lint, typecheck, static web
build, seven CI contracts (also in the JS total) and shell syntax passed.

The first E2E run exposed two failures. Reopening the editor before the
overview refreshed could seed a stale revision. Both editors now invalidate
the cached overview after save. Separately, the initial schedule offset can
be just one second. Forcing it due during the manual tick reproduced 80%
coverage: the fixture generated an extra slot. The test now defers that
first deadline, asserts no coverage before any scheduled slot, and still
requires 100% after four scheduled checks. Rebuild, 15 E2E and 55 integration
entries passed on the first run after these corrections.

Independent probes covered invalid filters, occurrence revision changes,
recovering incidents and tenant isolation. The queue snapshot also counted
a future-dated queued row. A controlled clock reproduced depth 1 one
millisecond too early. Depth and oldest age now exclude that row until the
exact queue timestamp, without excluding older outstanding jobs.

The separate isolated growth archive was not run. It is not part of
`npm run integration`. Neither hosted CI, sustained load nor production
readiness follows from this local result. Keep D2 on hold pending the
hosted recovery check and separate authorization.

## Local change record

| Commit | Responsibility |
|---|---|
| `10d647e` | Portable numerical assertions and CI diagnosis |
| `666f6cb` | Explicit schedule states in both editors |
| `aa5cffa` | Metric and incident scopes, PostgreSQL regression and matrix |
| `5b8167e` | Revision invalidation and deterministic first schedule slot |
| `0fc70f7` | Bilingual dashboard, incident navigation and scope labels |

All ten local checks passed without retries on the final code. Independent
technical verification found no blocking issue. The separate native reviews
through `aa5cffa` and for `5b8167e` were authorized but could not collect
their required reviewer roles in this session. Neither has an approval receipt.
