-- 002_router_adoption.sql
-- Router adoption: single-use enrollment tokens + device adoption metadata.
--
-- rollback:
--   DROP TABLE IF EXISTS router_enrollments;
--   ALTER TABLE mikrotik_devices DROP COLUMN IF EXISTS service_type;
--   ALTER TABLE mikrotik_devices DROP COLUMN IF EXISTS wan_interface;
--   ALTER TABLE mikrotik_devices DROP COLUMN IF EXISTS lan_interfaces;
--   ALTER TABLE mikrotik_devices DROP COLUMN IF EXISTS routeros_version;
--   ALTER TABLE mikrotik_devices DROP COLUMN IF EXISTS adoption_state;
--   ALTER TABLE mikrotik_devices DROP COLUMN IF EXISTS enrollment_id;

CREATE TABLE IF NOT EXISTS router_enrollments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    device_id UUID REFERENCES mikrotik_devices(id),   -- set on first contact
    token_hash VARCHAR(64) NOT NULL UNIQUE,           -- sha256(token); plaintext never stored
    name VARCHAR(100) NOT NULL,
    location VARCHAR(255),
    service_type VARCHAR(20) NOT NULL DEFAULT 'hotspot',  -- hotspot | pppoe | both
    wan_interface VARCHAR(100),
    lan_interfaces JSONB NOT NULL DEFAULT '[]',
    routeros_version VARCHAR(10) NOT NULL DEFAULT 'v7',   -- v6 support deferred
    status VARCHAR(20) NOT NULL DEFAULT 'pending',        -- pending | contacted | completed | expired | revoked
    attempts INTEGER NOT NULL DEFAULT 0,                  -- token lookup attempts (brute-force brake)
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    used_at TIMESTAMP WITH TIME ZONE,                     -- first contact
    completed_at TIMESTAMP WITH TIME ZONE,
    created_by UUID REFERENCES admins(id),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_router_enrollments_tenant
    ON router_enrollments (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_router_enrollments_status
    ON router_enrollments (status) WHERE status IN ('pending', 'contacted');

ALTER TABLE mikrotik_devices ADD COLUMN IF NOT EXISTS service_type VARCHAR(20);
ALTER TABLE mikrotik_devices ADD COLUMN IF NOT EXISTS wan_interface VARCHAR(100);
ALTER TABLE mikrotik_devices ADD COLUMN IF NOT EXISTS lan_interfaces JSONB DEFAULT '[]';
ALTER TABLE mikrotik_devices ADD COLUMN IF NOT EXISTS routeros_version VARCHAR(10);
ALTER TABLE mikrotik_devices ADD COLUMN IF NOT EXISTS adoption_state VARCHAR(20) DEFAULT 'legacy'; -- legacy | pending | adopted
ALTER TABLE mikrotik_devices ADD COLUMN IF NOT EXISTS enrollment_id UUID REFERENCES router_enrollments(id);
