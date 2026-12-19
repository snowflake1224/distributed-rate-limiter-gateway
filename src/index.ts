import { createApp } from "./app.js";
import { config } from "./config.js";
import { createLookup, createPool } from "./db.js";
import { Forwarder } from "./proxy/forwarder.js";
import { FixedWindowStrategy } from "./ratelimit/fixedWindow.js";
import { TokenBucketStrategy } from "./ratelimit/tokenBucket.js";
import { RedisPool } from "./redis/pool.js";

const db = createPool(config.databaseUrl);
const redis = new RedisPool(config.redisUrl, config.redisPoolSize);

const app = createApp({
  lookup: createLookup(db),
  strategies: {
    token_bucket: new TokenBucketStrategy(redis),
    fixed_window: new FixedWindowStrategy(redis)
  },
  forwarder: new Forwarder(),
  policyCacheTtlMs: config.policyCacheTtlMs
});

const server = app.listen(config.port, () => {
  console.log(`gateway listening on :${config.port}`);
});

async function shutdown() {
  server.close();
  await Promise.all([redis.close(), db.end()]);
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
