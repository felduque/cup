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
