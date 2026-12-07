-- 010: Durable automation queue with leases, bounded retries and idempotent enqueue.
-- Additive only. Existing automation history and customer/billing records are preserved.
--
-- Rollback (manual, only after stopping workers and confirming no queued work):
--   ALTER TABLE automation_job_runs DROP COLUMN IF EXISTS queue_job_id;
--   DROP INDEX IF EXISTS automation_jobs_claim_idx;
--   DROP TABLE IF EXISTS automation_jobs;

CREATE TABLE IF NOT EXISTS automation_jobs (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id           UUID REFERENCES tenants(id) ON DELETE SET NULL,
    job_key             VARCHAR(100) NOT NULL,
    payload             JSONB NOT NULL DEFAULT '{}'::jsonb,
    status              VARCHAR(20) NOT NULL DEFAULT 'queued'
                        CHECK (status IN ('queued', 'running', 'succeeded', 'dead')),
    idempotency_key     VARCHAR(255) NOT NULL UNIQUE,
    attempt_count       INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    max_attempts        INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
    available_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    lease_token         UUID,
    lease_expires_at    TIMESTAMPTZ,
    locked_by           VARCHAR(150),
    started_at          TIMESTAMPTZ,
    completed_at        TIMESTAMPTZ,
    last_error          TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((status = 'running') = (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS automation_jobs_claim_idx
    ON automation_jobs (available_at, created_at)
    WHERE status = 'queued';

CREATE INDEX IF NOT EXISTS automation_jobs_expired_lease_idx
    ON automation_jobs (lease_expires_at)
    WHERE status = 'running';

ALTER TABLE automation_job_runs
    ADD COLUMN IF NOT EXISTS queue_job_id UUID REFERENCES automation_jobs(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS automation_job_runs_queue_job_idx
    ON automation_job_runs (queue_job_id, created_at DESC)
    WHERE queue_job_id IS NOT NULL;
