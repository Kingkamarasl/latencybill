-- 011: Tenant-scoped router operation history and append-only lifecycle events.
-- Additive only; does not alter existing router, billing, or customer records.
--
-- rollback (after stopping application writes):
--   DROP TABLE IF EXISTS router_operation_events;
--   DROP TABLE IF EXISTS router_operations;

CREATE TABLE IF NOT EXISTS router_operations (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    device_id       UUID NOT NULL REFERENCES mikrotik_devices(id) ON DELETE CASCADE,
    actor_id        UUID REFERENCES admins(id) ON DELETE SET NULL,
    actor_name      TEXT,
    action          VARCHAR(80) NOT NULL,
    parameters      JSONB NOT NULL DEFAULT '{}'::jsonb,
    status          VARCHAR(30) NOT NULL DEFAULT 'requested'
                    CHECK (status IN ('requested', 'dispatched', 'succeeded', 'failed', 'verified', 'verification_timeout')),
    result_summary  JSONB NOT NULL DEFAULT '{}'::jsonb,
    error_message   TEXT,
    requested_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    dispatched_at   TIMESTAMPTZ,
    completed_at    TIMESTAMPTZ,
    verification_attempts INTEGER,
    verified_version TEXT,
    verified_uptime TEXT,
    verification_message TEXT
);

CREATE INDEX IF NOT EXISTS router_operations_device_recent_idx
    ON router_operations (tenant_id, device_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS router_operations_tenant_recent_idx
    ON router_operations (tenant_id, requested_at DESC);

CREATE TABLE IF NOT EXISTS router_operation_events (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    operation_id    UUID NOT NULL REFERENCES router_operations(id) ON DELETE CASCADE,
    tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    event_type      VARCHAR(40) NOT NULL,
    details         JSONB NOT NULL DEFAULT '{}'::jsonb,
    occurred_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS router_operation_events_operation_idx
    ON router_operation_events (operation_id, occurred_at ASC);

-- Lifecycle events are append-only to preserve an audit trail.
CREATE OR REPLACE FUNCTION deny_router_operation_event_mutation() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'router_operation_events is append-only (%, blocked by trigger)', TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS router_operation_events_no_update ON router_operation_events;
CREATE TRIGGER router_operation_events_no_update
    BEFORE UPDATE ON router_operation_events
    FOR EACH ROW EXECUTE FUNCTION deny_router_operation_event_mutation();

DROP TRIGGER IF EXISTS router_operation_events_no_delete ON router_operation_events;
CREATE TRIGGER router_operation_events_no_delete
    BEFORE DELETE ON router_operation_events
    FOR EACH ROW EXECUTE FUNCTION deny_router_operation_event_mutation();

DROP TRIGGER IF EXISTS router_operation_events_no_truncate ON router_operation_events;
CREATE TRIGGER router_operation_events_no_truncate
    BEFORE TRUNCATE ON router_operation_events
    FOR EACH STATEMENT EXECUTE FUNCTION deny_router_operation_event_mutation();

REVOKE UPDATE, DELETE, TRUNCATE ON router_operation_events FROM PUBLIC;
