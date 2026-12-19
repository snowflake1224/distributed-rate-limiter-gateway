import { CircuitBreaker } from "../breaker/circuitBreaker.js";
import { HttpError } from "../errors.js";

export interface ForwardRequest {
  upstreamUrl: string;
  method: string;
  path: string; // path + query, e.g. /echo?x=1
  headers: Record<string, string>;
  body?: Buffer;
}

export interface ForwardResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

// Headers that describe one network hop and must not be copied across the proxy.
const HOP_BY_HOP = new Set(["connection", "keep-alive", "transfer-encoding", "content-length", "content-encoding", "host"]);

/** Sends requests to the upstream, with a timeout and one circuit breaker per upstream. */
export class Forwarder {
  private breakers = new Map<string, CircuitBreaker>();

  constructor(
    private readonly timeoutMs = 3000,
    private readonly newBreaker: () => CircuitBreaker = () => new CircuitBreaker()
  ) {}

  async forward(req: ForwardRequest): Promise<ForwardResponse> {
    let breaker = this.breakers.get(req.upstreamUrl);
    if (!breaker) {
      breaker = this.newBreaker();
      this.breakers.set(req.upstreamUrl, breaker);
    }
    if (!breaker.canRequest()) {
      throw new HttpError(503, "Upstream circuit is open", { "Retry-After": "10" });
    }

    let response: Response;
    try {
      response = await fetch(req.upstreamUrl + req.path, {
        method: req.method,
        headers: req.headers,
        body: req.body && req.body.length > 0 ? new Uint8Array(req.body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch (error) {
      breaker.recordFailure();
      const timedOut = error instanceof Error && error.name === "TimeoutError";
      throw new HttpError(timedOut ? 504 : 502, timedOut ? "Upstream timed out" : "Upstream unreachable");
    }

    if (response.status >= 500) breaker.recordFailure();
    else breaker.recordSuccess();

    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      if (!HOP_BY_HOP.has(name)) headers[name] = value;
    });
    return { status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) };
  }
}
