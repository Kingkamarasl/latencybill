/**
 * Encrypt Existing Router Credentials (backfill)
 * ----------------------------------------------
 * Encrypts plaintext secrets in mikrotik_devices:
 *   - secret (RADIUS shared secret)
 *   - api_password (RouterOS API)
 *   - wg_private_key (WireGuard)
 *
 * Requires CREDS_ENC_KEY in the environment (see .env.example; generate one
 * with `npm run keygen`).
 *
 * SAFETY: dry-run by default — prints what WOULD change and writes nothing.
 * Run with --apply to actually update rows. Already-encrypted values are
 * skipped, so the script is idempotent and safe to re-run.
 *
 * Usage:
 *   node scripts/encrypt-credentials.js           # dry run
 *   node scripts/encrypt-credentials.js --apply   # write changes
 */

require('dotenv').config();
const { Pool } = require('pg');
const { encryptSecret, isEncrypted, PREFIX } = require('../lib/crypto-service');

const APPLY = process.argv.includes('--apply');
const COLUMNS = ['secret', 'api_password', 'wg_private_key'];

async function run() {
  if (!process.env.CREDS_ENC_KEY) {
    console.error('❌ CREDS_ENC_KEY is not set. Generate one with: npm run keygen');
    console.error('   Then add it to .env before running this script.');
    process.exit(1);
  }
  if (!process.env.DATABASE_URL) {
    console.error('❌ DATABASE_URL is required');
    process.exit(1);
  }

  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const devices = await pool.query('SELECT id, name, secret, api_password, wg_private_key FROM mikrotik_devices');
    console.log(`${APPLY ? '🔐 ENCRYPTING' : '👀 DRY RUN —'} ${devices.rows.length} device(s) scanned`);

    let changes = 0;
    for (const device of devices.rows) {
      for (const column of COLUMNS) {
        const value = device[column];
        if (!value || isEncrypted(value)) continue;

        const encrypted = encryptSecret(value);
        changes++;
        console.log(`  ${device.name}: ${column} → ${PREFIX}${'…'.repeat(20)} (${encrypted.length} chars)`);

        if (APPLY) {
          await pool.query(
            `UPDATE mikrotik_devices SET ${column} = $1, updated_at = NOW() WHERE id = $2`,
            [encrypted, device.id]
          );
        }
      }
    }

    if (changes === 0) {
      console.log('✅ Nothing to do — all values already encrypted (or empty).');
    } else if (APPLY) {
      console.log(`✅ Encrypted ${changes} value(s).`);
    } else {
      console.log(`\n${changes} value(s) would be encrypted. Re-run with --apply to write changes.`);
    }
  } catch (err) {
    console.error('❌ Backfill failed:', err.message);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

run();
