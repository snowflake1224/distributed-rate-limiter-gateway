-- Two demo clients. Try:  curl -H "X-API-Key: demo-bucket-key" http://localhost:8080/echo

INSERT INTO tenants (name) VALUES ('demo-bucket'), ('demo-window') ON CONFLICT (name) DO NOTHING;

INSERT INTO api_keys (key_hash, tenant_id)
SELECT encode(sha256('demo-bucket-key'::bytea), 'hex'), id FROM tenants WHERE name = 'demo-bucket'
ON CONFLICT DO NOTHING;

INSERT INTO api_keys (key_hash, tenant_id)
SELECT encode(sha256('demo-window-key'::bytea), 'hex'), id FROM tenants WHERE name = 'demo-window'
ON CONFLICT DO NOTHING;

INSERT INTO policies (tenant_id, algorithm, limit_count, refill_per_sec, upstream_url)
SELECT id, 'token_bucket', 10, 5, 'http://upstream:4000' FROM tenants WHERE name = 'demo-bucket'
ON CONFLICT DO NOTHING;

INSERT INTO policies (tenant_id, algorithm, limit_count, window_ms, upstream_url)
SELECT id, 'fixed_window', 20, 10000, 'http://upstream:4000' FROM tenants WHERE name = 'demo-window'
ON CONFLICT DO NOTHING;
