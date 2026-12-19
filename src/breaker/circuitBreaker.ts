export type BreakerState = "closed" | "open" | "half_open";

/**
 * Stops sending requests to an upstream that keeps failing.
 *
 *   closed    - normal. Count consecutive failures.
 *   open      - too many failures: reject immediately, don't touch the upstream.
 *   half_open - after a cool-down, let exactly one trial request through.
 *               Success -> closed again. Failure -> open again.
 */
export class CircuitBreaker {
  state: BreakerState = "closed";
  private failures = 0;
  private openedAt = 0;
  private trialInFlight = false;

  constructor(
    private readonly failureThreshold = 5,
    private readonly recoveryMs = 10_000,
    private readonly now: () => number = Date.now
  ) {}

  /** Call before sending a request. False means "don't send it". */
  canRequest(): boolean {
    if (this.state === "open") {
      if (this.now() - this.openedAt < this.recoveryMs) return false;
      this.state = "half_open";
    }
    if (this.state === "half_open") {
      if (this.trialInFlight) return false;
      this.trialInFlight = true;
    }
    return true;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.trialInFlight = false;
    this.state = "closed";
  }

  recordFailure(): void {
    this.trialInFlight = false;
    this.failures += 1;
    if (this.state === "half_open" || this.failures >= this.failureThreshold) {
      this.state = "open";
      this.openedAt = this.now();
    }
  }
}
