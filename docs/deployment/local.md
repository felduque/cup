# Local walkthrough

## Docker demo

Use the **complete workspace**, not a standalone copy of the Docker files. Both `check` and `up` require the root and workspace manifests, lockfile and TypeScript configuration. The launcher accepts a single operation with no extra flags or service names. No arguments means `up`; use `check` for configuration validation without starting containers.

From the root run `sh infra/scripts/compose-demo.sh check` for the merged Compose model, then `sh infra/scripts/compose-demo.sh up`. This uses the local Docker socket only, reserves the project `crp-demo`, creates private random keys once under `.local/docker/keys`, verifies the [Playwright sandbox profile](https://github.com/microsoft/playwright/blob/v1.66.1/utils/docker/seccomp_profile.json), builds the images, starts dependencies, applies migrations and runs the seven-step browser smoke check. A first build needs registry and package download access. Use a machine with several GiB free; 6 GiB is a conservative allowance, not a measured image size.

The demo starts the same role topology as production: `api`, `worker` (execution), `scheduler`, `notification` and `retention`, plus `browser`, `db` and `mail`, all from one image. Each role has its own health probe and resource limit; see [execution plane](../architecture/execution-plane.md). `/ready` turns green only when a fresh execution worker is claiming and completing cycles, so a healthy API alone is not readiness. A scheduler, notifier or retention failure does not stop the browser executor.

Open `http://127.0.0.1:4300` and register. Mailpit on `http://127.0.0.1:4323` captures test mail. Do not expose it: other local users may be able to read messages. The store runs privately in both API and worker loopbacks, not on the host. Set the staging URL to `http://127.0.0.1:4319` and copy the challenge from the console. Publish it and verify in the UI:

```sh
printf '%s' 'PASTE_CHALLENGE_HERE' > .local/docker/store/token
chmod 644 .local/docker/store/token
```

Use the steps below. `echo missing > .local/docker/store/mode` removes the product link. Restore it with `echo ok > .local/docker/store/mode` before rerunning the smoke check. On Linux, make the two disposable files readable by container UID 1000 (`chmod 644 .local/docker/store/mode`). Only the traversable `store` subdirectory is mounted; keep `.local/docker` private and never put credentials in `store`.

```sh
sh infra/scripts/compose-demo.sh status
sh infra/scripts/compose-demo.sh smoke
sh infra/scripts/compose-demo.sh stop
```

The smoke command expects an idle execution worker, checks `/ready`, then connects through the real worker-to-browser IPC bridge. A passing health check alone proves neither Chromium startup nor the sandbox. `stop` preserves database, evidence volumes and local keys. Keep the keys with this demo and never overwrite them to fix a database error. Use only disposable data. Do not mount the demo override in production.

## Native launcher

Use [the root setup](../../README.md) first. The local bootstrap initializes a persistent PostgreSQL cluster on loopback port 54391, migrates it, starts the HTTP service and spawns the four worker roles (`execution`, `scheduler`, `notification`, `retention`) as separate processes, then binds the test store and mail sink on 4319 and 4323. Every role reports its own progress; terminating one does not stop the others, and the launcher exits if any role dies unexpectedly. Do not use public addresses or real credentials. On Linux install Chromium system libraries first using the Playwright installation instructions for the host distribution.

| Action | Locator | Value or name |
|---|---|---|
| Navigate | — | `/` |
| Click | role `link` | `Backpack` |
| Visible | text | `In stock` |
| Click | role `button` | `Add to cart` |
| Visible | text | `Backpack × 1` |
| Click | role `link` | `Checkout` |
| Visible | label | `Delivery address` |

The test cart lives only in the isolated browser session. No order is submitted. Use `.local/mode` with `ok`, `sold`, `missing`, `renamed`, `js`, `500`, `slow` or `checkout`. A change is read within a second. To reset a password, use the reset form and follow the URL in the local mailbox. Rebuild after console edits. Reuse the same `.local/config` on restart. Never copy that file into an image.
