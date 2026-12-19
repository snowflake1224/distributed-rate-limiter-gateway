// Benchmark: 1 gateway vs 2 gateways behind Nginx.
//   docker compose up -d --build && node load-tests/bench.mjs
// Needs k6 installed. Creates temporary clients in Postgres and deletes them afterwards.
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import pg from "pg";

const DB = process.env.DATABASE_URL ?? "postgres://ratelimiter:ratelimiter@localhost:55432/ratelimiter";
// Both go through Nginx so the only difference is the number of gateways behind it.
const ONE_GATEWAY = "http://localhost:8081"; // Nginx -> gateway-1
const TWO_GATEWAYS = "http://localhost:8080"; // Nginx -> gateway-1 + gateway-2
const REPS = Number(process.env.REPS ?? 3);
const db = new pg.Pool({ connectionString: DB });
const created = [];

async function createClients(count, policy) {
  const keys = [];
  for (let i = 0; i < count; i++) {
    const key = `bench-${randomUUID()}`;
    const { rows } = await db.query("INSERT INTO tenants (name) VALUES ($1) RETURNING id", [`bench-${randomUUID()}`]);
    created.push(rows[0].id);
    await db.query("INSERT INTO api_keys (key_hash, tenant_id) VALUES ($1, $2)", [
      createHash("sha256").update(key).digest("hex"),
      rows[0].id
    ]);
    await db.query(
      `INSERT INTO policies (tenant_id, algorithm, limit_count, window_ms, refill_per_sec, upstream_url)
       VALUES ($1, $2, $3, $4, $5, 'http://upstream:4000')`,
      [rows[0].id, policy.algorithm, policy.limit, policy.windowMs ?? 1000, policy.refill ?? 1]
    );
    keys.push(key);
  }
  return keys;
}

function k6(target, keys, { vus, duration }) {
  mkdirSync("load-tests/results", { recursive: true });
  const out = `load-tests/results/run-${randomUUID()}.json`;
  const run = spawnSync(
    "k6",
    ["run", "--quiet", "-e", `TARGET=${target}`, "-e", `KEYS=${keys.join(",")}`, "-e", `VUS=${vus}`,
     "-e", `DURATION=${duration}`, "-e", `OUT=${out}`, "load-tests/k6/gateway.js"],
    { encoding: "utf8" }
  );
  if (run.status !== 0) throw new Error(run.stderr || run.stdout);
  return JSON.parse(readFileSync(out, "utf8"));
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const rows = [];

async function throughput(label, policy, clients) {
  for (const [name, target] of [["1 gateway", ONE_GATEWAY], ["2 gateways", TWO_GATEWAYS]]) {
    const runs = [];
    for (let rep = 0; rep < REPS; rep++) {
      const keys = await createClients(clients, policy); // fresh clients, fresh counters
      runs.push(k6(target, keys, { vus: 64, duration: "15s" }));
    }
    const row = {
      test: label, setup: name,
      "req/s (median)": Math.round(median(runs.map((r) => r.reqPerSec))),
      "p95 ms (median)": Number(median(runs.map((r) => r.p95ms)).toFixed(1)),
      "non-200/429": runs.reduce((sum, r) => sum + r.other, 0)
    };
    rows.push(row);
    console.log(row);
  }
}

const quotaRows = [];
async function quota(label, policy, expectedAllowed) {
  for (const [name, target] of [["1 gateway", ONE_GATEWAY], ["2 gateways", TWO_GATEWAYS]]) {
    const allowed = [];
    for (let rep = 0; rep < 2; rep++) {
      const keys = await createClients(1, policy);
      allowed.push(k6(target, keys, { vus: 32, duration: "20s" }).allowed);
    }
    const row = { test: label, setup: name, "allowed requests (per run)": allowed.join(", "), expected: expectedAllowed };
    quotaRows.push(row);
    console.log(row);
  }
}

try {
  console.log("Warm-up...");
  k6(TWO_GATEWAYS, await createClients(1, { algorithm: "token_bucket", limit: 1_000_000, refill: 1_000_000 }), { vus: 16, duration: "5s" });

  console.log("\n== Throughput (all requests allowed, proxied to the mock upstream) ==");
  await throughput("token bucket, 20 clients", { algorithm: "token_bucket", limit: 1_000_000, refill: 1_000_000 }, 20);
  await throughput("fixed window, 20 clients", { algorithm: "fixed_window", limit: 1_000_000, windowMs: 60_000 }, 20);
  await throughput("token bucket, 1 hot client", { algorithm: "token_bucket", limit: 1_000_000, refill: 1_000_000 }, 1);

  console.log("\n== Quota under load: does a 2nd gateway double the allowed requests? ==");
  await quota("token bucket: capacity 100, refill 10/s, 20 s", { algorithm: "token_bucket", limit: 100, refill: 10 }, "about 100 + 10x20 = 300");
  await quota("fixed window: 100 per 5 s, 20 s", { algorithm: "fixed_window", limit: 100, windowMs: 5000 }, "100 per window = 400-500");

  writeFileSync("load-tests/results/summary.json", JSON.stringify({ rows, quotaRows }, null, 2));
  console.log("\nTHROUGHPUT"); console.table(rows);
  console.log("QUOTA"); console.table(quotaRows);
} finally {
  if (created.length) await db.query("DELETE FROM tenants WHERE id = ANY($1)", [created]);
  await db.end();
}
