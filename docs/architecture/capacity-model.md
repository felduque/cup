# Capacity and cost model

Use `infra/scripts/capacity.mjs` to project worker capacity, storage growth and a hypothetical monthly USD cost for any store, journey and schedule combination. Every figure is arithmetic on documented inputs. **Nothing is measured**: no store, browser or cloud bill was observed, so treat each row as a projection and read its `basis` label before quoting it.

## Quick path

1. Print the default six-row cost table:

   ```sh
   node infra/scripts/capacity.mjs --summary --format table
   ```

2. Model one case with an explicit schedule and workload:

   ```sh
   node infra/scripts/capacity.mjs --stores 1000 --journeys 5 --interval 15m --duration 10s
   ```

3. Export the full grid for a spreadsheet:

   ```sh
   node infra/scripts/capacity.mjs --format csv > /tmp/capacity.csv
   ```

## Cost denominators

Two different questions need two different denominators. Conflating them is the easiest way to misquote this model.

| Question | Field | Formula |
|----------|-------|---------|
| Cost of 1000 **executions** | `perThousandUsd` | `1000 * costUsd / logicalRunsPerMonth` |
| Cost of one **customer** | `costPerClientUsd` | `costUsd.total` |
| Cost per customer if one client owns each store | `costPerClientPerStoreUsd` | `costUsd.total / stores` |

`perThousandUsd` divides by logical runs, never by customers: a single customer already executes thousands of runs per month, so per-1000-executions is far smaller than per-customer. All `perThousandUsd` components are quoted to 4 decimals.

## Default cost table

Six store sizes at 5 journeys per store, a 15 minute interval and 10 second runs, with the default knobs of 2% attempt failure, no retries, 2× peak and 1.3× headroom. Rows come from `node infra/scripts/capacity.mjs --summary --format table`.

| Stores | Runs/day | Attempts/day | Peak slot concurrency | Workers | USD/month | USD per 1000 executions |
|--------|---------:|-------------:|----------------------:|--------:|----------:|------------------------:|
| 10 | 4,800 | 4,800 | 1.22 | 2 | 81.98 | 0.5693 |
| 100 | 48,000 | 48,000 | 12.22 | 16 | 656.60 | 0.4560 |
| 500 | 240,000 | 240,000 | 61.11 | 80 | 3,283.01 | 0.4560 |
| 1,000 | 480,000 | 480,000 | 122.22 | 159 | 6,525.22 | 0.4531 |
| 5,000 | 2,400,000 | 2,400,000 | 611.11 | 795 | 32,626.11 | 0.4531 |
| 10,000 | 4,800,000 | 4,800,000 | 1,222.22 | 1,589 | 65,211.41 | 0.4529 |

Read this table as a shape, not a quotation:

- **Compute dominates, not the fixed fee.** A whole worker costs `720 h × 0.04 USD = 28.80 USD` of compute against a `12.00 USD` instance fee, so compute is the majority line at every row.
- **Whole workers are charged.** Provisioning rounds up to complete instances; fractional vCPU would be optimistic pooling of another customer's spare capacity.
- **Peak, not mean, decides workers.** Peak is 2× the daily mean *slot* concurrency, which already includes the one-second loop sleep per run.
- **Per-1000-executions is nearly flat** above 100 stores because the per-run cost stops changing once the worker count is large; the 10-store row is higher because it pays for a minimum of two workers.
- **These unit prices are invented.** They are reasonable-shaped placeholders, not vendor prices. Replace them with real quotes before any decision.

## Scenarios

The grid crosses the axis values with three named stress bundles. `--scenario` selects a subset; explicit single-case knobs always win over the bundle value they overlap.

| Scenario | Overrides | Intent |
|----------|-----------|--------|
| `baseline` | 2% failure, 0 retries, 2× peak, 0 manual | Steady state. |
| `degraded` | 20% failure, 2 retries | Retry storms and longer failure evidence retention. |
| `burst` | 3× peak, 1.5× headroom, 10 manual/journey/day | Traffic spikes and operator-triggered runs. |

The default output is 288 grid cells (6 stores × 3 journey counts × 4 intervals × 4 durations) per scenario, so 864 rows across the three scenarios.

## Formulas

Per grid row, with `p` the attempt failure rate and `r` the retry count:

