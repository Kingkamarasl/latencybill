-- 012: Tenant-scoped, plan-only router maintenance windows.
-- This migration stores schedules and intended tasks only. It does not enqueue
-- or execute RouterOS commands.
--
-- rollback (after stopping application writes):
--   DROP TABLE IF EXISTS router_maintenance_tasks;
--   DROP TABLE IF EXISTS router_maintenance_windows;

CREATE TABLE IF NOT EXISTS router_maintenance_windows (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    title           VARCHAR(120) NOT NULL,
    notes           TEXT,
    starts_at       TIMESTAMPTZ NOT NULL,
    ends_at         TIMESTAMPTZ NOT NULL,
    timezone        VARCHAR(80) NOT NULL DEFAULT 'UTC',
    status          VARCHAR(20) NOT NULL DEFAULT 'planned'
                    CHECK (status IN ('planned', 'cancelled')),
    created_by      UUID REFERENCES admins(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS router_maintenance_windows_tenant_start_idx
    ON router_maintenance_windows (tenant_id, starts_at ASC);

CREATE TABLE IF NOT EXISTS router_maintenance_tasks (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    window_id       UUID NOT NULL REFERENCES router_maintenance_windows(id) ON DELETE CASCADE,
    tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    device_id       UUID NOT NULL REFERENCES mikrotik_devices(id) ON DELETE CASCADE,
    task_type       VARCHAR(40) NOT NULL
                    CHECK (task_type IN ('firmware_review', 'routeros_upgrade', 'routerboard_upgrade', 'reboot', 'config_backup')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (window_id, device_id, task_type)
);

CREATE INDEX IF NOT EXISTS router_maintenance_tasks_window_idx
    ON router_maintenance_tasks (tenant_id, window_id);
CREATE INDEX IF NOT EXISTS router_maintenance_tasks_device_idx
    ON router_maintenance_tasks (tenant_id, device_id);
