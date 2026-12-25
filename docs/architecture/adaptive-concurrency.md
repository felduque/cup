# Adaptive concurrency: bounded, gradual and observable

The adaptive controller lives in `infra/scripts/resource-control.mjs` beside the [resource budget](resource-governance.md). It adjusts only the worker-local allowance between `minSlots` and `maxSlots`; admission is still computed synchronously from the latest sample. It never exceeds administrator limits, never adopts capacity the current sample cannot support, never cancels an active reservation, never touches quotas and never hides infrastructure problems.

## Quick path

1. Create one controller per worker with `configuredSlots`, `minSlots`, `maxSlots`, `initialSlots` and optional thresholds.
2. Call `observe(sample, nowMs)` on each sampling interval. Windows close when `nowMs − windowStartMs ≥ windowMs`.
3. Keep calling `acquire(sample, nowMs)` before claims. Reductions only change future admission; tokens already issued stay valid until `release(token)`.
4. Watch `snapshot().adaptiveSlots`, `lastDecision` and `window` for admin metrics.
5. To disable adaptation, switch `mode: "static"` (or stop consulting the controller); no persistence change is needed.

## Signals and thresholds

Each closed observation window aggregates every sample in that window. Pressure uses the maximum observed percentage/latency, the accumulated infrastructure error count and the maximum PID usage. Recovery requires the same signals to be complete and below the lower hysteresis thresholds.

| Signal | Pressure | Recovery | Sample field |
|---|---|---|---|
| CPU | `cpuPressurePct` (70) | `cpuRecoveryPct` (50) | `cpu.pressurePct` |
| Memory | `memoryPressurePct` (70) | `memoryRecoveryPct` (50) | `memory.pressurePct` |
| Process budget | `pidsPressurePct` (80) | `pidsRecoveryPct` (60) | `pids.current / pids.limit` |
| Acquisition latency | `acquireMs` (5000) | `acquireRecoveryMs` (2000) | `latency.acquireMs` |
| Infrastructure errors | window total `> infraErrors` (2) | window total `≤ infraErrors` | `errors.infrastructure` (increment since previous sample) |
| Pending work | — | must be `> 0` | `work.pending` |
| Healthy slots / configured slots | enforced by budget | enforced by budget | `slots.healthy`, config |

Recovery is blocked while any of `cpu.pressurePct`, `memory.pressurePct`, `pids`, `latency.acquireMs`, `errors.infrastructure` or `work.pending` is missing from any sample in the window. Missing metrics are therefore conservative: they never cause a false healthy signal and never add capacity. A window between pressure and recovery thresholds is neither pressured nor clean; both streaks reset and capacity does not move.

## Adaptive config fields

All fields are optional; defaults are shown. Ordering and ranges are validated on `createController`.

| Field | Default | Unit | Meaning |
|---|---|---|---|
| `adaptive.windowMs` | `30000` | ms > 0 | Observation window length. |
| `adaptive.cooldownMs` | `30000` | ms ≥ 0 | Minimum time between any two capacity changes. |
| `adaptive.recoveryMs` | `60000` | ms ≥ 0 | Minimum quiet time after a reduction before increasing again. |
| `adaptive.pressureWindows` | `1` | integer ≥ 1 | Consecutive pressured windows required before reducing. |
| `adaptive.recoveryWindows` | `3` | integer ≥ 1 | Consecutive clean windows required before increasing. |
| `adaptive.stepDown` | `1` | integer ≥ 1 | Slots removed per reduction, clamped to `minSlots`. |
| `adaptive.stepUp` | `1` | integer ≥ 1 | Slots added per recovery, clamped to `maxSlots` and the resource ceiling. |

Threshold fields and default values are in the table above; all percentages are 0–100 and `acquireRecoveryMs ≤ acquireMs`, recovery percentage ≤ pressure percentage.

## Window algorithm

