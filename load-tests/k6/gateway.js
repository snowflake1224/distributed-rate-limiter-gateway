// Sends constant load at TARGET using one of the API keys in KEYS (comma-separated) per request.
// Used by load-tests/bench.mjs:  k6 run -e TARGET=http://localhost:8080 -e KEYS=a,b -e OUT=result.json load-tests/k6/gateway.js
import http from "k6/http";
import { Counter } from "k6/metrics";

const allowed = new Counter("allowed"); // 200 responses
const limited = new Counter("limited"); // 429 responses
const other = new Counter("other"); // anything else

const keys = (__ENV.KEYS || "").split(",");

export const options = {
  vus: Number(__ENV.VUS || 64),
  duration: __ENV.DURATION || "15s",
  discardResponseBodies: true
};

export default function () {
  const key = keys[Math.floor(Math.random() * keys.length)];
  const res = http.get(`${__ENV.TARGET}/echo`, { headers: { "x-api-key": key } });
  if (res.status === 200) allowed.add(1);
  else if (res.status === 429) limited.add(1);
  else other.add(1);
}

export function handleSummary(data) {
  const value = (name, field) => {
    const metric = data.metrics[name];
    if (!metric) return 0;
    const values = metric.values || metric;
    return values[field] ?? 0;
  };
  const result = {
    requests: value("http_reqs", "count"),
    reqPerSec: value("http_reqs", "rate"),
    allowed: value("allowed", "count"),
    limited: value("limited", "count"),
    other: value("other", "count"),
    p50ms: value("http_req_duration", "med"),
    p95ms: value("http_req_duration", "p(95)")
  };
  return { [__ENV.OUT]: JSON.stringify(result) };
}
