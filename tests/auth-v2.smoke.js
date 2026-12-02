
// Offline tests for lib/auth-v2.js and routes/auth-v2.js (platform shell step 1).
// Uses an in-memory fake pool — no database required.
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const jwt = require('jsonwebtoken');

const {
  AuthServiceV2, cfg, hashPassword, verifyPassword, validatePassword,
  isDisposableEmail, isValidEmail, normalizeEmail,
  generateTotpSecret, totpAt, verifyTotp, otpauthUri, base32Encode, base32Decode,
  randomToken, hashToken, safeEqual,
  parseCookies, sessionCookies, csrfOk, SESSION_COOKIE, CSRF_COOKIE, CSRF_HEADER,
  signTenantV2Token, verifyTenantV2Token, verifyPlatformToken, platformSecret,
  signMfaTicket, verifyMfaTicket, slugify,
  DASHBOARD_ROLE_MAP, PLATFORM_AUD
} = require(path.join(__dirname, '..', 'lib', 'auth-v2'));
const { createAuthV2Router } = require(path.join(__dirname, '..', 'routes', 'auth-v2'));

let failures = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
}
function throwsStatus(promise, status) {
  return promise.then(() => false, (err) => Boolean(err) && err.status === status);
}

// --- Fake pool ----------------------------------------------------------------
// In-memory tables + SQL-shape dispatch. INSERTs are parsed generically so
// literal values ('owner', NOW(), ...) and reused placeholders ($1 twice) work.
function makeFakeDb() {
  const db = {
    now: new Date(),
    tenants: [], users: [], auth_tokens: [], user_sessions: [], team_invites: [],
    queries: 0
  };
  const clone = (row) => (row ? JSON.parse(JSON.stringify(row)) : row);

  function uniqueViolation() {
    const err = new Error('duplicate key value violates unique constraint');
    err.code = '23505';
    return err;
  }

  function parseInsert(s, table, params) {
    const cols = s.match(new RegExp(`INSERT INTO ${table} \\(([^)]+)\\)`))[1]
      .split(',').map((c) => c.trim());
    const valStr = s.match(/VALUES \((.*)\) RETURNING/)[1];
    const vals = valStr.split(/,(?![^()]*\))/).map((v) => v.trim()); // don't split inside NOW()
    const row = { id: uuidv4() };
    cols.forEach((col, i) => {
      const v = vals[i];
      if (v === undefined) return;
      if (v.startsWith('$')) row[col] = params[parseInt(v.slice(1), 10) - 1];
      else if (v === 'NOW()') row[col] = db.now;
      else row[col] = v.replace(/^'|'$/g, '');
    });
    return row;
  }

  async function query(sql, params = []) {
    db.queries++;
    const s = sql.replace(/\s+/g, ' ');
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(s.trim())) return { rows: [] };

    // --- tenants ---
    if (s.includes('SELECT id FROM tenants WHERE subdomain')) {
      return { rows: db.tenants.filter((t) => t.subdomain === params[0]).map((t) => ({ id: t.id })) };
    }
    if (s.includes('INSERT INTO tenants')) {
      const t = parseInsert(s, 'tenants', params);
      t.is_active = true;
      t.created_at = db.now;
      db.tenants.push(t);
      return { rows: [clone(t)] };
    }
    if (s.includes('SELECT name FROM tenants WHERE id')) {
      return { rows: db.tenants.filter((t) => t.id === params[0]).map((t) => ({ name: t.name })) };
    }
    if (s.includes('FROM tenants WHERE id = $1') && s.includes('subscription_status')) {
      return { rows: db.tenants.filter((t) => t.id === params[0]).map(clone) };
    }

    // --- users ---
    if (s.includes('SELECT id FROM users WHERE email')) {
      return { rows: db.users.filter((u) => u.email === params[0]).map((u) => ({ id: u.id })) };
    }
    if (s.includes('SELECT * FROM users WHERE email')) {
      return { rows: db.users.filter((u) => u.email === params[0]).map(clone) };
    }
    if (s.includes('SELECT * FROM users WHERE id')) {
      return { rows: db.users.filter((u) => u.id === params[0]).map(clone) };
    }
    if (s.includes('FROM users u JOIN tenants t')) {
      const u = db.users.find((x) => x.id === params[0]);
      if (!u) return { rows: [] };
      const t = db.tenants.find((x) => x.id === u.tenant_id);
      return { rows: [{ ...clone(u), tenant_name: t ? t.name : null }] };
    }
    if (s.includes('INSERT INTO users')) {
      const u = parseInsert(s, 'users', params);
      if (db.users.some((x) => x.email === u.email)) throw uniqueViolation();
      Object.assign(u, {
        phone: u.phone || null, email_verified_at: u.email_verified_at || null,
        phone_verified_at: null, mfa_secret_enc: null, mfa_enabled: false,
        failed_login_count: 0, locked_until: null, last_login_at: null,
        invite_id: u.invite_id || null, created_at: db.now
      });
      db.users.push(u);
      return { rows: [clone(u)] };
    }
    if (s.includes("UPDATE users SET status = 'active'")) {
      const u = db.users.find((x) => x.id === params[0] && x.status === 'pending_verification');
      if (!u) return { rows: [] };
      u.status = 'active';
      u.email_verified_at = db.now;
      u.failed_login_count = 0;
      return { rows: [clone(u)] };
    }
    if (s.includes('UPDATE users SET failed_login_count = $2')) {
      const u = db.users.find((x) => x.id === params[0]);
      if (u) {
        u.failed_login_count = params[1];
        if (params[2]) u.locked_until = params[2]; // COALESCE($3, locked_until)
      }
      return { rows: [] };
    }
    if (s.includes('UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at')) {
      const u = db.users.find((x) => x.id === params[0]);
      if (u) { u.failed_login_count = 0; u.locked_until = null; u.last_login_at = db.now; }
      return { rows: [] };
    }
    if (s.includes('UPDATE users SET password_hash')) {
      const u = db.users.find((x) => x.id === params[0]);
      if (u) { u.password_hash = params[1]; u.failed_login_count = 0; u.locked_until = null; }
      return { rows: [] };
    }
    if (s.includes('UPDATE users SET phone = $2')) {
      const u = db.users.find((x) => x.id === params[0]);
      if (u) u.phone = params[1];
      return { rows: [] };
    }
    if (s.includes('UPDATE users SET phone_verified_at')) {
      const u = db.users.find((x) => x.id === params[0]);
      if (u) u.phone_verified_at = db.now;
      return { rows: [] };
    }
    if (s.includes('UPDATE users SET mfa_secret_enc')) {
      const u = db.users.find((x) => x.id === params[0]);
      if (u) u.mfa_secret_enc = params[1];
      return { rows: [] };
    }
    if (s.includes('UPDATE users SET mfa_enabled = true')) {
      const u = db.users.find((x) => x.id === params[0]);
      if (u) u.mfa_enabled = true;
      return { rows: [] };
    }
    if (s.includes('UPDATE users SET mfa_enabled = false')) {
      const u = db.users.find((x) => x.id === params[0]);
      if (u) { u.mfa_enabled = false; u.mfa_secret_enc = null; }
      return { rows: [] };
    }

    // --- auth_tokens ---
    if (s.includes('UPDATE auth_tokens SET used_at = NOW() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL')) {
      for (const t of db.auth_tokens) {
        if (t.user_id === params[0] && t.purpose === params[1] && !t.used_at) t.used_at = db.now;
      }
      return { rows: [] };
    }
    if (s.includes('UPDATE auth_tokens SET used_at = NOW() WHERE token_hash')) {
      const t = db.auth_tokens.find((x) =>
        x.token_hash === params[0] && x.purpose === params[1] && !x.used_at && x.expires_at > db.now);
      if (!t) return { rows: [] };
      t.used_at = db.now;
      return { rows: [clone(t)] };
    }
    if (s.includes('UPDATE auth_tokens SET used_at = NOW() WHERE id = $1')) {
      const t = db.auth_tokens.find((x) => x.id === params[0]);
      if (t) t.used_at = db.now;
      return { rows: [] };
    }
    if (s.includes('UPDATE auth_tokens SET attempts = attempts + 1')) {
      const t = db.auth_tokens.find((x) => x.id === params[0]);
      if (t) t.attempts++;
      return { rows: [] };
    }
    if (s.includes('INSERT INTO auth_tokens')) {
      const t = {
        id: uuidv4(), user_id: params[0], purpose: params[1], token_hash: params[2],
        attempts: 0, expires_at: new Date(db.now.getTime() + parseInt(params[3], 10)),
        used_at: null, created_at: db.now
      };
      db.auth_tokens.push(t);
      return { rows: [clone(t)] };
    }
    if (s.includes('SELECT * FROM auth_tokens')) {
      const rows = db.auth_tokens
        .filter((t) => t.user_id === params[0] && t.purpose === params[1] && !t.used_at && t.expires_at > db.now)
        .sort((a, b) => b.created_at - a.created_at)
        .slice(0, 1);
      return { rows: rows.map(clone) };
    }

    // --- user_sessions ---
    if (s.includes('INSERT INTO user_sessions')) {
      const sess = {
        id: uuidv4(), user_id: params[0], tenant_id: params[1], token_hash: params[2],
        user_agent: params[3], ip_address: params[4], expires_at: params[5],
        revoked_at: null, last_seen_at: db.now, created_at: db.now
      };
      db.user_sessions.push(sess);
      return { rows: [clone(sess)] };
    }
    if (s.includes('SELECT s.id AS session_id')) {
      const sess = db.user_sessions.find((x) =>
        x.token_hash === params[0] && !x.revoked_at && x.expires_at > db.now);
      if (!sess) return { rows: [] };
      const u = db.users.find((x) => x.id === sess.user_id);
      if (!u) return { rows: [] };
      const t = db.tenants.find((x) => x.id === u.tenant_id);
      return {
        rows: [{
          session_id: sess.id, session_expires_at: sess.expires_at, ...clone(u),
          tenant_is_active: t ? t.is_active : true,
          tenant_subscription_status: t ? t.subscription_status : 'active'
        }]
      };
    }
    if (s.includes('SELECT id, user_agent, ip_address, created_at, last_seen_at, expires_at')) {
      return {
        rows: db.user_sessions
          .filter((x) => x.user_id === params[0] && !x.revoked_at && x.expires_at > db.now)
          .map((x) => ({ id: x.id, user_agent: x.user_agent, ip_address: x.ip_address, created_at: x.created_at, last_seen_at: x.last_seen_at, expires_at: x.expires_at }))
      };
    }
    if (s.includes('UPDATE user_sessions SET revoked_at = NOW() WHERE token_hash')) {
      const sess = db.user_sessions.find((x) => x.token_hash === params[0]);
      if (sess) sess.revoked_at = db.now;
      return { rows: [] };
    }
    if (s.includes('UPDATE user_sessions SET revoked_at = NOW()') && s.includes('RETURNING id')) {
      const sess = db.user_sessions.find((x) => x.id === params[0] && x.user_id === params[1] && !x.revoked_at);
      if (!sess) return { rows: [] };
      sess.revoked_at = db.now;
      return { rows: [{ id: sess.id }] };
    }
    if (s.includes('UPDATE user_sessions SET revoked_at = NOW()') && s.includes('id <> $2')) {
      for (const sess of db.user_sessions) {
        if (sess.user_id === params[0] && sess.id !== params[1] && !sess.revoked_at) sess.revoked_at = db.now;
      }
      return { rows: [] };
    }
    if (s.includes('UPDATE user_sessions SET revoked_at = NOW() WHERE user_id = $1')) {
      for (const sess of db.user_sessions) {
        if (sess.user_id === params[0] && !sess.revoked_at) sess.revoked_at = db.now;
      }
      return { rows: [] };
    }

    // --- team_invites ---
    if (s.includes('INSERT INTO team_invites')) {
      if (db.team_invites.some((i) => i.tenant_id === params[0] && i.email === params[1] && i.status === 'pending')) {
        throw uniqueViolation();
      }
      const invite = {
        id: uuidv4(), tenant_id: params[0], email: params[1], role: params[2],
        status: 'pending', token_hash: params[3], invited_by: params[4],
        expires_at: new Date(db.now.getTime() + parseInt(params[5], 10) * 86400000),
        accepted_at: null, accepted_user_id: null, created_at: db.now
      };
      db.team_invites.push(invite);
      return { rows: [clone(invite)] };
    }
    if (s.includes('SELECT id, email, role, status, expires_at, created_at, accepted_at')) {
      return { rows: db.team_invites.filter((i) => i.tenant_id === params[0]).map(clone) };
    }
    if (s.includes("UPDATE team_invites SET status = 'revoked'")) {
      const inv = db.team_invites.find((i) => i.id === params[0] && i.tenant_id === params[1] && i.status === 'pending');
      if (!inv) return { rows: [] };
      inv.status = 'revoked';
      return { rows: [{ id: inv.id }] };
    }
    if (s.includes('FROM team_invites i JOIN tenants t')) {
      const inv = db.team_invites.find((i) =>
        i.token_hash === params[0] && i.status === 'pending' && i.expires_at > db.now);
      if (!inv) return { rows: [] };
      const t = db.tenants.find((x) => x.id === inv.tenant_id);
      return { rows: [{ id: inv.id, email: inv.email, role: inv.role, expires_at: inv.expires_at, tenant_name: t ? t.name : null }] };
    }
    if (s.includes("UPDATE team_invites SET status = 'accepted'")) {
      const inv = db.team_invites.find((i) =>
        i.token_hash === params[0] && i.status === 'pending' && i.expires_at > db.now);
      if (!inv) return { rows: [] };
      inv.status = 'accepted';
      inv.accepted_at = db.now;
      return { rows: [clone(inv)] };
    }
    if (s.includes('UPDATE team_invites SET accepted_user_id')) {
      const inv = db.team_invites.find((i) => i.id === params[1]);
      if (inv) inv.accepted_user_id = params[0];
      return { rows: [] };
    }

    throw new Error(`FakeDb: unmatched query: ${s.slice(0, 120)}`);
  }

  const pool = {
    query,
    async connect() {
      return { query, release() {} };
    }
  };
  return { db, pool };
}

