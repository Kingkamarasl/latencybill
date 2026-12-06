-- Create test admin account for /cpanel testing
-- Also adds missing mfa_enabled_at column expected by the platform auth code
ALTER TABLE platform_staff ADD COLUMN IF NOT EXISTS mfa_enabled_at TIMESTAMPTZ;

DO $$
DECLARE
    v_staff_id UUID;
    v_role_id UUID;
    v_password_hash TEXT := '$2a$10$/SIA/SDj.qIX4sTuTOx92.hZW7ZRDIBwm1Urvm3V2zDdwqDN0YauG';
BEGIN
    -- Check if staff already exists
    SELECT id INTO v_staff_id FROM platform_staff WHERE email = 'admin@test.local';
    
    IF v_staff_id IS NULL THEN
        INSERT INTO platform_staff (email, password_hash, full_name, role, status, mfa_enabled)
        VALUES ('admin@test.local', v_password_hash, 'Test Administrator', 'admin', 'active', false)
        RETURNING id INTO v_staff_id;
        RAISE NOTICE 'Created test staff member: admin@test.local (id: %)', v_staff_id;
    ELSE
        UPDATE platform_staff SET password_hash = v_password_hash, role = 'admin', status = 'active', mfa_enabled = false
        WHERE id = v_staff_id;
        RAISE NOTICE 'Updated existing test staff member: admin@test.local (id: %)', v_staff_id;
    END IF;
    
    -- Assign owner role (full platform control)
    SELECT id INTO v_role_id FROM staff_roles WHERE name = 'owner';
    IF v_role_id IS NULL THEN
        RAISE EXCEPTION 'owner role not found';
    END IF;
    
    INSERT INTO staff_role_assignments (staff_id, role_id, granted_by)
    VALUES (v_staff_id, v_role_id, v_staff_id)
    ON CONFLICT DO NOTHING;
    
    RAISE NOTICE 'Assigned owner role to test staff member';
END $$;
