# ADR 001 · one transactional store, one HTTP origin

Accepted for local MVP. Use the pinned Next/React static client and Express 5 modular handlers with Better Auth. No server-rendered console or Nest container is required to serve an authenticated dashboard. SQL via `pg` makes composite foreign keys, advisory locks, outbox writes and partial indexes explicit. No generated ORM, Redis, BullMQ or Turbo cache to provision. Tradeoff: polling, handwritten SQL, limited orchestration, fewer diagnostics than a specialized queue.

Use the shared Zod boundary, browser-native controls and CSS instead of a component generator, additional state cache and form framework. This limits dependencies but puts accessibility, validation and translation coverage on this project. The automation engine takes a typed job and cancellation signal, not an HTTP request or database handle. The embedded PostgreSQL wrapper is a **development-only beta distribution**, not the production server choice.
