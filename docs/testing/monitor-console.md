# Check a storefront without opening a browser for every probe

Use **Journeys → New journey** in a workspace with a verified store.
Choose **Manual** while configuring a check. Use a controlled staging
store for cart and checkout steps. Do not submit a real order.

**Run schedule** has three explicit states:

- **Manual** — no recurring schedule. **Run now** and configured confirmations are allowed.
- **Scheduled** — runs automatically at the chosen **Frequency**; **Run now** also works.
- **Paused** — keeps the saved **Frequency** if present and blocks scheduled runs and incoming confirmations; **Run now** still works. Previously paused monitors without a frequency stay paused when edited.

Changing the monitor type keeps the chosen cadence visible. If the new type
does not support it, choose a compatible **Frequency** before saving.

## Build the checkout

1. Create a **BROWSER** journey and use the step editor to open a product,
   add it to the cart, check the cart and open the test checkout. Save the
   revision. A Hybrid segment copies these steps; later source edits do not
   silently change the Hybrid revision.
2. Create a **HYBRID** journey. Set the HTTP availability path and API product
   path relative to this store. In the local fixture they are `/monitor/ok`
   and `/monitor/product`.
3. Add two API checks: `stock` **Exists**, `price` **Greater than** `0`.
   Use **Add segment · BROWSER** and copy the saved Browser steps.
4. Save, select **Preview through segment** 2 and run. Check that the run is
   a preview with zero Browser launches. Run all segments and inspect the
   checkout steps, timings and measured consumption.

For independent HTTP or API checks, choose that monitor type directly.
For **Equals**, **Not equal** or **One of**, choose the value type explicitly.
Text `10` does not match number `10`. Each option in a list has its own
type, so a comma inside a product name is not a separator.
Use **Edit definition** to change the schedule, switch to **Paused**, or return
to **Manual only**. API credentials must first be created for a verified HTTPS
destination on a journey detail page. Never put a credential in the query or
assertion fields.

## Confirm a failure

On a saved journey, add a confirmation, choose another active journey,
select a trigger and set cooldown and maximum depth. Use a different engine
to compare results. A successful secondary check does not erase an original
failure. Follow **Related runs** to inspect both sides.

The dashboard engine filter applies to headline execution metrics and run
history. Engine groups compare the full selected window; request balances
are workspace-wide. An empty schedule has no coverage percentage.

## Local evidence

Build the web app before running `pnpm e2e`. Set `CRP_SCREENSHOTS` to an
output directory to capture the controlled browser flow. The test starts
local scheduler and execution processes, not a notification worker.

- [Hybrid editor](cup-11c/hybrid-editor.png)
- [Hybrid timeline](cup-11c/hybrid-timeline.png)
- [Engine dashboard](cup-11c/engine-dashboard.png)
- [Spanish mobile editor](cup-11c/hybrid-mobile-es.png)
