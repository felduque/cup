# Deployment boundaries

Use a single origin for the static console, session cookies and REST. Run scheduling, execution, notification and retention independently. They share a PostgreSQL authority and application image, not an event loop. See [execution plane](execution-plane.md) and [worker protocol](worker-protocol.md).

```mermaid
flowchart LR
 U[Operator] --> A[Express + static Next export]
 A --> P[(PostgreSQL)]
 D[Scheduler] --> P
 W[Execution worker] --> P
 R[Retention] --> P
 R --> S
 N[Notifier] --> P
 W --> S[Private evidence]
 A --> S
 N --> M[Mail, Discord or Telegram]
 W --> E[Playwright engine]
 E --> B[Chromium]
 E --> O[Verified store]
```

The API and worker exchange immutable journey revisions and leased execution rows; there is no executable user code. `/openapi.json` lists routes; [payloads](../planning/contracts.md) describe row and aggregate shapes. Check `/health` for process liveness and `/ready` for database and recent worker presence. Readiness does not certify that a browser can launch. Use a synthetic staging run for that.

HTTP logs carry an `X-Request-Id`; worker logs carry worker and execution IDs. SQL records support usage reporting. Avoid exporting request bodies or arbitrary browser console messages into tracing systems. The current correlation boundary is the API request or execution, not a distributed trace.
