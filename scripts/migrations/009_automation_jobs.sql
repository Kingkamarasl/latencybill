-- 009: Durable automation execution history and notification claims.
-- Additive only: does not alter existing customer, invoice, wallet, or session rows.
--
-- Rollback (manual, reverse order):
--   DROP INDEX IF EXISTS automation_notification_claims_dedupe_idx;
--   DROP TABLE IF EXISTS automation_notification_claims;
--   DROP INDEX IF EXISTS automation_job_runs_tenant_created_idx;
--   DROP INDEX IF EXISTS automation_job_runs_status_scheduled_idx;
--   DROP TABLE IF EXISTS automation_job_runs;

CREATE TABLE IF NOT EXISTS automation_job_runs (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id       UUID REFERENCES tenants(id) ON DELETE SET NULL,
    job_key         VARCHAR(100) NOT NULL,
    scope_key       VARCHAR(255) NOT NULL DEFAULT 'platform',
    status          VARCHAR(20) NOT NULL DEFAULT 'running'
                    CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'skipped')),
    attempt_count   INTEGER NOT NULL DEFAULT 1 CHECK (attempt_count >= 0),
    max_attempts    INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts > 0),
    idempotency_key VARCHAR(255) NOT NULL UNIQUE,
    scheduled_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at      TIMESTAMPTZ,
    finished_at     TIMESTAMPTZ,
    result          JSONB,
    error_message   TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS automation_job_runs_status_scheduled_idx
    ON automation_job_runs (status, scheduled_at)
    WHERE status IN ('queued', 'running');

CREATE INDEX IF NOT EXISTS automation_job_runs_tenant_created_idx
    ON automation_job_runs (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS automation_notification_claims (
    id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id    UUID REFERENCES tenants(id) ON DELETE CASCADE,
    recipient_id UUID NOT NULL,
    template     VARCHAR(100) NOT NULL,
    channel      VARCHAR(20) NOT NULL,
    status       VARCHAR(20) NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'sent', 'failed')),
    claimed_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    lease_until  TIMESTAMPTZ,
    last_sent_at TIMESTAMPTZ,
    last_error   TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- COALESCE makes legacy single-tenant rows with NULL tenant_id dedupe too.
CREATE UNIQUE INDEX IF NOT EXISTS automation_notification_claims_dedupe_idx
    ON automation_notification_claims (
      (COALESCE(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid)),
      recipient_id, template, channel
    );
