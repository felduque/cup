# Commerce Reliability Platform

Run a monitored shopping path against a disposable storefront. This is a **local MVP**, not a public deployment. No Git setup, VPS access, real payments or production accounts are required.

The original [Docker demo](docs/deployment/local.md#docker-demo) passed local acceptance. The [1.1A execution foundation](docs/planning/mvp-01-1a.md) fixes the stored-revision regression and requires migration 002. **Not ready for production:** check the [acceptance record](docs/planning/mvp-01-1a-acceptance.md) and rehearse recovery before any rollout. Use only a fresh isolated environment.

## Docker demo

Use a local Docker engine with Compose v2.24+ or v5, Node 24+, `curl` and a SHA-256 utility. Reserve at least 6 GiB free for the initial build. No host PostgreSQL, pnpm, prebuilt web export or live credentials are needed.

```sh
sh infra/scripts/compose-demo.sh check
sh infra/scripts/compose-demo.sh up
```

Open **http://127.0.0.1:4300** and use the disposable [mailbox](http://127.0.0.1:4323). Follow the registration steps below, but use `.local/docker/store/token` and `.local/docker/store/mode` instead of `.local/token` and `.local/mode`. See [Docker demo](docs/deployment/local.md#docker-demo) for checks and shutdown. Do not run both local stacks together.

## Start from zero without Docker

Use Node 24+ with npm and several GB free on a desktop supported by Chromium and the embedded PostgreSQL binary. Use a non-root account. From the project root:

```sh
npx --yes pnpm@10.34.10 install --frozen-lockfile
npx --yes pnpm@10.34.10 exec playwright install chromium --only-shell
npx --yes pnpm@10.34.10 build
npx --yes pnpm@10.34.10 dev
```

Open **http://127.0.0.1:4300**. Register with a test-only email and a unique password of at least 12 characters. There is no preconfigured password. Open the verification link from the newest `.local/mail-*.eml` in a local mail viewer. Create a workspace. The demo SMTP server writes messages locally and never forwards them.

1. Add a staging store at `http://127.0.0.1:4319`, UTC, monitoring enabled.
2. Copy its verification challenge. In another terminal in this directory run `printf '%s' 'PASTE_CHALLENGE_HERE' > .local/token`, then verify the store.
3. Configure an SMTP channel using `alerts@example.test`. Build the [seven-step path](docs/deployment/local.md), run it, then schedule it every five minutes.
4. Set `echo missing > .local/mode`. After two failed measurements, open the incident and inspect the failed step, screenshot and local inbox. Restore with `echo ok > .local/mode` and wait for two successful runs.

Stop with Ctrl+C. The local database, inbox, generated keys and screenshots persist under `.local/`. Keep it private. Do not run the demo and test suites simultaneously.

## Checks

Run the commands below in order. Use `npx --yes pnpm@10.34.10` in place of `pnpm` if needed. Build first for the UI test.

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm integration
pnpm e2e
pnpm bench
node --test tests/capacity.test.mjs
node --import tsx --test tests/execution-bench.ts
```

[Progress and limitations](docs/planning/mvp-01-1a-acceptance.md) · [Architecture](docs/architecture/overview.md) · [Security](docs/architecture/security.md) · [Testing](docs/testing/strategy.md) · [Deployment prerequisites](docs/deployment/production.md)
