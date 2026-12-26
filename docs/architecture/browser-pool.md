# Retain a cold browser for every customer execution

The [local experiment](../testing/browser-strategies.json) demonstrates launch
savings, **not** equivalent containment. A browser process compromise is not
reset by a fresh context. No production pool or shared profile is enabled.

Run `node tests/browser-strategies.mjs` on macOS with installed Chromium.
The fixture binds an ephemeral loopback port. It compares six serial contexts
per mode: new process each time, one persistent process, then two processes
assigned by synthetic workspace parity. It is not a concurrency benchmark.
It checks cookie-backed mock sessions, local and session storage, IndexedDB,
HTTP caching, initial geolocation permission, blocked service workers, rejected
downloads and zero remaining contexts. A passing fixture does not prove
complete filesystem cleanup or resistance to process compromise.

| Mode | Mean context workload ms | Last post-context tree RSS KiB | Threads |
|---|---:|---:|---:|
| Cold, before shutdown | 168.75 | 195280 | 67 |
| One retained | 99.26 | 196928 | 69 |
| Workspace pair | 102.34 | 392512 | 138 |

Cold launches averaged 162.27 ms, local socket connect 8.14 ms, close 15.10 ms.
Tree RSS can double-count shared pages; snapshots include teardown transients.
CPU samples are not integrated CPU time. This workload differs from checkout
and the sidecar; do not apply its speedup to the original matrix.

Any later provider must lease an exclusive tenant-bound process, create and
discard a context, wait for cleanup confirmation before release, and evict
on crash, resource pressure, age, idle timeout or use limit. Drain on shutdown;
quarantine uncertain ownership. Until measured RSS, sustained throughput,
process recovery and containment justify it, keep ADR 003 and 005 unchanged.
Rollback of the experiment simply omits the fixture; no service depends on it.
