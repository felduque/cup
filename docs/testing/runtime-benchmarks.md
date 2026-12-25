# Two slots improved burst throughput; four hit the browser task limit

The best completed short batch used one execution worker with two slots. The [30-minute test](soak-test.md) covered **one** slot at a lower offered rate. These results are not a sustainable capacity estimate.

| Workers × slots | n | Runs/min | Mean / median ms | P95 ms | SD ms | Queue mean / P95 ms | Browser peak MiB / tasks | Stack peak MiB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| A 1×1 |9|25.40|1,344 / 1,037|2,484|595|772 / 917|153 / 84|788|
| B 1×2 |18|45.59|1,493 / 1,550|1,929|365|743 / 2,808|208 / 156|864|
| C 2×1 |18|40.13|1,866 / 1,895|2,762|542|763 / 1,008|234 / 163|1,036|
| D 2×2 |4 warm-up only|aborted|two infrastructure failures|—|—|—|192 tasks at cgroup limit|—|
| E 3×1 |not run|unsafe under current task budget|—|—|—|—|—|—|

Three repetitions of dynamic checkout, checkout with screenshot and forced failure, one concurrent request per lane, a separate tenant per lane. One dynamic warm-up batch excluded. Exactly one third deliberately failed in A–C; no unexpected failures. Mean artifact bytes per run 6,224. Throughput includes client polling and synchronization, not setup. Nearest-rank P95 is the maximum for these sample sizes; no P99. Docker samples every three seconds can miss peaks. [Raw records](runtime-matrix.json): each `services` vector follows the [resource schema](soak-test.md). `pg` is connections, queue size, oldest queued seconds, running, expired, reserved ms, finished, infrastructure errors. `t` is seconds for samples and milliseconds for load batches.

B improved observed throughput 79% over A, not 100%. Adding a slot in the same worker raised sampled browser memory by 54 MiB and stack peak by 76 MiB. Two processes with the same total slots used ~171 MiB more than B at sampled peak. These are differences of maxima, not fixed allocations per execution. The browser approached its 0.8 CPU limit in all completed configurations. Cold starts, page work and queue polling are not isolated. A pool might save part of launch time but could weaken session isolation; measure launch versus navigation before proposing it.

In D, cgroup `pids.peak` and `pids.max` were both 192, with 11 limit events, memory peak 231,505,920 bytes and no OOM events. A browser launch failed and another page crashed. Do not treat 192 as a **browser** count: Linux includes threads. E would place three simultaneous launches on the same sidecar; even a linear estimate from B exceeds 192. Stop rather than relax the cap. Multi-worker runs share a single browser admission limit equal to the fleet size; each additional worker adds its own 224 MiB and 0.30 CPU ceiling. C and D are not fixed 2-vCPU profiles.

## Run one cell at a time

After the [isolated setup](container-validation.md), set `RUNTIME_MATRIX=A` (or B/C); export it and run `sh infra/runtime/local.sh matrix`. Run `node infra/runtime/sample.mjs burst 35 3 > A1-samples.jsonl` alongside `node --import tsx tests/runtime-load.ts burst 1 > A1.jsonl` and then `node infra/runtime/report.mjs A1`. Replace `A1` with `B2` or `C2` and use two lanes. Keep files in the scratch archive. Stop on unexpected status, pressure, excessive queue time or insufficient free disk. One disk gate paused the original run before B; it was resumed after free space recovered. Do not repeat D or E without a safe platform budget.

Return to A with `RUNTIME_MATRIX=A sh infra/runtime/local.sh matrix`. Run `node --import tsx tests/runtime-load.ts fixtures 1 > fixtures.jsonl` and `node infra/runtime/report.mjs fixtures` for the timing fixtures. Scheduler-only [measurements](scheduler-runtime.md) use separate embedded clusters.
