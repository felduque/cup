# ADR 004 — Separate live tenant invariants from historical volume

Proposed for 1.1.

The partial unique index on active journeys spans time. Partitioning the current execution table by date would not preserve that constraint unchanged. Keep claims and identity unpartitioned. Introduce independently expirable facts and private evidence references before moving history. Use one regional object backend before a second execution host.

Accept reconciliation and orphan sweeping in exchange for bounded transactional storage. Reject dual authoritative writes and immediate OLAP adoption. Revisit at [DATA, OBJECT or OLAP](../architecture/scalability-roadmap.md) with a verified restore, retention enforcement and late-event replay.
