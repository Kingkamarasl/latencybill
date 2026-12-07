-- rollback: DROP INDEX IF EXISTS idx_vouchers_tenant_plan_created; DROP INDEX IF EXISTS idx_vouchers_tenant_status_created; DROP INDEX IF EXISTS idx_vouchers_tenant_batch_created;
-- Advanced voucher list and batch reporting indexes.
-- Additive only: no existing voucher or customer data is rewritten.
CREATE INDEX IF NOT EXISTS idx_vouchers_tenant_batch_created
  ON vouchers (tenant_id, batch_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_vouchers_tenant_status_created
  ON vouchers (tenant_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_vouchers_tenant_plan_created
  ON vouchers (tenant_id, plan_id, created_at DESC);