| Quantity | Formula |
|----------|---------|
| Runs per journey per day | `1440 / intervalMinutes + manualPerJourneyDay` |
| Logical runs per day | `stores * journeysPerStore * runsPerJourneyDay` |
| Logical executions per second | `logicalRunsPerDay / 86400` |
| Attempts per run | `(1 - p^(r+1)) / (1 - p)`, and `r + 1` when `p = 1` |
| Attempts per day | `logicalRunsPerDay * attemptsPerRun` |
| Attempt executions per second | `attemptsPerDay / 86400` |
| Mean browser concurrency | `attemptsPerDay * durationSeconds / 86400` |
| Mean slot concurrency | `(attemptsPerDay * durationSeconds + logicalRunsPerDay * 1) / 86400` |
| Peak concurrency | `peakMultiplier * meanSlotConcurrency` |
| Provisioned concurrency | `headroom * peakConcurrency` |
| Workers | `max(1, ceil(provisionedConcurrency))` |
| vCPU | `workers` (whole instances) |
| CPU hours per month | `workers * 720` |
| DB operations per day | `logicalRunsPerDay * 4 + attemptsPerDay * 6 + attemptsPerDay * durationSeconds * 1` |
| DB growth bytes | `attemptsPerDay * 2048 * historyDays + logicalRunsPerDay * 900 * historyDays` |
| Evidence per attempt | `shots * captureBytes` |
| Retained share (days) | `(1-p) * successDays + p * failureDays` |
| Retained evidence bytes | `attemptsPerDay * evidencePerAttempt * retainedShareDays` |
| Transfer bytes per month | `evidenceRetainedBytes * readRatio` |
| Browser traffic bytes per month | `attemptsPerDay * 30 * browserBytesPerAttempt` |
| Cost: compute | `round2(workers * 720 * computeCostPerVcpuHour)` |
| Cost: fixed | `round2(workers * fixedCostPerWorkerMonth)` |
| Cost: storage | `round2(evidenceRetainedBytes / 1e9 * storageCostPerGbMonth)` |
| Cost: transfer | `round2(transferBytesPerMonth / 1e9 * transferCostPerGb)` |
| Cost: total | sum of the four rounded components |
| Per-1000 executions | `round4(1000 * component / logicalRunsPerMonth)` |

Three choices deserve explicit justification:

- **The one-second loop sleep is a historical provisioning assumption.** At `8b95900` the worker delayed 1000 ms after each tick. The calculator retains that baseline. In 1.1A the execution loop polls after an empty claim or error, not after every successful run. Do not interpret baseline slot seconds as measured 1.1A capacity.
- **The 900 B history metadata is database growth, not evidence.** Run rows live in PostgreSQL under `historyRetentionDays`. They are never PNG bytes, never part of the workspace artifact budget, and never billed as object storage or transfer.
- **Retention is weighted per attempt.** Attempts per day already includes retries. For 240 runs/day at 50% failure and two retries, expect 420 attempts: 210 successful and 210 failed. At 600,000 bytes per attempt this retains 2.142 GB, not 3.7485 GB.

The lease pulse is `attemptsPerDay * durationSeconds * 1` statements, matching the `setInterval(..., 1000)` renewal in `apps/worker/loop.ts`.

## Measured versus assumed

Each entry in `assumptions` carries a `basis` label:

| Basis | Meaning in this model |
|-------|-----------------------|
| `theoretical` | Arithmetic identity or a repository default read from the schema, worker loop or contracts. |
| `hypothesis` | An input chosen for planning (failure rate, peak multiplier, PNG size, browser bytes, RAM, unit prices). Replace it with a measurement when one exists. |
| `derived` | Computed from other assumptions rather than read or chosen. |
| `measured` | Reserved for observed data. This script emits none, so `measured` is always `[]`. |

`browserBytesPerAttempt` is **unbilled ingress**: it estimates how many page, image and script bytes a run fetches so the network can be sized. It is reported as `browserTrafficBytesPerMonth` and never added to the USD total, because this model charges egress only.

## Avoiding optimistic pooling

- Workers come from **peak × headroom**, never from the daily mean.
- Provisioning charges **whole workers** for vCPU and RAM; fractional capacity would silently borrow another customer's idle hardware.
- One browser slot per worker: raising throughput means adding isolated workers, not sharing one socket.
- No customer shares spare capacity or a fixed instance fee, so totals stay per-customer additive.

`evidenceWithinBudget` is a **flag only**. The calculator enforces no artifact cap and truncates nothing; it reports whether retained evidence exceeds `--max-bytes` so a reader can see the pressure. Real capture limits live in the worker's transport code.

## Options

