-- 008: Command center (platform-admin stage 4) — pre-aggregated metric
-- rollups + a "needs attention" queue. Dashboards read these tables instead
-- of running heavy live queries; scripts/rollup-cron.js refreshes them.
--
-- Additive and reversible — rollback at the bottom.

-- One row per (UTC day, scope). tenant_id = all-zeros is the platform-wide
-- scope (sentinel instead of NULL so the UNIQUE constraint dedupes upserts;
-- NULLs would never conflict). No FK on tenant_id for the same reason.
CREATE TABLE IF NOT EXISTS metric_rollups_daily (
    id          BIGSERIAL PRIMARY KEY,
    rollup_date DATE NOT NULL,
    tenant_id   UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
    metrics     JSONB NOT NULL,
    computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (rollup_date, tenant_id)
);

CREATE INDEX IF NOT EXISTS metric_rollups_daily_date_idx
    ON metric_rollups_daily (tenant_id, rollup_date DESC);

-- Needs-attention queue. Deduplicated by (kind, scope) so repeated rollup
-- runs refresh an existing item instead of stacking duplicates. Items the
-- rollup no longer sees are auto-resolved; dismissed items stay dismissed
-- until a human reopens them.
CREATE TABLE IF NOT EXISTS attention_items (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dedupe_key     TEXT UNIQUE NOT NULL,          -- '<kind>:<tenant_id|platform>'
    kind           TEXT NOT NULL,                 -- at_router_limit | trial_expiring | routers_offline | failed_payments | ticket_backlog | subscription_expiring | radius_stale | ...
    severity       TEXT NOT NULL CHECK (severity IN ('info', 'warn', 'critical')),
    tenant_id      UUID,
    title          TEXT NOT NULL,
    detail         JSONB,
    status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
    first_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at    TIMESTAMPTZ,
    dismissed_by   UUID,
    dismiss_reason TEXT
);

CREATE INDEX IF NOT EXISTS attention_items_status_idx
    ON attention_items (status, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS attention_items_tenant_idx
    ON attention_items (tenant_id) WHERE status = 'open';

-- ---------------------------------------------------------------------------
-- Rollback (manual, reverse order):
--   DROP INDEX IF EXISTS attention_items_tenant_idx;
--   DROP INDEX IF EXISTS attention_items_status_idx;
--   DROP TABLE IF EXISTS attention_items;
--   DROP INDEX IF EXISTS metric_rollups_daily_date_idx;
--   DROP TABLE IF EXISTS metric_rollups_daily;
-- ---------------------------------------------------------------------------
