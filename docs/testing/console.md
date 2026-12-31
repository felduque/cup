# Console end-to-end guide

The console is a static Next export served from the same origin as the API. Every request is a
same-origin relative path (`/api/...`); there is no proxy and no client-side secret. Views live
behind hash routes, so contract deep links such as `/#/runs/:id` and `/#/incidents/:id` resolve
without a server rewrite.

## Prerequisites

- The API is running on the same origin that serves the console.
- `GET /api/me` returns `401` when signed out and the session cookie is sent with every request.
- Staging stores use the fixture origin `http://127.0.0.1:4319`. Production stores must be
  `https://` origins.
- For a full pass, seed one workspace, one staging store, one journey, and one delivery channel.
- A password-reset link must land on `/?token=<token>`, which the router opens as the
  "Choose a new password" screen.

Automated checks for the builder logic:

```sh
node_modules/.bin/tsx --test tests/editor.test.ts
node_modules/.bin/tsc -p apps/web --noEmit --incremental false
node_modules/.bin/biome lint apps/web/app tests/editor.test.ts .
```

## 1. Accounts

### Register

1. Open `#/register`.
2. Fill **Full name**, **Work email**, **Password**, **Confirm new password**.
3. Press **Create account**.
4. Expect a redirect to `#/onboarding` with the "Create your first workspace" card.

Validation: a password shorter than 12 characters shows "Use at least 12 characters."; a mismatch
shows "The passwords do not match."

### Sign in

1. Open `#/login`.
2. Fill **Work email** and **Password**.
3. Press **Sign in**.
4. Expect the operations overview (`#/dashboard`) when a workspace exists, otherwise onboarding.

Use the **Show password** / **Hide password** toggle to confirm the field type changes without
submitting.

### Reset password

1. Open `#/reset`, fill **Work email**, press **Send reset link**.
2. Expect "If an account exists for that email, a reset link is on its way."
3. Open the delivered `/?token=<token>` link.
4. Fill **New password** and **Confirm new password**, press **Update password**.
5. Expect "Password updated. You can sign in now."

A missing token shows "This reset link is missing a token. Request a new link."

### Sign out

1. Open the sidebar user block or `#/profile`.
2. Press **Sign out** (sidebar) or the **Sign out** action on the profile.
3. Expect `#/login` and that reloading a workspace route stays anonymous.

## 2. Workspace onboarding

1. With no workspace, the onboarding screen shows **Workspace name** and **Create workspace**.
2. Enter a name and press **Create workspace**.
3. Expect the new workspace selected and `#/dashboard` rendered.
4. Open `#/onboarding` to see the checklist with an overall "N of 5 complete" progress
   indicator: "Workspace ready", "Connect and verify a store", "Publish a journey", "Add a
   notification channel", "Trigger a manual run". Each row shows "Done" once complete and a
   destination button.

Switch workspaces with the **Active workspace** select in the sidebar; the choice persists per
device and resets filters.

## 3. Stores

### Create a store

1. Open **Stores** in the sidebar, then **New store**.
2. Fill **Store name**.
3. Choose **Environment** (`Production` or `Staging`).
4. Fill **Storefront URL** with an exact origin, for example `https://shop.example.com`.
5. Confirm **Time zone** (for example `UTC`).
6. Optionally toggle **Schedule checks for this store**.
7. Add exact origins in **Additional HTTPS origins** and **Asset origins**, one per line.
8. Press **Save store**.
9. Expect the store detail at `#/stores/<id>` and a "Store created." notice.

Invalid input (for example `http://shop.example.com` in production) shows
"Use an exact HTTPS origin or the staging fixture http://127.0.0.1:4319."

### Verify a domain

1. On the store detail, find the **Domain verification** card.
2. Read the pending origin and **DNS TXT record** (`_crp.<host> TXT <token>`).
3. Copy it with **Copy** (label reports **Copied** briefly).
4. Press **Verify domain**.
5. Expect the badge to change from **Pending** to **Verified** and the notice "Domain verified."

Staging only: publish the token as the verification file named under **Staging verification
file**. The server accepts local staging fixtures only.

### Edit or archive

1. Press **View store** on a card or open `#/stores/<id>`.
2. Change fields and press **Save store**; expect "Store saved." and the same revision of runs.
3. Press **Archive store**, then **Confirm archive** in "Archive this store?".
4. Expect the store list without the archived store; its runs and incidents stay readable.

Viewers see read-only fields and the "Read-only access" notice instead of write actions.

## 4. Journeys

### Create a journey

1. Open **Journeys** → **New journey**.
2. Fill **Journey name**, choose **Store**, set **Run schedule** to **Manual**,
   **Scheduled** or **Paused**, and describe **What this journey protects**.
   For recurring checks choose a **Frequency**, for example "Every 15 minutes".
3. Press **Create journey**.
4. Expect the visual editor at `#/journeys/<id>/edit`, starting with a single machinery-managed
   navigation step.

With no store, the page shows "Connect a store first" and a button to **New store**.

### Visual editor: add and arrange steps

1. In **Run settings**, set **Name**, **Device**, **Locale**, **Timeout (ms)**, **Retries**,
   **Width (px)**, **Height (px)**, **Run schedule**, and **Evidence**.
2. In the **Steps** card choose an **Action** (for example **Click**), then press **Add step**.
3. In each step card adjust:
   - **Action**
   - **Step timeout (ms)**
   - **Locator strategy** and **Locator value**. For role, use e.g. `button` or `link` here, not the accessible name.
   - **Accessible name** (optional)
   - the action-specific value field (**Path or HTTPS URL**, **Expected text**, **HTTP status**,
     **Pixels**, **Expected value**, or **Key**)
   - **Attribute** for "Check attribute". Scroll values must be whole pixels between -20000 and 20000.
   - **Secret reference** for "Fill"
