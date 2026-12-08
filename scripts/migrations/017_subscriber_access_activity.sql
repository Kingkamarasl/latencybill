-- 016: Subscriber live-session and activity query indexes.
-- Additive only; no session, accounting, or customer records are rewritten.
--
-- rollback:
--   DROP INDEX IF EXISTS sessions_tenant_active_updated_idx;
--   DROP INDEX IF EXISTS sessions_tenant_customer_started_idx;
--   DROP INDEX IF EXISTS accounting_records_tenant_session_received_idx;

CREATE INDEX IF NOT EXISTS sessions_tenant_active_updated_idx
  ON sessions (tenant_id, is_active, updated_at DESC);

CREATE INDEX IF NOT EXISTS sessions_tenant_customer_started_idx
  ON sessions (tenant_id, customer_id, start_time DESC);

CREATE INDEX IF NOT EXISTS accounting_records_tenant_session_received_idx
  ON accounting_records (tenant_id, session_id, received_at DESC);
