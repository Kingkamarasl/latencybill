-- 004_platform_auth.sql
-- Platform shell, step 1: tenant signup/login accounts, cookie sessions,
-- auth tokens (email/phone verification, password reset), team invites,
-- platform staff realm (table only — used by the admin surface later),
-- tenant trial column, new feature flags and auth email templates.
--
-- rollback:
--   DROP TABLE IF EXISTS team_invites;
--   DROP TABLE IF EXISTS auth_tokens;
--   DROP TABLE IF EXISTS user_sessions;
--   DROP TABLE IF EXISTS users;
--   DROP TABLE IF EXISTS platform_staff;
--   ALTER TABLE tenants DROP COLUMN IF EXISTS trial_ends_at;
--   DELETE FROM feature_flags WHERE flag IN
--     ('tenant_signup','platform_admin','saas_billing','marketing_cms','impersonation');
--   DELETE FROM email_templates WHERE name IN
--     ('verify_email','password_reset','team_invite','owner_welcome','phone_verify');

-- Tenant-side accounts (email-keyed; separate from the legacy username-keyed
-- admins table so the existing dashboard keeps working untouched).
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    email VARCHAR(255) NOT NULL UNIQUE,
    full_name VARCHAR(150) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(20) NOT NULL DEFAULT 'owner', -- owner | technician | accountant | support
    status VARCHAR(25) NOT NULL DEFAULT 'pending_verification', -- pending_verification | active | suspended
    phone VARCHAR(50),
    email_verified_at TIMESTAMP WITH TIME ZONE,
    phone_verified_at TIMESTAMP WITH TIME ZONE,
    mfa_secret_enc TEXT,               -- TOTP secret, encrypted via lib/crypto-service
    mfa_enabled BOOLEAN NOT NULL DEFAULT false,
    failed_login_count INTEGER NOT NULL DEFAULT 0,
    locked_until TIMESTAMP WITH TIME ZONE,
    last_login_at TIMESTAMP WITH TIME ZONE,
    created_by UUID REFERENCES users(id),
    invite_id UUID,                    -- team_invites.id when created by accepting an invite
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_tenant ON users (tenant_id);

-- Revocable cookie sessions (server-side rows = device management).
CREATE TABLE IF NOT EXISTS user_sessions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tenant_id UUID REFERENCES tenants(id),
    token_hash VARCHAR(64) NOT NULL UNIQUE, -- sha256 of the opaque cookie value
    user_agent TEXT,
    ip_address INET,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    revoked_at TIMESTAMP WITH TIME ZONE,
    last_seen_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions (user_id) WHERE revoked_at IS NULL;

