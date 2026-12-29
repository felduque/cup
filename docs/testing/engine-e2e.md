# Local acceptance scenarios

Build the console first, then run `CRP_TEST_PG_PORT=55489 pnpm e2e`.
The three files run serially. `tests/e2e.ts` covers the existing visual
Browser lifecycle and local SMTP. `tests/monitor-console.ts` exercises all
four builders with Playwright; see [screenshots](monitor-console.md).
`tests/engine-e2e.ts` exercises the authenticated application API, a
disposable PostgreSQL database, separate scheduler and execution processes
and the controlled storefront. All 12 named process cases passed locally.
The enclosing test is a harness, not a thirteenth scenario.

| Case | What the process test checks |
| --- | --- |
| E2E-01 | Scheduled HTTP 200, one request, no Chromium |
| E2E-02 | Scheduled API, invalid JSON assertion and zero Browser time |
| E2E-03 | Historical Browser v1 checkout through the delivery form |
| E2E-04 | Scheduled Hybrid checkout, consolidated usage, HTTP failure skips Browser |
| E2E-05 | Worker restart after confirmation, cooldown and no replay |
| E2E-06 | API 500 plus successful Browser: explicit discrepancy, original failure intact |
| E2E-07 | Two failures then two successes resolve the same incident |
| E2E-08 | API quota denial does not block HTTP or Browser |
| E2E-09 | Private override, non-HTTPS API credential and cross-workspace read rejected |
| E2E-10 | Running HTTP cancellation releases pending requests |
| E2E-11 | Browser preview retains its immutable snapshot after edit and pause |
| E2E-12 | Four engine groups, three scheduled occurrences, 100% measured coverage |

The scheduler checks move only the due instant, not execution status.
Case 05 tests an orderly restart; separate lease-expiry probes live in
`tests/hybrid-safety.ts`. Case 09 is negative security evidence, not a
successful authenticated HTTPS transmission. External alerts are not sent.

Run `pnpm test:tls` separately with OpenSSL on PATH. It issues a disposable
three-day certificate for `store.test` and routes only the test process to
an ephemeral loopback listener. DNS and socket routing are substituted;
TLS trust, hostname validation, bearer headers, redirect rejection and the
one-day versus seven-day validity thresholds use the actual transport.
This is not a live DNS or end-to-end secret provisioning test.
