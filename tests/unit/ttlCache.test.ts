import { describe, expect, it } from "vitest";
import { TtlCache } from "../../src/cache/ttlCache.js";

describe("TtlCache", () => {
  it("returns a value until it expires, then forgets it", () => {
    let now = 1000;
    const cache = new TtlCache<string, number>(5000, 100, () => now);
    cache.set("a", 1);
    expect(cache.get("a")).toBe(1);
    now += 4999;
    expect(cache.get("a")).toBe(1);
    now += 1;
    expect(cache.get("a")).toBeUndefined();
  });

  it("drops the oldest entry when full", () => {
    const cache = new TtlCache<string, number>(5000, 2);
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("c", 3);
    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("b")).toBe(2);
    expect(cache.get("c")).toBe(3);
  });
});
