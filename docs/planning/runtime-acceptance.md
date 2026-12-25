# CUP 1.1A.1 — partial acceptance, pilot not cleared

The local runtime is functional. Do not treat this as production readiness or as approval to begin commercial features. The existing desktop engine ran eight isolated Compose services, including five independent application roles and sandboxed cold Chromium launches. The [plan](mvp-01-1a-runtime.md) records the base, environment and stop thresholds. No publication, deployment, VPS or Docker-global changes.

| Gate | Evidence | Decision |
|---|---|---|
| Container runtime and functional path | [Cached build, readiness, real scheduling, private PNG, dashboard and controlled delivery](../testing/container-validation.md) | Passed locally; uncached dependency build pending |
| Recovery | [Database and evidence restore](../testing/backup-restore-validation.md) | Passed on the same machine, including resumed scheduling |
| Reliability | [Two independently reproduced and corrected races](../testing/runtime-concurrency.md) | Focused probes passed; no general reliability guarantee |
| Load | [30-minute trace](../testing/soak-test.md), [concurrency matrix](../testing/runtime-benchmarks.md) | One slot sustained the offered rate. Two slots burst only. Four failed at the task ceiling; three deferred |
| Scheduling | [42 measurements](../testing/scheduler-runtime.md) | No repeatable 1k slowdown; investigate 5k separately |
| Database | [Growth and plans](../testing/database-growth.md) | Through 100k; larger histories disk gated |
| Economics | [Shared capacity model](../architecture/runtime-capacity.md) | Demand only; no host tariff or sustainable density established |
| Infrastructure | [Profile comparison](../operations/resource-profiles.md) | Not an Ubuntu or shared-VPS validation |

## Regression and review

Port-remapped local archive: 59 component, 10 integration and one visual E2E passed, plus 20 original calculator cases. The E2E required building the export and remapping the fixture URL in the TSX store form as well as TS files. The failing fleet contention case was reproduced before correction and rechecked after strengthening its assertion. Run `node --test tests/capacity.test.mjs tests/runtime-capacity.test.mjs tests/browser-handoff.test.mjs` separately: 25 passed including five new cases. Do not add the overlapping 13 focused Docker/handoff results to this count. Type checking, production web export and lint passed.

Independent verification exercised concurrent claim admission, teardown, slot limits and calculator results. It did not independently run the container stack. The authorized native review could not collect its three requested reviewer roles. No native approval or receipt exists.

## Before a pilot

1. Rebuild from the lockfile on an adequately provisioned clean local Linux engine. Validate actual host sandbox, network policy and reserved cgroup capacity.
2. Keep the pilot at one cold slot until a longer two-slot soak passes with task, CPU, RAM and queue headroom. Prevent unsupported admission at startup rather than raising the process limit blindly.
3. Profile aggregate dashboard queries and scheduler candidate ranking at larger histories. Separate browser launch, navigation and persistence timings before estimating any pooling benefit.
4. Exercise adverse delivery and retention interruptions, verify backup key custody, quantify recovery on an independent host, and repeat with representative evidence sizes. Obtain real host and storage prices before quoting costs.
