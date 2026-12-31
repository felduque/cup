# Review CUP 1.1C from the local fixture

Open the linked full-page images in order. They show the controlled store
and disposable accounts, not customer traffic. These are operator-guide
images taken by Playwright, independent of the monitor evidence policy.

## Visual index

The table links all 15 screenshots. Two additional views are available
in the running console, not as standalone screenshots:

- **Onboarding** — open `#/onboarding` for setup, then compare the
  [empty workspace](cup-11c/empty-journeys.png) after store verification.
- **Workspace settings** — open `#/workspace` for configuration.
  [Notification settings](cup-11c/notification-settings.png) are a separate
  view. See the [implementation of both workspace views](../../apps/web/app/console/workspace.tsx).

| Screen | What to inspect |
| --- | --- |
| [Dashboard](cup-11c/engine-dashboard.png) | Check the Hybrid filter, volume, latency and workspace request budgets. |
| [Empty state](cup-11c/empty-journeys.png) → [New monitor](cup-11c/new-monitor.png) | Start from an empty workspace with a verified store. Choose the engine, store and cadence. |
| [HTTP validation](cup-11c/http-validation.png) → [HTTP](cup-11c/http-editor.png) | A scheme-relative destination is rejected. Use a relative path and the expected status on the verified store. |
| [API](cup-11c/api-editor.png) | Compare a numeric price with zero and inspect the explicit type controls for text and list values. |
| [Browser](cup-11c/browser-editor.png) | Review navigation, locator strategy, step ordering and evidence setting before saving the revision. |
| [Hybrid](cup-11c/hybrid-editor.png) | Check availability, stock and price, then copy the Browser checkout. The global evidence control starts off. |
| [Conditional rule](cup-11c/conditional-editor.png) | An HTTP failure requests one API confirmation. The original failure is not replaced. |
| [Run detail](cup-11c/run-detail.png) | Inspect the failed step, error classification, duration, diagnostic lines and restricted PNG. |
| [Segment timeline](cup-11c/hybrid-timeline.png) | Compare the two network probes with the Browser steps. A preview ending after API used zero Browser launches. |
| [Incident](cup-11c/incident-detail.png) | Follow the opening and recovery events to the originating runs. |
| [Notifications](cup-11c/notification-settings.png) | Empty channel configuration, after switching providers. The test checks token fields clear before choosing SMTP. |
| [History](cup-11c/run-history.png) | Inspect run links, status, attempts and durations; compare actual consumption in run detail and the dashboard. |
| [Spanish mobile](cup-11c/hybrid-mobile-es.png) | Check stacked controls and labels at 390 px in dark mode. |

The two browser tests navigate by role or accessible label, create and edit
real revisions, verify persistence and check document width at these views.
They exercise English desktop and Spanish mobile layouts, not a complete
WCAG audit, screen reader certification or every possible translation.
Long builders require vertical scrolling. Animations are disabled for the
guide capture so a transition cannot obscure fields.

## Reproduce

Build the web export first. From the project root, with local Chromium and
the fixture ports free, run:

```sh
NEXT_TELEMETRY_DISABLED=1 npm run build
CRP_TEST_PG_PORT=55489 CRP_SCREENSHOTS=docs/testing/cup-11c \
  node_modules/.bin/tsx --test --test-concurrency=1 tests/e2e.ts tests/monitor-console.ts
```

Leave `CRP_SCREENSHOTS` unset for ordinary regression. Do not point the
guide harness at a live account or publish test logs. See also the
[workflow guide](monitor-console.md) and [evidence policy](evidence-governance.md).