| Option | Default | Purpose |
|--------|---------|---------|
| `--stores` | `10,100,500,1000,5000,10000` | Grid axis; accepts a comma list. |
| `--journeys` | `1,5,10` | Grid axis; journeys per store. |
| `--interval` | `5,15,30,60` | Grid axis; must be one of `5,15,30,60,360,720,1440` minutes. |
| `--duration` | `5,10,20,45` | Grid axis; seconds per execution, `s` or `m` suffix. |
| `--failure-rate` | `2%` | Attempt failure probability, `0–1` or `0–100%`. |
| `--retries` | `0` | Retries per run, `0–3`, matching the journey contract. |
| `--peak-multiplier` | `2` | Peak over the daily mean slot concurrency. |
| `--headroom` | `1.3` | Provisioning over peak; must be at least `1`. |
| `--manual-per-journey-day` | `0` | Manual and preview runs per journey per day. |
| `--scenario` | all three | `baseline`, `degraded`, `burst`; comma list. |
| `--shots` | `5` | Screenshots retained per attempt. |
| `--capture-bytes` | `120000` | Bytes per screenshot, `B/ KB/ MB/ GB`. |
| `--max-bytes` | `104857600` | Workspace artifact budget; reported, not enforced. |
| `--history-retention` | `90` | Run history days. |
| `--success-retention` | `3` | Successful evidence days. |
| `--failure-retention` | `14` | Failed evidence days; may not be shorter than success. |
| `--compute-cost` | `0.04` | Hypothetical USD per vCPU-hour. |
| `--fixed-cost` | `12` | Hypothetical USD per worker-month. |
| `--storage-cost` | `0.023` | Hypothetical USD per GB-month. |
| `--transfer-cost` | `0.09` | Hypothetical USD per GB of egress. |
| `--read-ratio` | `0.2` | Fraction of retained evidence read per month. |
| `--browser-bytes` | `2000000` | Browser bytes per attempt, unbilled ingress. |
| `--ram-per-worker` | `1024MB` | RAM per worker, `MB` or `GB`. |
| `--format` | `json` | `json`, `table` or `csv`. |
| `--summary` | off | Assumptions plus the six-row default table, no grid. |
| `--help` | off | Usage text. |

Units are normalised before use: `10s`, `15m`, `120KB`, `1.5GB`, `90d`, `2%` and `$0.04` all parse, and an unsupported unit is a usage error. Unknown options, non-numeric values, out-of-range probabilities, an interval outside the schedule allowlist and a failure retention shorter than success retention all exit `2` with a message on stderr and no partial model on stdout.

## Worked example

```sh
node infra/scripts/capacity.mjs --stores 1 --journeys 1 --interval 15m --duration 10s \
  --failure-rate 0% --retries 0 --manual-per-journey-day 0
```

Baseline row (`scenario: "baseline"`), 96 logical runs per day, 96 attempts per day:

- Executions per second: `96 / 86400 = 0.001111`.
- Mean browser concurrency: `96 * 10 / 86400 = 0.011111`.
- Mean slot concurrency: `(96 * 10 + 96 * 1) / 86400 = 0.012222`.
- Peak: `2 * 0.012222 = 0.024444`; provisioned: `1.3 * 0.024444 = 0.031778`; workers: `1`.
- Compute: `1 * 720 * 0.04 = 28.80`; fixed: `1 * 12 = 12.00`; total: `40.80`.
- Per 1000 executions: `1000 * 40.80 / 2880 = 14.1667`.
- DB operations per day: `96 * 4 + 96 * 6 + 96 * 10 * 1 = 1920`.
- Retained evidence: `96 * 5 * 120000 * 3 = 172,800,000` bytes.
- Browser traffic: `96 * 30 * 2000000 = 5,760,000,000` bytes, unbilled.

## Caveats

- Cost inputs are hypothetical. The table shows the cost *shape* and the dominant driver (whole workers), not a price you can sign.
- Concurrency is a duty-cycle average with a peak multiplier on top. It does not model slow-start, per-step variance or a shared database connection ceiling.
- The retention weighting is a projection: `Σ p^k` treats attempts as independent and ignores whole-run cancellation.
- Storage assumes fixed screenshot size and no compression drift. Real PNG size varies with page content.
- The model excludes database instance cost, load balancer, DNS, monitoring, and the operator's own time.
- 10,000 stores is a projection far beyond anything this repository has run. Cross-check the top rows against a real staging benchmark before planning.

## Next step

Pair this model with an isolated performance probe before committing to any topology. If a projected row would drive a purchase, measure the equivalent staging run first and replace the `hypothesis` entries with observed values.
