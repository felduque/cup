# Production prerequisites — not a deployment approval

Use only `compose.yaml` in an isolated staging rehearsal, never the demo override or local launcher on a real host. No proxy or production service has been changed. Both Compose models built and started on Docker Desktop Linux/arm64. Production mode was rehearsed with disposable credentials on loopback, not a public origin or an Ubuntu VPS.

Check **worker container health** as well as `/ready`. The API counts recent database heartbeats, which do not guarantee successful scheduling. The worker probe requires a successful local cycle within 180 seconds (allowing for long browser runs); a failed dispatch or cleanup invalidates it immediately. Docker applies its configured retries before marking the container unhealthy. Retention runs separately even when dispatch fails.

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
docker compose --env-file "$CRP_ENV" -f compose.yaml up -d --no-build --wait api worker
curl -fsS http://127.0.0.1:4300/ready
```

Do not print resolved Compose configuration containing secrets. `migrate` is explicitly invoked, not run on restarts. Existing Caddy may eventually proxy the configured HTTPS origin to the loopback port; do not change the proxy during local testing. Browser IPC is a private named volume; never share it with unrelated services. The worker uses one browser session at a time. See [Compose networking](https://docs.docker.com/compose/how-tos/networking/), [Playwright Docker](https://playwright.dev/docs/docker) and the [PostgreSQL image](https://hub.docker.com/_/postgres) for prerequisites.

The browser drops all capabilities and restores only `SYS_CHROOT` for Chromium's namespace sandbox. With all capabilities dropped, Chromium failed at `sys_chroot` despite a healthy socket. The browser now launches and closes a sandboxed probe before binding that socket. Keep the pinned seccomp profile, `network_mode: none`, non-root UID, read-only root and no-new-privileges. The API, worker and migrator receive no additional capabilities.

| Setting | Requirement |
|---|---|
| `APP_URL`, `HOST`, `PORT` | Public HTTPS origin, internal listener address, port 4300. Publish only on host loopback behind existing Caddy. |
| `DATABASE_URL` | Private PostgreSQL DSN, least privilege, separate migration access. Do not publish a host database port. |
| `DATA_KEY`, `BETTER_AUTH_SECRET` | Independent random secrets: 32 bytes hex, and at least 32 high-entropy characters respectively. Rotate only with re-encryption/session procedures. |
| `SMTP_URL`, `MAIL_FROM` | Authenticated `smtps://` URL, verified sender. Use a private secret source. |
| `ARTIFACT_DIR` | Persistent private directory, worker writes, API reads. |
| `S3_BUCKET`, `S3_ENDPOINT`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Optional private S3-compatible storage instead of filesystem. Restrict bucket permissions and endpoint. |
| `HISTORY_DAYS`, `SUCCESS_DAYS`, `ERROR_DAYS` | Positive integers; defaults 90, 3, 14. |
| `CONCURRENCY`, `CRP_STAGING_ORIGINS` | Global cap 1 by default. Comma-separated exact authorized disposable staging origins only. Leave empty by default. |

Required topology: `NODE_ENV=production`, persistent PostgreSQL, one-shot `pnpm migrate`, static export served by `pnpm api`, isolated worker `pnpm worker`, separately sandboxed `node infra/scripts/browser.mjs` with **no network**, only a private shared `/ipc` socket. Never mount a container runtime socket. Reserve CPU/RAM for existing workloads. Start with one browser, cap it at 1.5 vCPU and 1.5 GiB, validate on comparable hardware, monitor RSS and reclaim under pressure. Do not replace Caddy or use host ports 80/443.

Before publishing, validate the migration against a restored copy, process restarts, Linux namespace support, browser isolation and firewall, mail delivery, artifact permissions, `/ready`, and one authorized synthetic journey. No container may depend on disabling the browser sandbox. Check [rollback](rollback.md) and [restore](backup-restore.md).
