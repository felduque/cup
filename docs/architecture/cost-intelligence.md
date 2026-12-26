# Cost intelligence

Use `infra/scripts/cost-intelligence.mjs` to answer cost questions across store counts, journeys, schedules, retries, evidence retention and server density without touching the commercial billing system or `infra/scripts/capacity.mjs`. Every output is a model: **no cloud bill or external commerce was measured**, and **no tariff is invented**. Prices default to `null` (unknown); when they stay unknown the script still returns every formula, cost-sensitivity coefficient and explicitly hypothetical scenario so a real quote can be applied later.

## Quick path

### Closure check: one worker, one slot, one server

`node infra/scripts/cost-intelligence.mjs --stores 1 --journeys 5 --interval 15m`
uses no retries, 0.344 s **assumed** overhead, 2× peak and 1.3× headroom.
The arithmetic ceiling is `60 / (seconds + 0.344)`; divide by 2.6 for
planning. Each store requires 480 runs/day. Round stores down. These are
time-only estimates before CPU, memory, task and commercial limits.

| Seconds | Ceiling/min | /hour | /day | Planning/min | Stores |
|---:|---:|---:|---:|---:|---:|
| 1 | 44.643 | 2678.6 | 64285.7 | 17.170 | 51 |
| 5 | 11.228 | 673.7 | 16167.7 | 4.318 | 12 |
| 10 | 5.800 | 348.0 | 8352.7 | 2.231 | 6 |
| 30 | 1.977 | 118.6 | 2847.4 | 0.761 | 2 |

Check against [the nine native jobs](../testing/11b-occupancy.json):
mean occupied + next acquisition = 833.354 ms. Its reciprocal is about
72.0/min, **not** sustainable throughput. The prior container burst was
25.40/min; the paced 30-minute observation was 10/min. Neither measures
these four profiles individually. No sustained saturation estimate is
available. Retain 10/min only as a starting load to revalidate, not an SLA.

Per modeled store: 600,000 evidence bytes/attempt, 0.92736 GB retained,
0.185472 GB evidence egress/month, 28.8 GB browser traffic/month and
127,353,600 estimated DB growth bytes over the configured history. The
calculator does not separately price all browser traffic or database growth.
Marginal evidence cost is `0.92736 × storage rate + 0.185472 × transfer rate`
until capacity requires another host. Shared costs are servers plus database.
Required inputs in USD: `--server-month-usd`, `--database-month-usd`,
`--storage-gb-month-usd`, `--transfer-gb-usd`. Optional revenue inputs:
`--price-per-store-month-usd`, `--price-per-thousand-executions-usd`.
No observed tariff or break-even is asserted.

1. Read the option and caveat summary:

   ```sh
   node infra/scripts/cost-intelligence.mjs --help
   ```

2. Print the default grid, 336 rows = 4 profiles × 7 store counts × 3 journey counts × 4 intervals, with unknown prices:

   ```sh
   node infra/scripts/cost-intelligence.mjs --format table
   ```

3. Apply configured infrastructure prices to one scenario:

   ```sh
   node infra/scripts/cost-intelligence.mjs \
     --profile standard-store --stores 1000 --journeys 5 --interval 15m \
     --server-month-usd 72 --database-month-usd 18 \
     --storage-gb-month-usd 0.023 --transfer-gb-usd 0.09
   ```

4. Export the grid for a spreadsheet:

   ```sh
   node infra/scripts/cost-intelligence.mjs --format csv
   ```

## What the model separates

Each row reports the quantities below as separate fields; none is collapsed into another.

