export type Algorithm = "token_bucket" | "fixed_window";
export type FailMode = "fail_closed" | "fail_open";

export interface Policy {
  algorithm: Algorithm;
  limitCount: number; // bucket capacity, or max requests per window
  windowMs: number; // fixed_window only
  refillPerSec: number; // token_bucket only
  failMode: FailMode;
  upstreamUrl: string;
}

export interface AuthContext {
  tenantId: string;
  policy: Policy;
}

export interface Decision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterMs: number;
}
