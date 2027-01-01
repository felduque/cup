# Evidence controls for CUP 1.1C

Use **Evidence** on the Browser or Hybrid editor to allow captures. Turning
it off vetoes even an explicit screenshot step. The step is a no-op, not
an execution failure. A Hybrid Browser segment also needs permission in
the copied Browser revision. Editing the source later does not change it.

## What is permitted

The execution worker reads `CRP_EVIDENCE_MODE`. This is a ceiling, not a
request to capture. No API enum or database migration is needed.

| Operator mode | Explicit step | Automatic Browser failure |
| --- | --- | --- |
| `NONE` or unknown | No | No |
| `FAILURES_ONLY` | No | Yes |
| `EXPLICIT` | Yes | No |
| `ALWAYS` (unset) | Yes | Yes |

`ALWAYS` preserves the two existing triggers; it never adds an end-of-run
shot. Cancellation is not a failure trigger. An empty value fails closed.
Restart execution workers after operator changes. Apply the same settings
to every worker. To disable captures on a workspace use a zero storage
budget. An exhausted budget at job load prevents capture; persistence
rechecks available bytes under lock because usage can change and the
encoded size is not known in advance. If the artifact table is absent
at job load, the monitor continues with capture disabled. This is not
a fallback for loss of the execution database itself.

The effective permission intersects platform policy, workspace capacity,
the originating and intermediate confirmation revisions, current monitor,
and Browser leaf. A missing confirmation ancestor denies capture. Because
the trigger is revision-wide, any Browser leaf veto in an ancestor also
denies capture in descendants, even if the segment was skipped. Explicit
steps cannot override a veto. Each attempt and preview goes through the
same path. v1 still defaults to enabled, v2 defaults to disabled. An
explicit v1 `false` now also vetoes explicit steps. Existing versions and
artifacts are not rewritten; a changed policy does not erase prior history.

HTTP and API produce status, assertions, sanitized classifications, timings
and byte counts, not response bodies. This policy enables neither video
nor traces. Browser PNGs are generated in memory only after authorization.
`tests/evidence.ts` checks the capture span enclosing Playwright, the real
artifact directory, SQL rows, billing, authorization, expiry and deletion.

## Privacy and access

`CRP_EVIDENCE_MASKS` accepts a JSON array of up to 20 mandatory CSS
selectors, each at most 200 characters. Example:

```sh
export CRP_EVIDENCE_MASKS='["#customer-summary","[data-payment]"]'
```

Every selector must match at capture time on every page. Missing targets,
invalid lists and selector errors skip capture. Use `data-private` for
optional private regions in a controlled storefront. The renderer masks
inputs, text areas, selects, editable elements, frames and secret locators.
Screenshot styles suppress text, generated content and embedded media to
retain layout rather than page content. Do not rely on CSS to classify
arbitrary graphics or untrusted dynamic pages. Use `NONE` wherever the
page cannot be safely captured. Never test on live payment information.

Browser error diagnostics exclude raw page exceptions and connection
errors. Run history replaces `secretId` with a nil UUID in the read-only
response, not in stored definitions or the editor. The editor still needs
authorized workspace credential handles. SMTP, Telegram and Discord use
the same incident message without user-controlled labels, screenshots or
direct storage URLs. Links lead to the authenticated application.

API responses use `no-store`. Download checks the active workspace and
expiry before storage access. Local storage uses UUID keys, private files
and exclusive creation; object storage is accessed by the service. The
retention worker removes expired objects and their rows. Operational usage
remains historical. No live S3 or external notification test was performed.

Run `CRP_TEST_PG_PORT=55489 node_modules/.bin/tsx --test --test-concurrency=1 tests/engine.test.ts tests/evidence.ts tests/engine-accounting.ts tests/network-isolation.ts`
with the local fixture ports free and the operator variables unset.
