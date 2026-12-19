import { Redis } from "ioredis";

/**
 * A small pool of Redis connections.
 *
 * WATCH/MULTI/EXEC state belongs to a single connection. If two requests shared one
 * connection, one request's EXEC would clear the other's WATCH. So every transaction
 * borrows its own connection for its whole duration.
 */
export class RedisPool {
  private idle: Redis[] = [];
  private waiters: Array<(conn: Redis) => void> = [];
  private all: Redis[] = [];

  constructor(url: string, size: number) {
    for (let i = 0; i < size; i++) {
      const conn = new Redis(url, {
        enableOfflineQueue: false, // fail fast when Redis is down instead of queueing forever
        maxRetriesPerRequest: 1,
        connectTimeout: 500,
        retryStrategy: (attempt) => Math.min(attempt * 100, 1000)
      });
      conn.on("error", () => {}); // errors surface on the commands themselves
      this.all.push(conn);
      this.idle.push(conn);
    }
  }

  private acquire(): Promise<Redis> {
    const conn = this.idle.pop();
    if (conn) return Promise.resolve(conn);
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  private release(conn: Redis): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter(conn);
    else this.idle.push(conn);
  }

  async withConnection<T>(fn: (conn: Redis) => Promise<T>): Promise<T> {
    const conn = await this.acquire();
    try {
      return await fn(conn);
    } finally {
      this.release(conn);
    }
  }

  /** Resolves once every connection is ready (used by tests and startup logging). */
  async waitReady(timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (const conn of this.all) {
      while (conn.status !== "ready") {
        if (Date.now() > deadline) throw new Error("Redis not ready");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
  }

  async close(): Promise<void> {
    await Promise.all(this.all.map((conn) => conn.quit().catch(() => conn.disconnect())));
  }
}
