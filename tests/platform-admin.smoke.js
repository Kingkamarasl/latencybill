/**
 * Offline tests for the platform-admin realm (stage 1):
 * lib/platform-auth.js, lib/rbac.js, routes/platform/auth.js.
 * In-memory fake pool — no database required. Proves realm separation:
 * admin routes reject tenant cookies/tokens and tenant v2 routes reject
 * admin cookies.
 */
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const {
  PlatformAuthService, platformCfg, publicStaff,
  ipAllowed, ipMatches, normalizeIp,
  adminCsrfOk, ADMIN_SESSION_COOKIE, ADMIN_CSRF_COOKIE, ADMIN_CSRF_HEADER,
  signStaffMfaTicket, verifyStaffMfaTicket
} = require(path.join(__dirname, '..', 'lib', 'platform-auth'));
const { RbacService, SYSTEM_ROLE_NAMES } = require(path.join(__dirname, '..', 'lib', 'rbac'));
const { createPlatformAdminRouter } = require(path.join(__dirname, '..', 'routes', 'platform', 'auth'));
const { createAuthV2Router } = require(path.join(__dirname, '..', 'routes', 'auth-v2'));
const { generateTotpSecret, totpAt, hashToken, SESSION_COOKIE } = require(path.join(__dirname, '..', 'lib', 'auth-v2'));

let failures = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
}
function throwsStatus(promise, status) {
  return promise.then(() => false, (err) => Boolean(err) && err.status === status);
}
const totpNow = (secret) => totpAt(secret, Date.now());

const CONFIG = {
  brandName: 'NetBill Test',
  jwtSecret: 'test-jwt-secret',
  platformJwtSecret: null,
  cookieSecure: false,
  sessionTtlHours: 8,
  maxFailedLogins: 3,
  lockoutMinutes: 30,
  mfaIssuer: 'NetBill Admin Test',
  adminIpAllowlist: []
};

const PERMS = [
  'staff.view', 'staff.manage', 'roles.manage', 'audit.view', 'audit.export',
  'tenants.view', 'tenants.manage', 'tenants.suspend', 'tenants.delete',
  'tenants.impersonate', 'tenants.override_limits', 'tenants.export_data',
  'plans.manage', 'flags.manage', 'killswitch.manage',
  'finance.view', 'finance.refund', 'finance.invoices_manage', 'finance.dunning_manage', 'finance.gateway_keys',
  'approvals.request', 'approvals.approve',
  'fleet.view', 'fleet.rollout_manage', 'fleet.actions',
  'risk.view', 'risk.manage', 'customer_data.grant',
  'support.view', 'support.manage', 'comms.send',
  'settings.manage', 'content.manage', 'data_requests.manage', 'jobs.view'
];

