-- 017: Tenant-scoped DNS activity collection and retention preferences.
-- Additive only; existing RADIUS/session data is preserved.
--
-- rollback:
--   DROP TABLE IF EXISTS dns_query_events;
--   DROP TABLE IF EXISTS tenant_dns_settings;

CREATE TABLE IF NOT EXISTS tenant_dns_settings (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  retention_days SMALLINT NOT NULL DEFAULT 7 CHECK (retention_days BETWEEN 1 AND 30),
  updated_by UUID REFERENCES admins(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS dns_query_events (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  device_id UUID NOT NULL REFERENCES mikrotik_devices(id) ON DELETE CASCADE,
  client_ip INET NOT NULL,
  domain VARCHAR(253) NOT NULL,
  query_type VARCHAR(16) NOT NULL,
  query_id VARCHAR(32),
  event_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS dns_query_events_tenant_time_idx
  ON dns_query_events (tenant_id, event_at DESC);
CREATE INDEX IF NOT EXISTS dns_query_events_tenant_domain_time_idx
  ON dns_query_events (tenant_id, domain, event_at DESC);
CREATE INDEX IF NOT EXISTS dns_query_events_tenant_client_time_idx
  ON dns_query_events (tenant_id, client_ip, event_at DESC);
CREATE INDEX IF NOT EXISTS dns_query_events_device_time_idx
  ON dns_query_events (device_id, event_at DESC);
