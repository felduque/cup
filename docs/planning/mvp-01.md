# MVP 01 · local acceptance plan

The release gate is a real, isolated browser run, not a populated dashboard. No remote deployment, real orders or production credentials. See the [acceptance report](acceptance.md) for verified results and open blockers.

| Stage | Dependency and boundary | Gate | Progress |
|---|---|---|---|
| 1 Foundation | empty directory → pnpm workspace, shared strict v1 schema, service contracts | locked install, invalid definitions rejected | RED missing module → 1 pass, tsc clean; lock generated |
| 2 Identity & catalog | 1 → Better Auth, SQL, scoped REST, verified domains, immutable revisions | new account, reset, denied tenant switch, TXT challenge | local verification, single-use reset, account, tenancy and immutable history passed; public DNS not exercised |
| 3 Browser | 1 → isolated Playwright executor without DB access | local controlled store, policy, limits, safe captures | Engine tests and sandboxed Linux/arm64 Docker checkout passed |
| 4 Console | 1 → static Next export, forms, operations dashboard | typecheck, build, keyboard-accessible visual scenario | 14 editor tests, static build and Chromium path passed; no formal accessibility audit |
| 5 Dispatch | 2+3 → durable schedule, claim, attempts, evidence, usage | duplicate, cancellation, lease, retention and quota probes | partial: normal and restart paths passed; `tests/legacy-dispatch.ts` fails for invalid stored revisions |
| 6 Response | 5 → incident transaction and delivery outbox | two failures, two successes, mail and delivery history | unit transition, incident and SMTP sink passed; Telegram not contacted |
| 7 Distribution | 2–6 → Compose, runbooks | config, no public DB, backup/restore procedures | Both models built and started; migrations, restart, browser, screenshots and SMTP passed. `.env.example` write denied; variables documented in production runbook. |
| 8 Acceptance | all → integration + UI E2E, benchmark, independent verification | §20 checks, §23 scenario, explicit gaps | 47 component, 3 service and 1 visual test green, 1 additional regression failed; [benchmarks](../testing/benchmarks.md) and [acceptance report](acceptance.md); two fixes independently confirmed |

## Contracts before implementation

- Same origin. Express 5 serves Next's static output and `/api`; Better Auth owns `/api/auth/*`. PostgreSQL provides relations, unique active runs, leased jobs, history and JSONB version snapshots. No cross-service dual writes. Polling trades idle queries for fewer VPS services.
- User → memberships → workspace → stores → domains and journeys → versions + schedules → executions → attempts → steps/artifacts. Incidents correlate terminal site failures; events and channel outbox are transactional. Encrypted secrets, usage and audit stay tenant scoped. Never trust a route ID without membership and a tenant predicate.
- UI and worker share `packages/contracts/index.ts`. Worker sends only a scoped job to the browser, never DB credentials. Treat store HTML, DNS and redirects as hostile. Production must fail closed when restricted execution is unavailable. No JavaScript editor. Controlled test fixtures are not a production override.
- Test policy: first fail deterministic schema/engine/domain tests, real PostgreSQL integration with independent accounts, Chromium against loopback fixture only in tests, SMTP sink, production build and resource samples. No previous CLI to compare. Static documents and first-time wiring use readback/build instead of artificial RED.
- Risks: 7.4 GiB free, no Docker daemon or host PostgreSQL, Linux sandbox not provable on macOS. Prefer a packaged PostgreSQL binary for disposable tests only. No public infrastructure calls during acceptance. Verify production isolation separately before shipping.

Sources: [PostgreSQL locking](https://www.postgresql.org/docs/current/sql-select.html), [pg transactions](https://node-postgres.com/features/transactions), [Next static export](https://nextjs.org/docs/app/guides/static-exports), [Better Auth](https://www.better-auth.com/docs/integrations/express), [Playwright](https://playwright.dev/docs/network), [pnpm](https://pnpm.io/workspaces).
