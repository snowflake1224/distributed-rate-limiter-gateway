import type { Decision, Policy } from "../types.js";

/** One way of deciding "may this client make another request right now?". */
export interface RateLimitStrategy {
  check(key: string, policy: Policy): Promise<Decision>;
}
