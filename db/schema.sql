-- Control plane: who the clients are and what limit each one gets.
-- Live counters are NOT stored here; they live in Redis.

CREATE TABLE IF NOT EXISTS tenants (
  id   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS api_keys (
  key_hash   TEXT PRIMARY KEY,                       -- SHA-256 of the key, never the key itself
  tenant_id  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  revoked    BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS policies (
  tenant_id      UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  algorithm      TEXT NOT NULL CHECK (algorithm IN ('token_bucket', 'fixed_window')),
  limit_count    INTEGER NOT NULL CHECK (limit_count > 0),   -- bucket capacity, or max requests per window
  window_ms      INTEGER NOT NULL DEFAULT 1000 CHECK (window_ms > 0),            -- fixed_window only
  refill_per_sec DOUBLE PRECISION NOT NULL DEFAULT 1 CHECK (refill_per_sec > 0), -- token_bucket only
  fail_mode      TEXT NOT NULL DEFAULT 'fail_closed' CHECK (fail_mode IN ('fail_closed', 'fail_open')),
  upstream_url   TEXT NOT NULL
);