| Concept | Field | Meaning |
|---------|-------|---------|
| Navigation time | `timeSeconds.navigationSecondsPerAttempt` | Share of execution counted as navigation (`--navigation-share`, default 1 until per-phase measurements exist). |
| Effective execution time | `timeSeconds.effectiveExecutionSecondsPerAttempt` | Modeled browser journey duration: 1, 5, 10 or 30 s per profile. |
| Slot occupancy time | `timeSeconds.slotOccupancySecondsPerAttempt` | `(effective + infrastructure) / slotEfficiency`; what a slot is busy per attempt. |
| Infrastructure time | `timeSeconds.infrastructureSecondsPerAttempt` | Assumed per-attempt overhead outside execution, default `0.344 s`. |
| Retry time | `timeSeconds.retrySlotSecondsPerDay` | Slot seconds spent on attempts above `logicalRunsPerDay`. |
| Evidence consumption | `resources.*` | Per-attempt size, monthly written bytes, retained bytes, transfer bytes, retry evidence, DB growth. |
| Shared resources | `resources.dbGrowthBytes`, `resources.dbOpsPerDay`, `costUsd.fixed.database` | History growth and one shared database fee per modeled row. |
| Fixed costs | `costUsd.fixed.*` | Whole servers × server price, plus the shared database fee. |
| Variable costs | `costUsd.variable.*` | Retained-evidence storage and evidence egress at configured prices. |
| Idle capacity | `capacity.idleSlotFraction`, `capacity.idleSlotsAtMean`, `capacity.utilization` | Provisioned slots not used at the daily mean. |
| Units kept distinct | `timeSeconds.*`, `topology.*`, `capacity.*` | Worker, slot, browser process, physical server and execution are separate counts. |

## Throughput correction

The observed 25.40 runs/min implies a 2.362205 s **client cycle**, including
0.772 s queued and about 0.246 s outside the recorded 1.344 s execution.
See [profiling](../testing/execution-profiling.md). The default **hypothesis**
aligns the 1 s scenario with that execution mean, not with the client cycle.
It does not identify the actual overhead. Replace it with measured slot
overhead before provisioning. Under that assumption, with no contention or
retry, 10 and 30 s yield 5.80 and 1.98 attempts/min/slot respectively.

Observed relative efficiencies are reported in `observed`: 0.8974 for one worker/two slots (45.59 runs/min), 0.7900 for two workers/one slot (40.13 runs/min), and the two-worker/two-slot case aborted during warm-up at the 192-task ceiling. `--slot-efficiency` applies a damping factor; capacity fields remain arithmetic projections at full slot occupancy, **not a sustainable capacity guarantee**.

## Profiles and axes

Four modeling profiles ship, as scenarios until authorized external measurements exist:

| Profile | Modeled execution seconds |
|---------|--------------------------:|
| `synthetic-local` | 1 |
| `optimized-store` | 5 |
| `standard-store` | 10 |
| `complex-store` | 30 |

Grid defaults: stores `10,50,100,500,1000,5000,10000`; journeys per store `1,5,10`; intervals `5,15,30,60` minutes. Each option accepts a comma list to narrow the grid. A single value produces one row.

## Prices, formulas and sensitivity

Every price option defaults to `null`; `null` propagates to any total that depends on it, while a configured `0` is a real free price. Costs stay partial (`fixed.servers` may be known while `total` is `null`) when only some prices are supplied.

```text
logicalRunsPerDay          = stores * journeysPerStore * (1440 / intervalMinutes + manualPerJourneyDay)
attemptsPerRun             = (1 - p^(retries+1)) / (1 - p), or retries + 1 when p = 1
attemptsPerDay             = logicalRunsPerDay * attemptsPerRun
meanSlotConcurrency        = attemptsPerDay * slotOccupancySeconds / 86400
peakSlotConcurrency        = peakMultiplier * meanSlotConcurrency
workers                    = max(1, ceil(headroom * peakSlotConcurrency / slotsPerWorker))
servers                    = max(1, ceil(workers / workersPerServer))
provisionedSlots           = servers * workersPerServer * slotsPerWorker
estimatedMaxRunsPerDay     = provisionedSlots * 86400 / slotOccupancySeconds / attemptsPerRun
evidenceRetainedBytes      = attemptsPerDay * shots * captureBytes * ((1 - p) * successRetentionDays + p * failureRetentionDays)
transferBytesPerMonth      = evidenceRetainedBytes * readRatio
fixedCostUsd               = round2(servers * serverMonthUsd) + round2(databaseMonthUsd)
variableCostUsd            = round2(evidenceRetainedBytes / 1e9 * storageGbMonthUsd) + round2(transferBytesPerMonth / 1e9 * transferGbUsd)
perThousandUsd             = 1000 * componentUsd / logicalRunsPerMonth
costPerStoreMonthUsd       = totalCostUsd / stores
costPerWorkspaceMonthUsd   = totalCostUsd / workspaces
marginalCostPerJourneyUsd  = attemptsPerRun * ((evidencePerAttempt * retentionDays / 1e9) * storageGbMonthUsd + (evidencePerAttempt * retentionDays * readRatio / 1e9) * transferGbUsd)
retryCostUsd               = retryServers * serverMonthUsd + retryEvidenceRetainedBytes / 1e9 * storageGbMonthUsd + retryTransferBytesPerMonth / 1e9 * transferGbUsd
retentionCostUsd           = storage component of variableCostUsd
breakEvenStores            = ceil(fixedCostUsd / (pricePerStoreMonthUsd - variableCostUsd / stores)) when price > variable cost per store
grossMarginPct             = 100 * (revenueUsd - totalCostUsd) / revenueUsd
```

