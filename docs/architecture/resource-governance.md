# Resource governance: a pure admission budget, not a new authority

`infra/scripts/resource-control.mjs` is a pure, worker-local helper that decides whether one more execution reservation fits current CPU, memory, PID/task, storage and healthy-slot budgets. It performs no I/O, reads no clock, stores no database state and cancels nothing. The parent worker owns Linux/container sampling and wiring; PostgreSQL locks, tenant quotas, `CONCURRENCY`/`WORKER_SLOTS`, fleet slots and the sidecar `admissionGate` remain authoritative and unchanged.

## Quick path

**Closure decision: keep a single cold slot at 192 tasks.** The overlay
charges 84 tasks per new slot, not the standalone helper's default 24.
The historical idle sample was about 11 tasks (including the supervisor).
With a 10% reserve, `floor(192 × 0.90) = 172`: 20 tasks stay outside the
admission budget. `floor((172 − 11) / 84) = 1`. Two new slots would leave
only four tasks for that 11-task base, a seven-task shortfall.

| Cold starts | Base + charge | Minimum mathematical limit with reserve | Decision |
|---:|---:|---:|---|
| 1 | 95 | 106 | Keep 192; do not lower it |
| 2 | 179 | 199 | Not qualified |
| 4 | 347 | 386 | Not qualified |

The minima are **not deployment settings**. The historical [A/B/C/D
matrix](../testing/runtime-benchmarks.md) sampled peaks of 84/156/163/192
tasks for the whole sidecar. The 84 task allowance deliberately includes
base overhead again. These samples do not separate Linux supervisor,
launch, teardown, overlap, individual context threads or recovery spikes.
The controller re-evaluates current usage for *additional* claims, not
an immutable fleet ceiling. Set the administrative slot limit to one.
No new PID sweep ran; do not count the reserve as proven recovery capacity.
Leave adaptive mode and browser reuse disabled pending real pressure tests.

The isolated runtime overlay accepts `CUP_GOVERNOR=fixed` or `adaptive`
with one dedicated worker (matrix A or B only), plus `CUP_TIMINGS=1`.
The default `off` restores the original path. Recreate both browser and
worker together, never during active work. `CUP_RESOURCE_OPTIONS` is a JSON
object for the controller settings below. Runtime slot bounds come from
the worker, not that object. The wrapper uses 84 tasks, 192 MiB and
0.35 cores per cold launch as **experimental** allowances, not guarantees.
`fixed` pins the adaptive ceiling and floor together while retaining all
hard budgets. It does not use the library's unguarded static fallback.

The sidecar publishes cgroup counters to its private volume. Missing or
stale samples (>2.5 s), insufficient worker memory/task headroom or
severe CPU pressure defer claims. The local gate deliberately credits
no occupied tasks back to a potentially stale sample. It may underfill.
Worker tokens cover pending claims and execution; the separate browser gate
holds the process reservation through confirmed teardown. Do not enable on
shared sidecars. Linux cgroup v2 and the disposable overlay are required.

1. Sample each worker on a fixed interval and call `controller.observe(sample, nowMs)`.
2. Before claiming work, call `controller.acquire(sample, nowMs)`. Only claim when the result contains a `token`.
3. Keep the token while the claim is pending, while the browser runs, and until browser teardown is confirmed. Call `controller.release(token)` then; a failed teardown is not released.
4. If `claim()` finds no work, release that token; retry later. Never release another worker's token.
5. Read `controller.snapshot()` for admin metrics and observable rejection reasons.

```js
import { createController } from "./infra/scripts/resource-control.mjs";

const controller = createController(config);
controller.observe(sample, performance.now());
const result = controller.acquire(sample, performance.now());
if (result.token) {
	try {
		// claim, perform, confirm browser teardown
	} finally {
		controller.release(result.token);
	}
} else {
	logRejection(result.reason); // temporary capacity signal, not a merchant incident
}
```

## Config fields

All fields are optional; defaults are shown. Invalid values throw a `TypeError` with `code === "ERR_RESOURCE_CONFIG"` when the controller is created.

