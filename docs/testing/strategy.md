# Acceptance gates

Use a non-root user with free loopback ports 4319, 4320, 4321 and 54389. Run suites sequentially. Each integration process creates a temporary PostgreSQL cluster with fresh random credentials and a local SMTP sink. The storefront has no access to the database. Never point tests at a deployment. `NODE_ENV=test` disables Telegram delivery.

| Gate | Evidence |
|---|---|
| Definition safety and state transitions | `pnpm test` |
| Reset token replay, sessions, profile | `tests/auth.ts` |
| Tenant access, verification, revision history, duplicate jobs and cancellation | `tests/integration.ts` |
| Real screenshots, incident opening and recovery, mail, retention, DB restart | `pnpm integration` |
| Occurrence admission, quotas, fencing, independent roles and process recovery | [Resilience matrix](execution-resilience.md) |
| Cold browser execution and durable queue paths | [Execution benchmarks](execution-benchmarks.md) |
| Interactive path | `pnpm build` then `pnpm e2e` |
| Resource envelope | `pnpm bench`, see [method](benchmarks.md) |
| Container configuration | `node_modules/.bin/tsx --test tests/docker.test.ts` with Docker Compose installed |
| Isolated browser startup | `sh infra/scripts/compose-demo.sh smoke` against a healthy, idle Docker demo |

The integration clock advances the next scheduled instant in a disposable database instead of waiting 20 minutes. The dispatcher and browser are real. Lease expiry is injected, not a power-loss test. Restore and remote services require separate staging validation. A failed or unavailable check is not a pass.

## Disposable Docker acceptance

Stop other demos first. The test writes a temporary challenge and fault switch to the bind-mounted store directory. Use a **new** project, blank `.local/docker/store`, and throwaway credentials (the same required keys as the production file, with `APP_URL=http://127.0.0.1:44317`, `CRP_PORT=44317`, `SMTP_URL=smtp://mail:1025`, `MAIL_FROM=demo@example.test`). Point `CRP_ENV` at the private file. These commands are for a local Unix Docker socket only.

```sh
sh infra/scripts/prepare-browser.sh
mkdir -p .local/docker/store
dc() { docker compose --env-file "$CRP_ENV" -p crp-accept-d605 -f compose.yaml -f compose.demo.yaml "$@"; }
dc --profile ops build
dc up -d --wait db mail browser
dc run --rm --no-deps migrate
dc up -d --no-build --wait api worker
CRP_DISPOSABLE_STACK=crp-accept-d605 node_modules/.bin/tsx --test tests/docker-flow.ts
dc stop
```

Do not point the test at the persistent demo. The temporary account and results remain in that test project's database until its disposable volumes are explicitly removed.