`row.sensitivity` exposes the per-1000-executions coefficient of each price, so a real quote can be substituted without re-deriving the model: `perThousandPerServerMonthUsd`, `perThousandPerDatabaseMonthUsd`, `perThousandPerStorageGbMonthUsd`, `perThousandPerTransferGbUsd`. `formulas` in the JSON repeats this list for consumers.

The full JSON also carries `pricing` (the configured inputs), `assumptions` (every knob labeled `derived`, `configured`, `hypothesis` or `theoretical`), `measurementNote`, and `observed`.

## Revenue, break-even and margin

Revenue is independent of infrastructure prices and stays `null` until a price is supplied:

- `--price-per-store-month-usd`: revenue `price * stores`; `breakEvenStores` is the store count where revenue covers fixed cost plus variable cost per store; margin is computed on the modeled row.
- `--price-per-thousand-executions-usd`: revenue `price * logicalRunsPerMonth / 1000`; `breakEvenUsdPerThousand` equals `perThousandUsd.total`.

`grossMarginUsd` and `grossMarginPct` are `null` whenever either the cost side or the revenue price is unknown. Negative margins are reported, not clamped.

## Envelope limits (optional)

Server limits are unknown unless supplied, so the script never assumes a limit:

- `--server-vcpu` + `--vcpu-per-slot`, `--server-memory-mb` + `--memory-mb-per-slot`, `--server-pids` + `--pids-per-slot` compute `envelope.slotsByCpu/Memory/Pids`, the minimum as `slotLimit`, and the first binding constraint name.
- `--server-storage-gb` checks retained evidence against available storage.
- `envelope.fits` is `false` if slots or storage do not fit, `true` if any supplied check passes and none fails, and `null` when no limit was supplied.

## Defaults and caveats

Workload defaults: 2% failure rate, 0 retries (max 3), 2× peak, 1.3× headroom, 0 manual runs, 1 slot per worker, 1 worker per server, 5 screenshots × 120,000 bytes per attempt, 3-day success / 14-day failure retention, 90-day history, 0.2 read ratio, 2 MB unbilled browser traffic per attempt. Every default is printed under `assumptions` with its basis.

Read every output with these limits:

- **No prices are invented.** An unset price stays `null`; the model never substitutes a placeholder tariff.
- **Nothing here is measured.** Browser time is a function of `--profile`, not an external shopping site; evidence sizes and ratios are modeling assumptions until measured.
- **Capacity fields are arithmetic at full slot occupancy**, not a sustainable capacity guarantee. Peak, headroom and slot efficiency exist so planned capacity can be conservative; observed runtimes still govern.
- **Independent of commercial billing.** The script computes modeled cost and optional margin; it does not read or write invoices, quotas or tenant pricing tables.
- **Servers are charged whole** and never pooled across customers; each row is provisioned for its own peak.
- **Rounding:** costs are rounded to 2 decimals, per-1000-executions and per-store/workspace figures to 4, marginal and retry-precision figures to 6, and topology counts are integers. `capacity` uses decimal `1e9` GB.

## Usage errors

Malformed or unknown input exits `2`, prints nothing on stdout and one message on stderr. That includes unknown options, invalid profile/interval/format, non-integer counts, failure rate outside 0–1 (or 0–100%), retries outside 0–3, headroom below 1, slot efficiency outside `(0, 1]`, navigation share or read ratio outside 0–1, failure retention shorter than success retention, and negative prices. `--help` prints this reference and exits `0`.

## Related

- `infra/scripts/capacity.mjs` and `docs/architecture/capacity-model.md` — original worker/storage/cost projection, intentionally unchanged.
- `docs/architecture/runtime-capacity.md` — measured browser-time runtime projections.
- `docs/testing/runtime-benchmarks.md` — 25.40/45.59/40.13 runs/min baselines and the 192-task ceiling.
- `docs/operations/resource-profiles.md` — 2 vCPU / 3 GiB component envelopes.
