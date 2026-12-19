import type { RedisPool } from "../redis/pool.js";
import type { Decision, Policy } from "../types.js";
import type { RateLimitStrategy } from "./strategy.js";

/**
 * At most `limitCount` requests per `windowMs`.
 *
 * Redis runs INCR on a single thread, so even if both gateways increment the same
 * counter at the same instant, each gets a different number back. MULTI/EXEC sends
 * INCR + PEXPIRE + PTTL as one unit, so the counter always gets its expiry.
 */
export class FixedWindowStrategy implements RateLimitStrategy {
  constructor(private readonly pool: RedisPool) {}

  async check(key: string, policy: Policy): Promise<Decision> {
    const redisKey = `${key}:fw`;
    const replies = await this.pool.withConnection((conn) =>
      conn.multi().incr(redisKey).pexpire(redisKey, policy.windowMs, "NX").pttl(redisKey).exec()
    );
    if (!replies) throw new Error("Redis transaction aborted");

    const count = Number(replies[0][1]);
    const ttlMs = Math.max(0, Number(replies[2][1]));
    const allowed = count <= policy.limitCount;
    return {
      allowed,
      limit: policy.limitCount,
      remaining: Math.max(0, policy.limitCount - count),
      retryAfterMs: allowed ? 0 : ttlMs
    };
  }
}
