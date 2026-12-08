-- 012: Durable retries for failed Stripe webhook deliveries.
-- Additive only. Existing webhook event history is retained.
--
-- Rollback (only after stopping the retry scheduler):
--   DROP INDEX IF EXISTS webhook_events_retry_due_idx;
--   ALTER TABLE webhook_events DROP COLUMN IF EXISTS retry_after_at;
--   ALTER TABLE webhook_events DROP COLUMN IF EXISTS retry_lease_token;
--   ALTER TABLE webhook_events DROP COLUMN IF EXISTS retry_lease_expires_at;
--   ALTER TABLE webhook_events DROP COLUMN IF EXISTS retry_attempt_count;
--   ALTER TABLE webhook_events DROP COLUMN IF EXISTS retry_dead_at;
--   ALTER TABLE webhook_events DROP COLUMN IF EXISTS last_retry_at;

ALTER TABLE webhook_events
    ADD COLUMN IF NOT EXISTS retry_after_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS retry_lease_token UUID,
    ADD COLUMN IF NOT EXISTS retry_lease_expires_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS retry_attempt_count INTEGER NOT NULL DEFAULT 0
        CHECK (retry_attempt_count >= 0),
    ADD COLUMN IF NOT EXISTS retry_dead_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_retry_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS webhook_events_retry_due_idx
    ON webhook_events (retry_after_at, received_at)
    WHERE provider = 'stripe'
      AND processed = false
      AND retry_dead_at IS NULL;
