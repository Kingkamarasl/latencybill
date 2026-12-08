const bcryptjs = require('bcryptjs');
const { Pool } = require('pg');

async function main() {
  const BCRYPT_ROUNDS = 10;
  const password = 'Admin123!';
  const passwordHash = bcryptjs.hashSync(password, BCRYPT_ROUNDS);

  const pool = new Pool({
    host: 'localhost',
    port: 5432,
    user: 'billing',
    password: 'billing',
    database: 'mikrotik_billing'
  });

  try {
    const email = 'admin@test.local';
    let staffResult = await pool.query('SELECT id FROM platform_staff WHERE email = $1', [email]);

    let staffId;
    if (staffResult.rows.length === 0) {
      const insert = await pool.query(
        `INSERT INTO platform_staff (email, password_hash, full_name, role, status, mfa_enabled)
         VALUES ($1, $2, $3, 'admin', 'active', false)
         RETURNING id`,
        [email, passwordHash, 'Test Administrator']
      );
      staffId = insert.rows[0].id;
      console.log(`Created test staff member: ${email} (id: ${staffId})`);
    } else {
      staffId = staffResult.rows[0].id;
      await pool.query(
        `UPDATE platform_staff SET password_hash = $1, role = 'admin', status = 'active', mfa_enabled = false WHERE id = $2`,
        [passwordHash, staffId]
      );
      console.log(`Updated existing test staff member: ${email} (id: ${staffId})`);
    }

    // Assign the 'owner' role for full platform control
    const roleResult = await pool.query("SELECT id FROM staff_roles WHERE name = 'owner'");
    if (roleResult.rows.length === 0) {
      console.error('ERROR: owner role not found');
      process.exit(1);
    }
    const roleId = roleResult.rows[0].id;

    await pool.query(
      `INSERT INTO staff_role_assignments (staff_id, role_id, granted_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [staffId, roleId, staffId]
    );
    console.log(`Assigned 'owner' role (full platform control)`);

    console.log('\n=== Test Admin Account Created ===');
    console.log(`Email:    ${email}`);
    console.log(`Password: ${password}`);
    console.log(`Role:     owner (full platform control)`);
    console.log(`MFA:      will enroll on first login`);
    console.log(`\nLogin at: http://localhost:5174/cpanel/login`);
    console.log(`\nFirst login flow:`);
    console.log(`  1. Enter email/password above`);
    console.log(`  2. Scan QR code with authenticator app (Google Authenticator, Authy, etc.)`);
    console.log(`  3. Enter 6-digit TOTP code to complete login`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