function makeNotifier() {
  const sent = { emails: [], sms: [] };
  return {
    sent,
    async sendEmail(opts) { sent.emails.push(opts); return { success: true, messageId: 'fake' }; },
    async sendSMS(opts) { sent.sms.push(opts); return { success: true, messageId: 'fake' }; }
  };
}

const CONFIG = cfg({
  JWT_SECRET: 'test-secret',
  BASE_URL: 'http://localhost:3000',
  APP_URL: 'http://localhost:5173',
  BRAND_NAME: 'NetBill',
  TRIAL_DAYS: '14',
  MAX_FAILED_LOGINS: '3',
  LOCK_MINUTES: '15'
});

function makeService() {
  const { db, pool } = makeFakeDb();
  const notifier = makeNotifier();
  const audits = [];
  const service = new AuthServiceV2({
    pool,
    notifier,
    config: CONFIG,
    audit: async (actorType, actorId, action, entityType, entityId, tenantId) => {
      audits.push({ actorType, actorId, action, entityType, entityId, tenantId });
    }
  });
  return { db, pool, notifier, audits, service };
}

function fakeReq({ method = 'GET', headers = {}, body = null, ip = '10.0.0.1' } = {}) {
  return { method, headers, body, ip, get: (h) => headers[String(h).toLowerCase()] || undefined };
}

