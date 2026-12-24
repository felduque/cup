# Production prerequisites — not a deployment approval

Use only `compose.yaml` in an isolated staging rehearsal, never the demo override or local launcher on a real host. No proxy or production service has been changed. Both Compose models built and started on Docker Desktop Linux/arm64. Production mode was rehearsed with disposable credentials on loopback, not a public origin or an Ubuntu VPS.

Check **every role's container health** as well as `/ready`. Each role writes its own progress probe; a failed cycle makes only that role unhealthy. The execution probe requires a successful cycle within 180 seconds (allowing for long browser runs). `/ready` is stricter: it requires a fresh execution worker with recent `last_success`, so the API can be serving while execution is down, and a healthy scheduler, notifier or retention role cannot make readiness green. Read [execution plane](../architecture/execution-plane.md) before changing slots or intervals.

Prepare configuration outside the checkout using a restricted secret manager or a private mode-0600 environment file. No `.env.example` was written. Generate `POSTGRES_PASSWORD`, `DB_PASSWORD`, `DATA_KEY` and `BETTER_AUTH_SECRET` **independently** with `openssl rand -hex 32`. Never paste real values into shell history, tickets or build arguments. Set `CRP_ENV` to the absolute path to your environment file. Required file keys:

```dotenv
APP_URL=https://monitor.example.com
MAIL_FROM=alerts@example.com
SMTP_URL=
POSTGRES_PASSWORD=
DB_PASSWORD=
DATA_KEY=
BETTER_AUTH_SECRET=
```

Set authenticated SMTPS credentials in `SMTP_URL`, using URL escaping. The database entrypoint creates `crp_app` on first initialization only. Do not change the stored password without rotating it in PostgreSQL. Compose supplies `DATABASE_URL` from `DB_PASSWORD` internally. The application role is not a cluster administrator but currently also owns its schema objects. `CRP_PORT` controls only the host loopback port, default 4300. Reserve that port before staging.

```sh
sh infra/scripts/prepare-browser.sh
docker compose --env-file "$CRP_ENV" -f compose.yaml --profile ops config -q
docker compose --env-file "$CRP_ENV" -f compose.yaml --profile ops build --check
docker compose --env-file "$CRP_ENV" -f compose.yaml --profile ops build
docker compose --env-file "$CRP_ENV" -f compose.yaml up -d --wait db browser
docker compose --env-file "$CRP_ENV" -f compose.yaml run --rm --no-deps migrate
docker compose --env-file "$CRP_ENV" -f compose.yaml up -d --no-build --wait api worker scheduler notification retention
curl -fsS http://127.0.0.1:4300/ready
```

Do not print resolved Compose configuration containing secrets. `migrate` is explicitly invoked, not run on restarts. Existing Caddy may eventually proxy the configured HTTPS origin to the loopback port; do not change the proxy during local testing. Browser IPC is a private named volume; never share it with unrelated services. The execution worker admits as many browser sessions as its claim slots (`WORKER_SLOTS`, default 1) and launches a fresh sandboxed Chromium per connection; it never pools or shares a session. See [Compose networking](https://docs.docker.com/compose/how-tos/networking/), [Playwright Docker](https://playwright.dev/docs/docker) and the [PostgreSQL image](https://hub.docker.com/_/postgres) for prerequisites.

The browser drops all capabilities and restores only `SYS_CHROOT` for Chromium's namespace sandbox. With all capabilities dropped, Chromium failed at `sys_chroot` despite a healthy socket. The browser now launches and closes a sandboxed probe before binding that socket. Keep the pinned seccomp profile, `network_mode: none`, non-root UID, read-only root and no-new-privileges. The API, every worker role and the migrator receive no additional capabilities.

| Setting | Requirement |
|---|---|
| `APP_URL`, `HOST`, `PORT` | Public HTTPS origin, internal listener address, port 4300. Publish only on host loopback behind existing Caddy. |
| `DATABASE_URL` | Private PostgreSQL DSN, least privilege, separate migration access. Do not publish a host database port. |
| `DATA_KEY`, `BETTER_AUTH_SECRET` | Independent random secrets: 32 bytes hex, and at least 32 high-entropy characters respectively. Rotate only with re-encryption/session procedures. |
| `SMTP_URL`, `MAIL_FROM` | Authenticated `smtps://` URL, verified sender. Use a private secret source. |
| `ARTIFACT_DIR` | Persistent private directory, worker writes, API reads. |
| `S3_BUCKET`, `S3_ENDPOINT`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Optional private S3-compatible storage instead of filesystem. Restrict bucket permissions and endpoint. |
| `HISTORY_DAYS`, `SUCCESS_DAYS`, `ERROR_DAYS` | Positive integers; defaults 90, 3, 14. |
| `WORKER_SLOTS`, `CONCURRENCY`, `CRP_STAGING_ORIGINS` | `WORKER_SLOTS` 1–8, default 1; must not exceed `CONCURRENCY` (1–256, default 1) and the same global cap must be used by every execution replica. Comma-separated exact authorized disposable staging origins only. |
| `EXECUTION_POLL_MS`, `RECONCILE_INTERVAL_MS`, `SCHEDULE_INTERVAL_MS`, `DELIVERY_INTERVAL_MS`, `RETENTION_INTERVAL_MS`, `DRAIN_TIMEOUT_MS` | Role cycle intervals; defaults 1000, 2000, 1000, 1000, 60000 and 130000 ms. Drain must stay below Compose `stop_grace_period`. |
| `CRP_REGION` | Optional placement label stored on the worker identity, 1–64 characters. |

Required topology: `NODE_ENV=production`, persistent PostgreSQL, one-shot `pnpm migrate`, static export served by `pnpm api`, and separate `execution`, `scheduler`, `notification` and `retention` processes from the same image. Only the execution role needs `WORKER_SLOTS`, `/ipc` and `/data` writes; retention shares `/data` for deletion. An isolated sandboxed `node infra/scripts/browser.mjs <slots>` runs with **no network**, no environment and only a private shared `/ipc` socket. Never mount a container runtime socket. Reserve CPU/RAM for existing workloads. Start with one slot and one browser, cap the browser at 1.5 vCPU and 1.5 GiB, validate on comparable hardware, monitor RSS and reclaim under pressure. Do not replace Caddy or use host ports 80/443.

Before publishing, validate the migration against a restored copy, process restarts, Linux namespace support, browser isolation and firewall, mail delivery, artifact permissions, `/ready`, and one authorized synthetic journey. No container may depend on disabling the browser sandbox. Check [rollback](rollback.md) and [restore](backup-restore.md).