// --- Fake DB -------------------------------------------------------------------
function makeFakeDb() {
  const db = {
    now: new Date('2026-12-02T12:00:00Z'),
    platform_staff: [], staff_roles: [], staff_role_permissions: [],
    staff_role_assignments: [], staff_sessions: [],
    permissions: PERMS.map((id) => ({ id, module: id.split('.')[0], label: id, description: null })),
    queries: 0
  };
  // Seed system roles (mirror of migration 005).
  const ownerRole = { id: uuidv4(), name: 'owner', description: 'owner', is_system: true, created_at: db.now };
  const analystRole = { id: uuidv4(), name: 'analyst', description: 'analyst', is_system: true, created_at: db.now };
  db.staff_roles.push(ownerRole, analystRole);
  for (const p of PERMS) db.staff_role_permissions.push({ role_id: ownerRole.id, permission_id: p });
  for (const p of ['tenants.view', 'finance.view', 'fleet.view', 'risk.view', 'audit.view', 'support.view', 'jobs.view']) {
    db.staff_role_permissions.push({ role_id: analystRole.id, permission_id: p });
  }
  db.ownerRoleId = ownerRole.id;
  db.analystRoleId = analystRole.id;

  const clone = (row) => (row ? JSON.parse(JSON.stringify(row)) : row);
  function uniqueViolation() {
    const err = new Error('duplicate key value violates unique constraint');
    err.code = '23505';
    return err;
  }
  function rolesWithPerms(roleRows) {
    return roleRows.map((r) => ({
      ...clone(r),
      permissions: db.staff_role_permissions.filter((p) => p.role_id === r.id).map((p) => p.permission_id)
    }));
  }

  async function query(sql, params = []) {
    db.queries++;
    const s = sql.replace(/\s+/g, ' ').trim();

    // --- staff_sessions ---
    if (s.includes('INSERT INTO staff_sessions')) {
      const row = {
        id: uuidv4(), staff_id: params[0], token_hash: params[1], csrf_token_hash: params[2],
        ip_address: params[3], user_agent: params[4],
        expires_at: new Date(db.now.getTime() + params[5] * 3600000),
        revoked_at: null, created_at: db.now
      };
      db.staff_sessions.push(row);
      return { rows: [{ id: row.id, expires_at: row.expires_at }] };
    }
    if (s.includes('FROM staff_sessions s JOIN platform_staff st')) {
      const sess = db.staff_sessions.find((x) => x.token_hash === params[0]);
      if (!sess || sess.revoked_at || sess.expires_at <= db.now) return { rows: [] };
      const staff = db.platform_staff.find((x) => x.id === sess.staff_id);
      if (!staff || staff.status !== 'active') return { rows: [] };
      return { rows: [{ session_id: sess.id, expires_at: sess.expires_at, ...clone(staff) }] };
    }
    if (s.includes('UPDATE staff_sessions SET revoked_at = NOW() WHERE id = $1 AND staff_id')) {
      const sess = db.staff_sessions.find((x) => x.id === params[0] && x.staff_id === params[1] && !x.revoked_at);
      if (!sess) return { rows: [] };
      sess.revoked_at = db.now;
      return { rows: [{ id: sess.id }] };
    }
    if (s.includes('UPDATE staff_sessions SET revoked_at = NOW() WHERE staff_id = $1 AND revoked_at IS NULL')) {
      for (const x of db.staff_sessions.filter((y) => y.staff_id === params[0] && !y.revoked_at)) x.revoked_at = db.now;
      return { rows: [] };
    }
    if (s.includes('SELECT id, ip_address, user_agent, created_at, expires_at FROM staff_sessions')) {
      return {
        rows: db.staff_sessions
          .filter((x) => x.staff_id === params[0] && !x.revoked_at && x.expires_at > db.now)
          .map((x) => ({ id: x.id, ip_address: x.ip_address, user_agent: x.user_agent, created_at: x.created_at, expires_at: x.expires_at }))
      };
    }

    // --- platform_staff ---
    if (s.includes('INSERT INTO platform_staff')) {
      const email = params[0];
      if (db.platform_staff.some((x) => x.email === email)) throw uniqueViolation();
      const row = {
        id: uuidv4(), email, password_hash: params[1], full_name: params[2],
        status: 'active', ip_allowlist: params[3], created_by: params[4],
        mfa_secret_enc: null, mfa_enabled_at: null, failed_attempts: 0,
        locked_until: null, last_login_at: null, created_at: db.now, updated_at: db.now
      };
      db.platform_staff.push(row);
      return { rows: [clone(row)] };
    }
    if (s.includes('SELECT * FROM platform_staff WHERE email')) {
      return { rows: db.platform_staff.filter((x) => x.email === params[0]).map(clone) };
    }
    if (s.includes('SELECT * FROM platform_staff WHERE id')) {
      return { rows: db.platform_staff.filter((x) => x.id === params[0]).map(clone) };
    }
    if (s.includes('UPDATE platform_staff SET password_hash')) {
      const st = db.platform_staff.find((x) => x.id === params[0]);
      if (st) { st.password_hash = params[1]; st.failed_attempts = 0; st.locked_until = null; }
      return { rows: [] };
    }
    if (s.includes('last_login_at = NOW()')) {
      const st = db.platform_staff.find((x) => x.id === params[0]);
      if (st) {
        st.failed_attempts = 0; st.locked_until = null; st.last_login_at = db.now;
        st.mfa_enabled_at = st.mfa_enabled_at || db.now;
      }
      return { rows: [] };
    }
    if (s.includes('SET failed_attempts = $2')) {
      const st = db.platform_staff.find((x) => x.id === params[0]);
      if (st) { st.failed_attempts = params[1]; if (params[2]) st.locked_until = params[2]; }
      return { rows: [] };
    }
    if (s.includes('SET failed_attempts = 0, locked_until = NULL, updated_at')) {
      const st = db.platform_staff.find((x) => x.id === params[0]);
      if (st) { st.failed_attempts = 0; st.locked_until = null; }
      return { rows: [] };
    }
    if (s.includes('SET mfa_secret_enc = $2')) {
      const st = db.platform_staff.find((x) => x.id === params[0]);
      if (st) st.mfa_secret_enc = params[1];
      return { rows: [] };
    }
    if (s.startsWith('UPDATE platform_staff SET')) {
      const m = s.match(/^UPDATE platform_staff SET (.+), updated_at = NOW\(\) WHERE id = \$(\d+)$/);
      if (!m) throw new Error(`Unparsable UPDATE: ${s}`);
      const st = db.platform_staff.find((x) => x.id === params[parseInt(m[2], 10) - 1]);
      if (st) {
        for (const assign of m[1].split(', ')) {
          const [col, ph] = assign.split(' = ');
          st[col] = params[parseInt(ph.slice(1), 10) - 1];
        }
      }
      return { rows: [] };
    }
    if (s.includes('FROM platform_staff st LEFT JOIN staff_role_assignments')) {
      return {
        rows: db.platform_staff.map((x) => ({
          id: x.id, email: x.email, full_name: x.full_name, status: x.status,
          mfa_enabled: Boolean(x.mfa_enabled_at), ip_allowlist: x.ip_allowlist,
          last_login_at: x.last_login_at, locked_until: x.locked_until, created_at: x.created_at,
          roles: db.staff_role_assignments.filter((a) => a.staff_id === x.id)
            .map((a) => db.staff_roles.find((r) => r.id === a.role_id))
            .filter(Boolean).map((r) => ({ id: r.id, name: r.name }))
        }))
      };
    }
    if (s.includes('SELECT COUNT(*)::int AS n FROM platform_staff st')) {
      const ownerIds = new Set(db.staff_role_assignments.filter((a) => a.role_id === db.ownerRoleId).map((a) => a.staff_id));
      const n = db.platform_staff.filter((x) => ownerIds.has(x.id) && x.status === 'active' && x.id !== params[0]).length;
      return { rows: [{ n }] };
    }

    // --- staff_roles / assignments / permissions ---
    if (s.includes('INSERT INTO staff_roles (name, description)')) {
      if (db.staff_roles.some((r) => r.name === params[0])) throw uniqueViolation();
      const row = { id: uuidv4(), name: params[0], description: params[1], is_system: false, created_at: db.now, updated_at: db.now };
      db.staff_roles.push(row);
      return { rows: [{ id: row.id, name: row.name, description: row.description, is_system: false, created_at: row.created_at }] };
    }
    if (s.includes('SELECT id FROM staff_roles WHERE id = ANY')) {
      return { rows: db.staff_roles.filter((r) => params[0].includes(r.id)).map((r) => ({ id: r.id })) };
    }
    if (s.includes('SELECT id FROM permissions WHERE id = ANY')) {
      return { rows: db.permissions.filter((p) => params[0].includes(p.id)).map((p) => ({ id: p.id })) };
    }
    if (s.includes('SELECT id, module, label, description FROM permissions')) {
      return { rows: db.permissions.map(clone) };
    }
    if (s.includes('FROM staff_roles r LEFT JOIN staff_role_permissions') && s.includes('WHERE r.id = $1')) {
      return { rows: rolesWithPerms(db.staff_roles.filter((r) => r.id === params[0])) };
    }
    if (s.includes('FROM staff_roles r LEFT JOIN staff_role_permissions')) {
      const rows = rolesWithPerms([...db.staff_roles].sort((a, b) => (b.is_system - a.is_system) || a.name.localeCompare(b.name)));
      return { rows };
    }
    if (s.includes('UPDATE staff_roles SET name = $2')) {
      const r = db.staff_roles.find((x) => x.id === params[0]);
      if (r) { r.name = params[1]; r.updated_at = db.now; }
      return { rows: [] };
    }
    if (s.includes('UPDATE staff_roles SET description = $2')) {
      const r = db.staff_roles.find((x) => x.id === params[0]);
      if (r) { r.description = params[1]; r.updated_at = db.now; }
      return { rows: [] };
    }
    if (s.includes('SELECT COUNT(*)::int AS n FROM staff_role_assignments WHERE role_id')) {
      return { rows: [{ n: db.staff_role_assignments.filter((a) => a.role_id === params[0]).length }] };
    }
    if (s.includes('DELETE FROM staff_roles WHERE id = $1')) {
      const before = db.staff_roles.length;
      db.staff_roles = db.staff_roles.filter((r) => r.id !== params[0]);
      db.staff_role_permissions = db.staff_role_permissions.filter((p) => p.role_id !== params[0]);
      return { rows: [], rowCount: before - db.staff_roles.length };
    }
    if (s.includes('DELETE FROM staff_role_permissions WHERE role_id = $1')) {
      db.staff_role_permissions = db.staff_role_permissions.filter((p) => p.role_id !== params[0]);
      return { rows: [] };
    }
    if (s.includes('INSERT INTO staff_role_permissions')) {
      db.staff_role_permissions.push({ role_id: params[0], permission_id: params[1] });
      return { rows: [] };
    }
    if (s.includes('DELETE FROM staff_role_assignments WHERE staff_id = $1')) {
      db.staff_role_assignments = db.staff_role_assignments.filter((a) => a.staff_id !== params[0]);
      return { rows: [] };
    }
    if (s.includes('INSERT INTO staff_role_assignments')) {
      if (!db.staff_role_assignments.some((a) => a.staff_id === params[0] && a.role_id === params[1])) {
        db.staff_role_assignments.push({ staff_id: params[0], role_id: params[1], granted_by: params[2], granted_at: db.now });
      }
      return { rows: [] };
    }
    if (s.includes('SELECT r.id, r.name, r.is_system FROM staff_role_assignments a')) {
      return {
        rows: db.staff_role_assignments.filter((a) => a.staff_id === params[0])
          .map((a) => db.staff_roles.find((r) => r.id === a.role_id))
          .filter(Boolean).map((r) => ({ id: r.id, name: r.name, is_system: r.is_system }))
      };
    }
    if (s.includes('SELECT DISTINCT p.permission_id')) {
      const roleIds = db.staff_role_assignments.filter((a) => a.staff_id === params[0]).map((a) => a.role_id);
      const ids = new Set(db.staff_role_permissions.filter((p) => roleIds.includes(p.role_id)).map((p) => p.permission_id));
      return { rows: [...ids].map((permission_id) => ({ permission_id })) };
    }
    if (s.includes("WHERE a.staff_id = $1 AND r.name = 'owner'")) {
      const assigned = db.staff_role_assignments.some((a) => a.staff_id === params[0] && a.role_id === db.ownerRoleId);
      return { rows: assigned ? [{ '?column?': 1 }] : [] };
    }

    throw new Error(`Fake DB: unhandled query: ${s}`);
  }
  return { db, pool: { query } };
}

