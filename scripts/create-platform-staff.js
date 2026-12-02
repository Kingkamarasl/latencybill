/**
 * Bootstrap/ops CLI for platform staff accounts.
 *
 * The first owner cannot be created through the API (there is nobody logged
 * in yet), so staff accounts are created here against the database directly:
 *
 *   node scripts/create-platform-staff.js --email owner@netbill.local \
 *        --password "str0ng-passphrase!" --name "Platform Owner" --role owner
 *
 *   Optional: --allow-ip 203.0.113.5 --allow-ip 10.0.0.0/8   (repeatable)
 *             --reset-password <staffId> <newPassword>        (unimplemented args fail fast)
 *
 * MFA is mandatory: on first login at /admin the account enrolls a TOTP
 * secret before a session is issued. Nothing is printed that would allow
 * bypassing that flow.
 */
require('dotenv').config();
const { Pool } = require('pg');
const { PlatformAuthService, platformCfg } = require('../lib/platform-auth');

function usage(msg) {
  if (msg) console.error(`Error: ${msg}`);
  console.error('Usage: node scripts/create-platform-staff.js --email <email> --password <pw> --name <full name> [--role <roleName>]... [--allow-ip <ip|cidr>]...');
  process.exit(1);
}

function parseArgs(argv) {
  const args = { roles: [], allowIp: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--email') args.email = argv[++i];
    else if (a === '--password') args.password = argv[++i];
    else if (a === '--name') args.name = argv[++i];
    else if (a === '--role') args.roles.push(argv[++i]);
    else if (a === '--allow-ip') args.allowIp.push(argv[++i]);
    else usage(`Unknown argument ${a}`);
  }
  return args;
}

(async () => {
  const args = parseArgs(process.argv.slice(2));
  if (!args.email || !args.password || !args.name) usage('Missing required arguments');
  if (!process.env.DATABASE_URL) usage('DATABASE_URL is not set');

  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const service = new PlatformAuthService({ pool, config: platformCfg() });

  try {
    // Resolve role names to ids (roles are seeded by migration 005).
    const roleIds = [];
    for (const name of (args.roles.length ? args.roles : ['owner'])) {
      const res = await pool.query('SELECT id FROM staff_roles WHERE name = $1', [name]);
      if (res.rows.length === 0) {
        usage(`Unknown role '${name}'. Seeded roles: owner, finance, support, operations, content, analyst`);
      }
      roleIds.push(res.rows[0].id);
    }

    const staff = await service.createStaff({
      email: args.email,
      fullName: args.name,
      password: args.password,
      roleIds,
      ipAllowlist: args.allowIp.length ? args.allowIp : null
    });

    console.log(`✅ Platform staff created: ${staff.email} (${staff.id})`);
    console.log(`   Roles: ${args.roles.length ? args.roles.join(', ') : 'owner'}`);
    if (args.allowIp.length) console.log(`   IP allowlist: ${args.allowIp.join(', ')}`);
    console.log('   Next: open /admin, log in, and enroll MFA (first login requires a TOTP code).');
  } catch (err) {
    console.error(`❌ ${err.message || err}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
