# CUP: isolate capacity, not every module

Recommendation for 1.1, not deployed state. Keep a modular control application, separately scalable execution processes and one transactional authority. Spend the next reliability budget on **starting the right check on time**, not making an idle API faster.

## Today (Compose, not the native test fixture)

```mermaid
flowchart LR
  U[Console] --> A[Express + static Next export]
  A --> P[(PostgreSQL)]
  W[One loop: schedule, claim, execute, deliver, clean] --> P
  W <-->|private socket| B[Networkless Chromium server]
  W -->|pinned requests| S[Verified storefront]
  W --> E[Volume or private object store]
  A --> E
  W --> N[Notification providers]
```

`apps/worker/main.ts` awaits one `tick()` then sleeps one second. `loop.ts` dispatches **one** due schedule, claims **one** execution, waits for its retries, then processes **one** notification. Cleanup can add work. `infra/scripts/browser.mjs` rejects a second session while busy. The configured global ceiling (1 by default, validator maximum 8) is not a pool. Adding replicas without changing the ceiling, pairing sockets and sharing evidence is insufficient. Native results bypass that IPC boundary.

## Recommended interfaces (incremental)

```mermaid
flowchart LR
  subgraph Control
    C[Identity, RBAC, config, dashboard]
    T[Due scheduler]
  end
  subgraph Data
    P[(OLTP: schedule, queue, runs, incidents, outbox)]
    O[(Private evidence)]
    R[Retention and rollups]
  end
  subgraph Execution
    D[Capacity-aware runner]
    H[HTTP and API executor]
    B[Isolated browser slot]
    G[Policy and pinned egress]
  end
  C --> P
  T --> P
  P <-->|claim and fenced completion| D
  D --> H & B
  H & B --> G
  D --> O
  R --> P & O
  P --> N[Independent delivery loop]
```

Start with one codebase and artifact, separate commands, pools, quotas and failure domains. API owns membership, verification and immutable edits; scheduler owns **intended** UTC instants, not actual start times. Execution owns attempts, deadlines and validated network operations. Data owns atomic finalization, metering, incident transitions, delivery intents, evidence lifecycle and read models. Only delivery processes get provider credentials. Isolate long I/O from database locks. Ship the static console with the API until distribution or caching needs diverge.

### Proposed wire contracts, not new tables

| Contract | Required fields and invariant |
|---|---|
| `RunRequested.v1` | `workspaceId, storeId, journeyId, revision, runId, scheduledFor, kind, region, policyVersion, traceId, deadlineAt` plus typed monitor spec reference. Unique scheduled key `(workspace,journey,scheduledFor,region)`; manual key scoped to workspace and request. Keep a missed-slot ledger even when coalescing. |
| `Lease.v1` | `runId, attempt, fence, expiresAt, capabilities, workerId`. Claim only if a matching slot is reserved. Server clock, monotonically increasing fence per run, bounded renewals, rejection of expired, cancelled or mismatched completions. Revalidate authorization at execution. |
| `RunFinished.v1` | `eventId, runId, fence, workspaceId, revision, region, status, classification, stepId, timings, bytes, evidenceRefs, occurredAt, traceId`. Finalize once per valid claim; commit usage, incident, event and outbox together. Distinguish storefront, policy and infrastructure failures. |
| `Evidence.v1` | `workspaceId/runId/attempt/fence/objectId`, digest, content type, byte count, mask policy and expiry. Stage private, masked objects before recording references. Expire unreferenced uploads asynchronously; authorize reads by membership, never by path alone. |
| `Alert.v1` | Unique `(channel,eventId)`, per-incident sequence, attempt and deadline. Suppress stale recovery/open pairs, respect provider retry delays. After ambiguous external acceptance, duplicate delivery is possible. |

