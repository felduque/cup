# ADR 003 — Scale isolated browser slots, not shared sessions

Proposed for 1.1.

Each production browser socket admits one active session. A fresh context clears session state but cannot contain a browser-process compromise. Keep one network-denied browser per active slot, a private worker bridge and policy-checked requests. Add independent pairs, not consumers competing for the same socket.

Accept cold startup cost for untrusted sites. Consider tenant-specific reuse only after [BROWSER](../architecture/scalability-roadmap.md) isolation, cost and soak gates. Use HTTP for separately specified checks, never as silent fallback for missing browser coverage. Revert to cold starts on any contamination or lifecycle failure.