| Field | Default | Unit / range | Meaning |
|---|---|---|---|
| `mode` | `"adaptive"` | `"adaptive"` or `"static"` | Static bypasses adaptation and resource caps; see below. |
| `configuredSlots` | `1` | integer 1–256 | Administrator hard ceiling. Never exceeded. |
| `minSlots` | `1` | integer 0–256 | Adaptive floor; set `0` to allow full pause. |
| `maxSlots` | `1` | integer ≤ `configuredSlots` | Strict adaptive maximum. |
| `initialSlots` | `1` | integer `minSlots`–`maxSlots` | Starting adaptive allowance. |
| `staticSlots` | `1` | integer ≤ `configuredSlots` | Fixed allowance in static mode. |
| `slotCost.cpuCores` | `0.5` | CPU cores per slot, > 0 | Charged against `cpu.availableCores` minus margin. |
| `slotCost.memoryBytes` | `134217728` | bytes per slot, > 0 | Charged against free memory minus margin. |
| `slotCost.threads` | `24` | tasks/threads per slot, > 0 | Charged against PID/task headroom. |
| `margins.cpu` | `0.1` | fraction 0–1 | Reserved CPU headroom for teardown and recovery. |
| `margins.memory` | `0.15` | fraction 0–1 of `memory.limitBytes` | Reserved memory headroom. |
| `margins.pids` | `0.1` | fraction 0–1 of `pids.limit` | Reserved PID/task headroom. |
| `storage.minFreeBytes` | `268435456` | bytes ≥ 0 | If free bytes are below this, capacity is zero. |
| `adaptive` | see [adaptive concurrency](adaptive-concurrency.md) | ms / counts | Observation windows, cooldown, recovery and step sizes. |

## Sample fields

`nowMs` is a monotonic timestamp in milliseconds supplied by the caller. All byte fields are bytes; percentage fields are 0–100. Adaptive mode requires the fields marked **required**; a missing or invalid required field rejects conservatively with `missing_metric:<path>` or `invalid_metric:<path>`. `slots.occupied` defaults to `0` when omitted, which is conservative.

| Field | Unit | Required | Meaning |
|---|---|---|---|
| `worker.state` | string | yes | `"ready"` admits; any other value rejects `worker_not_ready`. |
| `slots.healthy` | integer ≥ 0 | yes | Healthy execution slots; caps total capacity. |
| `slots.occupied` | integer ≥ 0 | no | Slots observed running; added to resource headroom. |
| `cpu.availableCores` | cores > 0 | yes | Effective usable cores (cgroup quota or host). |
| `cpu.pressurePct` | 0–100 | no | Recent CPU pressure; used by the adaptive window. |
| `memory.limitBytes` | bytes > 0 | yes | Effective container/host memory limit. |
| `memory.availableBytes` | bytes ≥ 0 | yes | Memory available within that limit. |
| `memory.pressurePct` | 0–100 | no | Recent memory pressure; adaptive only. |
| `pids.limit` | integer > 0 | yes | Effective container PID/task limit (`pids.max`). |
| `pids.current` | integer ≥ 0 | yes | Current tasks (`pids.current`, includes threads). |
| `storage.freeBytes` | bytes ≥ 0 | yes | Free space on the evidence/data volume. |
| `latency.acquireMs` | ms ≥ 0 | no | Recent acquisition/claim wait; adaptive only. |
| `errors.infrastructure` | integer ≥ 0 | no | Infrastructure errors since the previous sample. |
| `work.pending` | integer ≥ 0 | no | Pending jobs; required to be > 0 for recovery. |
| `browsers.active` | integer ≥ 0 | no | Controller reports it in `lastSample`; runtime also rejects a full sidecar before acquisition. |

Metrics unavailable in some environments (for example Docker Desktop or native development) are the parent's responsibility. Supply an unavailable field as omitted/null; adaptive mode then rejects (conservative). When sampling is unavailable or undesired, an administrator may select static fallback.

## Capacity calculation

Total capacity is the minimum of the following; admission succeeds only when the number of active reservations is strictly below it.

