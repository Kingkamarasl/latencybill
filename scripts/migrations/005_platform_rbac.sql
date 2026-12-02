-- 005: Platform RBAC — granular permissions catalog, staff roles, role
-- assignments, and staff sessions for the platform-admin realm (stage 1).
-- Extends platform_staff (004) with lockout + per-staff IP allowlist columns.
-- All additive and reversible — rollback notes at the bottom.

ALTER TABLE platform_staff
    ADD COLUMN IF NOT EXISTS failed_attempts INTEGER   NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS locked_until    TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS ip_allowlist    TEXT[],
    ADD COLUMN IF NOT EXISTS created_by      UUID,
    ADD COLUMN IF NOT EXISTS updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Granular permission catalog. IDs are stable strings ('tenants.suspend');
-- modules group them for the role-editor UI.
CREATE TABLE IF NOT EXISTS permissions (
    id          TEXT PRIMARY KEY,
    module      TEXT NOT NULL,
    label       TEXT NOT NULL,
    description TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Named roles built from permissions. is_system roles are seeded here and
-- are immutable through the API (rename/delete/permission-edit refused).
CREATE TABLE IF NOT EXISTS staff_roles (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name        TEXT UNIQUE NOT NULL,
    description TEXT,
    is_system   BOOLEAN NOT NULL DEFAULT FALSE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS staff_role_permissions (
    role_id       UUID NOT NULL REFERENCES staff_roles(id) ON DELETE CASCADE,
    permission_id TEXT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
    PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS staff_role_assignments (
    staff_id   UUID NOT NULL REFERENCES platform_staff(id) ON DELETE CASCADE,
    role_id    UUID NOT NULL REFERENCES staff_roles(id)    ON DELETE CASCADE,
    granted_by UUID,
    granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (staff_id, role_id)
);

-- Platform-admin sessions: short-lived, revocable, httpOnly cookie realm
-- (nb_admin_session) fully separate from the tenant realm (nb_session).
CREATE TABLE IF NOT EXISTS staff_sessions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    staff_id        UUID NOT NULL REFERENCES platform_staff(id) ON DELETE CASCADE,
    token_hash      TEXT UNIQUE NOT NULL,
    csrf_token_hash TEXT NOT NULL,
    ip_address      VARCHAR(45),
    user_agent      TEXT,
    expires_at      TIMESTAMPTZ NOT NULL,
    revoked_at      TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_staff_sessions_staff
    ON staff_sessions(staff_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_staff_role_perms_permission
    ON staff_role_permissions(permission_id);
CREATE INDEX IF NOT EXISTS idx_staff_role_assignments_role
    ON staff_role_assignments(role_id);

-- ---------------------------------------------------------------------------
-- Permission catalog seed
-- ---------------------------------------------------------------------------
INSERT INTO permissions (id, module, label, description) VALUES
    ('staff.view',              'staff',      'View staff',                 'List platform staff accounts and their roles'),
    ('staff.manage',            'staff',      'Manage staff',               'Create, update, suspend and reactivate staff accounts'),
    ('roles.manage',            'staff',      'Manage roles',               'Create/edit/delete custom roles and assign roles to staff'),
    ('audit.view',              'audit',      'View audit log',             'Search the platform audit trail'),
    ('audit.export',            'audit',      'Export audit log',           'Export audit trail extracts (CSV)'),
    ('tenants.view',            'tenants',    'View tenants',               'Tenant list and Tenant 360 (metadata only)'),
    ('tenants.manage',          'tenants',    'Manage tenants',             'Edit tenant settings, extend trials, change plans'),
    ('tenants.suspend',         'tenants',    'Suspend/reactivate tenants', 'Suspend or reactivate a tenant'),
    ('tenants.delete',          'tenants',    'Delete tenants',             'Delete a tenant (approval-gated)'),
    ('tenants.impersonate',     'tenants',    'Impersonate tenants',        'Read-only, time-limited, reason-logged tenant impersonation'),
    ('tenants.override_limits', 'tenants',    'Override tenant limits',     'Per-tenant plan limit overrides'),
    ('tenants.export_data',     'tenants',    'Export tenant data',         'Tenant data exports (GDPR)'),
    ('plans.manage',            'platform',   'Manage platform plans',      'Edit the platform plan catalog'),
    ('flags.manage',            'platform',   'Manage feature flags',       'Global + per-tenant flags and rollouts'),
    ('killswitch.manage',       'platform',   'Manage kill switches',       'Pause signups/adoption, maintenance mode'),
    ('finance.view',            'finance',    'View finance',               'Revenue, invoices, ledger reports'),
    ('finance.refund',          'finance',    'Issue refunds',              'Refunds and credits (approval-gated above threshold)'),
    ('finance.invoices_manage', 'finance',    'Manage tenant invoices',     'Create/adjust/mark tenant invoices and payments'),
    ('finance.dunning_manage',  'finance',    'Configure dunning',          'Dunning reminders, grace periods, restricted mode'),
    ('finance.gateway_keys',    'finance',    'Manage gateway keys',        'Payment gateway credentials (approval-gated, masked)'),
    ('approvals.request',       'approvals',  'Request approvals',          'Submit actions into the approval queue'),
    ('approvals.approve',       'approvals',  'Approve requests',           'Approve or reject pending requests (two-person rule)'),
    ('fleet.view',              'fleet',      'View fleet',                 'Routers across tenants (metadata only)'),
    ('fleet.rollout_manage',    'fleet',      'Manage staged rollouts',     'Create/halt canary and percentage config rollouts'),
    ('fleet.actions',           'fleet',      'Run fleet actions',          'Router actions across the fleet'),
    ('risk.view',               'risk',       'View risk queue',            'Signup velocity, flagged tenants, abuse reports'),
    ('risk.manage',             'risk',       'Manage risk controls',       'Blocklists, tenant flags, abuse decisions'),
    ('customer_data.grant',     'risk',       'Grant customer-data access', 'Time-limited, ticket-tied customer-level data grants'),
    ('support.view',            'support',    'View tickets',               'Support ticket queues'),
    ('support.manage',          'support',    'Manage tickets',             'Answer, close, annotate tickets'),
    ('comms.send',              'support',    'Send communications',        'Announcements, banners, broadcasts'),
    ('settings.manage',         'settings',   'Manage platform settings',   'Providers, domains, certificates, defaults'),
    ('content.manage',          'settings',   'Manage content',             'Templates, legal documents, site content'),
    ('data_requests.manage',    'settings',   'Manage data requests',       'GDPR export/deletion request workflow'),
    ('jobs.view',               'jobs',       'View job queue',             'Scheduled job monitor (read-only)')
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- System roles
-- ---------------------------------------------------------------------------
INSERT INTO staff_roles (name, description, is_system) VALUES
    ('owner',      'Full platform control including staff, roles and kill switches', TRUE),
    ('finance',    'Tenant billing: invoices, refunds, dunning, finance reporting',  TRUE),
    ('support',    'Tickets, tenant lookup (metadata), communications',              TRUE),
    ('operations', 'Fleet, rollouts, tenant management, kill switches',              TRUE),
    ('content',    'Site content, templates and announcements',                      TRUE),
    ('analyst',    'Read-only reporting across tenants, fleet, finance and risk',    TRUE)
ON CONFLICT (name) DO NOTHING;

-- owner: every permission (future permissions must be added explicitly).
INSERT INTO staff_role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM staff_roles r CROSS JOIN permissions p
WHERE r.name = 'owner'
ON CONFLICT DO NOTHING;

INSERT INTO staff_role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM staff_roles r JOIN permissions p ON p.id = ANY(ARRAY[
    'tenants.view', 'audit.view',
    'finance.view', 'finance.refund', 'finance.invoices_manage', 'finance.dunning_manage',
    'approvals.request', 'approvals.approve'
]) WHERE r.name = 'finance'
ON CONFLICT DO NOTHING;

INSERT INTO staff_role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM staff_roles r JOIN permissions p ON p.id = ANY(ARRAY[
    'tenants.view', 'support.view', 'support.manage', 'comms.send',
    'risk.view', 'approvals.request'
]) WHERE r.name = 'support'
ON CONFLICT DO NOTHING;

INSERT INTO staff_role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM staff_roles r JOIN permissions p ON p.id = ANY(ARRAY[
    'tenants.view', 'tenants.manage',
    'fleet.view', 'fleet.rollout_manage', 'fleet.actions',
    'risk.view', 'killswitch.manage', 'jobs.view', 'approvals.request'
]) WHERE r.name = 'operations'
ON CONFLICT DO NOTHING;

INSERT INTO staff_role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM staff_roles r JOIN permissions p ON p.id = ANY(ARRAY[
    'content.manage', 'comms.send', 'support.view'
]) WHERE r.name = 'content'
ON CONFLICT DO NOTHING;

INSERT INTO staff_role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM staff_roles r JOIN permissions p ON p.id = ANY(ARRAY[
    'tenants.view', 'finance.view', 'fleet.view', 'risk.view',
    'audit.view', 'support.view', 'jobs.view'
]) WHERE r.name = 'analyst'
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Rollback (manual, reverse order):
--   DROP INDEX IF EXISTS idx_staff_role_assignments_role;
--   DROP INDEX IF EXISTS idx_staff_role_perms_permission;
--   DROP INDEX IF EXISTS idx_staff_sessions_staff;
--   DROP TABLE IF EXISTS staff_sessions;
--   DROP TABLE IF EXISTS staff_role_assignments;
--   DROP TABLE IF EXISTS staff_role_permissions;
--   DROP TABLE IF EXISTS staff_roles;
--   DROP TABLE IF EXISTS permissions;
--   ALTER TABLE platform_staff
--     DROP COLUMN IF EXISTS updated_at,
--     DROP COLUMN IF EXISTS created_by,
--     DROP COLUMN IF EXISTS ip_allowlist,
--     DROP COLUMN IF EXISTS locked_until,
--     DROP COLUMN IF EXISTS failed_attempts;
-- ---------------------------------------------------------------------------
