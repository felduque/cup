# Monitor fixture routes

`tests/store.ts` extends the controlled storefront with `/monitor/` routes for HTTP, API and browser monitoring scenarios. The routes stay on loopback, exist only when `NODE_ENV=test`, and keep every existing storefront route and mode unchanged.

## Quick path

1. Start an isolated fixture with an ephemeral port: `const fixture = await storefront(0);`. Use `fixture.url` as the origin; omit the port to keep the default `http://127.0.0.1:4319` (`storeUrl`).
2. Set `process.env.NODE_ENV = "test"` before requesting `/monitor/...`.
3. Call `fixture.close()` in teardown. It clears pending fixture timers, closes loopback connections and stops serving.

## Route reference

| Scenario | Route | Observed behavior |
|----------|-------|-------------------|
| HTTP 200 | `/monitor/ok` | `200`, healthy HTML storefront |
| HTTP 404 | `/monitor/missing` | `404`, text `Not found` |
| HTTP 500 | `/monitor/error` | `500`, text `Internal error` |
| Slow response | `/monitor/slow` | `200` product JSON after ~300 ms |
| Timeout | `/monitor/timeout` | Holds the request for 30 s, then returns product JSON |
| Valid redirect | `/monitor/redirect` | `302` to `/monitor/product` |
| Unexpected content | `/monitor/unexpected` | `200` maintenance HTML instead of product content |
| Valid JSON | `/monitor/product` | `200` JSON `{"price":10,"currency":"USD","stock":true}` |
| Invalid JSON | `/monitor/invalid-json` | `200` JSON content type with malformed body `{"price":` |
| Missing property | `/monitor/missing-property` | `200` JSON without `price`: `{"currency":"USD","stock":true}` |
| Wrong price | `/monitor/wrong-price` | `200` JSON with `price: 12` |
| Sold out | `/monitor/sold-out` | `200` JSON with `stock: false` |
| Empty catalog | `/monitor/empty-catalog` | `200` HTML catalog with no products |
| Healthy API, broken frontend | `/monitor/product` + `/monitor/frontend/broken` | API JSON stays `200`; frontend returns `200` HTML whose script throws |
| Broken API, available frontend | `/monitor/api/broken` + `/monitor/ok` | API returns `500` JSON `{"error":"api unavailable"}`; frontend stays `200` |
| Checkout inaccessible | `/monitor/checkout` | `503`, text `Checkout unavailable` |
| Intermittent failures | `/monitor/flaky` | Odd requests `500` `Intermittent failure`; even requests `200` product JSON |
| Recovery | `/monitor/recovery` | `500` `Unavailable` until `fixture.recovered = true`, then `200` product JSON |

All `/monitor/` responses keep `Cache-Control: no-store`. Query strings are ignored when matching a monitor route.

## Stateful scenarios

- `/monitor/flaky` uses the fixture's `flakyRequests` counter: the first request fails, the second succeeds, and the pattern repeats.
- `/monitor/recovery` reads `fixture.recovered` (default `false`). Set it to `true` to observe recovery on the same fixture.
- `/monitor/slow` and legacy `mode = "slow"` timers are tracked so `fixture.close()` cancels them.
- A pending `/monitor/timeout` request is closed with the fixture; it never delays test exit.

## Isolation

- Monitor routes match only after the `NODE_ENV=test` check. In any other environment `/monitor/...` falls through to the previous `200` HTML `Not found` response, and `/monitor/timeout` does not hold the request.
- The server always listens on `127.0.0.1`. Passing `0` asks the operating system for a free port so unit tests do not collide with the default `4319` used by integration and benchmark fixtures.
- Test stubs return complete response bodies on purpose. They are local-only fixtures and must never point at a real storefront or deployment.

## Existing storefront

The old routes (`/`, `/product`, `/cart`, `/checkout`, `/complete`, `/.well-known/crp.txt`, `/favicon.ico`, `/runtime/{2,10,30}`) and modes (`ok`, `missing`, `renamed`, `sold`, `js`, `checkout`, `500`, `slow`) keep their previous responses and defaults. `/monitor/` handling runs before legacy `mode` overrides so monitor fixtures stay deterministic.

## Verification

```sh
node_modules/.bin/tsx --test tests/monitor-fixtures.test.ts
node_modules/.bin/biome lint tests/store.ts tests/monitor-fixtures.test.ts
```

Next: add engine tests that consume these routes through the shared HTTP/API transport rather than calling the fixture directly.
