# Local multi-engine measurements

For a status check on the same product endpoint, replacing ten Browser
runs with ten HTTP runs avoided ten Chromium launches and 2.146 Browser
seconds. **This is not a checkout replacement.** Five successful Hybrid
checkouts still launched five browsers. Five intentional HTTP 500s stopped
before the API and Browser segments; checkout coverage was not obtained.

## Reproduce

From the repository root with dependencies and Chromium installed, run
`CRP_TEST_PG_PORT=55489 pnpm bench:engines` or
`CRP_TEST_PG_PORT=55489 node_modules/.bin/tsx --test tests/engine-benchmark.ts`.
Keep the fixture, SMTP, API and PostgreSQL ports free. The harness creates
an isolated database and verified local storefront. No remote URL or
account is accepted. Each scenario warms up once, then submits consecutive
manual runs through the API and calls the real worker claim and perform
functions. There is one slot per engine and no pool or adaptive capacity.

## Observations, 2026-12-29

Serial macOS run, Node 26.15.1. Percentiles are PostgreSQL continuous
percentiles of execution duration in ms, not service guarantees. Throughput
includes admission, claim and persistence but excludes the warmup, final
report query and scheduler polling. Failure counts were asserted.

| Scenario | Runs | Failures | P50 / P95 ms | Runs/s | Browser launches | Browser ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| HTTP | 10 | 0 | 3 / 4 | 80.65 | 0 | 0 |
| API | 10 | 0 | 3 / 4.55 | 102.71 | 0 | 0 |
| Hybrid HTTP + API | 10 | 0 | 7 / 8.10 | 65.14 | 0 | 0 |
| Browser status | 10 | 0 | 211 / 227.55 | 4.48 | 10 | 2146 |
| Browser checkout | 5 | 0 | 376 / 377 | 2.61 | 5 | 1865 |
| Hybrid checkout | 5 | 0 | 377 / 390 | 2.59 | 5 | 1848 |
| Hybrid early stop | 5 | 5 expected | 4 / 5 | 89.99 | 0 | 0 |

HTTP and Browser status both require HTTP 200 on `/monitor/product`.
API additionally checks a positive price. Network-only Hybrid does both.
The two checkout scenarios run the same seven Browser steps; Hybrid also
checks the product endpoint twice. A 17 ms difference over five checkouts
does not establish a Browser-time improvement.

| Scenario | Fixture response bytes | Probe body bytes | Node CPU ms | Node peak RSS MiB | DB row bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| HTTP | 2280 | 420 | 78 | 173.4 | 9687 |
| API | 2280 | 420 | 56 | 189.1 | 9683 |
| Hybrid HTTP + API | 4560 | 840 | 65 | 189.6 | 19847 |
| Browser status | 2280 | 0 | 371 | 254.1 | 9027 |
| Browser checkout | 6195 | 0 | 250 | 267.1 | 8417 |
| Hybrid checkout | 8475 | 420 | 297 | 268.0 | 8281 |
| Hybrid early stop | 1060 | 70 | 27 | 268.0 | 8232 |

Bytes and CPU are totals per scenario. Fixture bytes include HTTP response
headers but exclude requests, TLS and protocol overhead below HTTP. Body
bytes count HTTP/API probes only. Row sizes sum `pg_column_size` for the
execution, usage and attempt records; they exclude indexes and WAL. CPU
and sampled RSS (20 ms interval) cover the shared Node test/API/worker
process, **not** PostgreSQL or Chromium descendants. The same process
retains memory across scenarios; RSS differences are not per-run savings.
No production throughput, billing or monetary saving is inferred. See
[scenario modeling](engine-costs.md) for assumptions about cadence and mix.