-- Single-purpose tokens: email verification, phone verification codes,
-- password resets. Only the sha256 hash is stored; one active token per
-- (user, purpose).
CREATE TABLE IF NOT EXISTS auth_tokens (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose VARCHAR(30) NOT NULL, -- email_verify | phone_verify | password_reset
    token_hash VARCHAR(64) NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, -- wrong-entry counter (phone codes)
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    used_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_auth_tokens_hash ON auth_tokens (token_hash);
CREATE UNIQUE INDEX IF NOT EXISTS uq_auth_tokens_active ON auth_tokens (user_id, purpose) WHERE used_at IS NULL;

-- Team invites (owner/technician/accountant/support).
CREATE TABLE IF NOT EXISTS team_invites (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    email VARCHAR(255) NOT NULL,
    role VARCHAR(20) NOT NULL DEFAULT 'support',
    status VARCHAR(20) NOT NULL DEFAULT 'pending', -- pending | accepted | revoked | expired
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    invited_by UUID REFERENCES users(id),
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    accepted_at TIMESTAMP WITH TIME ZONE,
    accepted_user_id UUID REFERENCES users(id),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_team_invites_pending ON team_invites (tenant_id, email) WHERE status = 'pending';

-- Platform staff: SEPARATE auth realm from tenants/admins. Tokens for this
-- realm are signed with a different secret and audience; never interchangeable.
CREATE TABLE IF NOT EXISTS platform_staff (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    email VARCHAR(255) NOT NULL UNIQUE,
    full_name VARCHAR(150),
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(20) NOT NULL DEFAULT 'support', -- owner | support | finance | content
    mfa_secret_enc TEXT,
    mfa_enabled BOOLEAN NOT NULL DEFAULT false, -- enforced mandatory by the admin surface
    status VARCHAR(20) NOT NULL DEFAULT 'active', -- active | suspended
    failed_login_count INTEGER NOT NULL DEFAULT 0,
    locked_until TIMESTAMP WITH TIME ZONE,
    last_login_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Tenant trial tracking (subscription tables follow with saas_billing).
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMP WITH TIME ZONE;

-- New surface flags (global defaults, disabled — enable per rollout).
INSERT INTO feature_flags (flag, enabled) VALUES
    ('tenant_signup', false),
    ('platform_admin', false),
    ('saas_billing', false),
    ('marketing_cms', false),
    ('impersonation', false)
ON CONFLICT DO NOTHING;

-- Auth email templates (global defaults; {{var}} placeholders).
INSERT INTO email_templates (name, subject, html_body, text_body, is_default)
VALUES
    ('verify_email', 'Verify your {{brand_name}} email',
     '<h2>Welcome to {{brand_name}}!</h2><p>Hi {{full_name}},</p><p>Confirm your email address to activate your account:</p><p><a href="{{verify_url}}">{{verify_url}}</a></p><p>This link expires in {{expires_hours}} hours. If you did not sign up, you can ignore this email.</p>',
     'Welcome to {{brand_name}}!\nHi {{full_name}},\nConfirm your email address to activate your account:\n{{verify_url}}\nThis link expires in {{expires_hours}} hours. If you did not sign up, you can ignore this email.',
     true),
    ('password_reset', 'Reset your {{brand_name}} password',
     '<h2>Password reset</h2><p>Hi {{full_name}},</p><p>Use this link to choose a new password:</p><p><a href="{{reset_url}}">{{reset_url}}</a></p><p>This link expires in {{expires_minutes}} minutes. If you did not request a reset, you can safely ignore this email.</p>',
     'Password reset\nHi {{full_name}},\nUse this link to choose a new password:\n{{reset_url}}\nThis link expires in {{expires_minutes}} minutes. If you did not request a reset, ignore this email.',
     true),
    ('team_invite', 'You are invited to join {{tenant_name}} on {{brand_name}}',
     '<h2>Team invitation</h2><p>{{inviter_name}} invited you to join <strong>{{tenant_name}}</strong> as <strong>{{role}}</strong>.</p><p><a href="{{invite_url}}">{{invite_url}}</a></p><p>This invitation expires in {{expires_days}} days.</p>',
     'Team invitation\n{{inviter_name}} invited you to join {{tenant_name}} as {{role}}.\n{{invite_url}}\nThis invitation expires in {{expires_days}} days.',
     true),
    ('owner_welcome', 'Your {{brand_name}} workspace is ready',
     '<h2>{{tenant_name}} is live</h2><p>Hi {{full_name}},</p><p>Your {{trial_days}}-day trial has started. Next steps: add your first router, create a plan, and set up your captive portal.</p><p><a href="{{app_url}}">{{app_url}}</a></p>',
     '{{tenant_name}} is live\nHi {{full_name}},\nYour {{trial_days}}-day trial has started. Next steps: add your first router, create a plan, and set up your captive portal.\n{{app_url}}',
     true),
    ('phone_verify', 'Your {{brand_name}} verification code',
     '<p>Your verification code is <strong>{{code}}</strong>. It expires in {{expires_minutes}} minutes.</p>',
     'Your {{brand_name}} verification code is {{code}}. It expires in {{expires_minutes}} minutes.',
     true)
ON CONFLICT DO NOTHING;
