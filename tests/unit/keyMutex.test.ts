import { describe, expect, it } from "vitest";
import { KeyMutex } from "../../src/concurrency/keyMutex.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("KeyMutex", () => {
  it("never runs two tasks for the same key at once, and keeps arrival order", async () => {
    const mutex = new KeyMutex();
    let running = 0;
    let maxRunning = 0;
    const order: number[] = [];

    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        mutex.run("same", async () => {
          running += 1;
          maxRunning = Math.max(maxRunning, running);
          await sleep(2);
          order.push(i);
          running -= 1;
        })
      )
    );

    expect(maxRunning).toBe(1);
    expect(order).toEqual(Array.from({ length: 20 }, (_, i) => i));
  });

  it("runs tasks for different keys in parallel", async () => {
    const mutex = new KeyMutex();
    let running = 0;
    let maxRunning = 0;

    await Promise.all(
      ["a", "b", "c"].map((key) =>
        mutex.run(key, async () => {
          running += 1;
          maxRunning = Math.max(maxRunning, running);
          await sleep(20);
          running -= 1;
        })
      )
    );

    expect(maxRunning).toBe(3);
  });

  it("keeps working after a task throws", async () => {
    const mutex = new KeyMutex();
    await expect(mutex.run("k", async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    await expect(mutex.run("k", async () => "ok")).resolves.toBe("ok");
  });
});
