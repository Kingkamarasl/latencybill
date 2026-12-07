-- 016: Subscriber block controls and audit metadata.
-- Additive only; existing customer and session records are preserved.
--
-- rollback (after stopping application writes):
--   DROP INDEX IF EXISTS sessions_tenant_customer_active_idx;
--   ALTER TABLE customers DROP COLUMN IF EXISTS block_reason;
--   ALTER TABLE customers DROP COLUMN IF EXISTS blocked_by;
--   ALTER TABLE customers DROP COLUMN IF EXISTS blocked_at;

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS blocked_at TIMESTAMPTZ;
ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS blocked_by UUID REFERENCES admins(id) ON DELETE SET NULL;
ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS block_reason VARCHAR(250);

CREATE INDEX IF NOT EXISTS sessions_tenant_customer_active_idx
  ON sessions (tenant_id, customer_id, start_time DESC)
  WHERE is_active = TRUE;
