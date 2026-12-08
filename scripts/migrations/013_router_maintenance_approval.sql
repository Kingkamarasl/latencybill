-- 013: Explicit approval and execution lifecycle metadata for router maintenance.
-- Additive only. This migration does not enqueue jobs or contact routers.
--
-- rollback (after stopping application writes):
--   ALTER TABLE router_maintenance_tasks DROP COLUMN IF EXISTS execution_finished_at;
--   ALTER TABLE router_maintenance_tasks DROP COLUMN IF EXISTS execution_started_at;
--   ALTER TABLE router_maintenance_tasks DROP COLUMN IF EXISTS execution_result;
--   ALTER TABLE router_maintenance_tasks DROP COLUMN IF EXISTS execution_error;
--   ALTER TABLE router_maintenance_tasks DROP COLUMN IF EXISTS execution_status;
--   ALTER TABLE router_maintenance_tasks DROP COLUMN IF EXISTS operation_id;
--   ALTER TABLE router_maintenance_windows DROP COLUMN IF EXISTS approved_at;
--   ALTER TABLE router_maintenance_windows DROP COLUMN IF EXISTS approved_by;
--   ALTER TABLE router_maintenance_windows DROP COLUMN IF EXISTS approval_status;

ALTER TABLE router_maintenance_windows
  ADD COLUMN IF NOT EXISTS approval_status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (approval_status IN ('pending', 'approved', 'rejected'));

ALTER TABLE router_maintenance_windows
  ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES admins(id) ON DELETE SET NULL;
ALTER TABLE router_maintenance_windows
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

ALTER TABLE router_maintenance_tasks
  ADD COLUMN IF NOT EXISTS execution_status VARCHAR(24) NOT NULL DEFAULT 'not_scheduled'
    CHECK (execution_status IN ('not_scheduled', 'queued', 'running', 'awaiting_verification', 'succeeded', 'failed', 'manual_review', 'skipped'));
ALTER TABLE router_maintenance_tasks
  ADD COLUMN IF NOT EXISTS operation_id UUID REFERENCES router_operations(id) ON DELETE SET NULL;
ALTER TABLE router_maintenance_tasks
  ADD COLUMN IF NOT EXISTS execution_error TEXT;
ALTER TABLE router_maintenance_tasks
  ADD COLUMN IF NOT EXISTS execution_result JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE router_maintenance_tasks
  ADD COLUMN IF NOT EXISTS execution_started_at TIMESTAMPTZ;
ALTER TABLE router_maintenance_tasks
  ADD COLUMN IF NOT EXISTS execution_finished_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS router_maintenance_approval_due_idx
  ON router_maintenance_windows (tenant_id, starts_at)
  WHERE status = 'planned' AND approval_status = 'approved';
CREATE INDEX IF NOT EXISTS router_maintenance_tasks_execution_idx
  ON router_maintenance_tasks (tenant_id, execution_status, window_id);