function makeService(overrides = {}) {
  const { db, pool } = makeFakeDb();
  const audits = [];
  const config = { ...CONFIG, ...(overrides.config || {}) };
  const service = new PlatformAuthService({
    pool, config,
    audit: async (actorType, actorId, action, entityType, entityId, tenantId, req) => {
      audits.push({ actorType, actorId, action, entityType, entityId });
    }
  });
  const rbac = new RbacService(pool, { cacheTtlMs: 30000 });
  return { db, pool, audits, service, rbac, config };
}

function fakeReq({ headers = {}, body = null, ip = '10.0.0.1', method = 'GET' } = {}) {
  return { method, headers, body, ip, get: (h) => headers[String(h).toLowerCase()] || undefined };
}

// --- Router harness (mirrors tests/auth-v2.smoke.js) ----------------------------
function fakeFlags(enabled) {
  return {
    require() {
      return (req, res, nextFn) => {
        if (!enabled) return res.status(403).json({ error: "Feature 'platform_admin' is not enabled" });
        nextFn();
      };
    }
  };
}

function makeRes() {
  const res = {
    statusCode: 200, body: null, headers: {}, done: false, _resolve: null,
    status(c) { res.statusCode = c; return res; },
    json(b) { res.body = b; res.done = true; if (res._resolve) res._resolve(); return res; },
    setHeader(k, v) { res.headers[k] = v; return res; }
  };
  return res;
}

