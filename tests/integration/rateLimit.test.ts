import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FixedWindowStrategy } from "../../src/ratelimit/fixedWindow.js";
import { TokenBucketStrategy } from "../../src/ratelimit/tokenBucket.js";
import { RedisPool } from "../../src/redis/pool.js";
import { REDIS_URL, makePolicy } from "./helpers.js";

// "Two gateways" = two pools + two strategy objects, so they share nothing except Redis.
let poolA: RedisPool;
let poolB: RedisPool;

beforeAll(async () => {
  poolA = new RedisPool(REDIS_URL, 4);
  poolB = new RedisPool(REDIS_URL, 4);
  await Promise.all([poolA.waitReady(), poolB.waitReady()]);
});

afterAll(async () => {
  await Promise.all([poolA.close(), poolB.close()]);
});

const allowedCount = (decisions: { allowed: boolean }[]) => decisions.filter((d) => d.allowed).length;

describe("token bucket", () => {
  it("allows the first `capacity` requests, then rejects", async () => {
    const strategy = new TokenBucketStrategy(poolA);
    const policy = makePolicy({ limitCount: 5 });
    const key = `rl:${randomUUID()}`;
    const results = [];
    for (let i = 0; i < 8; i++) results.push(await strategy.check(key, policy));
    expect(allowedCount(results)).toBe(5);
    expect(results[4].remaining).toBe(0);
    expect(results[5].retryAfterMs).toBeGreaterThan(0);
  });

  it("refills over time", async () => {
    const strategy = new TokenBucketStrategy(poolA);
    const policy = makePolicy({ limitCount: 2, refillPerSec: 20 });
    const key = `rl:${randomUUID()}`;
    await strategy.check(key, policy);
    await strategy.check(key, policy);
    expect((await strategy.check(key, policy)).allowed).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 150)); // 150ms * 20/s = 3 tokens, capped at 2
    expect((await strategy.check(key, policy)).allowed).toBe(true);
  });

  it("50 simultaneous requests on one gateway let exactly 10 through", async () => {
    const strategy = new TokenBucketStrategy(poolA);
    const policy = makePolicy({ limitCount: 10 });
    const key = `rl:${randomUUID()}`;
    const results = await Promise.all(Array.from({ length: 50 }, () => strategy.check(key, policy)));
    expect(allowedCount(results)).toBe(10);
  });

  it("50 simultaneous requests split across TWO independent limiter instances let exactly 10 through", async () => {
    const gateways = [new TokenBucketStrategy(poolA), new TokenBucketStrategy(poolB)];
    const policy = makePolicy({ limitCount: 10 });
    const key = `rl:${randomUUID()}`;
    const results = await Promise.all(Array.from({ length: 50 }, (_, i) => gateways[i % 2].check(key, policy)));
    expect(allowedCount(results)).toBe(10);
  });

  it("different clients do not share a bucket", async () => {
    const strategy = new TokenBucketStrategy(poolA);
    const policy = makePolicy({ limitCount: 1 });
    expect((await strategy.check(`rl:${randomUUID()}`, policy)).allowed).toBe(true);
    expect((await strategy.check(`rl:${randomUUID()}`, policy)).allowed).toBe(true);
  });
});

describe("fixed window", () => {
  it("allows `limit` requests per window, then rejects with a retry time", async () => {
    const strategy = new FixedWindowStrategy(poolA);
    const policy = makePolicy({ algorithm: "fixed_window", limitCount: 3, windowMs: 5000 });
    const key = `rl:${randomUUID()}`;
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await strategy.check(key, policy));
    expect(allowedCount(results)).toBe(3);
    expect(results[3].retryAfterMs).toBeGreaterThan(0);
    expect(results[3].retryAfterMs).toBeLessThanOrEqual(5000);
  });

  it("starts a fresh window after the old one expires", async () => {
    const strategy = new FixedWindowStrategy(poolA);
    const policy = makePolicy({ algorithm: "fixed_window", limitCount: 1, windowMs: 100 });
    const key = `rl:${randomUUID()}`;
    expect((await strategy.check(key, policy)).allowed).toBe(true);
    expect((await strategy.check(key, policy)).allowed).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect((await strategy.check(key, policy)).allowed).toBe(true);
  });

  it("50 simultaneous requests split across TWO independent limiter instances let exactly 10 through", async () => {
    const gateways = [new FixedWindowStrategy(poolA), new FixedWindowStrategy(poolB)];
    const policy = makePolicy({ algorithm: "fixed_window", limitCount: 10, windowMs: 10_000 });
    const key = `rl:${randomUUID()}`;
    const results = await Promise.all(Array.from({ length: 50 }, (_, i) => gateways[i % 2].check(key, policy)));
    expect(allowedCount(results)).toBe(10);
  });
});
