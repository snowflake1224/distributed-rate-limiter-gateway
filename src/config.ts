export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl:
    process.env.DATABASE_URL ?? "postgres://ratelimiter:ratelimiter@localhost:55432/ratelimiter",
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:56379",
  redisPoolSize: Number(process.env.REDIS_POOL_SIZE ?? 8),
  // How long a gateway may use a client's policy before asking Postgres again.
  policyCacheTtlMs: Number(process.env.POLICY_CACHE_TTL_MS ?? 5000)
};