| Limit | Formula |
|---|---|
| Adaptive | Current adaptive allowance, bounded by `configuredSlots` and `maxSlots`. |
| Healthy slots | `slots.healthy`. |
| CPU | `floor(cpu.availableCores × (1 − margins.cpu) / slotCost.cpuCores)`. |
| Memory | `slots.occupied + max(0, floor((min(availableBytes, limitBytes) − limitBytes × margins.memory) / slotCost.memoryBytes))`. |
| PIDs/tasks | `slots.occupied + max(0, floor((pids.limit × (1 − margins.pids) − pids.current) / slotCost.threads))`. |
| Storage | `0` when `storage.freeBytes < storage.minFreeBytes`; otherwise not limiting. |
| Static | `min(configuredSlots, staticSlots)`, capped by `slots.healthy` when supplied. |

Reservations include pending claims: `acquire` inserts a token immediately, before `claim()` completes. Because observed running slots are added back to the resource headroom, pending claims consume the same ceiling without double-counting running work. Existing reservations are never removed by a budget change or adaptive reduction.

Static mode ignores resource and pressure metrics and uses `staticSlots`. It still rejects `worker_not_ready`, applies `slots.healthy` and `storage.freeBytes` when those optional fields are supplied, and tolerates missing sample fields. This is the rollback/fallback path; choose a previously validated static value.

## Rejection reasons and classification

`acquire` returns `{ token, reason: null }` when admitted and `{ reason }` (no `token` property) when rejected. All reasons describe temporary or configuration conditions; none is a merchant failure.

| Reason | Class | Action |
|---|---|---|
| `capacity_exhausted:<limit>` | Temporary capacity | Apply backpressure; retry after release. `<limit>` is `adaptive`, `healthy_slots`, `cpu`, `memory`, `pids` or `static`. |
| `storage_below_reserve` | Temporary capacity | Stop admitting until free bytes recover. |
| `worker_not_ready` | Worker state | Do not claim; resume after the worker is ready. |
| `missing_metric:<path>` / `invalid_metric:<path>` | Invalid or incomplete sampling | Fix sampling or use static fallback; do not record a merchant incident. |
| `ERR_RESOURCE_CONFIG` (creation) | Invalid configuration | Refuse to start; fix admin config. |
| Missing/invalid sample in static mode | Optional guard | Check the specific guard field. |

Commercial quota exhaustion remains `QUOTA_EXCEEDED`/`Daily limit reached` in the database admission path; this module never reads or alters quotas. Infrastructure errors stay visible in worker logs and heartbeat state. A PID-budget rejection is `capacity_exhausted:pids`, not a merchant functional error, so it must not create a false merchant incident.

## Snapshot

`snapshot()` returns a detached copy: `mode`, `configuredSlots`, `minSlots`, `maxSlots`, `adaptiveSlots` (current allowance), `capacity`, `limiting`, `reserved`, `available`, `lastReason`, `lastDecision`, `window` (`startedAtMs`, `samples`, `pressureStreak`, `recoveryStreak`, `missingSignals`), `reservations` (`token`, `acquiredAtMs`), `counters` (`admitted`, `rejected`, `released`) and `lastSample`. Use it for admin observability and reconciliation; the controller itself never reconciles or releases tokens.

## Boundaries and rollback

- `admissionGate` in the browser sidecar still transfers a closing slot only after confirmed teardown. Keep the token until that teardown resolves; do not duplicate browser slot state here.
- Database locks, fleet slots, workspace/store concurrency and quotas are unchanged. Reserved claims still need the database admission path.
- There is no shared state between workers; each process owns one controller and its tokens.
- Process sandbox, `pids_limit` and isolation are not relaxed. Budgets only reject additional work.
- Rollback: stop consulting `acquire` or set `mode: "static"` with the previously safe `staticSlots`; no schema or database change is required.

## S# evidence

- **S6:** configurable CPU/memory/process-thread/PID/slot/storage/worker-state inputs; margins; observable rejection reasons; pending-claim reservations; static fallback; no quota or incident side effects.
- **S9:** shared controller with observation windows, progressive reduction, hysteresis, cooldown, strict administrative ceiling and conservative missing-metric behavior; not shared state and never cancels active work.
- **S1–S3, S14–S18:** pure seed material for the resource/capacity model and final report; no runtime wiring, production change or claim of measured Linux behavior is made here.

## Verification

```sh
node --test tests/resource-control.test.mjs
node --test tests/browser-handoff.test.mjs
```