No cookies, raw DOM, webhook URLs or cleartext secrets in envelopes or traces. Read short-lived tenant-scoped secrets just in time. Consumers tolerate additive optional fields, quarantine unknown major versions without stalling the partition; dual-read old versions until queue age and replay horizons expire. Keep golden fixtures and old/new consumer contract tests. No dual execution to compare mutating workflows.

### Browser economics and containment

* Cold process per run remains the default for untrusted origins. A [context](https://playwright.dev/docs/browser-contexts) separates session state, not OS faults or renderer compromise. Never share a browser across unrelated organizations. For a trusted high-volume tenant, trial a tenant/region/policy-keyed warm process, **new nonpersistent context per run**, closing pages, downloads, listeners and context in `finally`. One active context initially. Compare state leakage, memory slope and blast radius, not just startup speed.
* Candidate recycling policy (unvalidated): retire after 50 jobs, 10 idle minutes or 70% of the memory limit; drain, terminate the process group on close timeout, discard on crash, failed sandbox probe or leak. At 85% memory pressure stop claims; at persistent CPU >75% halve new admissions; add one slot after five stable minutes below 60% CPU and 65% memory. Bound by tested CPU/RAM, tenant and destination quotas. Keep cancellation and lease renewal outside page deadlines.
* Route by region, capability, trust class, available slots and queue age. Weighted tenant fairness with manual reserve and starvation protection; when saturated shed optional diagnostics, report skipped slots, never silently drop alerts. Isolate heavy screenshot/mobile jobs. Use on-demand starts for infrequent tenants. Warm capacity only against measured startup SLOs.
* One runner/socket pair per slot today. For remote execution authenticate runner identity with mTLS and short-lived scoped grants; no public DevTools or unauthenticated WS ports. Match [Playwright major/minor](https://playwright.dev/docs/api/class-browsertype#browser-type-connect), pin browser image and sandbox profile together. Preserve network denial, DNS pinning and validation on **every** redirect and subresource. Test disconnects, stuck sessions, rejected peers and sandbox launch after recycling.

### Monitor taxonomy

| Kind | Genuine coverage | Guardrail |
|---|---|---|
| HTTP | TLS expiry, GET/HEAD status, redirects, headers, latency, static markers | Bounded bytes/time/hops; no browser claim for a static response. |
| API | Authorized synthetic read, JSON shape, response invariants, latency | Secret references, redact bodies; no arbitrary production mutation. |
| Browser | Rendered inventory, interaction, JS cart state, checkout field and visual evidence | Keep browser assertions and cadence even when HTTP succeeds. No real purchase. |
| Hybrid | HTTP diagnosis plus mandatory browser path with independent deadlines and correlated results | A failed preflight is not a passed or executed browser journey. Count coverage separately; optional diagnostic escalation cannot replace scheduled browser checks. |

## Future, only after measured triggers

```mermaid
flowchart LR
  C[Home control + transactional outbox] --> Q[Regional routing]
  Q --> A[Region A runner cells]
  Q --> B[Region B runner cells]
  A & B --> F[Fenced result intake]
  F --> C
  C --> E[Replayable events]
  R[Consented RUM intake] --> E
  E --> M[Rollups or OLAP]
  E --> I[Redacted discovery + DOM classifier]
  I --> V[Proposed revision and human approval]
  V --> C
```

One home writer per tenant; don't hold database locks over WAN. Regional agents pull work, spool bounded encrypted results, maintain region-local evidence and reject stale grants during partitions. Failover requires explicit reassignment/fencing and residency permission. Record region divergence separately from global outages. Intelligence is an asynchronous consumer, never a synchronous checkout dependency. Version normalized, redacted DOM features and model outputs by tenant; no customer training by default. Treat page text as hostile. Require provenance, confidence, offline replay, staging canary and explicit approval before activating self-healing edits; never loosen intent/egress rules. Rate-limit and sample consented RUM separately; segregate identifiers and deletion requests. Report economic impact as a range based on customer-provided conversion and order value, uncertainty and overlap, never equate a synthetic failure with lost revenue.
