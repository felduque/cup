# Pilot resource envelopes

Use one worker and one cold slot initially. Limit the entire CUP stack, not each worker independently. Do not deploy these demo overlays to production. The target is a shared Ubuntu 24.04 server with 6 vCPU and 11 GB RAM, Caddy 2 and unrelated production services. No host measurements were taken on that server.

| Total envelope | Disposition |
|---|---|
|1 vCPU / 1 GiB|Not qualified. C reached 1,036 MiB at sampled peak, and even one worker left too little allowance for initialization and spikes at that envelope. Do not infer impossibility from a different topology.|
|2 vCPU / 2 GiB|Smallest demonstrated functional single-worker profile. Initial demo, restore and paced soak. Scheduler, notification and retention approached 128 MiB limits; not recommended without extra margin.|
|2 vCPU / 3 GiB|Conservative staging candidate. Preserve CPU split, add headroom to the processes nearest their limits. Not a guarantee of available capacity on the VPS.|

| Component | CPU | 2 GiB MiB | 3 GiB MiB |
|---|---:|---:|---:|
|API|0.20|192|320|
|PostgreSQL|0.35|384|512|
|Browser|0.80|768|1,120|
|Execution|0.30|224|384|
|Scheduler|0.10|128|192|
|Notification|0.10|128|224|
|Retention|0.10|128|224|
|Mailpit|0.05|96|96|

Steady-state sums, not reservations. One-shot migration is separate. Use `RUNTIME_PROFILE=staging sh infra/runtime/local.sh start` inside the [disposable archive](../testing/container-validation.md) for the larger overlay. Keep that variable set for subsequent Compose operations until stopping the stack. Monitor task count as well as CPU and RAM; a memory increase does not address the [192-task ceiling](../testing/runtime-benchmarks.md).

The 3 GiB profile became ready in 43.760 s with existing volumes, passed the seven-step smoke and completed nine measured burst runs at 24.43/min with three expected failures and no infrastructure error. The sampler stopped at the 1.5 GiB free-disk guard after nine samples, so its resource series is incomplete. No further escalation. Both validation projects were stopped; the five pre-existing containers remained running.

Before a pilot, measure spare CPU, RAM, disk and I/O during the existing services' peaks, reserve recovery space, rehearse a clean build on equivalent Linux, validate sandbox and internal network policies and perform a sustained staging run. Leave external Caddy and existing workloads unchanged. A staging candidate is not production authorization.
