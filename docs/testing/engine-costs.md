# Multi-engine FinOps scenarios without invented savings

`infra/scripts/engine-costs.mjs` is a standalone, advisory companion to
`infra/scripts/cost-intelligence.mjs` (unchanged). It reuses the same profiles,
units and formulas to compare a 100% Browser baseline against the S9
Browser / HTTP/API mixes (100, 75, 50, 25 and 10% Browser), independent engine
cadences and additional conditional-check consumption.

Browser profile durations and transfer assumptions are hypotheses, not measurements.
Unsupplied engine measurements and prices remain `null`. Any delta, cost or
functional-coverage claim that needs a missing value stays `null` instead of
being estimated. The script reads no files, keeps no state and models nothing
beyond what the supplied inputs state.

## Quick path

1. Read the options: `node infra/scripts/engine-costs.mjs --help`
2. Compare the S9 mixes at one store count:

   ```bash
   node infra/scripts/engine-costs.mjs --profile standard-store --stores 10 --journeys 10 \
     --mix 100%,75%,50%,25%,10% --browser-interval 15m --http-interval 5m,15m --format table
   ```

3. Price a mixed scenario with real measurements:

   ```bash
   node infra/scripts/engine-costs.mjs --profile standard-store --stores 10 --journeys 10 \
     --mix 50% --browser-interval 15m --http-interval 15m --failure-rate 0% \
     --http-seconds 2 --http-bytes 500KB --browser-cpu-seconds 0.5 --http-cpu-seconds 0.1 \
     --browser-memory-mb 200 --http-memory-mb 50 \
     --server-month-usd 72 --database-month-usd 18 \
     --storage-gb-month-usd 0.023 --transfer-gb-usd 0.09
   ```

4. Verify: `node --test tests/engine-costs.test.mjs` and
   `node --test tests/cost-intelligence.test.mjs`.

## Details

| Topic | Decision |
| --- | --- |
| Baseline | 100% Browser at the browser cadence with no conditional checks. Every row reports its deltas against this baseline. |
| Mixes | `--mix` accepts percent or fraction shares (default 100, 75, 50, 25, 10). HTTP/API takes the remainder; journeys are split between engines. |
| Cadences | Browser: 5, 15, 30 or 60 minutes. HTTP/API: 1, 2, 5, 10, 15, 30, 60, 360, 720 or 1440 minutes (defaults 15 and 5, 15 respectively). |
| Conditional checks | `--conditional-checks <n>` adds `n` HTTP/API checks per Browser run. They add `httpTotalAttemptsPerDay` consumption and are never counted as Browser savings. |
| Browser savings | Modeled Browser seconds, slot seconds and Chromium launches (one launch per Browser attempt). These projections depend on the selected profile and retry assumptions. |
| Transfer variation | `transferBytesPerMonth = (scenarioBrowserBytes - baselineBrowserBytes) + httpTotalAttemptsPerDay * 30 * httpBytesPerAttempt`. Null when HTTP attempts exist and `--http-bytes` is unknown; zero when the workloads are identical. |
| CPU and memory | CPU seconds/day and memory MB-seconds/day need the per-engine `--browser-cpu-seconds` / `--http-cpu-seconds` and `--browser-memory-mb` / `--http-memory-mb` measurements. Missing values stay null; `--http-seconds` is also required for HTTP memory seconds. |
| Costs | Reuses cost-intelligence fixed cost (servers, database) and variable cost (Browser evidence storage and egress). Needs all four prices, and HTTP slot seconds when HTTP attempts exist. `costUsd.savings` is null unless baseline and scenario are both known. |
| Functional coverage | `coverage.maintained` is `true` only for the 100% Browser mix; every mixed scenario reports `null` with a basis note until Browser parity is verified outside this model. |
| Output | JSON by default (deterministic, one line), plus `--format table` and `--format csv`. Empty cells render as `-` in tables and blank in CSV. |
| Safety | Advisory only. Capacity fields are arithmetic projections at full slot occupancy, not a sustainable capacity guarantee. No prices, measurements or coverage are invented. |

## Worked priced example

Standard store (10 s), 10 stores × 10 journeys, 15-minute cadence, 0% failure,
50% Browser / 50% HTTP/API, HTTP 2 s and 500 KB, Browser CPU/memory 0.5 s /
200 MB, HTTP CPU/memory 0.1 s / 50 MB, the four configured prices above:

| Output | Value |
| --- | ---: |
| Baseline vs scenario servers | 3 vs 2 |
| Baseline vs scenario cost (USD/month) | 234.71 vs 162.36 |
| Cost savings (USD/month) | 72.35 |
| Browser seconds saved | 48,000 / day |
| Chromium launches saved | 4,800 / day |
| Transfer variation | -216,000,000,000 bytes/month |
| CPU variation | -1,920 s/day |
| Memory variation | -9,120,000 MB-seconds/day |
| Functional coverage | unknown (null) |

## Checklist

- [ ] The five S9 mixes are present in the default grid and `.mixLabel`.
- [ ] Independent per-engine cadences and conditional checks appear in `scenario` / `conditional`.
- [ ] Missing measurements, prices and mixed-scenario coverage stay `null`, not zero or estimated.
- [ ] `infra/scripts/cost-intelligence.mjs` and its tests are untouched.

## Next step

Replace modeled coefficients with local measurements as they land, re-run the
two test files, and keep external prices and real bills out of this repository.
