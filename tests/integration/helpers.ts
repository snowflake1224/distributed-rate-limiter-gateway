import { createHash, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../../src/app.js";
import { createLookup, createPool } from "../../src/db.js";
import { Forwarder } from "../../src/proxy/forwarder.js";
import { FixedWindowStrategy } from "../../src/ratelimit/fixedWindow.js";
import { TokenBucketStrategy } from "../../src/ratelimit/tokenBucket.js";
import { RedisPool } from "../../src/redis/pool.js";
import type { Policy } from "../../src/types.js";

// Start Postgres and Redis first: docker compose up -d postgres redis
export const DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://ratelimiter:ratelimiter@localhost:55432/ratelimiter";
export const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:56379";

export const db = createPool(DATABASE_URL);

export function listen(server: Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, () => resolve((server.address() as AddressInfo).port)));
}

export function close(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

export function makePolicy(overrides: Partial<Policy> = {}): Policy {
  return {
    algorithm: "token_bucket",
    limitCount: 10,
    windowMs: 5000,
    refillPerSec: 0.1, // slow enough that refill never matters inside one test
    failMode: "fail_closed",
    upstreamUrl: "http://127.0.0.1:1",
    ...overrides
  };
}

/** Creates a fresh client in Postgres and returns its API key. */
export async function createTenant(policy: Policy): Promise<{ apiKey: string; tenantId: string }> {
  const apiKey = `test-key-${randomUUID()}`;
  const { rows } = await db.query("INSERT INTO tenants (name) VALUES ($1) RETURNING id", [`t-${randomUUID()}`]);
  const tenantId: string = rows[0].id;
  await db.query("INSERT INTO api_keys (key_hash, tenant_id) VALUES ($1, $2)", [
    createHash("sha256").update(apiKey).digest("hex"),
    tenantId
  ]);
  await db.query(
    `INSERT INTO policies (tenant_id, algorithm, limit_count, window_ms, refill_per_sec, fail_mode, upstream_url)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [tenantId, policy.algorithm, policy.limitCount, policy.windowMs, policy.refillPerSec, policy.failMode, policy.upstreamUrl]
  );
  return { apiKey, tenantId };
}

/** One gateway instance with its own Redis connections, as if it were a separate server. */
export async function startGateway(redisUrl = REDIS_URL, forwarder = new Forwarder()) {
  const redis = new RedisPool(redisUrl, 4);
  if (redisUrl === REDIS_URL) await redis.waitReady();
  const app = createApp({
    lookup: createLookup(db),
    strategies: { token_bucket: new TokenBucketStrategy(redis), fixed_window: new FixedWindowStrategy(redis) },
    forwarder,
    policyCacheTtlMs: 5000
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    stop: async () => {
      await close(server);
      await redis.close();
    }
  };
}
