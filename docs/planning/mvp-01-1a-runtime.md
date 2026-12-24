# CUP 1.1A.1 — runtime validation plan

Validate the `70ece1d` implementation on `test/mvp-1.1a-runtime-validation`. Do not publish, merge, deploy, change Docker defaults, contact stores or send alerts externally. The [previous acceptance record](mvp-01-1a-acceptance.md) is not container evidence.

## Preflight and boundaries

On 2026-12-24 local `main` was `913c369`, not the execution branch. The new branch starts directly at `70ece1d`. No repository `AGENTS.md` was present. The previous native review actors are unavailable; use independent checks without claiming approval.

| Check | Observed |
|---|---|
| Host | MacBookAir10,1, macOS 27.3 arm64, 8 logical CPUs, 8 GiB RAM, memory pressure utility reported 37% free |
| Docker | Desktop `desktop-linux`, local Unix socket, CLI/server 29.10.2, Compose 5.8.1, Linux aarch64, 8 CPUs and 4,106,539,008 bytes RAM |
| Storage | About 2 GiB initially free, below the [6 GiB initial build allowance](../deployment/local.md). No pruning, including build cache. |
| Tools | Node 26.15.1; pnpm not on host PATH. Existing dependencies and npm available. Unprivileged host account, writable checkout, local engine accessible. |
| Conflicts | Five pre-existing containers. Ports 4300, 4323 and 54389 occupied. Do not reuse any of these or the demo project. |

## Execution order

1. Freeze the preflight, inspect ADRs 002–005, previous benchmarks, sandbox and image inputs. Verify the pinned sandbox profile. Never use a remote context or load a deployment dotenv.
2. Use separate disposable PostgreSQL clusters for the scheduler comparison and history growth. Compare real baseline `tick()` and current `dispatch()` without browser load. Vary batch, tenants, skew and dispatcher count. Measure real overview queries, storage and query plans. Retain only aggregate numeric traces. Record concurrent host load as a confounder.
3. Validate Compose in a fresh project with private fixture state, throwaway keys, loopback-only remapped ports and no production credentials. Prefer a clean build with enough space; distinguish reuse of cached dependency layers from a cold installation. Validate all five roles, SMTP, IPC, evidence, dashboard, natural schedule time, failure and recovery. Exercise chat transports only through controlled test receivers. Never relax browser or egress policy.
4. Sample component CPU, memory, process counts, I/O, queue, reservations, connections, leases and timings through startup, idle, load and cooldown. Compare A–E progressively on deterministic local journeys. Attempt 30 minutes continuous load, extending only under safe conditions. Check orphan processes, outstanding work and retained memory after cooldown.
5. Interrupt only owned services. Back up database and private evidence at the same quiescent point and restore into a second project. Verify identity, history, evidence, scheduling and delivery deduplication. Keep keys separate from reports. Distinguish observed timings from recovery objectives.
6. Calibrate the calculator only from measured inputs. Compare shared-host envelopes, document missing measurements and prioritize 1.1B. Re-run regressions, independently review and record local commits.

## Stop and acceptance rules

Check free disk before each stage. Keep at least 1.5 GiB host headroom for bounded probes; require additional headroom for projected writes, large histories and uncached builds. Do not escalate under memory pressure, OOMs, rapidly growing backlog or severe latency. Stop only resources positively identified as owned by the run. Keep missing, aborted and unsupported cells explicit. Do not extrapolate a sustainable slot count from a burst or claim leak freedom. [Acceptance](runtime-acceptance.md) must remain partial until all §17 requirements have direct evidence.
