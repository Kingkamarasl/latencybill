-- 001_feature_flags.sql
-- Feature flags for gradual rollout of the five expansion features.
-- Global rows (tenant_id NULL) are the defaults; a per-tenant row overrides.
--
-- rollback:
--   DROP TABLE IF EXISTS feature_flags;

CREATE TABLE IF NOT EXISTS feature_flags (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID REFERENCES tenants(id),  -- NULL = global default
    flag VARCHAR(64) NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_feature_flags_tenant
    ON feature_flags (tenant_id, flag) WHERE tenant_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_feature_flags_global
    ON feature_flags (flag) WHERE tenant_id IS NULL;

INSERT INTO feature_flags (flag, enabled) VALUES
    ('router_adoption', false),
    ('nas_detail', false),
    ('clients_page', false),
    ('remote_access', false),
    ('activity_tracking', false)
ON CONFLICT DO NOTHING;