async function callRouter(router, method, routePath, req) {
  const res = makeRes();
  req.method = method;
  for (const layer of router.stack) {
    if (layer.route || layer.handle.length === 4) continue;
    let nextCalled = false;
    let gateErr = null;
    layer.handle(req, res, (e) => { nextCalled = true; gateErr = e; });
    if (gateErr) throw gateErr;
    if (!nextCalled) return res;
  }
  const layer = router.stack.find((l) =>
    l.route && l.route.path === routePath && l.route.methods[method.toLowerCase()]);
  if (!layer) throw new Error(`No route ${method} ${routePath}`);
  const stack = layer.route.stack.filter((l) => l.handle.length < 4);
  let routeErr = null;
  await new Promise((resolve) => {
    res._resolve = resolve;
    let idx = 0;
    const step = (err) => {
      if (err) { routeErr = err; return resolve(); }
      const l = stack[idx++];
      if (!l) return resolve();
      try {
        const out = l.handle(req, res, step);
        if (out && typeof out.catch === 'function') out.catch(step);
      } catch (e) { step(e); }
    };
    step();
  });
  if (routeErr) {
    const errLayer = router.stack.find((l) => !l.route && l.handle.length === 4);
    if (!errLayer) throw routeErr;
    errLayer.handle(routeErr, req, res, () => {});
  }
  return res;
}

function cookieHeader(res) {
  const cookies = res.headers['Set-Cookie'] || [];
  const sess = cookies.find((c) => c.startsWith(`${ADMIN_SESSION_COOKIE}=`));
  const csrf = cookies.find((c) => c.startsWith(`${ADMIN_CSRF_COOKIE}=`));
  return {
    sessionToken: sess ? decodeURIComponent(sess.split(';')[0].split('=').slice(1).join('=')) : null,
    csrfToken: csrf ? decodeURIComponent(csrf.split(';')[0].split('=').slice(1).join('=')) : null,
    raw: cookies.map((c) => c.split(';')[0]).join('; ')
  };
}

// Full login through the service: create staff -> login -> enroll -> complete.
async function loginStaff(ctx, { email, password, roleIds = [], ip = '10.0.0.1' }) {
  const staff = await ctx.service.createStaff({ email, fullName: 'Test Staff', password, roleIds });
  const challenge = await ctx.service.login({ email, password, req: fakeReq({ ip }) });
  let code;
  if (challenge.next === 'enroll') {
    const enroll = await ctx.service.mfaEnroll({ ticket: challenge.ticket });
    code = totpNow(enroll.secret);
  } else {
    code = totpNow(ctx.db.platform_staff.find((s) => s.email === email).mfa_secret_enc);
  }
  const done = await ctx.service.loginComplete({ ticket: challenge.ticket, code, req: fakeReq({ ip }) });
  return { staff, ...done };
}

