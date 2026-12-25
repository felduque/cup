# Durable state

Run `pnpm migrate` before starting services. The migration takes an advisory lock, provisions the pinned Better Auth tables via the library migrator for an empty database, then installs each unapplied version (001, 002) and its marker. The auth migrator may use separate connections; back up before a version upgrade. Do not edit an applied migration. Follow the [drain and rollback procedure](execution-lifecycle.md).

| Responsibility | Representation |
|---|---|
| Identity | Better Auth user, account, verification, rate limit and session tables. Members join many users and workspaces. |
| Catalog | Workspace → stores → domains. One current challenge and verified timestamp per origin. Asset origins never confer ownership. |
| Journeys | Store → journey → append-only revisions. V1 JSONB definition parsed by Zod. Optional schedule keyed by journey. |
| Execution | FK to revision, scope snapshot, ordered attempts, step arrays and sanitized diagnostics as JSONB. Artifact metadata and a per-run usage record. |
| Scheduling | `occurrences` stores UTC intent including missed ranges, `fleet_slots` provides claim locks, `workspace_budget` reports used and reserved time. |
| Response | One live incident per journey, ordered events linking runs, channels and a delivery outbox. Encrypted secrets, write audit and heartbeat tables. |

UUIDs identify application resources; identity keys are opaque text. Times use `timestamptz` and UTC sessions. Composite keys enforce tenant/catalog consistency. Run history is indexed by workspace and queue time with 25-row pages. The overview uses fixed queries, not a query per store. Catalog lists are not yet paginated; incident and delivery windows are capped. Expiring a run removes its attempts/usage and nulls event links, not the incident timeline. Archiving retains revisions. The application writes new versions, but database administrators can modify them.
