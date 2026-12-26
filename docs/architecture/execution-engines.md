# Execution engine selection

`packages/contracts/monitor.ts` defines a reader, not a rollout switch. Only
Browser v1 is currently wired into the running queue. See [ADR 007](../decisions/007-versioned-monitor-tasks.md).

| Definition | Registry entry | Scope |
| --- | --- | --- |
| v1 `steps` | BROWSER | Existing validation and defaults |
| v2 Browser task | BROWSER | A nested v1 journey |
| v2 HTTP task | HTTP | A relative path on the verified store |
| v2 API task | API | HTTP request plus declarative JSON assertions |
| v2 hybrid task | HYBRID | 2–12 ordered segments, at least two engines |

Example: `{"version":2,"task":{"engine":"API","path":"/product","checks":[{"path":["price"],"op":"gt","value":0}]}}`.

The outer timeout bounds an attempt. Segments do not grant additional retries
or extend the deadline. A valid shape does not establish destination ownership
or permission to read a secret. Those checks must occur before execution.
