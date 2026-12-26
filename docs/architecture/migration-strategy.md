# Migration strategy: preserve the right to stop

No rollout was executed. Each gate requires a disposable rehearsal, an owner, an agreed error budget and a rollback test. Keep the same workload trace (arrival timestamps, organizations, browser versions, durations, failures and evidence policy) on both sides. Do not run replay traffic against merchants. Use the [contract proposal](target-architecture.md) and [entry criteria](scalability-roadmap.md).

## From one host to many

| Stage | Move and evidence required | Abort / rollback |
|---|---|---|
| 0. Recoverability | Snapshot encrypted keys separately. Dump PostgreSQL, pair object manifest and restore to a clean host. Verify roles, revision links, PNG access/denial, dedupe keys and latest complete schedule cursor. Establish RPO/RTO by timing, not configuration. | No expansion without verified restore. Preserve previous binaries, schema and immutable backups. |
| 1. Modular processes | Introduce versioned requests and separate dispatcher, claims, delivery and janitor commands in the same image. First shadow **decisions only**; compare planned slots with the current scheduler for seven days. Enforce unique intent and quarantine malformed revisions before enabling. | Switch scheduling ownership by tenant in one DB transaction. Fence the old owner; finish leases before reverting, replay only missing eligible slots. |
| 2. Shared storage | Put DB on private, monitored storage. Use distinct runtime/migration roles, TLS and bounded pools. New evidence writes use a private regional bucket with an explicit backend locator. Copy old objects idempotently, verify size/digest and tenant access; read by locator with restricted fallback. | Keep old store read-only through retention. Revert writes, retain readers for new objects; never expose bucket URLs as auth. |
| 3. Second host | Add a private runner pair, not another full stack. Same pinned images; no public Postgres or exposed browser sockets. Start in one region with low RTT, private authenticated connectivity, a dedicated slot and tenant allowlist. Reserve DB capacity and update global and per-tenant caps together. No duplicate scheduler. | Stop new claims, drain within deadlines, fence remaining leases, reconcile and return slots to the first host. Inspect orphan uploads, attempts, duplicate sends and per-tenant wait. |
| 4. Cells | When a central pool no longer fits, expose authenticated claim/result APIs, regional dispatch and a bounded event relay. Separate history by tenant home region. Shadow analytics via outbox with watermark, lag alerts, schema IDs and idempotent upsert. | Stop relay at durable cursor and replay from the old authority. Do not move tenant data or fail over across restricted jurisdictions. |

**Canary:** start with synthetic tenants, then opt-in 1%, 10%, 50%, 100% of work, not merely customer count. Hold each for a full peak cycle and a retry window. Compare p95 dispatch lag and claimed-to-start, p99 queue age, stale completions, missing evidence, redaction, cost per measured run and data parity. Abort immediately on cross-tenant access, unexpected outbound traffic or a duplicated business action. Roll back on sustained >10% latency regression or >0.5 percentage-point increase in infrastructure failures over a 30-minute matched window; low sample size means extend the trial, not success.

## Irreversible mistakes to avoid

* **Schema:** expand → snapshot high-water mark → backfill bounded chunks with resumable cursors → reconcile counts, hashes and incident transitions → switch reads → contract only after maximum retry and rollback horizon. Use UTC boundaries and migration lock/statement timeouts. Do not rename or drop the only working columns on cutover.
* **Queue:** exactly one schedule authority and one completion authority. Publish by transactional outbox, persist a consumer inbox keyed by logical event, acknowledge after durable commit. A new broker receives shadow messages with credentials removed, not jobs that can launch browsers. Compare loss/duplication after producer death, broker restart and partition. Keep replayable history until reconciliation.
* **Analytics:** compare tenant/day/region counts and weighted ratios exactly, and duration quantiles within a declared approximation error. Preserve status taxonomy and raw sampled rows until audits pass. Verify erasure and late corrections before changing the read path.
* **Browser:** compare cold processes with disposable contexts on identical traces, test user-data leakage across subsequent jobs and crash fan-out. A throughput improvement cannot compensate for a weaker sandbox. Keep a cold path selectable per tenant.
* **Orchestration:** start with versioned Compose per host, externally controlled rollout inventory, health checks and manual drain. Before adopting an orchestrator, compare node replacement time, secret distribution, scheduler fairness, zone loss, upgrade/rollback effort and on-call hours including control-plane cost.

## Startup gate and controlled recovery (1.1C)

1. Drain traffic and stop all worker roles. Snapshot the database and check
   restore access. Never change the schema under admitted processes.
2. Run `pnpm migrate` once with the release image and migration identity.
   The transaction takes advisory lock 71000 before checking the ordered
   ledger. Repeat invocations serialize. No service performs automatic DDL.
3. Start workers, then the API. `/health` only proves liveness. `/ready`
   must return 200 with a healthy execution worker before routing traffic.
   Each request except liveness incurs one schema query before admission. Workers
   fail startup before registering or claiming; restart them after repair.
4. `MIGRATIONS_PENDING` means a missing ledger or suffix. `SCHEMA_INCOMPATIBLE`
   means an unexpected version or failed structural check. These are targeted
   checks, not a full catalog audit. For `DATABASE_UNAVAILABLE`, check connectivity
   and permissions. Never edit the ledger to suppress a failure.

On `MIGRATION_FAILED`, keep traffic drained. Verify the ledger and snapshot;
the CUP transaction rolls back, but initial auth setup uses its own connection.
Retry only after fixing the cause. For rollback, restore the matching snapshot
into an isolated database and validate the previous release before switching;
do not drop additive objects in place. For local integration with a busy default
port, set `CRP_TEST_PG_PORT` to a free loopback port (default 54389).
