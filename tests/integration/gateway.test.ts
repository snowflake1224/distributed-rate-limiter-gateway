import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUpstream } from "../../src/upstream/mockServer.js";
import { close, createTenant, db, listen, makePolicy, startGateway } from "./helpers.js";

let upstream: ReturnType<typeof createUpstream>;
let upstreamUrl: string;
let gateway1: Awaited<ReturnType<typeof startGateway>>;
let gateway2: Awaited<ReturnType<typeof startGateway>>;

beforeAll(async () => {
  upstream = createUpstream();
  upstreamUrl = `http://127.0.0.1:${await listen(upstream.server as Server)}`;
  gateway1 = await startGateway();
  gateway2 = await startGateway();
});

afterAll(async () => {
  await Promise.all([gateway1.stop(), gateway2.stop(), close(upstream.server)]);
  await db.end();
});

const get = (url: string, apiKey?: string, init: RequestInit = {}) =>
  fetch(url, { ...init, headers: { ...(apiKey ? { "x-api-key": apiKey } : {}), ...(init.headers ?? {}) } });

describe("authentication", () => {
  it("rejects a missing key and an unknown key with 401", async () => {
    expect((await get(`${gateway1.url}/echo`)).status).toBe(401);
    expect((await get(`${gateway1.url}/echo`, "not-a-real-key")).status).toBe(401);
  });

  it("rejects a revoked key", async () => {
    const { apiKey } = await createTenant(makePolicy({ upstreamUrl }));
    // Revoked before the first request, so the gateway's 5s auth cache has never seen this key.
    await db.query("UPDATE api_keys SET revoked = true WHERE key_hash = encode(sha256($1::bytea), 'hex')", [apiKey]);
    expect((await get(`${gateway1.url}/echo`, apiKey)).status).toBe(401);
  });
});

describe("proxying", () => {
  it("forwards method, path, query and body to the upstream", async () => {
    const { apiKey } = await createTenant(makePolicy({ limitCount: 100, upstreamUrl }));
    const response = await get(`${gateway1.url}/orders?page=2`, apiKey, { method: "POST", body: "hello" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ method: "POST", path: "/orders?page=2", body: "hello" });
  });

  it("does not leak the API key to the upstream", async () => {
    const { apiKey } = await createTenant(makePolicy({ limitCount: 100, upstreamUrl }));
    const response = await get(`${gateway1.url}/echo`, apiKey);
    expect(JSON.stringify(await response.json())).not.toContain(apiKey);
  });
});

describe("rate limiting", () => {
  it("returns 429 with Retry-After and RateLimit headers once the limit is used up", async () => {
    const { apiKey } = await createTenant(makePolicy({ limitCount: 3, upstreamUrl }));
    const statuses: number[] = [];
    let last!: Response;
    for (let i = 0; i < 5; i++) {
      last = await get(`${gateway1.url}/echo`, apiKey);
      statuses.push(last.status);
    }
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    expect(last.headers.get("retry-after")).not.toBeNull();
    expect(last.headers.get("ratelimit-limit")).toBe("3");
    expect(last.headers.get("ratelimit-remaining")).toBe("0");
  });

  it("two gateways share ONE limit: 40 requests alternating between them let exactly 10 through", async () => {
    const { apiKey } = await createTenant(makePolicy({ limitCount: 10, upstreamUrl }));
    const gateways = [gateway1.url, gateway2.url];
    const responses = await Promise.all(
      Array.from({ length: 40 }, (_, i) => get(`${gateways[i % 2]}/echo`, apiKey))
    );
    expect(responses.filter((r) => r.status === 200)).toHaveLength(10);
    expect(responses.filter((r) => r.status === 429)).toHaveLength(30);
  });

  it("works with the fixed window algorithm too", async () => {
    const { apiKey } = await createTenant(
      makePolicy({ algorithm: "fixed_window", limitCount: 4, windowMs: 10_000, upstreamUrl })
    );
    const responses = await Promise.all(
      Array.from({ length: 12 }, (_, i) => get(`${i % 2 ? gateway1.url : gateway2.url}/echo`, apiKey))
    );
    expect(responses.filter((r) => r.status === 200)).toHaveLength(4);
  });
});

describe("failure handling", () => {
  it("opens the circuit after repeated upstream failures and stops calling the upstream", async () => {
    const { apiKey } = await createTenant(makePolicy({ limitCount: 100, upstreamUrl }));
    const before = upstream.hits();
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) statuses.push((await get(`${gateway1.url}/fail`, apiKey)).status);
    expect(statuses.slice(0, 5)).toEqual([500, 500, 500, 500, 500]);
    expect(statuses.slice(5)).toEqual([503, 503, 503]);
    expect(upstream.hits() - before).toBe(5); // the last 3 never reached the upstream
  });

  it("returns 502 when the upstream is unreachable", async () => {
    const { apiKey } = await createTenant(makePolicy({ limitCount: 100, upstreamUrl: "http://127.0.0.1:1" }));
    expect((await get(`${gateway1.url}/echo`, apiKey)).status).toBe(502);
  });

  it("fail_closed: returns 503 when Redis is down", async () => {
    const { apiKey } = await createTenant(makePolicy({ failMode: "fail_closed", upstreamUrl }));
    const brokenGateway = await startGateway("redis://127.0.0.1:1");
    const response = await get(`${brokenGateway.url}/echo`, apiKey);
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    await brokenGateway.stop();
  });

  it("fail_open: lets traffic through when Redis is down", async () => {
    const { apiKey } = await createTenant(makePolicy({ failMode: "fail_open", upstreamUrl }));
    const brokenGateway = await startGateway("redis://127.0.0.1:1");
    expect((await get(`${brokenGateway.url}/echo`, apiKey)).status).toBe(200);
    await brokenGateway.stop();
  });
});
