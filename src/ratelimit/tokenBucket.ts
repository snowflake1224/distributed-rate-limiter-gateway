import { KeyMutex } from "../concurrency/keyMutex.js";
import type { RedisPool } from "../redis/pool.js";
import type { Decision, Policy } from "../types.js";
import type { RateLimitStrategy } from "./strategy.js";

const MAX_ATTEMPTS = 25;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A bucket holds up to `limitCount` tokens and refills `refillPerSec` tokens per second.
 * Each request takes one token; with none left the request is rejected.
 *
 * Reading the bucket, doing the maths and writing it back is three steps, so two
 * gateways could both read "1 token left" and both spend it. Two layers prevent that:
 *   1. KeyMutex    - requests for the same client queue up inside one gateway process.
 *   2. WATCH/EXEC  - if another gateway changes the bucket after we read it, Redis
 *                    refuses our write and we read again (optimistic locking).
 */
export class TokenBucketStrategy implements RateLimitStrategy {
  private readonly mutex = new KeyMutex();

  constructor(private readonly pool: RedisPool) {}

  check(key: string, policy: Policy): Promise<Decision> {
    const redisKey = `${key}:tb`;
    return this.mutex.run(redisKey, () =>
      this.pool.withConnection(async (conn) => {
        const { limitCount: capacity, refillPerSec: refill } = policy;
        let committed = false;
        try {
          for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
            await conn.watch(redisKey);

            // Redis's clock, so every gateway agrees on the time.
            const [seconds, micros] = await conn.time();
            const now = Number(seconds) * 1000 + Math.floor(Number(micros) / 1000);

            const [storedTokens, storedAt] = await conn.hmget(redisKey, "tokens", "ts");
            const lastAt = storedAt === null ? now : Number(storedAt);
            const elapsedSec = Math.max(0, now - lastAt) / 1000;
            let tokens = storedTokens === null ? capacity : Number(storedTokens);
            tokens = Math.min(capacity, tokens + elapsedSec * refill);

            if (tokens < 1) {
              // Nothing to write: the stored state plus elapsed time already gives the same answer.
              return {
                allowed: false,
                limit: capacity,
                remaining: 0,
                retryAfterMs: Math.ceil(((1 - tokens) / refill) * 1000)
              };
            }

            tokens -= 1;
            const idleTtlMs = Math.ceil((capacity / refill) * 1000) + 1000;
            const result = await conn
              .multi()
              .hset(redisKey, { tokens: String(tokens), ts: String(now) })
              .pexpire(redisKey, idleTtlMs)
              .exec();

            if (result !== null) {
              committed = true;
              return { allowed: true, limit: capacity, remaining: Math.floor(tokens), retryAfterMs: 0 };
            }
            await sleep(Math.random() * 5); // someone else wrote first: back off briefly, retry
          }
          throw new Error("Too much contention on one rate-limit key");
        } finally {
          if (!committed) await conn.unwatch().catch(() => {});
        }
      })
    );
  }
}
