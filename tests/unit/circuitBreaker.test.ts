import { describe, expect, it } from "vitest";
import { CircuitBreaker } from "../../src/breaker/circuitBreaker.js";

function setup() {
  let now = 0;
  const breaker = new CircuitBreaker(3, 10_000, () => now);
  return { breaker, advance: (ms: number) => (now += ms) };
}

describe("CircuitBreaker", () => {
  it("stays closed below the failure threshold", () => {
    const { breaker } = setup();
    breaker.recordFailure();
    breaker.recordFailure();
    expect(breaker.state).toBe("closed");
    expect(breaker.canRequest()).toBe(true);
  });

  it("a success resets the failure count", () => {
    const { breaker } = setup();
    breaker.recordFailure();
    breaker.recordFailure();
    breaker.recordSuccess();
    breaker.recordFailure();
    expect(breaker.state).toBe("closed");
  });

  it("opens after the threshold and rejects until the cool-down ends", () => {
    const { breaker, advance } = setup();
    for (let i = 0; i < 3; i++) breaker.recordFailure();
    expect(breaker.state).toBe("open");
    expect(breaker.canRequest()).toBe(false);
    advance(9_999);
    expect(breaker.canRequest()).toBe(false);
  });

  it("lets exactly one trial request through after the cool-down", () => {
    const { breaker, advance } = setup();
    for (let i = 0; i < 3; i++) breaker.recordFailure();
    advance(10_000);
    expect(breaker.canRequest()).toBe(true);
    expect(breaker.state).toBe("half_open");
    expect(breaker.canRequest()).toBe(false); // second caller waits for the trial result
  });

  it("closes again when the trial succeeds", () => {
    const { breaker, advance } = setup();
    for (let i = 0; i < 3; i++) breaker.recordFailure();
    advance(10_000);
    breaker.canRequest();
    breaker.recordSuccess();
    expect(breaker.state).toBe("closed");
    expect(breaker.canRequest()).toBe(true);
  });

  it("opens again when the trial fails", () => {
    const { breaker, advance } = setup();
    for (let i = 0; i < 3; i++) breaker.recordFailure();
    advance(10_000);
    breaker.canRequest();
    breaker.recordFailure();
    expect(breaker.state).toBe("open");
    expect(breaker.canRequest()).toBe(false);
  });
});
