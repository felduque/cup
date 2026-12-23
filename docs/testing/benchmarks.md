# Browser resource benchmark

Stop the local demo and run `pnpm bench`. The script launches real Chromium against the controlled storefront, runs the seven-step checkout path plus a screenshot three times at each concurrency level and rejects failed paths. Each browser uses a fresh context. No live stores, remote requests or production data are required.

The script reports wall time for the entire batch, peak sampled process-tree RSS in KiB, arithmetic mean of summed `ps` CPU percentages, screenshot bytes in memory, logical cores and sample count. Sampling every 150 ms may miss short peaks. RSS can double-count shared pages. CPU values are OS estimates, not cgroup accounting. Bytes do not include database, filesystem or S3 overhead. The benchmark bypasses the queue to measure the engine, not HTTP throughput.

## Local measurements

macOS arm64, 8 logical CPUs, Node 26.15.1, Playwright 1.66.1, headless Chromium. Two consecutive invocations and one follow-up after type checking. Other development work was in progress. All 27 paths passed.

| Pass | Parallel | Runs | Wall ms | Peak RSS KiB | Mean CPU % | PNG bytes | Samples |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | 1 | 3 | 1266 | 485520 | 66 | 34560 | 8 |
| 1 | 2 | 6 | 1394 | 809024 | 98 | 69120 | 9 |
| 2 | 1 | 3 | 1283 | 455472 | 65 | 34560 | 8 |
| 2 | 2 | 6 | 1484 | 752288 | 84 | 69120 | 9 |
| 3 | 1 | 3 | 1692 | 502416 | 58 | 34560 | 11 |
| 3 | 2 | 6 | 1394 | 808160 | 86 | 69120 | 9 |

Keep the default at one browser until a longer test on comparable Linux hardware measures the full service and real page weights. Do not estimate VPS capacity from desktop timings.
