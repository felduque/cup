# Execution plane: one image, five roles

Run the API, scheduler, execution, notification and retention roles as separate processes from the same image. PostgreSQL stays the only coordination point: there is no broker, no worker pool and no shared browser session. A role that fails its own cycles becomes visibly unhealthy without terminating its siblings.

## Quick path

1. Apply migrations once (`migrate`, profile `ops`) before starting writers.
2. Start one execution worker with `WORKER_SLOTS=1` and `CONCURRENCY=1`; this is the documented default.
3. Verify `/health` for the API process and `/ready` for execution capability. `/ready` is not satisfied by the API, scheduler, notification or retention role.
4. Scale by adding isolated execution workers or raising slots only after a drain; never by sharing one browser socket.

## Roles

| Role | Command | Owns | Config (env) | Envelope | Probe window |
|---|---|---|---|---|---|
| API | `node --import tsx apps/api/main.ts` | HTTP, static console, auth, migrations are explicit | `PORT`, `HOST`, `CRP_INSTANCE_ID` optional | 0.60 vCPU, 384 MiB | `/health` |
| Execution | `... apps/worker/main.ts execution` | claim, `perform()`, `reconcile()`, browser bridge | `WORKER_SLOTS` 1–8, `CONCURRENCY` 1–256, `EXECUTION_POLL_MS` (1000 ms), `RECONCILE_INTERVAL_MS` (2000 ms), `CRP_BROWSER_IPC` | 0.60 vCPU, 384 MiB, `/data`, `/ipc` | 180 s |
| Scheduler | `... apps/worker/main.ts scheduler` | `dispatch()` within the batch limit | `SCHEDULE_INTERVAL_MS`, `SCHEDULE_BATCH` | 0.15 vCPU, 128 MiB | 60 s |
| Notification | `... apps/worker/main.ts notification` | `deliver()` from the outbox | `DELIVERY_INTERVAL_MS` | 0.20 vCPU, 160 MiB | 120 s |
| Retention | `... apps/worker/main.ts retention` | `clean()` for expired evidence and history | `RETENTION_INTERVAL_MS`, `HISTORY_DAYS`, `SUCCESS_DAYS`, `ERROR_DAYS` | 0.25 vCPU, 192 MiB, `/data` | 180 s |

The default command is `execution`, so existing launchers and direct test spawns keep working. Every role logs one JSON object per event with `role` and its process `worker` UUID; failures are `<role>.failure` events, never a silent exit.

## Readiness contract

| Check | Question | Answer |
|---|---|---|
| `/health` | Is this API process serving? | Liveness only, includes the instance ID. |
| `/ready` | Can this deployment execute a check now? | At least one row with `role='execution'`, `state='ready'`, `seen` within 45 s **and** `last_success` within 180 s. |
| Container probe | Did this role finish a cycle? | Per-role file `/tmp/crp-<role>-ready`; a failed cycle writes `0` immediately. |

A recent database heartbeat is not progress. Readiness therefore requires `last_success`, which only advances when the execution role completes a claim, a run or a reconciliation pass. The other roles can be healthy or unhealthy without changing `/ready`; this is intentional, because a scheduler without an executor cannot run anything. Readiness still does not certify that Chromium launches or that a storefront is reachable.

## Slots and global cap

`WORKER_SLOTS` (1–8, default 1) starts that many independent claim loops in one execution process. Each loop claims with its own `(owner, slot)` pair; the database partial unique indexes still guarantee one live execution per fleet slot and per owner slot.

`CONCURRENCY` (1–256, default 1) is the fleet-wide claim ceiling and must be identical across execution replicas. `WORKER_SLOTS` may not exceed `CONCURRENCY`: the process refuses to start instead of starting loops that can never claim. Tenant `concurrency` and per-store `slot_limit` remain the lower-level limits. Drain before changing either number; a larger local value can expose slots the fleet did not agree to.

## Browser bridge and admission

The execution role binds `127.0.0.1:4390` and proxies each admitted connection to the private `/ipc/browser.sock`. Admission is bounded by `WORKER_SLOTS`; excess connections are rejected with a `bridge.rejected` log line. There is no pool: every accepted connection gets a fresh, sandboxed Chromium launch on the browser service, and the process is killed when the connection closes. Compose passes the same count to `infra/scripts/browser.mjs` as a positional argument, so bridge and browser agree on capacity (1–8, default 1). The browser container keeps no environment and therefore receives no database, mail or store credentials.

## Identity state

Each role writes one `workers` row (schema `002.sql`): `id`, `seen`, `rss`, `role`, `state`, `capacity`, `occupied`, `protocol = 1`, `capabilities`, optional `region`, `last_success`.

| Column | Meaning |
|---|---|
| `role` | Exact value from `execution`, `scheduler`, `notification`, `retention`, `api`. The runtime rejects other values. |
| `state` | `ready` while serving; `draining` and `stopped` during shutdown. |
| `capacity` | Claim slots offered; zero for every non-execution role. |
| `occupied` | Claim slots in use right now. |
| `protocol` | Worker protocol version; never mix 1 with a future version. |
| `capabilities` | `BROWSER` for execution, `HTTP` for the API, empty otherwise. |
| `region` | Optional `CRP_REGION` label for placement decisions. |
| `last_success` | Last completed cycle, used by `/ready`. |

## Shutdown and failure isolation

Production Compose supplies session credentials only to API and migration. Scheduler and retention run without `DATA_KEY` and cannot open or seal values. Only API and notification receive mail configuration. Only API, execution and retention receive evidence credentials. The scheduler is on the internal data network alone. This restricts application secrets, not SQL table privileges: these processes still use the application database role.

Compose overrides the worker drain timeout to 20 seconds for scheduling and notification and 50 seconds for retention. Leave headroom before the container stop deadline. Progress on a database cycle does not prove that an external mail server or browser session works.

On `SIGTERM`/`SIGINT` a worker role stops starting cycles, marks `draining`, waits up to `DRAIN_TIMEOUT_MS` (130 s default) for in-flight work, marks `stopped` and closes its pool. The execution role lets a browser run finish so its claim and fencing remain valid; the container grace period is longer than the drain. The API stops accepting connections, waits up to 10 s, closes remaining keep-alive sockets, closes its pool and exits. A failed cycle is caught per role: a broken notifier, scheduler, retention pass or database call is logged and retried on the next cycle, and cannot terminate another process or another role's loop.

## Verification

```sh
node --import tsx --test tests/docker.test.ts
node --test tests/capacity.test.mjs
sh -n infra/scripts/compose-demo.sh
```

Compose topology tests are static configuration checks; they do not prove that a container starts or that Chromium is reachable. Use a disposable stack for that, with [local](../deployment/local.md) and [production](../deployment/production.md) procedures.

## Known gaps

- Each execution process cap is local to its container; global admission still depends on identical `CONCURRENCY` across replicas and a drain before changes.
- Progress probes are files in the container `/tmp`, not a metrics endpoint. They show staleness, not latency or queue age.
- A browser that launches but never completes a page still passes the socket check; only a synthetic staging run proves the browser path.
