# CI and manual validation workflows

Two focused workflows replace ad hoc validation commands:

- `.github/workflows/ci.yml` runs on every `push` and `pull_request` with
  `contents: read`, cancels superseded runs, uses a frozen pnpm install and
  runs the normal repository gates.
- `.github/workflows/validation.yml` runs only on `workflow_dispatch` and
  exposes exactly the seven S9 choices below. Both workflows invoke
  `infra/scripts/validate-ci.sh` so the command definitions have one owner.

No remote workflow run was executed while authoring these files. Local
verification uses `node --test tests/ci-validation.test.mjs`,
`sh -n infra/scripts/validate-ci.sh` and YAML parsing with the tools available
on the checkout host. Docker/runtime commands are documented and wired but
were not run as part of this local contract check.

## D1 recovery and duplicate runs

At `ddaac11`, [push](https://github.com/felduque/cup/actions/runs/52890051659)
and [PR](https://github.com/felduque/cup/actions/runs/52890051682) both failed
the same integration assertion, not the workflow setup. For acquisition
times 12, 20, 20 and 30 ms, continuous P95 interpolates between 20 and 30
at rank 0.95 × 3. The mathematical result is 28.5. Binary64 arithmetic can
produce rank 2.8499999999999996 and 28.499999999999996 ms, one representable
step below 28.5. The literal 28.5 itself is exactly representable.

PostgreSQL [returns double precision](https://www.postgresql.org/docs/18/functions-aggregate.html)
for this aggregate; the API and JavaScript assertion consume a Number.
The macOS arm64 fixture used PostgreSQL 18.7. The lock pins embedded-postgres
18.7.0-beta.19; the Linux logs establish the received value, not which
instruction, compiler or server build caused the last-bit difference.
The defect was comparing an interpolated result by identity. No database
or production rounding change is needed.

The test helper allows eight machine epsilons scaled by the larger magnitude
or one, covering a few rounding steps in rank and interpolation (about
5.1e-14 ms at 28.5). It rejects non-finite values, distinguishes null from
zero and does not apply to counts, discrete ranks, single-sample identity
or intentionally rounded prices.

**Before and after D1:** retain both triggers for the first hosted recovery.
Push checks the branch head; PR checks the proposed integration. Their
different refs explain why cancellation does not deduplicate them. Once
both pass and required checks are confirmed, prefer PR checks for development
and restrict push to `main` and integration branches. Do not remove the
only checks for branches without PRs without an explicit policy decision.
Keep the existing pnpm cache, frozen install, stale-run cancellation and
manual-only expensive gates. No hosted pass is inferred from local tests.

## Normal CI gate

At `539f98a`, [push](https://github.com/felduque/cup/actions/runs/53096029242)
and [PR](https://github.com/felduque/cup/actions/runs/53096035129) passed the
monitoring percentile and all 55 integration entries, then failed before
the first checkout page opened: the cached headless shell reported
`No usable sandbox!` on Ubuntu 24.04.

For `tests/e2e.ts` only, the Linux `ci` workflow now selects Playwright's
`chrome` channel. The [runner image](https://github.com/actions/runner-images/blob/ubuntu24/20261129.29/images/ubuntu/Ubuntu2404-Readme.md)
includes Chrome stable, whose installed path is covered by
[Ubuntu's Chrome profile](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md).
The version follows the image and is logged on launch. A missing browser or
unavailable sandbox fails the test. Local and manual checkout runs retain
the pinned Playwright browser. Both paths require `chromiumSandbox: true`;
no host policy, worker settings, triggers or test scenarios change.

The normal job installs Node 24 and pnpm 10.34.10, installs dependencies with
`pnpm install --frozen-lockfile`, installs the pinned Playwright Chromium
shell, validates the workflow contract, and runs:

1. `npm run lint`
2. `npm run typecheck`
3. `npm test` (`tests/*.test.ts`)
4. `node --test tests/*.test.mjs`
5. `npm run build`
6. `npm run integration` (including `tests/evidence.ts` when present in the
   integration script)
7. `npm run test:tls`
8. `tests/e2e.ts` as the essential browser E2E

The web export is built before browser E2E, and all commands use
`CRP_TEST_PG_PORT=55489` to avoid the default local port. Normal CI never runs
`docker-smoke`, `runtime-load`, `runtime-growth`, `sustained-load` or
`database-growth`.

## Manual choices

Run the manual workflow from the Actions `workflow_dispatch` form and choose
one mode. Every choice also runs the deterministic workflow contract first.

| Mode | CPU | RAM | Disk | Minutes |
| --- | ---: | ---: | ---: | ---: |
| `docker-smoke` | 2–4 cores | 2–3 GiB | 6 GiB+ | 10–20 |
| `integration` | 2 cores | 2 GiB | 2–3 GiB | 5–10 |
| `multimotor-e2e` | 2–4 cores | 2–3 GiB | 2 GiB | 5–10 |
| `concurrency` | 4 cores | 4 GiB | 8–10 GiB | 25–40 |
| `sustained-load` | 4 cores | 4 GiB | 10 GiB | 80–100 |
| `database-growth` | 2 cores | 2–3 GiB | 10–12 GiB | 5–15 |
| `full-validation` | 4 cores | 5–6 GiB | 12 GiB | 180–240 |

The estimates are planning envelopes for a GitHub-hosted `ubuntu-24.04`
runner (4 vCPU, 16 GiB RAM, roughly 14 GiB free disk), not measured remote
durations. The runtime stack itself peaks around 830 MiB in the documented
local soak, but image builds, Chromium, Node, PostgreSQL and disposable
archives add headroom. Check free disk before long modes; `runtime-load` and
`runtime-growth` stop on their own disk guards. `database-growth` can stop
before 500k/1M rows when the runner has insufficient space, and that partial
coverage must be recorded as such.

### Choice details

- `docker-smoke`: checks the merged Compose model in a clean archive,
  builds the Browser and demo targets without cache under unique project
  tags and uses `infra/runtime/local.sh` for migration, health checks,
  seven-step Browser smoke and isolation. The Playwright seccomp profile
  must pass `infra/scripts/prepare-browser.sh`. No shared stack is removed.
- `integration`: reuses `npm run integration`, the serialized integration
  script, including schema, multi-engine, accounting, worker resilience and
  background recovery tests.
- `multimotor-e2e`: builds the console and runs
  `tests/monitor-console.ts` and `tests/engine-e2e.ts` with
  `--test-concurrency=1`.
- `concurrency`: creates a fresh `git archive HEAD` runtime workspace,
  verifies the runtime `A1`, `B2` and `C2` matrix cells, samples each burst
  and reduces results with `infra/runtime/report.mjs`. Cells `D4` and `E3`
  are intentionally excluded because the recorded browser task limit makes
  them unsafe.
- `sustained-load`: runs the runtime A matrix under a continuous
  `sample.mjs soak 3620 15` sampler and `sample.mjs cooldown 60 10`.
  `CUP_SOAK_MINUTES=60` selects a continuous 60-minute run alternating
  capture and failure every eight seconds (at most 450 batches). Without
  it the local default remains 30 minutes every six seconds. The workflow
  is not evidence of a completed soak.
- `database-growth`: runs the isolated embedded-PostgreSQL growth harness
  with `CUP_GROWTH=isolated`, `CRP_TEST_PG_PORT=55489` and
  `--test-reporter=spec`. It does not use the Docker stack.
- `full-validation`: aggregates normal CI, multi-motor E2E, database growth,
  Docker migration health smoke, isolated runtime setup, the concurrency
  matrix, sustained load and controlled worker/browser crash recovery
  (`tests/runtime-load.ts crash 1` with matrix A).

## Isolation, security and artifacts

Both workflows request only `contents: read`, cancel superseded runs and set
`persist-credentials: false` on checkout. They use no production secrets, no
`pull_request_target`, no deployment environments and no SSH, registry push or
production credentials. Manual triggers accept only the closed choice list,
and every run uses local, disposable fixtures and loopback ports.

Only sanitized JSONL result files under `ci-results/` are uploaded, with
`retention-days: 7`. Host logs, `.local` keys, accounts, database dumps and
container logs are never part of the artifact. Runtime scratch archives live
outside the checkout in a `mktemp -d` directory; `local.sh stop` runs in the
exit trap, and a CI runner discards the temporary directory after the job.
The workflow does not modify `package.json` or application scripts.

## Local verification

```sh
node --test tests/ci-validation.test.mjs
sh -n infra/scripts/validate-ci.sh
sh infra/scripts/validate-ci.sh static
```

Use a fresh checkout for modes that create `.local/docker/keys`, and keep
Docker/runtime work on a disposable host or CI runner. The existing
`docs/testing/container-validation.md`, `runtime-benchmarks.md`,
`sustained-load.md`, `database-growth.md` and `engine-e2e.md` remain the
source for measured local evidence and known limits.