1. On the first `observe`, start the window at `nowMs`. Subsequent `observe` calls accumulate signal maxima/totals and missing-signal flags.
2. When `nowMs − windowStartMs ≥ windowMs`, evaluate the completed window before starting a new one with the current sample.
3. If pressured: increment `pressureStreak`, reset `cleanStreak`. Reduce by `stepDown` only when `pressureStreak ≥ pressureWindows`, cooldown has elapsed and the allowance is above `minSlots`. Reduction resets the streak and records `lastReductionMs`.
4. If clean, complete and `work.pending > 0`: require `limit < maxSlots`, compute the resource ceiling from the window's last sample, and require that ceiling to exceed the current allowance. Increment `cleanStreak`; increase by `min(stepUp, ceiling − limit)` only when `cleanStreak ≥ recoveryWindows`, `cooldownMs` has elapsed since the last change and `recoveryMs` has elapsed since the last reduction.
5. Anything else resets streaks and leaves capacity unchanged.

`observe` returns `snapshot()`; `acquire` does not advance windows. `nowMs` must be a finite number or `acquire`/`observe` throws `RangeError`.

## Rules the controller guarantees

| Rule | How it is enforced |
|---|---|
| Never exceed admin limits | Validation requires `minSlots ≤ initialSlots ≤ maxSlots ≤ configuredSlots`; reductions clamp to `minSlots`, increases to `min(maxSlots, configuredSlots, resource ceiling)`. |
| Never add capacity without resources | Recovery reads the same budget formula as admission and refuses to raise the allowance above the current resource ceiling. |
| Never cancel active work | `release(token)` is the only removal; reductions leave existing tokens in place and admission rejects only new `acquire` calls. |
| Never ignore quotas | The controller has no database, quota or billing access; quota checks remain in the database admission path. |
| Never hide infrastructure errors | Infrastructure error counts feed pressure; the controller neither clears worker logs nor reports merchant failures. |
| Avoid constant changes | Observation windows, pressure/recovery streaks, separate hysteresis thresholds, `cooldownMs`, `recoveryMs` and step size limit movement. |
| Static fallback | `mode: "static"` fixes the allowance at `staticSlots` and ignores pressure windows. |

## Deterministic validation

The test suite simulates time with explicit `nowMs` values; no wall clock is read.

| Scenario | Expected |
|---|---|
| Memory-limited budget | Four reservations fit, fifth rejects `capacity_exhausted:memory`; release admits again. |
| CPU, PIDs, healthy slots and storage | Each limit binds independently with an observable reason. |
| Pending claims | Reservations count immediately, before work starts; observed running slots extend headroom without double counting. |
| Missing/invalid metrics | Reject conservatively with exact path; reserved stays unchanged. |
| Pressured window | Reduces after the configured window/streak; cooldown delays the next reduction; tokens remain until release. |
| Hysteresis band | Between pressure and recovery thresholds capacity stays unchanged. |
| Missing signal or no pending work | Recovery is withheld. |
| Clean windows | Gradual step-up until `maxSlots` or the resource ceiling. |
| Invalid config | Creation throws `ERR_RESOURCE_CONFIG`. |
| Snapshot isolation | Returned state is a detached copy; tokens are deterministic. |

## Limitations and hand-off

This module does not sample `/proc`, cgroups, Docker, PSI or host data and does not call `claim()`, `admissionGate`, the database or the browser. The parent owns effective-limit detection (Docker Desktop, native Linux and unavailable metrics differ), sampling cadence, token lifetime around claim/browser teardown, logging of reasons and admin metrics exposure. Keep `admissionGate`, database locks, fleet slots and quotas as they are; do not copy their state into this controller.

## S# evidence

- **S9:** configured slots and healthy slots, CPU/RAM/process budget/latency/infrastructure errors/pending work/acquisition wait; progressive reduction, gradual recovery, observation windows, hysteresis, cooldown, strict maxima, static fallback and conservative missing metrics; deterministic simulations; no cancellation or quota bypass.
- **S6:** shared budget formulas, margins, observable reasons and worker state.
- **S1–S3, S14–S17:** inputs for capacity/cost validation and the final report; no production, VPS, push or migration action.

## Verification and rollback

```sh
node --test tests/resource-control.test.mjs
node --test tests/browser-handoff.test.mjs
```

Rollback is configuration-only: set `mode: "static"` with the previously validated `staticSlots`, or stop calling `acquire` from the parent. No migration, schema edit or stored state is involved.
