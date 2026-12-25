# Execution benchmarks — controlled comparison

One local repeat per version, Node 26.15.1, macOS arm64. `node --import tsx --test tests/execution-bench.ts` in isolated checkouts; copy that file alone into `8b95900` for the old path. Free test ports first. Here, both copies remapped fixture/API/SMTP/PostgreSQL to 16319/16320/16321/56389. Fresh embedded PostgreSQL, same 10 tenants, 1,010 definitions, loopback fixture, 2 global slots. Do not use customer infrastructure.

## Scheduling only

Two sentinel rows saturate the browser budget; no browser runs in this phase. Rows below show elapsed ms and verified queued rows/s. The old path calls real `tick()` once per job **without** the one-second main loop sleep. It includes heartbeat, empty claim and delivery checks; the new path calls real `dispatch(25)` until the backlog is empty. No copied dispatch SQL or synthetic transaction timings.

| Due | Assessment ms / rows/s | First 1.1A transaction slice ms / rows/s |
|---:|---:|---:|
| 10 | 32 / 310 | 31 / 326 |
| 100 | 228 / 439 | 235 / 426 |
| 500 | 1,027 / 487 | 1,156 / 433 |
| 1,000 | 1,755 / 570 | 2,632 / 380 |

**Regression:** 1,000 admissions took 50% longer in this tight loop. New work includes a durable coverage ledger, ordering by tenant service time and pending budget aggregation. Their individual contributions are not isolated. Profile the due selection and budget query before optimizing. This comparison does not measure the old main loop's once-per-second ceiling or prove sustained fleet throughput.

## Real checkout and persistence

Six manual admissions on six workspaces per case, actual Chromium journey with seven store steps plus PNG, actual worker processing and database commit. Each case verified six passed runs, six attempts and 69,120 evidence bytes. Worker identities in this microbenchmark share one Node process and DB pool; these are concurrent claimants, **not separate hosts**. No polling sleeps. Peak RSS sampled every 25 ms covers the harness process only, not Chromium.

| Path | Owners × slots | Batch ms | Mean queue ms | Mean acquisition ms | Node peak RSS B |
|---|---:|---:|---:|---:|---:|
| Old tick | 1 × 1 | 2,891 | 1,425 | unavailable | 243,458,264 |
| New | 1 × 1 | 2,465 | 1,071 | 1.33 | 241,311,816 |
| New | 1 × 2 | 1,444 | 485 | 1.67 | 244,457,688 |
| New | 2 × 1 | 1,460 | 490 | 1.00 | 246,522,240 |

The two-slot case took 41% less elapsed time than one new slot. Order, caches, small sample and local pages preclude a production sizing claim. Acquisition is measured inside the claim transaction before final usage insertion. Persistence is included in wall time, not isolated in these rows. Compare with the [original experiment](architecture-benchmarks.md) only where boundaries match: its copied SQL is not evidence of 1.1A correctness.

After adding missing-version quarantine and correcting coverage, a second 1.1A run took 37/254/1,326/3,166 ms for the four scheduling loads (271/393/377/316 rows/s). The three execution batches took 2,916/1,446/1,510 ms with mean acquisition 1.67/1.67/1 ms. All had six attempts and 69,120 bytes. The scheduling regression persists and should not be attributed to a single join from two runs.

## Follow-up: rank candidates once per batch

The previous query sorted all due work for **every** admission. The follow-up ranks candidate IDs by tenant round once per batch, rechecking due time and eligibility under row locks per admission. The same instrumented harness, immediately before and after this change:

| Jobs | Before ms | After ms | After jobs/s |
|---:|---:|---:|---:|
| 10 | 32 | 26 | 383 |
| 100 | 265 | 181 | 553 |
| 500 | 1,388 | 803 | 623 |
| 1,000 | 3,548 | 1,644 | 608 |

The 1,000-row run was faster than the old 1,755 ms sample, but the difference vs the old path is too small to claim a sustained gain. Candidate ranking still scans due work. In this run 1×1, 1×2 and 2×1 took 3,313/1,449/1,450 ms; mean acquisition 1.33/1.50/1.33 ms, mean queue 1,811/489/476 ms, peak Node RSS 253,618,768/255,601,280/256,699,008 B. Per-attempt persistence (including transaction checkout, usage, local artifact and incident processing through commit) ranged from 2.33 to 4.73 ms across 18 attempts. Single-slot time was **worse** than the first baseline sample. Do not infer a faster browser.

Repeating `tests/architecture-bench.ts` after ranking gave cold/warm p50 388/229 ms (acquisition 176/39), enqueue 1 ms, dispatch 4 ms, SMTP 111 ms and overview 4/13/63 ms. Its two historical SQL proxies are excluded. This snapshot predates the dashboard reporting additions.

## Integrated process benchmark

The final harness also runs the real execution entrypoint as child processes (`processes:true`). Six queued journeys across six tenants per configuration, two global slots, local sandboxed Chromium, no Compose IPC. Batch time includes process startup, 25 ms completion polling and graceful shutdown. Assertions check distinct persisted owners and owner-slot pairs, six successful attempts and positive evidence bytes. All three samples produced 69,120 bytes each.

| Processes × slots | Batch ms | Mean queue ms | Mean acquisition ms |
|---|---:|---:|---:|
| 1 × 1 | 3,443 | 1,855 | 2.50 |
| 1 × 2 | 2,313 | 1,168 | 4.17 |
| 2 × 1 | 2,186 | 1,072 | 3.50 |

Two processes reduced elapsed time by 37% vs one single-slot process in this sample. The 127 ms difference between the parallel configurations is inconclusive. Parent RSS excludes workers and browsers. In-process batches in this repeat took 3,476/1,527/1,484 ms with 2.62–9.46 ms persistence. Child process persistence was not separately instrumented.

Integrated scheduler times were 31/183/790/1,844 ms for 10/100/500/1,000 due checks (320/547/633/542 rows/s). At 1,000 the new sample was 5% slower than the 1,755 ms historical sample. Together with the 1,644 ms repeat, this does not establish a throughput win. **These are queue sizes, not 1,000 simultaneous browsers.**
