# Runtime demand: a measured input, not a capacity guarantee

Run `node infra/scripts/capacity.mjs --runtime`. This separate mode keeps the historical 864-row grid intact. The six-run container demo reported 6,173 browser ms, one attempt per run (four passes and two controlled failures). That is 1.029 s/attempt for this local mix only. One verified 7,074-byte PNG gives a **lower bound** of 1,179 evidence bytes/run, not an estimate of all screenshots.

| Shops | Runs/day | Mean occupied browsers | Theoretical slots with margin | Minimum evidence writes GB/30 days |
|---:|---:|---:|---:|---:|
|10|4,800|0.057|1|0.170|
|50|24,000|0.286|1|0.849|
|100|48,000|0.572|2|1.698|
|500|240,000|2.858|8|8.489|
|1,000|480,000|5.716|15|16.978|

Five journeys per shop every 15 minutes, zero retries, 2× peak and 1.3× margin before rounding. This is average browser demand, not queue clearance at synchronized peaks. Neither the slot count nor workspace quotas are guaranteed: even one shop at 10 s/run would need 4,800 browser seconds/day, above the 3,600 default. At the observed [100k history slope](../testing/database-growth.md), 10 shops would add about 258 MB of database relations/month before cleanup, excluding WAL.

## Price a scenario

`node infra/scripts/capacity.mjs --runtime '{"workersPerServer":2,"slotsPerWorker":1,"workspaceCount":10,"failureRate":0.1,"retries":1}'`

Add `serverMonthUsd` (allocated monthly cost of the shared host) and `storageGbMonthUsd` (decimal GB-month) to the JSON to calculate dollars. `bytesPerAttempt` replaces the evidence floor. Prices default to unknown, **not zero**. Workers share the server ceiling; neither worker nor slot equals one host. Only supply `workersPerServer` after testing the actual envelope. This example is a what-if, not a sizing recommendation.

Attempts/run = 1 + p + … + p^retries. The retry increment assumes equal attempt duration. `storageUsd` models a full month of written evidence held for one month; it is not actual billed retention. Cost per thousand = 1,000 × (allocated servers + evidence storage) / monthly logical runs. Per workspace is an equal allocation across `workspaceCount`. Transfer, backups, database hosting outside that allocation and operations are excluded. Without a tariff and a measured host budget there is no defensible dollar figure.
