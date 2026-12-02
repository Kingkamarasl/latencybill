-- 007: Tenant impersonation grants (platform-admin stage 3).
--
-- Every impersonation is an explicit, reason-required, time-limited grant.
-- The grant row is the audit anchor: who, which tenant, why, until when,
-- and whether it was revoked early. The impersonation JWT itself is a
-- tenant-realm token with role 'readonly' + an `imp` claim, and its exp is
-- capped at the grant's expires_at (<= 60 minutes, enforced in code).
--
-- Additive and reversible — rollback at the bottom.

CREATE TABLE IF NOT EXISTS impersonation_grants (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  UUID NOT NULL REFERENCES tenants(id)         ON DELETE CASCADE,
    staff_id   UUID NOT NULL REFERENCES platform_staff(id)  ON DELETE CASCADE,
    reason     TEXT NOT NULL CHECK (length(trim(reason)) >= 5),
    read_only  BOOLEAN NOT NULL DEFAULT TRUE,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_impersonation_grants_tenant
    ON impersonation_grants (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_impersonation_grants_staff
    ON impersonation_grants (staff_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_impersonation_grants_active
    ON impersonation_grants (expires_at)
    WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------------------
-- Rollback (manual):
--   DROP INDEX IF EXISTS idx_impersonation_grants_active;
--   DROP INDEX IF EXISTS idx_impersonation_grants_staff;
--   DROP INDEX IF EXISTS idx_impersonation_grants_tenant;
--   DROP TABLE IF EXISTS impersonation_grants;
-- ---------------------------------------------------------------------------
