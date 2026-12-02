/**
 * Database Migration Runner
 * --------------------------
 * Two layers, both idempotent:
 *   1. schema.sql — canonical fresh-install schema (safe to re-run).
 *   2. scripts/migrations/NNN_name.sql — incremental changes for existing
 *      databases, applied once each in filename order, tracked in the
 *      schema_migrations table, each inside its own transaction.
 *
 * Rules for migration authors:
 *   - Filenames: NNN_snake_case.sql (NNN = zero-padded, ordered).
 *   - Use IF NOT EXISTS / IF EXISTS / ON CONFLICT DO NOTHING so a migration
 *     is harmless if schema.sql already contains the change (fresh installs
 *     run schema.sql first, then all migrations).
 *   - Never drop or destructively alter production data.
 *   - Include the rollback as a "-- rollback:" comment block at the top.
 *
 * Usage:
 *   npm run migrate            # apply everything
 *   node scripts/migrate.js --status   # show pending/applied migrations
 */

const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

/** Pure planning helper (exported for tests): which files still need applying? */
function planMigrations(appliedNames, availableFiles) {
  const applied = new Set(appliedNames);
  return [...availableFiles]
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .filter((f) => !applied.has(f));
}

function listMigrationFiles() {
  if (!fs.existsSync(MIGRATIONS_DIR)) return [];
  return fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
}

async function ensureMigrationsTable(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name VARCHAR(255) PRIMARY KEY,
      applied_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      checksum VARCHAR(64)
    )
  `);
}

async function migrate() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const statusOnly = process.argv.includes('--status');

  try {
    console.log('🔗 Connecting to database...');
    await pool.query('SELECT 1');
    console.log('✅ Connected to database');

    await ensureMigrationsTable(pool);
    const appliedResult = await pool.query('SELECT name FROM schema_migrations');
    const appliedNames = appliedResult.rows.map((r) => r.name);
    const files = listMigrationFiles();
    const pending = planMigrations(appliedNames, files);

    if (statusOnly) {
      console.log(`📋 Applied: ${appliedNames.length}, pending: ${pending.length}`);
      for (const f of pending) console.log(`   ⏳ ${f}`);
      return;
    }

    // 1. Canonical schema (idempotent; brings fresh and existing DBs current)
    const schemaPath = path.join(__dirname, '..', 'schema.sql');
    console.log('📦 Applying schema.sql...');
    await pool.query(fs.readFileSync(schemaPath, 'utf8'));
    console.log('✅ schema.sql applied');

    // 2. Incremental migrations
    for (const file of pending) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      const checksum = require('crypto').createHash('sha256').update(sql).digest('hex').slice(0, 16);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING',
          [file, checksum]
        );
        await client.query('COMMIT');
        console.log(`✅ Applied migration ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${err.message}`);
      } finally {
        client.release();
      }
    }

    if (pending.length === 0) console.log('ℹ️  No pending migrations');
    console.log('🎉 All migrations applied successfully!');
  } catch (err) {
    console.error('❌ Migration failed:', err.message);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  migrate();
}

module.exports = { planMigrations, listMigrationFiles, MIGRATIONS_DIR };
