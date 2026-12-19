/**
 * Runs async tasks one at a time per key (different keys still run in parallel).
 *
 * Node handles many requests at once on one thread. Without this, 50 requests for the
 * same client would all read the same token count before any of them wrote it back.
 * Queueing them here means a single gateway never competes with itself.
 */
export class KeyMutex {
  private tails = new Map<string, Promise<void>>();

  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const tail = previous.then(() => gate);
    this.tails.set(key, tail);

    await previous; // wait for whoever is ahead of us
    try {
      return await task();
    } finally {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key); // nobody queued behind us
    }
  }
}