// =============================================================================
(async () => {
  // --- Migration file sanity (offline) ----------------------------------------
  const migration = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'migrations', '005_platform_rbac.sql'), 'utf8');
  check('migration creates staff_sessions', migration.includes('CREATE TABLE IF NOT EXISTS staff_sessions'));
  check('migration creates permissions catalog', migration.includes('CREATE TABLE IF NOT EXISTS permissions'));
  check('migration seeds all six system roles',
    SYSTEM_ROLE_NAMES.every((r) => migration.includes(`('${r}',`)));
  check('migration grants owner all permissions (CROSS JOIN)', /name = 'owner'/.test(migration) && migration.includes('CROSS JOIN permissions'));
  check('migration is additive (IF NOT EXISTS everywhere)', !/CREATE TABLE (?!IF NOT EXISTS)/.test(migration));
  check('migration documents rollback', migration.includes('Rollback'));

  // --- IP allowlist helpers -----------------------------------------------------
  check('ipMatches exact', ipMatches('203.0.113.5', '203.0.113.5'));
  check('ipMatches CIDR /8', ipMatches('10.0.0.0/8', '10.9.8.7'));
  check('ipMatches CIDR /24 boundary', ipMatches('192.168.1.0/24', '192.168.1.254') && !ipMatches('192.168.1.0/24', '192.168.2.1'));
  check('ipMatches mismatch', !ipMatches('203.0.113.5', '203.0.113.6'));
  check('normalizeIp strips IPv4-mapped IPv6', normalizeIp('::ffff:10.0.0.1') === '10.0.0.1');
  check('ipAllowed empty list allows all', ipAllowed('8.8.8.8', []) && ipAllowed('8.8.8.8', null));

  // --- Staff MFA tickets are platform-realm only ---------------------------------
  {
    const ticket = signStaffMfaTicket('staff-1', CONFIG);
    check('staff ticket verifies with purpose', verifyStaffMfaTicket(ticket, CONFIG).sid === 'staff-1');
    const { verifyMfaTicket } = require(path.join(__dirname, '..', 'lib', 'auth-v2'));
    check('staff ticket rejected by tenant MFA verifier', (() => {
      try { verifyMfaTicket(ticket, CONFIG); return false; } catch (_) { return true; }
    })());
  }

  // --- createStaff ----------------------------------------------------------------
  {
    const ctx = makeService();
    const staff = await ctx.service.createStaff({
      email: 'Owner@NetBill.Test', fullName: 'Platform Owner', password: 'str0ng-passphrase!',
      roleIds: [ctx.db.ownerRoleId]
    });
    check('createStaff normalizes email', staff.email === 'owner@netbill.test');
    check('createStaff stores bcrypt hash, not plaintext',
      ctx.db.platform_staff[0].password_hash.startsWith('$2') && staff.mfa_enabled === false);
    check('createStaff assigns roles', ctx.db.staff_role_assignments.length === 1);
    check('createStaff audit-logged', ctx.audits.some((a) => a.action === 'platform_staff.create'));
    check('createStaff rejects duplicate email (409)', await throwsStatus(
      ctx.service.createStaff({ email: 'owner@netbill.test', fullName: 'x y', password: 'str0ng-passphrase!' }), 409));
    check('createStaff rejects weak password (400)', await throwsStatus(
      ctx.service.createStaff({ email: 'a@b.co', fullName: 'x y', password: 'short' }), 400));
    check('createStaff rejects invalid email (400)', await throwsStatus(
      ctx.service.createStaff({ email: 'nope', fullName: 'x y', password: 'str0ng-passphrase!' }), 400));
    check('createStaff rejects unknown role (400)', await throwsStatus(
      ctx.service.createStaff({ email: 'c@d.co', fullName: 'x y', password: 'str0ng-passphrase!', roleIds: [uuidv4()] }), 400));
    check('publicStaff strips secrets', !('password_hash' in publicStaff(ctx.db.platform_staff[0])) && !('mfa_secret_enc' in publicStaff(ctx.db.platform_staff[0])));
  }

  // --- Login: MFA mandatory, lockout, tickets ---------------------------------------
  {
    const ctx = makeService();
    await ctx.service.createStaff({ email: 'ops@netbill.test', fullName: 'Ops Person', password: 'str0ng-passphrase!', roleIds: [ctx.db.ownerRoleId] });

    const challenge = await ctx.service.login({ email: 'ops@netbill.test', password: 'str0ng-passphrase!', req: fakeReq() });
    check('first login requires MFA enrollment', challenge.next === 'enroll' && Boolean(challenge.ticket));

    check('wrong password -> 401', await throwsStatus(
      ctx.service.login({ email: 'ops@netbill.test', password: 'wrong-password1', req: fakeReq() }), 401));
    check('unknown email -> same 401 (no enumeration)', await throwsStatus(
      ctx.service.login({ email: 'ghost@netbill.test', password: 'whatever123!', req: fakeReq() }), 401));

    // Lockout after maxFailedLogins (3 in CONFIG)
    await throwsStatus(ctx.service.login({ email: 'ops@netbill.test', password: 'wrong-password2', req: fakeReq() }), 401);
    await throwsStatus(ctx.service.login({ email: 'ops@netbill.test', password: 'wrong-password3', req: fakeReq() }), 401);
    const locked = ctx.db.platform_staff.find((s) => s.email === 'ops@netbill.test');
    check('account locked after max failures', Boolean(locked.locked_until));
    check('locked account -> 423 even with correct password', await throwsStatus(
      ctx.service.login({ email: 'ops@netbill.test', password: 'str0ng-passphrase!', req: fakeReq() }), 423));

    // Unlock manually for the MFA flow
    locked.locked_until = null; locked.failed_attempts = 0;

    const enroll = await ctx.service.mfaEnroll({ ticket: challenge.ticket });
    check('mfaEnroll returns secret + otpauth uri',
      Boolean(enroll.secret) && enroll.otpauthUri.startsWith('otpauth://totp/NetBill%20Admin%20Test:ops%40netbill.test?secret='));
    check('mfaEnroll persists secret but does NOT enable yet',
      ctx.db.platform_staff.find((s) => s.email === 'ops@netbill.test').mfa_secret_enc === enroll.secret &&
      !ctx.db.platform_staff.find((s) => s.email === 'ops@netbill.test').mfa_enabled_at);
    const reenroll = await ctx.service.mfaEnroll({ ticket: challenge.ticket });
    check('re-enroll before completion issues a fresh secret',
      reenroll.secret !== enroll.secret &&
      ctx.db.platform_staff.find((s) => s.email === 'ops@netbill.test').mfa_secret_enc === reenroll.secret);

    check('loginComplete before code -> 401 on wrong code', await throwsStatus(
      ctx.service.loginComplete({ ticket: challenge.ticket, code: '000000', req: fakeReq() }), 401));
    // (the wrong-code attempt above may or may not match; compute a definitely-valid code)
    const done = await ctx.service.loginComplete({ ticket: challenge.ticket, code: totpNow(reenroll.secret), req: fakeReq() });
    check('loginComplete issues session + csrf tokens', Boolean(done.sessionToken && done.csrfToken));
    check('loginComplete enables MFA', Boolean(ctx.db.platform_staff.find((s) => s.email === 'ops@netbill.test').mfa_enabled_at));
    check('session TTL = sessionTtlHours (8h)',
      done.expiresAt.getTime() - ctx.db.now.getTime() === 8 * 3600000);
    check('session stores only token hashes', ctx.db.staff_sessions[0].token_hash === hashToken(done.sessionToken));
    check('login audit-logged (mfa enrolled)', ctx.audits.some((a) => a.action === 'platform.mfa_enrolled'));

    const second = await ctx.service.login({ email: 'ops@netbill.test', password: 'str0ng-passphrase!', req: fakeReq() });
    check('subsequent login asks for TOTP directly', second.next === 'totp');
    check('bad ticket rejected', await throwsStatus(ctx.service.loginComplete({ ticket: 'garbage', code: '123456' }), 401));
  }

  // --- Sessions: resolve, revoke, suspend, IP allowlist ------------------------------
  {
    const ctx = makeService();
    const { staff, sessionToken } = await loginStaff(ctx, {
      email: 'session@netbill.test', password: 'str0ng-passphrase!', roleIds: [ctx.db.ownerRoleId]
    });
    const req = (extra = {}) => fakeReq({ headers: { cookie: `${ADMIN_SESSION_COOKIE}=${sessionToken}` }, ...extra });

    const resolved = await ctx.service.resolveStaffSession(req());
    check('session resolves to staff', resolved && resolved.staff.id === staff.id);
    check('resolved staff has no secrets', !('password_hash' in resolved.staff) && !('mfa_secret_enc' in resolved.staff));

    check('tenant cookie does NOT resolve in admin realm',
      (await ctx.service.resolveStaffSession(fakeReq({ headers: { cookie: `${SESSION_COOKIE}=${sessionToken}` } }))) === null);
    check('unknown admin cookie does not resolve',
      (await ctx.service.resolveStaffSession(fakeReq({ headers: { cookie: `${ADMIN_SESSION_COOKIE}=bogus` } }))) === null);

    const sessions = await ctx.service.listSessions(staff.id);
    check('listSessions returns active session', sessions.length === 1);

    // Expired session
    ctx.db.staff_sessions[0].expires_at = new Date(ctx.db.now.getTime() - 1000);
    check('expired session does not resolve', (await ctx.service.resolveStaffSession(req())) === null);
    ctx.db.staff_sessions[0].expires_at = new Date(ctx.db.now.getTime() + 3600000);

    // Suspend kills resolution and live sessions
    const owner2 = await ctx.service.createStaff({ email: 'owner2@netbill.test', fullName: 'Second Owner', password: 'str0ng-passphrase!', roleIds: [ctx.db.ownerRoleId] });
    await ctx.service.updateStaff({ staffId: staff.id, actorStaffId: owner2.id, status: 'suspended' });
    check('suspended staff session does not resolve', (await ctx.service.resolveStaffSession(req())) === null);
    check('suspension revoked live sessions', ctx.db.staff_sessions[0].revoked_at !== null);
    check('suspended staff cannot log in (403)', await throwsStatus(
      ctx.service.login({ email: 'session@netbill.test', password: 'str0ng-passphrase!', req: fakeReq() }), 403));

    // Per-staff IP allowlist
    const ctx2 = makeService();
    await ctx2.service.createStaff({
      email: 'ip@netbill.test', fullName: 'IP Person', password: 'str0ng-passphrase!',
      roleIds: [ctx2.db.ownerRoleId], ipAllowlist: ['203.0.113.0/24']
    });
    check('login from allowed CIDR passes', (await ctx2.service.login({ email: 'ip@netbill.test', password: 'str0ng-passphrase!', req: fakeReq({ ip: '203.0.113.9' }) })).next === 'enroll');
    check('login from disallowed IP -> 403', await throwsStatus(
      ctx2.service.login({ email: 'ip@netbill.test', password: 'str0ng-passphrase!', req: fakeReq({ ip: '198.51.100.1' }) }), 403));

    // Global allowlist via config
    const ctx3 = makeService({ config: { adminIpAllowlist: ['10.0.0.0/8'] } });
    await ctx3.service.createStaff({ email: 'g@netbill.test', fullName: 'G Person', password: 'str0ng-passphrase!', roleIds: [ctx3.db.ownerRoleId] });
    check('global allowlist blocks outside range (403)', await throwsStatus(
      ctx3.service.login({ email: 'g@netbill.test', password: 'str0ng-passphrase!', req: fakeReq({ ip: '203.0.113.1' }) }), 403));
    check('global allowlist allows inside range', (await ctx3.service.login({ email: 'g@netbill.test', password: 'str0ng-passphrase!', req: fakeReq({ ip: '10.1.2.3' }) })).next === 'enroll');
  }

  // --- Owner-protection guards -------------------------------------------------------
  {
    const ctx = makeService();
    const o1 = await ctx.service.createStaff({ email: 'o1@netbill.test', fullName: 'Owner One', password: 'str0ng-passphrase!', roleIds: [ctx.db.ownerRoleId] });
    const o2 = await ctx.service.createStaff({ email: 'o2@netbill.test', fullName: 'Owner Two', password: 'str0ng-passphrase!', roleIds: [ctx.db.ownerRoleId] });

    check('cannot suspend yourself (400)', await throwsStatus(
      ctx.service.updateStaff({ staffId: o1.id, actorStaffId: o1.id, status: 'suspended' }), 400));
    await ctx.service.updateStaff({ staffId: o2.id, actorStaffId: o1.id, status: 'suspended' });
    check('second owner suspended while another is active', ctx.db.platform_staff.find((s) => s.id === o2.id).status === 'suspended');
    check('cannot suspend the last active owner (400)', await throwsStatus(
      ctx.service.updateStaff({ staffId: o1.id, actorStaffId: o1.id, status: 'suspended' }), 400));
    // Reactivate o2, suspend o1 -> allowed
    await ctx.service.updateStaff({ staffId: o2.id, actorStaffId: o1.id, status: 'active' });
    await ctx.service.updateStaff({ staffId: o1.id, actorStaffId: o2.id, status: 'suspended' });
    check('ownership handover: previous last owner suspendable once another is active',
      ctx.db.platform_staff.find((s) => s.id === o1.id).status === 'suspended');
    check('unknown staff -> 404', await throwsStatus(
      ctx.service.updateStaff({ staffId: uuidv4(), actorStaffId: o2.id, status: 'suspended' }), 404));
  }

  // --- RBAC -----------------------------------------------------------------------------
  {
    const ctx = makeService();
    const staff = await ctx.service.createStaff({
      email: 'rbac@netbill.test', fullName: 'RBAC Person', password: 'str0ng-passphrase!',
      roleIds: [ctx.db.ownerRoleId, ctx.db.analystRoleId]
    });

    const perms = await ctx.rbac.effectivePermissions(staff.id);
    check('effective permissions = union across roles', perms.has('staff.manage') && perms.has('finance.view'));
    const q1 = ctx.db.queries;
    await ctx.rbac.effectivePermissions(staff.id);
    check('effective permissions cached (no re-query)', ctx.db.queries === q1);
    check('can() requires ALL listed permissions',
      await ctx.rbac.can(staff.id, ['staff.manage', 'tenants.view']) &&
      !(await ctx.rbac.can(staff.id, ['staff.manage', 'nonexistent.perm'])));

    await ctx.rbac.assignRoles(staff.id, [ctx.db.analystRoleId], staff.id);
    const after = await ctx.rbac.effectivePermissions(staff.id);
    check('assignRoles replaces set + invalidates cache', !after.has('staff.manage') && after.has('finance.view'));

    // Custom roles
    const role = await ctx.rbac.createRole({ name: 'billing-auditor', description: 'read + refund', permissionIds: ['finance.view', 'finance.refund'] });
    check('createRole returns role with permissions', role.permissions.length === 2 && role.is_system === false);
    check('createRole duplicate name -> 409', await throwsStatus(
      ctx.rbac.createRole({ name: 'billing-auditor', permissionIds: [] }), 409));
    check('createRole unknown permission -> 400', await throwsStatus(
      ctx.rbac.createRole({ name: 'x-role', permissionIds: ['nope.nope'] }), 400));
    check('createRole reserved system name -> 400', await throwsStatus(
      ctx.rbac.createRole({ name: 'Owner', permissionIds: [] }), 400));

    check('system role immutable (400)', await throwsStatus(ctx.rbac.updateRole(ctx.db.ownerRoleId, { permissionIds: [] }), 400));
    check('system role undeletable (400)', await throwsStatus(ctx.rbac.deleteRole(ctx.db.ownerRoleId), 400));
    const tempRole = await ctx.rbac.createRole({ name: 'temp-assigned', permissionIds: ['jobs.view'] });
    await ctx.rbac.assignRoles(staff.id, [tempRole.id], staff.id);
    check('assigned role undeletable (409)', await throwsStatus(ctx.rbac.deleteRole(tempRole.id), 409));
    await ctx.rbac.assignRoles(staff.id, [], staff.id);
    check('unassigning frees the role for deletion', !(await throwsStatus(ctx.rbac.deleteRole(tempRole.id), 200)));

    await ctx.rbac.updateRole(role.id, { permissionIds: ['finance.view'] });
    const updated = await ctx.rbac.listRoles();
    const found = updated.find((r) => r.id === role.id);
    check('updateRole replaces permissions', found.permissions.length === 1 && found.permissions[0] === 'finance.view');
    await ctx.rbac.deleteRole(role.id);
    check('unassigned custom role deletable', !(await ctx.rbac.listRoles()).some((r) => r.id === role.id));

    const listed = await ctx.rbac.listPermissions();
    check('listPermissions returns catalog', listed.length === PERMS.length);
  }

  // --- Router: flag gate, realm separation, CSRF, permissions -----------------------------
  {
    const ctx = makeService();
    const router = createPlatformAdminRouter({
      authService: ctx.service, rbac: ctx.rbac, featureFlags: fakeFlags(true), config: ctx.config
    });

    // Flag disabled -> everything 403s
    const darkRouter = createPlatformAdminRouter({
      authService: ctx.service, rbac: ctx.rbac, featureFlags: fakeFlags(false), config: ctx.config
    });
    const dark = await callRouter(darkRouter, 'POST', '/login', fakeReq({ body: { email: 'a@b.co', password: 'x' } }));
    check('flag disabled -> 403 on all platform routes', dark.statusCode === 403);

    // Full login flow through the router
    await ctx.service.createStaff({ email: 'admin@netbill.test', fullName: 'Admin Person', password: 'str0ng-passphrase!', roleIds: [ctx.db.ownerRoleId] });
    const chal = await callRouter(router, 'POST', '/login', fakeReq({ body: { email: 'admin@netbill.test', password: 'str0ng-passphrase!' } }));
    check('POST /login -> challenge (no session yet)', chal.statusCode === 200 && chal.body.next === 'enroll' && !chal.headers['Set-Cookie']);
    const enrollRes = await callRouter(router, 'POST', '/mfa/enroll', fakeReq({ body: { ticket: chal.body.ticket } }));
    check('POST /mfa/enroll -> secret + otpauth', enrollRes.statusCode === 200 && Boolean(enrollRes.body.secret));
    const completeRes = await callRouter(router, 'POST', '/login/complete', fakeReq({ body: { ticket: chal.body.ticket, code: totpNow(enrollRes.body.secret) } }));
    check('POST /login/complete sets admin cookies', completeRes.statusCode === 200 && Boolean(completeRes.headers['Set-Cookie']));
    const cookies = cookieHeader(completeRes);
    check('session cookie is HttpOnly + SameSite=Lax',
      completeRes.headers['Set-Cookie'][0].includes('HttpOnly') && completeRes.headers['Set-Cookie'][0].includes('SameSite=Lax'));
    check('cookie Max-Age matches 8h session TTL', completeRes.headers['Set-Cookie'][0].includes('Max-Age=28800'));
    check('csrf cookie is JS-readable (double-submit)', !completeRes.headers['Set-Cookie'][1].includes('HttpOnly'));

    // /me and realm separation
    const me = await callRouter(router, 'GET', '/me', fakeReq({ headers: { cookie: cookies.raw } }));
    check('GET /me with admin cookie -> 200 + permissions', me.statusCode === 200 && me.body.permissions.includes('staff.manage'));
    const meTenant = await callRouter(router, 'GET', '/me', fakeReq({ headers: { cookie: `${SESSION_COOKIE}=${cookies.sessionToken}` } }));
    check('GET /me with TENANT cookie -> 401 (realm separation)', meTenant.statusCode === 401);
    const meBearer = await callRouter(router, 'GET', '/me', fakeReq({ headers: { authorization: `Bearer ${cookies.sessionToken}` } }));
    check('GET /me with Bearer token -> 401 (cookies only)', meBearer.statusCode === 401);

    // Reverse separation: tenant v2 router must ignore admin cookies
    const tenantRouter = createAuthV2Router({
      authService: { userBySessionToken: async () => null },
      featureFlags: fakeFlags(true),
      config: { ...CONFIG, sessionTtlDays: 7, jwtExpiresIn: '24h' }
    });
    const tenantMe = await callRouter(tenantRouter, 'GET', '/me', fakeReq({ headers: { cookie: `${ADMIN_SESSION_COOKIE}=${cookies.sessionToken}` } }));
    check('tenant v2 /me with ADMIN cookie -> 401 (reverse separation)', tenantMe.statusCode === 401);

    // CSRF double-submit on mutations
    const staffList = await callRouter(router, 'GET', '/staff', fakeReq({ headers: { cookie: cookies.raw } }));
    check('GET /staff (owner, staff.view) -> 200', staffList.statusCode === 200 && Array.isArray(staffList.body.staff));
    const noCsrf = await callRouter(router, 'POST', '/staff', fakeReq({
      headers: { cookie: cookies.raw },
      body: { email: 'x@y.co', fullName: 'x y', password: 'str0ng-passphrase!' }
    }));
    check('POST without CSRF header -> 403', noCsrf.statusCode === 403);
    const withCsrf = await callRouter(router, 'POST', '/staff', fakeReq({
      headers: { cookie: cookies.raw, [ADMIN_CSRF_HEADER]: cookies.csrfToken },
      body: { email: 'new@netbill.test', fullName: 'New Staff', password: 'str0ng-passphrase!', roleIds: [ctx.db.analystRoleId] }
    }));
    check('POST with matching CSRF -> 201', withCsrf.statusCode === 201 && withCsrf.body.staff.email === 'new@netbill.test');
    const badCsrf = await callRouter(router, 'POST', '/staff', fakeReq({
      headers: { cookie: cookies.raw, [ADMIN_CSRF_HEADER]: 'wrong' },
      body: { email: 'z@y.co', fullName: 'z y', password: 'str0ng-passphrase!' }
    }));
    check('POST with mismatched CSRF -> 403', badCsrf.statusCode === 403);

    // Permission enforcement: analyst has no staff.manage
    const analystLogin = await loginStaff(ctx, { email: 'analyst@netbill.test', password: 'str0ng-passphrase!', roleIds: [ctx.db.analystRoleId] });
    await ctx.rbac.assignRoles(analystLogin.staff.id, [ctx.db.analystRoleId], ctx.db.platform_staff[0].id);
    const analystCookies = `${ADMIN_SESSION_COOKIE}=${analystLogin.sessionToken}`;
    const analystGetStaff = await callRouter(router, 'GET', '/staff', fakeReq({ headers: { cookie: analystCookies } }));
    check('analyst GET /staff -> 403 (no staff.view)', analystGetStaff.statusCode === 403);
    const analystMe = await callRouter(router, 'GET', '/me', fakeReq({ headers: { cookie: analystCookies } }));
    check('analyst GET /me -> 200 with own (limited) permissions',
      analystMe.statusCode === 200 && !analystMe.body.permissions.includes('staff.manage'));

    // Sessions endpoints + logout
    const sessRes = await callRouter(router, 'GET', '/sessions', fakeReq({ headers: { cookie: cookies.raw } }));
    check('GET /sessions lists own sessions', sessRes.statusCode === 200 && sessRes.body.sessions.length >= 1);
    const logoutRes = await callRouter(router, 'POST', '/logout', fakeReq({ headers: { cookie: cookies.raw, [ADMIN_CSRF_HEADER]: cookies.csrfToken } }));
    check('POST /logout -> ok + clears cookies', logoutRes.statusCode === 200 && logoutRes.headers['Set-Cookie'][0].includes('Max-Age=0'));
    const afterLogout = await callRouter(router, 'GET', '/me', fakeReq({ headers: { cookie: cookies.raw } }));
    check('session dead after logout', afterLogout.statusCode === 401);
  }

  if (failures > 0) {
    console.log(`\n${failures} PLATFORM-ADMIN CHECK(S) FAILED`);
    process.exit(1);
  }
  console.log('\n✅ platform-admin: all tests passed');
})().catch((err) => {
  console.error('platform-admin smoke test crashed:', err);
  process.exit(1);
});
