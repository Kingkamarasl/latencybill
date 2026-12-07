-- 011: Central platform-owned payment provider configuration.
-- Additive only: existing payment rows and webhook history are preserved.
--
-- Rollback (manual, after disabling configured providers):
--   DROP TABLE IF EXISTS platform_payment_integrations;
--   ALTER TABLE webhook_events DROP COLUMN IF EXISTS attempt_count;
--   ALTER TABLE webhook_events DROP COLUMN IF EXISTS last_error;
--   ALTER TABLE webhook_events DROP COLUMN IF EXISTS last_attempt_at;

CREATE TABLE IF NOT EXISTS platform_payment_integrations (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    provider            VARCHAR(50) NOT NULL UNIQUE,
    enabled             BOOLEAN NOT NULL DEFAULT FALSE,
    currency            VARCHAR(3) NOT NULL DEFAULT 'USD'
                        CHECK (currency = upper(currency) AND currency ~ '^[A-Z]{3}$'),
    secret_key_enc      TEXT,
    webhook_secret_enc  TEXT,
    created_by          UUID REFERENCES platform_staff(id) ON DELETE SET NULL,
    updated_by          UUID REFERENCES platform_staff(id) ON DELETE SET NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (NOT enabled OR (secret_key_enc IS NOT NULL AND webhook_secret_enc IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS platform_payment_integrations_enabled_idx
    ON platform_payment_integrations (enabled, provider);

-- Preserve the existing webhook_events event identity and processed flag.
-- These additive fields make failed delivery attempts diagnosable and retryable.
ALTER TABLE webhook_events
    ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_error TEXT;
