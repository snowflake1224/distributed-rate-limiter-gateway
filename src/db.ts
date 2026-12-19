import pg from "pg";
import type { AuthContext } from "./types.js";

export type Lookup = (keyHash: string) => Promise<AuthContext | null>;

export function createPool(databaseUrl: string): pg.Pool {
  return new pg.Pool({ connectionString: databaseUrl, max: 10 });
}

/** Finds the client and its limit for an API key hash. Revoked keys find nothing. */
export function createLookup(pool: pg.Pool): Lookup {
  return async (keyHash) => {
    const { rows } = await pool.query(
      `SELECT t.id AS tenant_id, p.algorithm, p.limit_count, p.window_ms,
              p.refill_per_sec, p.fail_mode, p.upstream_url
         FROM api_keys k
         JOIN tenants  t ON t.id = k.tenant_id
         JOIN policies p ON p.tenant_id = t.id
        WHERE k.key_hash = $1 AND k.revoked = false`,
      [keyHash]
    );
    const row = rows[0];
    if (!row) return null;
    return {
      tenantId: row.tenant_id,
      policy: {
        algorithm: row.algorithm,
        limitCount: row.limit_count,
        windowMs: row.window_ms,
        refillPerSec: row.refill_per_sec,
        failMode: row.fail_mode,
        upstreamUrl: row.upstream_url
      }
    };
  };
}
