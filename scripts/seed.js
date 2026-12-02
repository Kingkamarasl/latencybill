/**
 * Seed Script
 * -----------
 * Creates the admin user (ADMIN_USER / ADMIN_PASS from env) and a demo
 * customer, with passwords hashed at runtime via bcrypt.
 *
 * Run AFTER migrate:  npm run migrate && npm run seed
 * Idempotent: existing users are left untouched.
 */

require('dotenv').config();
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('❌ DATABASE_URL is required. See .env.example');
  process.exit(1);
}

const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'admin123';
const DEMO_CUSTOMER = process.env.DEMO_CUSTOMER || 'john_doe';
const DEMO_PASS = process.env.DEMO_PASS || 'customer123';

async function run() {
  const pool = new Pool({ connectionString: DATABASE_URL });
  try {
    await pool.query('SELECT 1');
    console.log('✅ Connected to database');

    const defaultTenant = await pool.query(
      "SELECT id FROM tenants WHERE subdomain = 'default' LIMIT 1"
    );
    const tenantId = defaultTenant.rows.length > 0 ? defaultTenant.rows[0].id : null;

    // Admin user (super-admin: tenant_id = NULL)
    const existingAdmin = await pool.query('SELECT id FROM admins WHERE username = $1', [ADMIN_USER]);
    if (existingAdmin.rows.length > 0) {
      console.log(`ℹ️  Admin "${ADMIN_USER}" already exists, skipping`);
    } else {
      const hash = await bcrypt.hash(ADMIN_PASS, 10);
      await pool.query(
        'INSERT INTO admins (username, password_hash, email, role) VALUES ($1, $2, $3, $4)',
        [ADMIN_USER, hash, 'admin@local', 'admin']
      );
      console.log(`✅ Created admin "${ADMIN_USER}" (password from ADMIN_PASS env)`);
    }

    // Demo customer on the Basic plan, scoped to the default tenant
    const existingCustomer = await pool.query('SELECT id FROM customers WHERE username = $1', [DEMO_CUSTOMER]);
    if (existingCustomer.rows.length > 0) {
      console.log(`ℹ️  Customer "${DEMO_CUSTOMER}" already exists, skipping`);
    } else {
      const planResult = await pool.query("SELECT id FROM plans WHERE name = 'Basic 5Mbps' LIMIT 1");
      const planId = planResult.rows.length > 0 ? planResult.rows[0].id : null;
      const hash = await bcrypt.hash(DEMO_PASS, 10);
      await pool.query(`
        INSERT INTO customers (username, password_hash, email, phone, plan_id, status, credit_balance, tenant_id)
        VALUES ($1, $2, $3, $4, $5, 'active', 50.00, $6)
      `, [DEMO_CUSTOMER, hash, 'john@example.com', '+1234567890', planId, tenantId]);
      console.log(`✅ Created demo customer "${DEMO_CUSTOMER}" (password from DEMO_PASS env)`);
    }

    console.log('🎉 Seed complete');
  } catch (err) {
    console.error('❌ Seed failed:', err.message);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

run();