// --- Router invocation without HTTP -------------------------------------------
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

  // Router-level middleware (feature-flag gate); skip error handlers (arity 4).
  for (const layer of router.stack) {
    if (layer.route || layer.handle.length === 4) continue;
    let nextCalled = false;
    let gateErr = null;
    layer.handle(req, res, (e) => { nextCalled = true; gateErr = e; });
    if (gateErr) throw gateErr;
    if (!nextCalled) return res; // gate responded (e.g. flag disabled)
  }

  const layer = router.stack.find((l) =>
    l.route && l.route.path === routePath && l.route.methods[method.toLowerCase()]);
  if (!layer) throw new Error(`No route ${method} ${routePath}`);
  const route = layer.route;

  const stack = route.stack.filter((l) => l.handle.length < 4);
  let routeErr = null;
  await new Promise((resolve) => {
    res._resolve = resolve;
    let idx = 0;
    const step = (err) => {
      if (err) { routeErr = err; return resolve(); }
      const layer = stack[idx++];
      if (!layer) return resolve();
      try {
        const out = layer.handle(req, res, step);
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

// Fake FeatureFlags stand-in (synchronous gate).
function fakeFlags(enabled) {
  return {
    require() {
      return (req, res, nextFn) => {
        if (!enabled) return res.status(403).json({ error: "Feature 'tenant_signup' is not enabled for this tenant" });
        nextFn();
      };
    }
  };
}

// =============================================================================
(async () => {
  // --- Pure helpers -------------------------------------------------------------
  check('validatePassword rejects short', validatePassword('Ab1') !== null);
  check('validatePassword rejects no digit', validatePassword('abcdefghijk') !== null);
  check('validatePassword rejects no letter', validatePassword('1234567890') !== null);
  check('validatePassword rejects common', validatePassword('password123') !== null);
  check('validatePassword accepts strong', validatePassword('str0ng-passphrase!') === null);

  check('isDisposableEmail blocks mailinator', isDisposableEmail('x@mailinator.com') === true);
  check('isDisposableEmail allows gmail', isDisposableEmail('x@gmail.com') === false);
  check('isValidEmail rejects garbage', isValidEmail('not-an-email') === false);
  check('normalizeEmail lowercases/trims', normalizeEmail('  A@B.com ') === 'a@b.com');

  check('password hash roundtrip', verifyPassword('s3cret-pass', hashPassword('s3cret-pass')));
  check('password hash rejects wrong', !verifyPassword('wrong', hashPassword('s3cret-pass')));

  const b32 = base32Encode(Buffer.from('hello world'));
  check('base32 roundtrip', base32Decode(b32).toString() === 'hello world');

  const secret = generateTotpSecret();
  const now = Date.now();
  check('TOTP verifies current code', verifyTotp(secret, totpAt(secret, now), { timeMs: now }));
  check('TOTP verifies within drift window', verifyTotp(secret, totpAt(secret, now - 30000), { timeMs: now }));
  check('TOTP rejects far code', !verifyTotp(secret, totpAt(secret, now - 120000), { timeMs: now }));
  const curCode = totpAt(secret, now);
  const wrongCode = curCode === '000000' ? '000001' : '000000';
  check('TOTP rejects wrong code', !verifyTotp(secret, wrongCode, { timeMs: now }));
  check('TOTP rejects malformed code', !verifyTotp(secret, 'abc123', { timeMs: now }));
  check('otpauth URI well-formed', otpauthUri({ secret, email: 'a@b.c', issuer: 'NetBill' }).startsWith('otpauth://totp/NetBill:a%40b.c?secret='));

  const tok = randomToken();
  check('randomToken is 64-hex, unique', /^[0-9a-f]{64}$/.test(tok) && tok !== randomToken());
  check('hashToken stable 64-hex', hashToken(tok) === hashToken(tok) && /^[0-9a-f]{64}$/.test(hashToken(tok)));
  check('safeEqual timing-safe compare', safeEqual('abc', 'abc') && !safeEqual('abc', 'abd') && !safeEqual('abc', 'ab'));

  const cookieStrs = sessionCookies({ sessionToken: 'sess1', csrfToken: 'csrf1', maxAgeDays: 7, secure: false });
  const parsed = parseCookies({ headers: { cookie: `${SESSION_COOKIE}=sess1; ${CSRF_COOKIE}=csrf1` } });
  check('session cookie is HttpOnly + SameSite=Lax', cookieStrs[0].includes('HttpOnly') && cookieStrs[0].includes('SameSite=Lax'));
  check('csrf cookie is NOT HttpOnly (double-submit)', !cookieStrs[1].includes('HttpOnly'));
  check('parseCookies roundtrip', parsed[SESSION_COOKIE] === 'sess1' && parsed[CSRF_COOKIE] === 'csrf1');
  check('csrfOk accepts match', csrfOk({ headers: { cookie: `${CSRF_COOKIE}=c1`, [CSRF_HEADER]: 'c1' } }));
  check('csrfOk rejects mismatch', !csrfOk({ headers: { cookie: `${CSRF_COOKIE}=c1`, [CSRF_HEADER]: 'c2' } }));
  check('csrfOk rejects missing header', !csrfOk({ headers: { cookie: `${CSRF_COOKIE}=c1` } }));

  check('slugify makes url-safe subdomain', slugify('My Cool ISP!') === 'my-cool-isp');
  check('role map owner->admin, technician->operator', DASHBOARD_ROLE_MAP.owner === 'admin' && DASHBOARD_ROLE_MAP.technician === 'operator');

  // --- Realm separation ----------------------------------------------------------
  const fakeUser = { id: 'u1', email: 'owner@isp.test', role: 'owner', tenant_id: 't1' };
  const tenantTok = signTenantV2Token(fakeUser, CONFIG);
  const platformTok = jwt.sign({ id: 's1', role: 'owner' }, platformSecret(CONFIG), { audience: PLATFORM_AUD, expiresIn: '1h' });
  check('tenant v2 token verifies in tenant realm', verifyTenantV2Token(tenantTok, CONFIG).tenant_id === 't1');
  check('tenant v2 token REJECTED in platform realm', (() => { try { verifyPlatformToken(tenantTok, CONFIG); return false; } catch (_) { return true; } })());
  check('platform token REJECTED in tenant realm', (() => { try { verifyTenantV2Token(platformTok, CONFIG); return false; } catch (_) { return true; } })());
  check('platform token verifies in platform realm', verifyPlatformToken(platformTok, CONFIG).id === 's1');
  check('legacy token (no aud) rejected by v2 verifier', (() => {
    const legacy = jwt.sign({ id: 'a1', role: 'admin' }, CONFIG.jwtSecret);
    try { verifyTenantV2Token(legacy, CONFIG); return false; } catch (_) { return true; }
  })());
  const ticket = signMfaTicket('u1', CONFIG);
  check('mfa ticket verifies for its own purpose', verifyMfaTicket(ticket, CONFIG).uid === 'u1');
  check('mfa ticket rejected as tenant token', (() => { try { verifyTenantV2Token(ticket, CONFIG); return false; } catch (_) { return true; } })());
  check('platform secret differs from jwt secret', platformSecret(CONFIG) !== CONFIG.jwtSecret);

  // --- Signup ----------------------------------------------------------------------
  {
    const { db, notifier, audits, service } = makeService();
    await service.signup({
      businessName: 'Acme ISP', email: 'Owner@Acme.Test', fullName: 'Owner Person',
      password: 'str0ng-passphrase!', phone: '+1234567890', country: 'US', req: fakeReq()
    });
    check('signup creates tenant with slug subdomain', db.tenants.length === 1 && db.tenants[0].subdomain === 'acme-isp');
    check('signup sets trialing status + trial_ends_at 14d out',
      db.tenants[0].subscription_status === 'trialing' &&
      Math.abs(new Date(db.tenants[0].trial_ends_at).getTime() - (Date.now() + 14 * 86400000)) < 5000);
    check('signup creates owner user pending_verification',
      db.users.length === 1 && db.users[0].role === 'owner' && db.users[0].status === 'pending_verification');
    check('signup normalizes email to lowercase', db.users[0].email === 'owner@acme.test');
    check('signup stores bcrypt hash, not plaintext', String(db.users[0].password_hash).startsWith('$2'));
    check('signup sends verification email', notifier.sent.emails.length === 1 && notifier.sent.emails[0].templateName === 'verify_email');
    check('signup audit-logged', audits.some((a) => a.action === 'signup'));

    const rawToken = notifier.sent.emails[0].vars.verify_url.split('token=')[1];
    const emailToken = db.auth_tokens.find((t) => t.purpose === 'email_verify');
    check('email link token hashes to stored token_hash (raw never stored)', hashToken(rawToken) === emailToken.token_hash);

    check('signup rejects duplicate email (409)', await throwsStatus(
      service.signup({ businessName: 'X2', email: 'owner@acme.test', fullName: 'x', password: 'str0ng-passphrase!', req: fakeReq() }), 409));
    check('signup rejects disposable email (400)', await throwsStatus(
      service.signup({ businessName: 'X3', email: 'spam@mailinator.com', fullName: 'x', password: 'str0ng-passphrase!', req: fakeReq() }), 400));
    check('signup rejects weak password (400)', await throwsStatus(
      service.signup({ businessName: 'X4', email: 'new@acme.test', fullName: 'x', password: 'short', req: fakeReq() }), 400));

    const res2 = await service.signup({ businessName: 'Acme ISP', email: 'second@acme.test', fullName: 's', password: 'str0ng-passphrase!', req: fakeReq() });
    check('subdomain collision gets unique suffix', res2.subdomain.startsWith('acme-isp-') && db.tenants.length === 2);

    check('login blocked before email verification (403)', await throwsStatus(
      service.login({ email: 'owner@acme.test', password: 'str0ng-passphrase!', req: fakeReq() }), 403));

    await service.verifyEmail(rawToken, fakeReq());
    check('verifyEmail activates user', db.users.find((u) => u.email === 'owner@acme.test').status === 'active');
    check('verifyEmail sends owner welcome', notifier.sent.emails.some((e) => e.templateName === 'owner_welcome'));
    check('verifyEmail token cannot be reused (400)', await throwsStatus(service.verifyEmail(rawToken, fakeReq()), 400));

    // --- Login / lockout / sessions -------------------------------------------------
    const login = await service.login({ email: 'owner@acme.test', password: 'str0ng-passphrase!', req: fakeReq() });
    check('login returns session+csrf tokens', Boolean(login.sessionToken && login.csrfToken));
    check('login returns dashboard-compatible JWT (owner->admin)', verifyTenantV2Token(login.token, CONFIG).role === 'admin');
    check('login creates session row', db.user_sessions.length >= 1);
    check('login returns public user (no hash)', login.user.email === 'owner@acme.test' && !('password_hash' in login.user));

    check('wrong password -> 401', await throwsStatus(
      service.login({ email: 'owner@acme.test', password: 'wrong-password1', req: fakeReq() }), 401));
    check('unknown email -> same 401 (no enumeration)', await throwsStatus(
      service.login({ email: 'nobody@acme.test', password: 'whatever123', req: fakeReq() }), 401));
    check('failed login increments counter', db.users.find((u) => u.email === 'owner@acme.test').failed_login_count === 1);

    await throwsStatus(service.login({ email: 'owner@acme.test', password: 'wrong-password1', req: fakeReq() }), 401);
    await throwsStatus(service.login({ email: 'owner@acme.test', password: 'wrong-password1', req: fakeReq() }), 401);
    check('account locked after max failures', db.users.find((u) => u.email === 'owner@acme.test').locked_until !== null);
    check('locked account -> 423 even with correct password', await throwsStatus(
      service.login({ email: 'owner@acme.test', password: 'str0ng-passphrase!', req: fakeReq() }), 423));

    const sessAuth = await service.userBySessionToken(login.sessionToken);
    check('session token resolves to user', sessAuth && sessAuth.user.email === 'owner@acme.test');
    check('sessionId is the session row id (not user id)', sessAuth.sessionId !== sessAuth.user.id);
    check('unknown session token -> null', (await service.userBySessionToken('nope')) === null);
    const sessions = await service.listSessions(sessAuth.user);
    check('listSessions returns active sessions', sessions.length >= 1);
    await service.revokeSession(sessAuth.user, sessAuth.sessionId);
    check('revoked session no longer resolves', (await service.userBySessionToken(login.sessionToken)) === null);

    // --- Platform-side tenant suspension (platform-admin stage 3) --------------------
    // (clear the lock set by the brute-force test above so login reaches the tenant check)
    const ownerRow = db.users.find((u) => u.email === 'owner@acme.test');
    ownerRow.locked_until = null; ownerRow.failed_login_count = 0;
    const activeLogin = await service.login({ email: 'owner@acme.test', password: 'str0ng-passphrase!', req: fakeReq() });
    db.tenants[0].subscription_status = 'suspended';
    db.tenants[0].is_active = false;
    check('suspended tenant: existing session stops resolving',
      (await service.userBySessionToken(activeLogin.sessionToken)) === null);
    check('suspended tenant: login blocked (403)', await throwsStatus(
      service.login({ email: 'owner@acme.test', password: 'str0ng-passphrase!', req: fakeReq() }), 403));
    db.tenants[0].subscription_status = 'active';
    db.tenants[0].is_active = true;
    const reactivated = await service.login({ email: 'owner@acme.test', password: 'str0ng-passphrase!', req: fakeReq() });
    check('reactivated tenant: login works again', Boolean(reactivated.sessionToken));
  }

  // --- MFA + password reset -----------------------------------------------------------
  {
    const { db, notifier, service } = makeService();
    await service.signup({ businessName: 'MFA ISP', email: 'mfa@isp.test', fullName: 'M', password: 'str0ng-passphrase!', req: fakeReq() });
    await service.verifyEmail(notifier.sent.emails[0].vars.verify_url.split('token=')[1], fakeReq());

    const setup = await service.mfaSetup(db.users[0]);
    check('mfaSetup returns secret + otpauth uri', setup.secret && setup.otpauthUri.includes(setup.secret));
    check('mfaEnable rejects wrong code', await throwsStatus(
      service.mfaEnable({ ...db.users[0] }, '000000' === totpAt(setup.secret, Date.now()) ? '000001' : '000000', fakeReq()), 400));
    await service.mfaEnable({ ...db.users[0] }, totpAt(setup.secret, Date.now()), fakeReq());
    check('mfaEnable accepts valid code', db.users[0].mfa_enabled === true);

    const login1 = await service.login({ email: 'mfa@isp.test', password: 'str0ng-passphrase!', req: fakeReq() });
    check('MFA login returns challenge ticket, no session', login1.mfaRequired === true && !login1.sessionToken);
    check('wrong TOTP at login -> 401', await throwsStatus(
      service.completeMfaLogin({ loginTicket: login1.loginTicket, code: '999999' === totpAt(setup.secret, Date.now()) ? '999998' : '999999', req: fakeReq() }), 401));
    const login2 = await service.completeMfaLogin({ loginTicket: login1.loginTicket, code: totpAt(setup.secret, Date.now()), req: fakeReq() });
    check('correct TOTP completes login', Boolean(login2.sessionToken && login2.token));

    await service.forgotPassword('mfa@isp.test', fakeReq());
    const resetEmail = notifier.sent.emails.find((e) => e.templateName === 'password_reset');
    check('forgotPassword emails reset link', Boolean(resetEmail));
    const resetTok = resetEmail.vars.reset_url.split('token=')[1];
    await service.resetPassword(resetTok, 'n3w-strong-pass!', fakeReq());
    check('resetPassword revokes all sessions', db.user_sessions.every((sess) => sess.revoked_at));
    const login3 = await service.login({ email: 'mfa@isp.test', password: 'n3w-strong-pass!', req: fakeReq() });
    check('login works with new password (MFA still required)', login3.mfaRequired === true);
    check('resetPassword token cannot be reused', await throwsStatus(
      service.resetPassword(resetTok, 'an0ther-pass!', fakeReq()), 400));
    const quiet = await service.forgotPassword('unknown@isp.test', fakeReq());
    check('forgotPassword unknown email resolves silently (no enumeration)', quiet.sent === true);
  }

  // --- Phone verification ---------------------------------------------------------------
  {
    const { db, notifier, service } = makeService();
    await service.signup({ businessName: 'Phone ISP', email: 'ph@isp.test', fullName: 'P', password: 'str0ng-passphrase!', req: fakeReq() });
    await service.verifyEmail(notifier.sent.emails[0].vars.verify_url.split('token=')[1], fakeReq());
    await service.sendPhoneCode(db.users[0], '+999', fakeReq());
    check('phone code sent via SMS', notifier.sent.sms.length === 1);
    let lastErr = null;
    for (let i = 0; i < 6; i++) {
      const codeTok = db.auth_tokens.find((t) => t.purpose === 'phone_verify');
      const guess = codeTok && codeTok.attempts >= 5 ? '000000' : '000000';
      try { await service.verifyPhoneCode(db.users[0], guess); lastErr = null; } catch (e) { lastErr = e; }
      if (lastErr && lastErr.status === 429) break;
    }
    check('phone code locked after 5 wrong attempts (429)', lastErr && lastErr.status === 429);
    check('phone not verified while locked', !db.users[0].phone_verified_at);
  }

  // --- Team invites ------------------------------------------------------------------------
  {
    const { db, notifier, service } = makeService();
    await service.signup({ businessName: 'Team ISP', email: 'boss@isp.test', fullName: 'Boss', password: 'str0ng-passphrase!', req: fakeReq() });
    await service.verifyEmail(notifier.sent.emails[0].vars.verify_url.split('token=')[1], fakeReq());
    const owner = db.users[0];

    check('cannot invite another owner (400)', await throwsStatus(
      service.createInvite(owner, { email: 'tech@isp.test', role: 'owner' }, fakeReq()), 400));
    check('cannot invite existing user (409)', await throwsStatus(
      service.createInvite(owner, { email: 'boss@isp.test', role: 'support' }, fakeReq()), 409));

    await service.createInvite(owner, { email: 'tech@isp.test', role: 'technician' }, fakeReq());
    check('invite email sent', notifier.sent.emails.some((e) => e.templateName === 'team_invite'));
    check('duplicate pending invite rejected (409)', await throwsStatus(
      service.createInvite(owner, { email: 'tech@isp.test', role: 'support' }, fakeReq()), 409));

    const inviteEmail = notifier.sent.emails.find((e) => e.templateName === 'team_invite');
    const inviteTok = inviteEmail.vars.invite_url.split('token=')[1];
    const info = await service.inviteInfo(inviteTok);
    check('inviteInfo reveals tenant + role only', info.role === 'technician' && info.tenantName === 'Team ISP');

    const accepted = await service.acceptInvite({ token: inviteTok, fullName: 'Tech Person', password: 'str0ng-passphrase!', req: fakeReq() });
    check('acceptInvite creates active user with invited role',
      db.users.some((u) => u.email === 'tech@isp.test' && u.role === 'technician' && u.status === 'active'));
    check('acceptInvite auto-logs-in (session token)', Boolean(accepted.sessionToken));
    check('accepted invite marked in db', db.team_invites[0].status === 'accepted');
    check('accepted user JWT maps technician->operator for the dashboard',
      verifyTenantV2Token(accepted.token, CONFIG).role === 'operator');

    check('invite token cannot be reused (404)', await throwsStatus(
      service.acceptInvite({ token: inviteTok, fullName: 'X Y', password: 'str0ng-passphrase!', req: fakeReq() }), 404));

    await service.createInvite(owner, { email: 'acct@isp.test', role: 'accountant' }, fakeReq());
    const invites = await service.listInvites(owner.tenant_id);
    const pending = invites.find((i) => i.email === 'acct@isp.test');
    await service.revokeInvite(owner, pending.id, fakeReq());
    const acctEmail = notifier.sent.emails.filter((e) => e.templateName === 'team_invite').pop();
    check('revoked invite cannot be accepted (404)', await throwsStatus(
      service.acceptInvite({ token: acctEmail.vars.invite_url.split('token=')[1], fullName: 'A B', password: 'str0ng-passphrase!', req: fakeReq() }), 404));
  }

  // --- Router-level: flag gate, session auth, CSRF, role guards ------------------------------
  {
    const { db, notifier, service } = makeService();
    await service.signup({ businessName: 'Route ISP', email: 'route@isp.test', fullName: 'R', password: 'str0ng-passphrase!', req: fakeReq() });
    await service.verifyEmail(notifier.sent.emails[0].vars.verify_url.split('token=')[1], fakeReq());
    const login = await service.login({ email: 'route@isp.test', password: 'str0ng-passphrase!', req: fakeReq() });

    const darkRouter = createAuthV2Router({ authService: service, featureFlags: fakeFlags(false), config: CONFIG });
    const darkRes = await callRouter(darkRouter, 'POST', '/login', fakeReq({ body: { email: 'route@isp.test', password: 'str0ng-passphrase!' } }));
    check('flag disabled -> 403 on all v2 routes', darkRes.statusCode === 403 && /not enabled/.test(darkRes.body.error));

    const router = createAuthV2Router({ authService: service, featureFlags: fakeFlags(true), config: CONFIG });

    const noAuth = await callRouter(router, 'GET', '/me', fakeReq());
    check('GET /me without cookie -> 401', noAuth.statusCode === 401);

    const cookie = `${SESSION_COOKIE}=${login.sessionToken}; ${CSRF_COOKIE}=${login.csrfToken}`;
    const me = await callRouter(router, 'GET', '/me', fakeReq({ headers: { cookie } }));
    check('GET /me with cookie -> 200 + user + tenant',
      me.statusCode === 200 && me.body.user.email === 'route@isp.test' && me.body.tenant.subdomain === 'route-isp');
    check('GET /me mints fresh dashboard JWT', verifyTenantV2Token(me.body.token, CONFIG).tenant_id === db.users[0].tenant_id);

    const postNoCsrf = await callRouter(router, 'POST', '/invites', fakeReq({ headers: { cookie }, body: { email: 'x@y.test', role: 'support' } }));
    check('POST without CSRF header -> 403', postNoCsrf.statusCode === 403 && /CSRF/.test(postNoCsrf.body.error));

    const postCsrf = await callRouter(router, 'POST', '/invites', fakeReq({ headers: { cookie, [CSRF_HEADER]: login.csrfToken }, body: { email: 'dev@route.test', role: 'support' } }));
    check('POST with matching CSRF header -> 201', postCsrf.statusCode === 201);

    const wrongCsrf = await callRouter(router, 'POST', '/invites', fakeReq({ headers: { cookie, [CSRF_HEADER]: 'wrong' }, body: { email: 'z@y.test', role: 'support' } }));
    check('POST with mismatched CSRF header -> 403', wrongCsrf.statusCode === 403);

    // role guard: support user cannot manage invites (owner-only)
    await service.createInvite(db.users[0], { email: 'sup@route.test', role: 'support' }, fakeReq());
    const supTok = notifier.sent.emails.filter((e) => e.templateName === 'team_invite').pop().vars.invite_url.split('token=')[1];
    const supLogin = await service.acceptInvite({ token: supTok, fullName: 'Sup Port', password: 'str0ng-passphrase!', req: fakeReq() });
    const supCookie = `${SESSION_COOKIE}=${supLogin.sessionToken}; ${CSRF_COOKIE}=${supLogin.csrfToken}`;
    const forbidden = await callRouter(router, 'GET', '/invites', fakeReq({ headers: { cookie: supCookie } }));
    check('non-owner blocked from invite management (403)', forbidden.statusCode === 403);
    const allowed = await callRouter(router, 'GET', '/invites', fakeReq({ headers: { cookie } }));
    check('owner can list invites', allowed.statusCode === 200 && allowed.body.invites.length >= 2);

    const loginRes = await callRouter(router, 'POST', '/login', fakeReq({ body: { email: 'route@isp.test', password: 'str0ng-passphrase!' } }));
    check('POST /login sets Set-Cookie', loginRes.statusCode === 200 && Boolean(loginRes.headers['Set-Cookie']));
    check('POST /login returns csrfToken in body for the SPA', typeof loginRes.body.csrfToken === 'string');

    const logoutRes = await callRouter(router, 'POST', '/logout', fakeReq({ headers: { cookie } }));
    check('POST /logout ok', logoutRes.statusCode === 200);
    check('logout revoked the session', (await service.userBySessionToken(login.sessionToken)) === null);
  }

  console.log(failures === 0 ? '\n✅ auth-v2: all tests passed' : `\n❌ auth-v2: ${failures} test(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((err) => {
  console.error('❌ auth-v2 test crashed:', err);
  process.exit(1);
});
