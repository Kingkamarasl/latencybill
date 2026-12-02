-- 006: Platform audit log — append-only at the DATABASE level, hash-chained.
--
-- Every platform-admin action is recorded with actor, action, target,
-- before/after state, IP, user-agent and a free-text reason. Rows are
-- hash-chained (entry_hash = sha256(prev_hash || canonical_payload)) so any
-- modification, reorder or deletion is detectable by /api/platform/audit/verify.
--
-- Append-only enforcement (defense in depth):
--   1. BEFORE UPDATE/DELETE/TRUNCATE triggers that always raise, and
--   2. REVOKE of UPDATE/DELETE/TRUNCATE from PUBLIC.
-- The unique index on prev_hash makes the chain strictly linear even if two
-- writers race (the loser gets 23505 and the app retries with the new tail).
--
-- Additive and reversible — rollback notes at the bottom (rollback needs the
-- table owner because triggers block DELETE/TRUNCATE).

CREATE TABLE IF NOT EXISTS platform_audit_log (
    id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    occurred_at  TIMESTAMPTZ NOT NULL,
    actor_type   TEXT        NOT NULL,              -- platform_staff | system | tenant_user
    actor_id     UUID,
    actor_email  TEXT,
    action       TEXT        NOT NULL,              -- e.g. platform_staff.update
    entity_type  TEXT,
    entity_id    TEXT,
    tenant_id    UUID,
    before_state JSONB,
    after_state  JSONB,
    reason       TEXT,
    ip_address   VARCHAR(45),
    user_agent   TEXT,
    prev_hash    CHAR(64)    NOT NULL,
    entry_hash   CHAR(64)    NOT NULL
);

-- Linear-chain guarantee: each row is the unique successor of its prev_hash.
CREATE UNIQUE INDEX IF NOT EXISTS platform_audit_log_prev_hash_uniq
    ON platform_audit_log (prev_hash);
CREATE INDEX IF NOT EXISTS platform_audit_log_occurred_idx
    ON platform_audit_log (occurred_at DESC);
CREATE INDEX IF NOT EXISTS platform_audit_log_action_idx
    ON platform_audit_log (action);
CREATE INDEX IF NOT EXISTS platform_audit_log_actor_idx
    ON platform_audit_log (actor_id);
CREATE INDEX IF NOT EXISTS platform_audit_log_entity_idx
    ON platform_audit_log (entity_type, entity_id);

-- ---------------------------------------------------------------------------
-- Append-only enforcement
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION deny_platform_audit_mutation() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'platform_audit_log is append-only (%, blocked by trigger)', TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS platform_audit_log_no_update ON platform_audit_log;
CREATE TRIGGER platform_audit_log_no_update
    BEFORE UPDATE ON platform_audit_log
    FOR EACH ROW EXECUTE FUNCTION deny_platform_audit_mutation();

DROP TRIGGER IF EXISTS platform_audit_log_no_delete ON platform_audit_log;
CREATE TRIGGER platform_audit_log_no_delete
    BEFORE DELETE ON platform_audit_log
    FOR EACH ROW EXECUTE FUNCTION deny_platform_audit_mutation();

DROP TRIGGER IF EXISTS platform_audit_log_no_truncate ON platform_audit_log;
CREATE TRIGGER platform_audit_log_no_truncate
    BEFORE TRUNCATE ON platform_audit_log
    FOR EACH STATEMENT EXECUTE FUNCTION deny_platform_audit_mutation();

REVOKE UPDATE, DELETE, TRUNCATE ON platform_audit_log FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Rollback (manual; must run as the table owner because the triggers block
-- DELETE/TRUNCATE for everyone else):
--   DROP TRIGGER IF EXISTS platform_audit_log_no_truncate ON platform_audit_log;
--   DROP TRIGGER IF EXISTS platform_audit_log_no_delete   ON platform_audit_log;
--   DROP TRIGGER IF EXISTS platform_audit_log_no_update   ON platform_audit_log;
--   DROP FUNCTION IF EXISTS deny_platform_audit_mutation();
--   DROP TABLE IF EXISTS platform_audit_log;
-- ---------------------------------------------------------------------------
