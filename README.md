# Distributed Rate Limiter & API Gateway

A small API gateway that gives each client a request limit, and keeps that limit correct when
several gateway servers run side by side.

**The problem:** if each server counts requests by itself, running two servers silently gives every
client twice its allowed quota. Here the count lives in Redis, shared by all gateways, so adding a
server adds capacity but not quota.

> This is the simplified version of the project. The earlier version (Redis Lua scripts, sliding
> window, route/policy admin API, React lab, Prometheus/Grafana) is kept on the
> `resume-claims-v1` branch and the `resume-submitted-*` tags.

## How a request flows

```
Client -> Nginx -> gateway-1 or gateway-2 -> upstream service
                        |        |
                  Postgres      Redis
             (clients + limits)  (live counters)
```

1. **Auth** - the `X-API-Key` header is hashed (SHA-256) and looked up in Postgres. The result is
   cached in memory for 5 seconds, so Postgres is not hit on every request.
2. **Rate limit** - the client's algorithm asks Redis for a yes or no. No means `429` with
   `Retry-After`.
3. **Proxy** - the request is forwarded to the client's upstream, behind a circuit breaker.

Gateways keep no counters themselves, so you can run any number of them.

## The interesting part: no lost updates

Both algorithms live behind one interface (`RateLimitStrategy`).

| Algorithm | How it stays correct with 2+ gateways |
|---|---|
| **Fixed window** (`src/ratelimit/fixedWindow.ts`) | Redis `INCR` is atomic. Two gateways incrementing at the same moment get different numbers back. `PEXPIRE ... NX` sets the window expiry in the same `MULTI/EXEC`. |
| **Token bucket** (`src/ratelimit/tokenBucket.ts`) | Read, calculate, write is three steps, so it needs protection at two levels (below). |

Token bucket protection:
1. **Inside one gateway:** `KeyMutex` makes requests for the same client queue up. Node serves many
   requests at once on one thread, and without this they would all read the same token count.
2. **Across gateways:** Redis `WATCH` + `MULTI/EXEC` is optimistic locking. If another gateway changes
   the bucket after we read it, Redis rejects our write and we read again. Each transaction borrows
   its own connection from `RedisPool`, because WATCH state belongs to a connection.

Time comes from Redis (`TIME`), so all gateways agree on the clock.

## Other behaviour

- **Redis down:** a client with `fail_closed` (default) gets `503`. `fail_open` lets traffic through.
- **Circuit breaker** (`src/breaker/circuitBreaker.ts`): after 5 consecutive upstream failures it
  stops calling the upstream (`503`), waits 10 s, then lets one trial request through.
- **Upstream down / slow:** `502` / `504` (3 s timeout).

## Run it

```bash
docker compose up -d --build          # nginx on :8080, 2 gateways, Postgres, Redis, mock upstream

curl -H "X-API-Key: demo-bucket-key" http://localhost:8080/echo     # token bucket: 10 burst, 5/s
curl -H "X-API-Key: demo-window-key" http://localhost:8080/echo     # fixed window: 20 per 10 s
```

Fire many requests at once and you will see `429`s once the limit is used up, no matter which
gateway Nginx picks.

## Tests

```bash
docker compose up -d postgres redis   # integration tests need these (ports 55432 / 56379)
npm install
npm test                              # 11 unit + 19 integration tests
```

The key tests:
- 50 simultaneous requests on one gateway let exactly 10 through (limit 10).
- 50 simultaneous requests split across **two** gateways let exactly 10 through.
- 40 requests alternating between two running gateway servers let exactly 10 through.
- The same checks for the fixed window.
- Circuit breaker transitions, `fail_closed` / `fail_open`, `401`, `429` headers, revoked keys.

## Trade-offs (what I would change in production)

- Every request costs 3-5 Redis round trips for the token bucket. A Redis Lua script would do it in
  one, and is the usual production choice. This version avoids Lua on purpose to keep the logic
  readable and testable in TypeScript.
- All requests of one very busy client hit one Redis key, so that key is the contention point.
- Circuit breaker state is per gateway, not shared.
- A policy change can take up to 5 seconds to reach all gateways (the auth/policy cache).
- Fixed windows allow a burst of up to 2x the limit across a window boundary.

## Stack

TypeScript, Node.js, Express, PostgreSQL, Redis, Nginx, Docker. Tests: Vitest.
