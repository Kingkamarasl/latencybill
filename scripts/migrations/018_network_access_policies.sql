-- 018: Per-subscriber domain/application policy definitions.
-- Additive only; existing customer accounts and RADIUS sessions are preserved.
--
-- rollback (after removing policy assignments):
--   DROP INDEX IF EXISTS customers_tenant_network_policy_idx;
--   ALTER TABLE sessions DROP COLUMN IF EXISTS network_policy_id;
--   DROP INDEX IF EXISTS sessions_tenant_network_policy_active_idx;
--   ALTER TABLE customers DROP COLUMN IF EXISTS network_policy_id;
--   DROP TABLE IF EXISTS network_access_policies;

CREATE TABLE IF NOT EXISTS network_access_policies (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name VARCHAR(80) NOT NULL,
  description VARCHAR(500) NOT NULL DEFAULT '',
  blocked_domains TEXT[] NOT NULL DEFAULT '{}',
  address_list_name VARCHAR(32) NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES admins(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, address_list_name)
);

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS network_policy_id UUID
  REFERENCES network_access_policies(id) ON DELETE SET NULL;

ALTER TABLE sessions
  ADD COLUMN IF NOT EXISTS network_policy_id UUID
  REFERENCES network_access_policies(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS sessions_tenant_network_policy_active_idx
  ON sessions (tenant_id, network_policy_id, is_active);

CREATE INDEX IF NOT EXISTS customers_tenant_network_policy_idx
  ON customers (tenant_id, network_policy_id);

CREATE INDEX IF NOT EXISTS network_access_policies_tenant_updated_idx
  ON network_access_policies (tenant_id, updated_at DESC);
