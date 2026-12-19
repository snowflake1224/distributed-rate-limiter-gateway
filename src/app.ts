import { createHash } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import { TtlCache } from "./cache/ttlCache.js";
import type { Lookup } from "./db.js";
import { HttpError } from "./errors.js";
import type { Forwarder } from "./proxy/forwarder.js";
import type { RateLimitStrategy } from "./ratelimit/strategy.js";
import type { Algorithm, AuthContext, Decision } from "./types.js";

export interface AppDeps {
  lookup: Lookup;
  strategies: Record<Algorithm, RateLimitStrategy>;
  forwarder: Forwarder;
  policyCacheTtlMs: number;
}

/**
 * Every request goes through three steps:
 *   1. auth       - X-API-Key -> client + limit (cached briefly, Postgres on a miss)
 *   2. rate limit - ask the client's strategy; 429 when out of budget
 *   3. proxy      - forward to the client's upstream
 * The gateway keeps no counters of its own, so any number of copies can run side by side.
 */
export function createApp({ lookup, strategies, forwarder, policyCacheTtlMs }: AppDeps) {
  const app = express();
  const authCache = new TtlCache<string, AuthContext>(policyCacheTtlMs);

  async function authenticate(req: Request): Promise<AuthContext> {
    const apiKey = req.header("x-api-key");
    if (!apiKey) throw new HttpError(401, "Missing X-API-Key header");
    const keyHash = createHash("sha256").update(apiKey).digest("hex");

    let auth = authCache.get(keyHash);
    if (!auth) {
      try {
        auth = (await lookup(keyHash)) ?? undefined;
      } catch {
        throw new HttpError(503, "Configuration store unavailable", { "Retry-After": "1" });
      }
      if (!auth) throw new HttpError(401, "Invalid API key");
      authCache.set(keyHash, auth);
    }
    return auth;
  }

  /** Returns null when the policy says to let traffic through because Redis is down. */
  async function checkLimit({ tenantId, policy }: AuthContext): Promise<Decision | null> {
    try {
      return await strategies[policy.algorithm].check(`rl:${tenantId}`, policy);
    } catch {
      if (policy.failMode === "fail_open") return null;
      throw new HttpError(503, "Rate limiter unavailable", { "Retry-After": "1" });
    }
  }

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.use(express.raw({ type: () => true, limit: "1mb" }));

  app.use(async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = await authenticate(req);
      const decision = await checkLimit(auth);

      if (decision) {
        res.setHeader("RateLimit-Limit", String(decision.limit));
        res.setHeader("RateLimit-Remaining", String(decision.remaining));
        if (!decision.allowed) {
          throw new HttpError(429, "Rate limit exceeded", {
            "Retry-After": String(Math.max(1, Math.ceil(decision.retryAfterMs / 1000)))
          });
        }
      }

      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(req.headers)) {
        if (name !== "x-api-key" && name !== "host" && typeof value === "string") headers[name] = value;
      }
      const upstream = await forwarder.forward({
        upstreamUrl: auth.policy.upstreamUrl,
        method: req.method,
        path: req.originalUrl,
        headers,
        body: Buffer.isBuffer(req.body) ? req.body : undefined
      });

      for (const [name, value] of Object.entries(upstream.headers)) res.setHeader(name, value);
      res.status(upstream.status).send(upstream.body);
    } catch (error) {
      next(error);
    }
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof HttpError) {
      for (const [name, value] of Object.entries(error.headers)) res.setHeader(name, value);
      res.status(error.status).json({ error: error.message });
      return;
    }
    console.error(error);
    res.status(500).json({ error: "Internal error" });
  });

  return app;
}
