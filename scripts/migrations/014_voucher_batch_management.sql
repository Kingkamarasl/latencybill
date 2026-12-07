-- 014: Voucher batch administration metadata and lookup indexes.
-- Additive only; existing voucher codes and redemption history are preserved.
--
-- rollback (after stopping application writes):
--   DROP INDEX IF EXISTS vouchers_tenant_status_created_idx;
--   DROP INDEX IF EXISTS vouchers_tenant_batch_created_idx;
--   ALTER TABLE vouchers DROP COLUMN IF EXISTS disabled_by;
--   ALTER TABLE vouchers DROP COLUMN IF EXISTS disabled_at;

ALTER TABLE vouchers
  ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ;
ALTER TABLE vouchers
  ADD COLUMN IF NOT EXISTS disabled_by UUID REFERENCES admins(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS vouchers_tenant_batch_created_idx
  ON vouchers (tenant_id, batch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS vouchers_tenant_status_created_idx
  ON vouchers (tenant_id, status, created_at DESC);
