# Keep the pilot at one cold slot

Use the [fleet CLI](../architecture/worker-protocol.md) from a private operator
session. Never attach infrastructure counters to workspace responses. A
workspace administrator is not a platform administrator. For a local disposable
stack run `sh infra/runtime/local.sh sql < infra/runtime/operator.sql` for
per-workspace completions, infrastructure outcomes, scheduling lag, claim
duration and usage. Treat workspace IDs as private. The optional session
setting `cup.browser_hour_usd` is a nonnegative marginal rate supplied by the
operator, not a tariff. Missing usage or price yields unknown browser cost.
It excludes storage, network and shared costs. Remove the setting to roll back.

Claim time ends at database finalization; compare it with worker occupancy
using [execution profiling](../testing/execution-profiling.md). Do not
interpret starting rate as completion rate or RSS as unique physical memory.
Use the [matrix](../testing/runtime-benchmarks.md) and original sampler for
aggregate CPU, RAM, browser processes and task counts. Four cold starts
already exhausted 192 tasks without an OOM. Preserve room for shutdown and
recovery; do not infer an extra slot from a single low sample.

On a local Linux container, inspect the visible cgroup v2 hierarchy, not
the Docker Desktop host's CPU count. Sibling activity consumes ancestor
headroom. `pids.current` counts tasks including threads; `cgroup.procs`
counts processes. Missing counters, hidden ancestors, v1-only systems and
unavailable mounts are limitations, not zero usage. Capacity must remain
bounded by the weakest of worker, browser, database and administrator limits.

## Private terminal display

For one isolated cold worker, collect a short private snapshot in an
administrator-only directory (`umask 077`). Concatenate the fleet CLI JSON,
the original sampler's JSON lines, plain JSON worker logs for that interval
and the unaligned `operator.sql` rows. Pipe the result into
`node infra/runtime/operator-view.mjs en` or use `es` for Spanish. Use
`--help` for syntax. The display reads stdin only. Do not upload these
records, forward them to customers or publish them as web assets. Access
depends on the operator's OS, log and database permissions, not a tenant role.

Values are the latest supplied snapshots, not a live readiness assertion.
The mean covers all supplied execution profiles. CPU and RAM describe the
browser container. Recycled processes are zero by design in cold mode.
The last deferral can predate the latest capacity sample. Workspace rows
cover 15 minutes except throughput (last minute); `—` means unavailable.
Use raw SQL for full cost precision. Roll back by using the original fleet
command directly. No customer endpoint or global web administrator role was added.
