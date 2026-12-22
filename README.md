# Distributed Rate Limiter & API Gateway

A small API gateway that gives each client a request limit, and keeps that limit correct when
several gateway servers run side by side.

**The problem:** if each server counts requests by itself, running two servers silently gives every
client twice its allowed quota. Here the count lives in Redis, shared by all gateways, so adding a
server adds capacity but not quota.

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
docker compose up -d --build          # nginx on :8080 (2 gateways) and :8081 (1 gateway), Postgres, Redis, mock upstream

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
- 50 simultaneous requests split across two independent limiter instances (separate Redis connection pools, sharing only Redis) let exactly 10 through.
- 40 requests alternating between two running gateway servers let exactly 10 through.
- The same checks for the fixed window.
- Circuit breaker transitions, `fail_closed` / `fail_open`, `401`, `429` headers, revoked keys.

## Measured numbers

Load test with [k6](https://k6.io) (`load-tests/bench.mjs`), 19 Dec 2026, on one laptop
(Intel i5-12500H, 16 GB RAM, Windows 11, Docker Desktop). Everything (k6, Nginx, gateways,
Redis, Postgres, mock upstream) ran on the same machine, so these are relative numbers, not a
capacity claim. Both setups go through the same Nginx; the only difference is how many
gateways sit behind it.

**Is the limit still exact under load?** Clients send as fast as they can for 20 s and we count
how many requests were allowed:

| Algorithm | Limit | Expected | 1 gateway | 2 gateways |
|---|---|---|---|---|
| Token bucket | 100 burst, refill 10/s | about 300 | 300, 300 | 299, 300 |
| Fixed window | 100 per 5 s | 400 (500 if a 5th window starts) | 400, 400 | 400, 400 |

A second gateway does not double the quota; the shared Redis state keeps it exact.

**Throughput** (limits set high so every request is proxied to the upstream; median of 3 runs, 15 s, 64 virtual users):

| Test | 1 gateway | 2 gateways | Errors |
|---|---|---|---|
| Token bucket, 20 clients | 620 req/s, p95 251 ms | 726 req/s, p95 202 ms | 0 |
| Fixed window, 20 clients | 739 req/s, p95 118 ms | 837 req/s, p95 131 ms | 0 |
| Token bucket, 1 hot client (one Redis key) | 405 req/s, p95 230 ms | 429 req/s, p95 267 ms | 0 |

What the numbers show:
- The fixed window is about 15-20% faster than the token bucket: one Redis round trip per
  request instead of 4 (WATCH, TIME, HMGET, MULTI/EXEC).
- A second gateway adds 13-17% here, not 2x, because every container shares one laptop's CPUs
  with k6 itself. On separate machines the gateways would scale further; Redis becomes the limit.
- One hot client gains least from a second gateway (+6%): both gateways compete for the same Redis key
  and some WATCH transactions have to retry.
- Both setups go through the same Nginx with upstream connection reuse (`keepalive`) on, so the
  comparison isolates the number of gateways.

Run it yourself: `docker compose up -d --build`, then `node load-tests/bench.mjs` (needs k6).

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
