-- 015: Tenant-specific captive portal presentation settings.
-- Additive only; does not change RADIUS authentication or subscriber credentials.
--
-- rollback (after stopping application writes):
--   DROP TABLE IF EXISTS tenant_portal_settings;

CREATE TABLE IF NOT EXISTS tenant_portal_settings (
    tenant_id           UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
    enabled             BOOLEAN NOT NULL DEFAULT FALSE,
    portal_title        VARCHAR(120) NOT NULL DEFAULT 'Wi-Fi access',
    welcome_message     VARCHAR(500) NOT NULL DEFAULT 'Sign in to connect to the internet.',
    logo_url            TEXT,
    background_url      TEXT,
    primary_color       VARCHAR(7) NOT NULL DEFAULT '#2563EB',
    terms_text          TEXT,
    support_contact     VARCHAR(120),
    updated_by          UUID REFERENCES admins(id) ON DELETE SET NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (primary_color ~ '^#[0-9A-Fa-f]{6}$')
);

ALTER TABLE tenant_portal_settings
  ADD COLUMN IF NOT EXISTS allowed_login_origins TEXT[] NOT NULL DEFAULT '{}';