4. Use the step controls to confirm stable IDs:
   - **Enabled** keeps the same **Stable ID** after toggling.
   - **Move `<step summary>` up** / **Move `<step summary>` down** reorder without renaming IDs.
   - **Duplicate `<step summary>`** inserts a copy with a new `-copy` ID next to the source.
   - **Remove `<step summary>`** deletes only that step.
5. Confirm **Definition checks** reads "This definition is valid and ready to save." or lists
   every issue (for example "Step IDs must be unique" or "The first enabled step must be a
   navigation").
6. Press **Save revision**; expect "Revision N saved." and the **Revision** badge increments.
7. Reload and confirm the saved order, options, device, locale, and evidence flag persist.

Fill steps require a secret: open **Secrets**, fill **Secret name** and **Secret value**, press
**Add secret**, then return and choose it under **Secret reference**. The stored value is never
rendered again.

### Run a journey manually

1. Open a journey detail (`#/journeys/<id>`).
2. Under **Run now**, optionally choose **Stop after step**; the select lists **All steps** plus
   every enabled step by semantic label.
3. Press **Run now**.
4. Expect navigation to `#/runs/<id>` with the status badge starting at **Queued** or **Running**.

## 5. Runs and evidence

1. Open **Runs** to see the filtered history. Apply **Date range**, **All stores**,
   **All journeys**, and **All outcomes**; the metrics, runs, and incidents update together.
2. Use **Reset filters** and **Refresh**; pagination uses **Previous**, **Page N**, **Next**.
3. Open a run row.
4. Expect:
   - status, kind, **Revision {revision}**, device badges
   - **Run history** with **Run ID**, **Queued**, **Started**, **Finished**, **Duration**,
     **Attempts**
   - **Definition snapshot** at the run's revision
   - **Step outcomes** table with **Step**, **Outcome**, **Duration**, **HTTP**, **Final URL**
   - **Diagnostics** per attempt and **Attempt N · status** headings
   - **Evidence** with screenshot images labelled "Evidence: <step summary>" and an
     "Open evidence for <step summary>" link
5. For an active run, owners and admins press **Cancel run**, then **Confirm**; expect
   "Cancellation requested." and the status eventually **Cancelled**. Viewers see no cancel
   action.
6. Toggle **Auto-refresh while active** and confirm the view reloads without losing filters.

## 6. Incidents

1. Open **Incidents**; choose **All incidents**, **Open only**, or **Resolved only**.
2. Confirm the count reads "{count} open" and every row links to its detail.
3. Open an incident (`#/incidents/<id>`).
4. Expect first/last seen, resolved and acknowledged timestamps, the failing step, and a
   **Timeline** whose entries are "Incident opened", "Failure recorded", "Incident resolved",
   and "Incident acknowledged" with related-run links.
5. Press **Acknowledge incident**; expect "Incident acknowledged." and the **Acknowledged** badge.
6. Confirm viewers do not see the acknowledge action.

Incidents open after the workspace "Failures to open an incident" threshold and resolve after
the "Successes to resolve an incident" threshold.

## 7. Delivery channels

1. Open **Channels**.
2. Choose **Channel type** (`Email (SMTP)`, `Telegram` or `Discord`).
3. Enter the destination email, Telegram chat ID or complete **Discord webhook URL**.
4. For Telegram only, enter **Access token**. For Discord, the URL already contains the token; the list shows only the webhook ID.
5. Press **Add channel**; expect "Channel added." and the channel in the list.
6. Press **Send test**; expect "Test delivery queued." and a new row in **Delivery history**.
7. Confirm **Delivery history** shows **Delivery status**, **Type**, **Channel**, **Attempts**,
   and **Created** without tokens or message bodies.

Viewers see "Owners and admins can manage delivery channels." and no test action.

The native demo blocks external Discord delivery by default. For an authorized manual test, start the native demo with `CRP_DISCORD_TEST_WEBHOOK_ID` set to the numeric webhook ID only. In test mode this permits only **Send test** for that ID, not incident notifications. Never put the full webhook in an environment variable, ticket or screenshot. Rotate exposed tokens in Discord.

## 8. Workspace, members, profile, preferences

### Settings (owner only)

1. Open **Settings**.
2. Edit **Workspace name**, **Failures to open an incident**, **Successes to resolve an
   incident**, **Concurrent browser runs**, **Minimum schedule interval (minutes)**,
   **Mute notifications until**, and the maintenance window fields.
3. Press **Save settings**; expect "Workspace settings saved."

Non-owners see "Only the workspace owner can change these settings." and disabled fields.

### Members (owner only)

1. Open **Members**.
2. Fill **Member email**, choose **Member role** (`Administrator` or `Viewer`), press **Add
   member**.
3. Expect the member row and "Member added."

### Profile

1. Open **Profile**.
2. Edit **Display name**, press **Update profile**; expect "Profile updated."
3. Confirm **Email** is read-only.
4. Switch theme with **Appearance** and language with **Language**; both persist on the device.
5. Review **Workspace memberships** with each role badge.

### Theme and language everywhere

- The sidebar toggle cycles **Light** / **Dark** and applies the theme before first paint.
- The language toggle cycles **EN** / **ES** and updates every label, date, and number.
- On auth screens the same controls sit in the top-right corner.

## 9. Empty, loading, and error states

- Fresh workspace: overview shows "No reliability data yet" with **Add a store** and **Create a
  journey**.
- Loading: skeleton cards and a "Loading" status appear before data resolves.
- API failure: an error panel with **Try again**; a `401` returns to sign in, a `403` shows the
  workspace access message.
- Unknown hash route: "The requested item was not found." with a button back to **Overview**.
