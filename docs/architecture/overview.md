# Deployment boundaries

Use a single origin for the static console, session cookies and REST. Use a separate worker process for browser orchestration, scheduling, retention and delivery. The developer launcher combines the API and test services, but still spawns a worker.

```mermaid
flowchart LR
 U[Operator] --> A[Express + static Next export]
 A --> P[(PostgreSQL)]
 W[Worker] --> P
 W --> S[Private evidence]
 A --> S
 W --> M[Mail or Telegram]
 W --> E[Playwright engine]
 E --> B[Chromium]
 E --> O[Verified store]
```

The API and worker exchange immutable journey revisions and leased execution rows; there is no executable user code. `/openapi.json` lists routes; [payloads](../planning/contracts.md) describe row and aggregate shapes. Check `/health` for process liveness and `/ready` for database and recent worker presence. Readiness does not certify that a browser can launch. Use a synthetic staging run for that.

HTTP logs carry an `X-Request-Id`; worker logs carry worker and execution IDs. SQL records support usage reporting. Avoid exporting request bodies or arbitrary browser console messages into tracing systems. The current correlation boundary is the API request or execution, not a distributed trace.
