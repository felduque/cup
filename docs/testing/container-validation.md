# Container validation: real runtime, cached dependency baseline

The original application code ran in eight Linux containers on the [local host](../planning/mvp-01-1a-runtime.md). This **does not certify a clean install**. With less than 6 GiB free we reused trusted local dependency and browser images, refreshed TypeScript, migrations, browser launcher and the new web export, and prohibited build networking. The application and browser images reported 760,819,305 and 1,789,808,837 bytes respectively (shared layers, not additive disk cost). Offline layering took 1.376 s excluding web export; database initialization, migration and all readiness checks took 43.152 s.

## Reproduce on an isolated local engine

Use a trusted machine with the pinned sandbox profile already cached, matching `node_modules`, local `postgres:18-alpine`, `axllent/mailpit:v1.35.1` and the previous demo images. Verify the base image provenance independently. The measured app and browser IDs began `aaf4bc8a29d5` and `bd5d5d045a0c`. Supply full `sha256:` IDs in `RUNTIME_API_ID` and `RUNTIME_BROWSER_ID` before building. Do not download alternatives, use production credentials or prune shared resources. Check loopback ports 20430–20433 are free.

```sh
set -eu
umask 077
root=$PWD
scratch=$(mktemp -d)
git archive HEAD | tar -xf - -C "$scratch"
cd "$scratch"
ln -s "$root/node_modules" node_modules
mkdir -p .local/docker
cp "$root/.local/docker/seccomp.json" .local/docker/
touch .runtime-archive
NEXT_TELEMETRY_DISABLED=1 npm run build
run() { sh infra/runtime/local.sh "$@"; }
run init
run check
run build
run start
run status
run smoke
run isolation
run chat
node --import tsx tests/runtime-flow.ts
node --import tsx tests/runtime-dashboard.ts
node --import tsx tests/runtime-load.ts cancel 1
```

The wrapper selects a local Unix socket, generates a fresh project and keys, and ignores deployment dotenv files. Keep the archive private. Never copy `.local` back. Run the [recovery drill](backup-restore-validation.md) before load tests, then `run stop` when finished. Leave all unrelated Docker resources untouched.

## Direct evidence

- All eight services healthy with zero restarts at initial inspection. Independent API, scheduler, execution, notification and retention processes, PostgreSQL, browser and Mailpit. Demo storefront runs inside API and execution containers. The migration is a one-shot process.
- Signup, Mailpit verification link, authenticated workspace, store challenge, journey definition with seven steps and assertions, manual pass (800 ms), natural scheduled pass (221,392 ms observed wait, 583 ms execution). No database clock change. Two controlled failures (1,817/1,868 ms) opened an incident. Two passes (561/630 ms) resolved it. Two SMTP deliveries, one per transition. History: six, coverage 100%, 6,173 browser ms. Separate sandboxed host browser logged into the served dashboard and found both operational and consumption panels without page errors.
- Authenticated PNG was 7,074 bytes; anonymous read returned 401. Another execution cancelled after reaching RUNNING: 1,017 ms queue, 1,037 ms duration, one attempt, no artifact bytes. Not proof of cancellation at a particular DOM instruction.
- Chat adapters intercepted in a separate read-only container with no network. Each generated one validated POST, accepted the synthetic acknowledgement and recorded SENT against a fake outbox. No external service was contacted. This is **not** an end-to-end Telegram/Discord delivery test. The demo's external-delivery guard remains enabled.

## Isolation boundaries

Browser: network mode `none`, UID 1000, no effective capabilities in PID 1, no-new-privileges, seccomp filtering, only `/ipc` mounted. Its environment names contained runtime paths and host metadata, no DB, mail, authentication or storage credentials. Sandbox profile digest matched the repository pin. The launcher requests sandboxed cold launches. A real seven-step checkout passed through the Unix socket. Only browser and execution mount `/ipc`; directory 0700, socket 0755. Execution `/data` was 0700. No Docker socket mounted in the inspected topology. Worker uses the internal data network; notification uses internal data and mail networks. API and Mailpit still have an outbound network. Volume access, not peer attestation, controls IPC.

The second account received 403 for both the original overview and its artifact. Using the same artifact ID in the second account's workspace returned 404. Neither the positive IPC test nor a clean environment proves resistance to all unauthorized clients. Repeat negative IPC, cross-session cookie/storage cleanup and cross-workspace evidence checks in staging. Validate user namespaces, seccomp, cgroups, host firewall and Caddy routing on Ubuntu separately; Desktop is not that host. No VPS changes.

`run isolation` confirmed that API, notification, scheduler and retention had neither the IPC socket nor the Docker socket. Two successive cold IPC sessions each began with empty cookies, localStorage and sessionStorage, then wrote and read their own values on an intercepted synthetic origin. This tests mount separation and session state, not peer authentication.
