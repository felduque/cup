# 30 minutes: 300 controlled outcomes, no new infrastructure error

One execution worker and one cold browser slot. The initial attempt stopped on run 40 with an unexpected IPC rejection. After the [browser handoff fix](runtime-concurrency.md), the test restarted from zero, alternating a checkout with capture and an intentionally missing element every six seconds for 1,800 seconds. A separate scheduled journey stayed enabled. The fleet precheck was added later. This is **paced traffic**, not saturation, and does not establish leak freedom.

| Fixture | n | Mean ms | Median | P95 | P99 | Population SD | Mean queue ms | Evidence B/run |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Checkout + capture |150|680.65|659|883|1,090|99.27|517.23|10,378|
| Missing element |150|1,778.22|1,767|1,929|2,044|79.84|540.31|8,294|

Nearest-rank percentiles. 10 requested runs/min, 50% scenario failures by design, zero unexpected results in the repeat. Execution duration totaled 368.83 s, not a direct CPU or billed browser measurement. Across 121 samples the cumulative infrastructure error counter stayed at one from the interrupted trial. Maximum observed: one running job, 10,000 ms pending budget, seven database connections including the probe and seven Chromium processes. No queued work or expired lease caught by the sampler; positive measured queue durations prove the sampler misses short waits.

## Service measurements

Docker stats, MiB; CPU percentages relative to one logical CPU, not normalized by each limit. Baseline: three samples before the first soak, not a cold boot. Load: every 15 s. Cooldown: six samples at ten-second intervals. Other host work and restarts between baseline and repeat confound differences.

| Service | Baseline RAM | Load mean / max RAM | Cooldown RAM | Mean / max CPU % | Peak tasks |
|---|---:|---:|---:|---:|---:|
|API|90.3|97.6 / 125.3|100.2|3.80 / 20.69|30|
|PostgreSQL|70.3|42.6 / 48.61|43.1|2.21 / 6.19|20|
|Scheduler|119.3|119 / 124|119|0.87 / 7.11|28|
|Execution|128.6|142.1 / 149.5|149.1|2.01 / 11.77|29|
|Notification|119|119.1 / 126.9|118.9|0.77 / 8.01|30|
|Retention|119.1|119 / 125.5|120.4|0.84 / 7.10|28|
|Browser sidecar + children|66.1|95.3 / 152.9|82|10.90 / 60.10|87|
|Mailpit|15.7|12.1 / 21.91|12.7|0.62 / 5.07|14|

Simultaneous total averaged 728.49 MiB at baseline, 746.77 under load (829.62 peak), 745.40 during cooldown. End sample: no Chromium children, queue, running jobs, expired leases or pending budget. Worker and sidecar remained ~20.5 and ~15.9 MiB above their earlier baselines. This may be retained allocations or caches; repeat longer with heap, temp files, session and connection lifecycle probes. No claim that contexts, files or idle connections are all reclaimed. Did not extend to 60 minutes given disk fluctuations and limited memory margin on three services.

## Reproduce and inspect

In the [disposable stack](container-validation.md), after recovery, use separate terminals for `node infra/runtime/sample.mjs soak 1810 15` and `node --import tsx tests/runtime-load.ts soak 1`. Then `node infra/runtime/sample.mjs cooldown 60 10`. Save stdout separately; avoid mixing stderr into evidence.

[Original outcomes](runtime-soak.csv) include the aborted sample. [Resource samples](runtime-resources.csv) flatten each service array as CPU %, memory MiB, tasks including threads, cumulative block read/write and network receive/transmit MiB, memory limit MiB. Counters reset on container recreation. The browser cgroup includes the full process tree without summing per-process RSS. `chromium` counts matching processes, not sessions. Samples are sequential, not atomic snapshots. No startup time series or PSS.
