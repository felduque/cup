# Detection and delivery

```mermaid
stateDiagram-v2
 [*] --> SUSPECT: first site failure
 SUSPECT --> OPEN: equivalent failure threshold
 SUSPECT --> DISMISSED: success or different cause
 OPEN --> RECOVERING: success
 RECOVERING --> OPEN: failure
 RECOVERING --> RESOLVED: success threshold
```

Defaults are two failed runs and two successful runs. Thresholds apply to final executions, not retries. A suspect groups by journey, step and error. Once open, all failures on that journey update the same outage until recovery; follow the event run links to see a changed cause. Acknowledgment does not resolve the incident. Partial previews, cancellations and internal failures do not affect this state machine.

Opening, recovery and consecutive monitoring errors enqueue alerts in the same database transaction. Temporary mute and a maintenance interval suppress new notifications, not detection. A five-minute per-channel, journey and event cooldown limits repeat notifications. Test sends deduplicate by minute. Worker delivery retries use a leased outbox, exponential delay and four attempts. External mail, Telegram or Discord messages can still be duplicated after a crash between acceptance and SQL acknowledgment. Add transports in `apps/worker/alerts.ts`. Links require a live session and membership.

Discord uses [Execute Webhook](https://discord.com/developers/docs/resources/webhook#execute-webhook) with `wait=true`, no redirects and an empty mention allowlist. A successful delivery requires a message ID. The token is encrypted with workspace and webhook ID as context. The local test mode requires a specific opt-in ID and a manual test event.
