-- 003_nas_detail.sql
-- Feature 2 (NAS detail page): config snapshots, web-terminal session audit,
-- and safe-mode style auto-revert jobs.
--
-- rollback:
--   DROP TABLE IF EXISTS config_revert_jobs;
--   DROP TABLE IF EXISTS terminal_sessions;
--   DROP TABLE IF EXISTS config_backups;

CREATE TABLE IF NOT EXISTS config_backups (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    device_id UUID NOT NULL REFERENCES mikrotik_devices(id) ON DELETE CASCADE,
    label VARCHAR(255),
    source VARCHAR(20) NOT NULL DEFAULT 'manual',   -- manual | pre-change | pre-restore | scheduled
    contents TEXT NOT NULL,                          -- /export text snapshot
    size_bytes INTEGER NOT NULL DEFAULT 0,
    created_by UUID REFERENCES admins(id),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_config_backups_device
    ON config_backups (device_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_config_backups_tenant
    ON config_backups (tenant_id);

CREATE TABLE IF NOT EXISTS terminal_sessions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    device_id UUID NOT NULL REFERENCES mikrotik_devices(id) ON DELETE CASCADE,
    started_by UUID REFERENCES admins(id),
    started_by_name VARCHAR(100),
    started_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    ended_at TIMESTAMP WITH TIME ZONE,
    end_reason VARCHAR(30),                          -- closed | idle-timeout | cap | error | shutdown
    recording_path TEXT,                             -- typescript-style log file
    bytes_to_router BIGINT DEFAULT 0,
    bytes_from_router BIGINT DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_terminal_sessions_device
    ON terminal_sessions (device_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_terminal_sessions_tenant
    ON terminal_sessions (tenant_id, started_at DESC);

-- Safe-mode style revert: a risky change stores the pre-change snapshot and a
-- deadline; if not confirmed in time, the snapshot is re-imported.
CREATE TABLE IF NOT EXISTS config_revert_jobs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    device_id UUID NOT NULL REFERENCES mikrotik_devices(id) ON DELETE CASCADE,
    backup_id UUID NOT NULL REFERENCES config_backups(id),
    reason VARCHAR(255),
    deadline TIMESTAMP WITH TIME ZONE NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',   -- pending | confirmed | reverted | failed
    created_by UUID REFERENCES admins(id),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    executed_at TIMESTAMP WITH TIME ZONE,
    error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_config_revert_jobs_pending
    ON config_revert_jobs (deadline) WHERE status = 'pending';
