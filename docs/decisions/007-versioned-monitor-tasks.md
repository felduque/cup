# 007 — Version monitor tasks independently of the Browser wire protocol

**Decision:** Keep the journey as the tenant-scoped monitor identity. Store
configuration with its immutable revision, not in one mutable row per engine.
Keep schedule, store and incident identity outside the task.

Browser v1 needs neither a rewrite nor a discriminator added to historical
JSON. The v2 reader selects an engine from a validated task. A hybrid embeds
only leaf tasks; cross-monitor conditions belong to scheduling, not this tree.

This avoids parallel queues and preserves the meaning of prior runs. It also
requires dual readers before enabling v2 writes. The existing Browser worker
protocol must not be sent v2 tasks. Drain incompatible claimants before rollout.
