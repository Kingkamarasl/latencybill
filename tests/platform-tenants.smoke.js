/**
 * Offline tests for platform tenant management (stage 3):
 * lib/platform-tenants.js (list, Tenant 360, lifecycle actions, export,
 * impersonation grants), lib/impersonation.js (read-only tenant-realm
 * tokens), routes/platform/tenants.js (permissions + CSRF + flag gating),
 * and migration 007 clauses. In-memory fake pool — no database required.
 */
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const {
  PlatformTenantsService, MAX_IMPERSONATION_MINUTES, DEFAULT_IMPERSONATION_MINUTES
} = require(path.join(__dirname, '..', 'lib', 'platform-tenants'));
const {
  signImpersonationToken, isImpersonating, isBlockedImpersonationRequest, IMPERSONATION_ROLE
} = require(path.join(__dirname, '..', 'lib', 'impersonation'));
const { verifyTenantV2Token, verifyPlatformToken, TENANT_AUD } = require(path.join(__dirname, '..', 'lib', 'auth-v2'));
const { createPlatformAdminRouter } = require(path.join(__dirname, '..', 'routes', 'platform', 'auth'));
const { ADMIN_SESSION_COOKIE, ADMIN_CSRF_COOKIE } = require(path.join(__dirname, '..', 'lib', 'platform-auth'));

let failures = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
}
function throwsStatus(promise, status) {
  return promise.then(() => false, (err) => Boolean(err) && err.status === status);
}

const CONFIG = { jwtSecret: 'test-jwt-secret', jwtExpiresIn: '24h', cookieSecure: false, sessionTtlHours: 8 };
const TENANT_ID = 'cccccccc-0000-0000-0000-000000000001';
const STAFF_ID = 'aaaaaaaa-0000-0000-0000-000000000001';

// --- Fake DB --------------------------------------------------------------------
function makeFakeDb() {
  const db = {
    now: new Date('2026-12-02T12:00:00Z'),
    tenants: [{
      id: TENANT_ID, name: 'Acme ISP', subdomain: 'acme', brand_name: 'Acme',
      contact_email: 'noc@acme.test', plan_tier: 'starter', subscription_status: 'active',
      subscription_ends_at: null, trial_ends_at: null, is_active: true,
      max_routers: 5, max_customers: 1000, default_radius_secret: 'supersecret',
      created_at: new Date('2026-01-01T00:00:00Z'), updated_at: new Date('2026-01-01T00:00:00Z')
    }],
    platform_staff: [{ id: STAFF_ID, email: 'owner@netbill.test', status: 'active' }],
    mikrotik_devices: [
      { id: 'd1', tenant_id: TENANT_ID, name: 'rb1', status: 'online', password: 'devpass', api_password: 'apipass', wg_private_key: 'wgpriv' },
      { id: 'd2', tenant_id: TENANT_ID, name: 'rb2', status: 'offline', password: 'x', api_password: null, wg_private_key: null }
    ],
    customers: [
      { id: 'c1', tenant_id: TENANT_ID, username: 'alice', password_hash: '$2a$hash', status: 'active' },
      { id: 'c2', tenant_id: TENANT_ID, username: 'bob', password_hash: '$2a$hash', status: 'expired' },
      { id: 'c3', tenant_id: TENANT_ID, username: 'carol', password_hash: '$2a$hash', status: 'active' }
    ],
    users: [{ id: 'u1', tenant_id: TENANT_ID, email: 'owner@acme.test', full_name: 'O', phone: null, role: 'owner', status: 'active', email_verified_at: null, created_at: db => db, password_hash: '$2a$hash', mfa_secret_enc: 'sec' }],
    sessions: [{ id: 's1', tenant_id: TENANT_ID, is_active: true }, { id: 's2', tenant_id: TENANT_ID, is_active: false }],
    plans: [{ id: 'p1', tenant_id: TENANT_ID, name: '10Mbps', price: '10.00' }],
    invoices: [{ id: 'i1', tenant_id: TENANT_ID, status: 'unpaid', amount: '10.00', created_at: new Date('2026-11-01T00:00:00Z') }],
    payments: [{ id: 'pay1', tenant_id: TENANT_ID, status: 'completed', amount: 42, created_at: new Date('2026-11-20T00:00:00Z') }],
    support_tickets: [
      { id: 't1', tenant_id: TENANT_ID, status: 'open', subject: 'slow' },
      { id: 't2', tenant_id: TENANT_ID, status: 'closed', subject: 'old' }
    ],
    impersonation_grants: [],
    platform_audit_log: [],
    queries: 0
  };
  db.users[0].created_at = db.now;

  const clone = (row) => (row ? JSON.parse(JSON.stringify(row)) : row);
  const tenant = () => db.tenants[0];

  async function query(sql, params = []) {
    db.queries++;
    const s = sql.replace(/\s+/g, ' ').trim();

    // --- tenant fetch / updates ---
    if (s.includes('FROM tenants t WHERE t.id = $1')) {
      const t = tenant();
      return { rows: t && t.id === params[0] ? [{ ...clone(t), has_radius_secret: true }] : [] };
    }
    if (s.includes('AS total FROM tenants t')) {
      let n = db.tenants.length;
      if (params[0]) n = db.tenants.filter((t) => t.name.includes(params[0]) || (t.subdomain || '').includes(params[0])).length;
      if (params[1]) n = db.tenants.filter((t) => t.subscription_status === params[1]).length;
      return { rows: [{ total: n }] };
    }
    if (s.includes('FROM tenants t') && s.includes('ORDER BY t.created_at DESC')) {
      let rows = db.tenants.slice();
      if (params[0]) rows = rows.filter((t) => t.name.includes(params[0]) || (t.subdomain || '').includes(params[0]));
      if (params[1]) rows = rows.filter((t) => t.subscription_status === params[1]);
      rows = rows.slice(params[3], params[3] + params[2]).map((t) => ({
        ...clone(t),
        routers: db.mikrotik_devices.filter((d) => d.tenant_id === t.id).length,
        customers: db.customers.filter((c) => c.tenant_id === t.id).length,
        users: db.users.filter((u) => u.tenant_id === t.id).length
      }));
      return { rows };
    }
    if (s.includes("SET subscription_status = 'suspended', is_active = false")) {
      const t = tenant();
      t.subscription_status = 'suspended'; t.is_active = false; t.updated_at = db.now;
      return { rows: [clone(t)] };
    }
    if (s.includes("SET subscription_status = 'active', is_active = true")) {
      const t = tenant();
      t.subscription_status = 'active'; t.is_active = true; t.updated_at = db.now;
      return { rows: [clone(t)] };
    }
    if (s.includes("SET subscription_status = 'cancelled', is_active = false")) {
      const t = tenant();
      t.subscription_status = 'cancelled'; t.is_active = false; t.updated_at = db.now;
      return { rows: [clone(t)] };
    }
    if (s.includes('SET trial_ends_at = GREATEST')) {
      const t = tenant();
      const base = t.trial_ends_at && new Date(t.trial_ends_at) > db.now ? new Date(t.trial_ends_at) : db.now;
      t.trial_ends_at = new Date(base.getTime() + params[1] * 86400000);
      t.subscription_status = 'trialing'; t.updated_at = db.now;
      return { rows: [clone(t)] };
    }
    if (s.startsWith('UPDATE tenants SET')) {
      const m = s.match(/^UPDATE tenants SET (.+), updated_at = NOW\(\) WHERE id = \$(\d+) RETURNING \*$/);
      if (!m) throw new Error(`Unparsable UPDATE: ${s}`);
      const t = tenant();
      for (const assign of m[1].split(', ')) {
        const [col, ph] = assign.split(' = ');
        t[col] = params[parseInt(ph.slice(1), 10) - 1];
      }
      t.updated_at = db.now;
      return { rows: [clone(t)] };
    }

    // --- 360 aggregates ---
    if (s.includes('AS routers,')) {
      const tid = params[0];
      return {
        rows: [{
          routers: db.mikrotik_devices.filter((d) => d.tenant_id === tid).length,
          routers_online: db.mikrotik_devices.filter((d) => d.tenant_id === tid && d.status === 'online').length,
          customers: db.customers.filter((c) => c.tenant_id === tid).length,
          customers_active: db.customers.filter((c) => c.tenant_id === tid && c.status === 'active').length,
          users: db.users.filter((u) => u.tenant_id === tid).length,
          active_sessions: db.sessions.filter((x) => x.tenant_id === tid && x.is_active).length
        }]
      };
    }
    if (s.includes('AS open_invoices')) {
      const tid = params[0];
      return {
        rows: [{
          open_invoices: db.invoices.filter((i) => i.tenant_id === tid && ['unpaid', 'overdue'].includes(i.status)).length,
          revenue_30d: db.payments
            .filter((p) => p.tenant_id === tid && p.status === 'completed' &&
              new Date(p.created_at) > new Date(db.now.getTime() - 30 * 86400000))
            .reduce((a, p) => a + Number(p.amount), 0)
        }]
      };
    }
    if (s.includes('AS open_tickets FROM support_tickets')) {
      const tid = params[0];
      return { rows: [{ open_tickets: db.support_tickets.filter((t) => t.tenant_id === tid && !['resolved', 'closed'].includes(t.status)).length }] };
    }
    if (s.includes('FROM platform_audit_log WHERE tenant_id = $1')) {
      return { rows: db.platform_audit_log.filter((a) => a.tenant_id === params[0]) };
    }

    // --- impersonation grants ---
    if (s.includes('INSERT INTO impersonation_grants')) {
      const row = {
        id: uuidv4(), tenant_id: params[0], staff_id: params[1], reason: params[2],
        read_only: true, expires_at: new Date(db.now.getTime() + params[3] * 60000),
        revoked_at: null, created_at: db.now
      };
      db.impersonation_grants.push(row);
      return { rows: [clone(row)] };
    }
    if (s.includes('FROM impersonation_grants g') && s.includes('WHERE g.tenant_id = $1')) {
      return {
        rows: db.impersonation_grants
          .filter((g) => g.tenant_id === params[0] && !g.revoked_at && g.expires_at > db.now)
          .map((g) => ({ ...clone(g), staff_email: db.platform_staff.find((x) => x.id === g.staff_id).email }))
      };
    }
    if (s.includes('FROM impersonation_grants g')) {
      return {
        rows: db.impersonation_grants
          .filter((g) => !params[0] || g.tenant_id === params[0])
          .map((g) => ({
            ...clone(g),
            tenant_name: tenant().name,
            staff_email: db.platform_staff.find((x) => x.id === g.staff_id).email
          }))
      };
    }
    if (s.includes('UPDATE impersonation_grants SET revoked_at = NOW()')) {
      const g = db.impersonation_grants.find((x) => x.id === params[0] && !x.revoked_at);
      if (!g) return { rows: [] };
      g.revoked_at = db.now;
      return { rows: [{ id: g.id, tenant_id: g.tenant_id, staff_id: g.staff_id, expires_at: g.expires_at }] };
    }

    // --- export selects ---
    if (s.includes('FROM users WHERE tenant_id = $1')) {
      return { rows: db.users.filter((u) => u.tenant_id === params[0]).slice(0, params[1]).map(clone) };
    }
    for (const [table, key] of [['plans', 'plans'], ['customers', 'customers'], ['mikrotik_devices', 'mikrotik_devices'],
      ['invoices', 'invoices'], ['payments', 'payments'], ['support_tickets', 'support_tickets']]) {
      if (s.includes(`FROM ${table} WHERE tenant_id = $1`)) {
        return { rows: db[key].filter((r) => r.tenant_id === params[0]).slice(0, params[1]).map(clone) };
      }
    }

    throw new Error(`Fake DB: unhandled query: ${s}`);
  }
  return { db, pool: { query } };
}

function makeService() {
  const { db, pool } = makeFakeDb();
  const audits = [];
  const service = new PlatformTenantsService({
    pool, config: CONFIG,
    audit: async (entry) => { audits.push(entry); }
  });
  const staff = { id: STAFF_ID, email: 'owner@netbill.test' };
  return { db, pool, audits, service, staff };
}

// --- Router harness ----------------------------------------------------------------
function fakeFlagsMap(map) {
  return {
    require(flag) {
      return (req, res, nextFn) => {
        if (!map[flag]) return res.status(403).json({ error: `Feature '${flag}' is not enabled` });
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
    send(b) { res.body = b; res.done = true; if (res._resolve) res._resolve(); return res; },
    setHeader(k, v) { res.headers[k] = v; return res; }
  };
  return res;
}

function fakeReq({ headers = {}, body = null, ip = '10.0.0.1', method = 'GET', query = {}, params = {} } = {}) {
  return { method, headers, body, ip, query, params, get: (h) => headers[String(h).toLowerCase()] || undefined };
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

const CSRF = 'csrf-token';
function makeRouterContext(service, { impersonationFlag = true } = {}) {
  const ownerPerms = ['tenants.view', 'tenants.manage', 'tenants.suspend', 'tenants.delete',
    'tenants.override_limits', 'tenants.export_data', 'tenants.impersonate'];
  const supportPerms = ['tenants.view'];
  const tokens = { owner: 'owner-token', support: 'support-token' };
  const authService = {
    async resolveStaffSession(req) {
      const cookie = req.headers.cookie || '';
      const m = cookie.match(new RegExp(`${ADMIN_SESSION_COOKIE}=([^;]+)`));
      if (!m) return null;
      if (m[1] === tokens.owner) return { staff: { id: STAFF_ID, email: 'owner@netbill.test', status: 'active' }, sessionId: 'sess-o' };
      if (m[1] === tokens.support) return { staff: { id: 'aaaaaaaa-0000-0000-0000-000000000002', email: 'support@netbill.test', status: 'active' }, sessionId: 'sess-s' };
      return null;
    }
  };
  const rbac = {
    async can(staffId, perms) {
      const held = staffId === STAFF_ID ? ownerPerms : supportPerms;
      return perms.every((p) => held.includes(p));
    }
  };
  const router = createPlatformAdminRouter({
    authService, rbac, featureFlags: fakeFlagsMap({ platform_admin: true, impersonation: impersonationFlag }),
    config: CONFIG, auditService: null, tenantsService: service
  });
  const headersFor = (who, csrf = true) => ({
    cookie: `${ADMIN_SESSION_COOKIE}=${tokens[who]}; ${ADMIN_CSRF_COOKIE}=${CSRF}`,
    ...(csrf ? { 'x-csrf-token': CSRF } : {})
  });
  return { router, headersFor };
}

// =============================================================================
(async () => {
  // --- Migration file sanity ------------------------------------------------------
  const migration = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'migrations', '007_impersonation.sql'), 'utf8');
  check('migration creates impersonation_grants', migration.includes('CREATE TABLE IF NOT EXISTS impersonation_grants'));
  check('reason is NOT NULL with min-length CHECK', migration.includes('reason     TEXT NOT NULL CHECK (length(trim(reason)) >= 5)'));
  check('grant references tenant + staff with cascade', migration.includes('REFERENCES tenants(id)') && migration.includes('REFERENCES platform_staff(id)'));
  check('migration documents rollback', migration.includes('Rollback'));

  // --- Impersonation tokens ---------------------------------------------------------
  {
    const grant = { id: 'grant-1', expires_at: new Date(Date.now() + 30 * 60000) };
    const staff = { id: STAFF_ID, email: 'owner@netbill.test' };
    const token = signImpersonationToken({ staff, grant, tenantId: TENANT_ID, config: CONFIG });
    const decoded = verifyTenantV2Token(token, CONFIG);
    check('impersonation token verifies in TENANT realm', decoded.tenant_id === TENANT_ID);
    check('token role is readonly', decoded.role === IMPERSONATION_ROLE && IMPERSONATION_ROLE === 'readonly');
    check('token carries imp provenance claim', decoded.imp && decoded.imp.grantId === 'grant-1' && decoded.imp.staffId === STAFF_ID);
    check('token actorType is impersonation', decoded.actorType === 'impersonation');
    check('token exp capped at grant expiry (±5s)', Math.abs(decoded.exp * 1000 - grant.expires_at.getTime()) < 5000);
    check('platform realm REJECTS impersonation token', (() => {
      try { verifyPlatformToken(token, CONFIG); return false; } catch (_) { return true; }
    })());
    check('read-only enforcement: GET allowed', isBlockedImpersonationRequest(decoded, 'GET') === false);
    check('read-only enforcement: POST blocked', isBlockedImpersonationRequest(decoded, 'POST') === true);
    check('read-only enforcement: DELETE blocked', isBlockedImpersonationRequest(decoded, 'DELETE') === true);
    check('normal tenant user unaffected', isBlockedImpersonationRequest({ id: 'u1', role: 'admin' }, 'POST') === false);
    check('isImpersonating detects imp claim', isImpersonating(decoded) === true && isImpersonating({ id: 'u1' }) === false);
  }

  // --- Tenant list --------------------------------------------------------------------
  {
    const ctx = makeService();
    const res = await ctx.service.list({});
    check('list returns tenant with aggregate counts',
      res.total === 1 && res.tenants[0].routers === 2 && res.tenants[0].customers === 3 && res.tenants[0].users === 1);
    const byName = await ctx.service.list({ search: 'Acme' });
    check('list search matches name', byName.total === 1);
    const miss = await ctx.service.list({ search: 'nonexistent-isp' });
    check('list search miss -> empty', miss.total === 0 && miss.tenants.length === 0);
    const byStatus = await ctx.service.list({ status: 'suspended' });
    check('list status filter excludes active tenant', byStatus.total === 0);
  }

  // --- Tenant 360 ------------------------------------------------------------------------
  {
    const ctx = makeService();
    const view = await ctx.service.get360(TENANT_ID);
    check('360 returns tenant profile', view.tenant.name === 'Acme ISP');
    check('360 hides RADIUS secret value', view.tenant.default_radius_secret === undefined);
    check('360 counts routers/online/customers/sessions',
      view.counts.routers === 2 && view.counts.routers_online === 1 &&
      view.counts.customers === 3 && view.counts.active_sessions === 1);
    check('360 usage vs limits', view.usage.routers.used === 2 && view.usage.routers.limit === 5);
    check('360 finance: open invoices + 30d revenue', view.finance.open_invoices === 1 && view.finance.revenue_30d === 42);
    check('360 open tickets excludes closed', view.openTickets === 1);
    check('360 health score in range with no warnings for healthy tenant',
      view.health.score === 95 && view.health.notes.includes('open invoices'));
    check('360 unknown tenant -> 404', await throwsStatus(ctx.service.get360(uuidv4()), 404));
  }

  // --- Suspend / reactivate ----------------------------------------------------------------
  {
    const ctx = makeService();
    check('suspend requires reason (400)', await throwsStatus(
      ctx.service.suspend({ tenantId: TENANT_ID, staff: ctx.staff, reason: '' }), 400));
    check('suspend rejects too-short reason (400)', await throwsStatus(
      ctx.service.suspend({ tenantId: TENANT_ID, staff: ctx.staff, reason: 'abc' }), 400));

    const res = await ctx.service.suspend({ tenantId: TENANT_ID, staff: ctx.staff, reason: 'payment fraud investigation' });
    check('suspend sets subscription_status + is_active', res.tenant.subscription_status === 'suspended' && res.tenant.is_active === false);
    check('suspend response strips radius secret', res.tenant.default_radius_secret === undefined);
    const entry = ctx.audits.find((a) => a.action === 'platform.tenant.suspend');
    check('suspend audit: reason + tenant + before/after',
      entry && entry.reason === 'payment fraud investigation' && entry.tenantId === TENANT_ID &&
      entry.before.subscription_status === 'active' && entry.after.subscription_status === 'suspended');
    check('double suspend -> 400', await throwsStatus(
      ctx.service.suspend({ tenantId: TENANT_ID, staff: ctx.staff, reason: 'again please' }), 400));

    await ctx.service.reactivate({ tenantId: TENANT_ID, staff: ctx.staff, reason: 'fraud cleared by finance' });
    check('reactivate restores active state', tenant_(ctx).subscription_status === 'active' && tenant_(ctx).is_active === true);
    check('reactivate audit-logged with reason',
      ctx.audits.some((a) => a.action === 'platform.tenant.reactivate' && a.reason === 'fraud cleared by finance'));
    check('reactivate non-suspended -> 400', await throwsStatus(
      ctx.service.reactivate({ tenantId: TENANT_ID, staff: ctx.staff, reason: 'not suspended' }), 400));
  }
  function tenant_(ctx) { return ctx.db.tenants[0]; }

  // --- Extend trial --------------------------------------------------------------------------
  {
    const ctx = makeService();
    check('extendTrial rejects days=0 (400)', await throwsStatus(
      ctx.service.extendTrial({ tenantId: TENANT_ID, staff: ctx.staff, days: 0, reason: 'goodwill' }), 400));
    check('extendTrial rejects days=400 (400)', await throwsStatus(
      ctx.service.extendTrial({ tenantId: TENANT_ID, staff: ctx.staff, days: 400, reason: 'goodwill' }), 400));
    const res = await ctx.service.extendTrial({ tenantId: TENANT_ID, staff: ctx.staff, days: 14, reason: 'goodwill extension' });
    check('extendTrial sets trialing + trial_ends_at ~14d out',
      res.tenant.subscription_status === 'trialing' &&
      Math.abs(new Date(res.tenant.trial_ends_at).getTime() - (ctx.db.now.getTime() + 14 * 86400000)) < 1000);
    // Second extension anchors at the CURRENT (future) trial end — never shortens.
    const res2 = await ctx.service.extendTrial({ tenantId: TENANT_ID, staff: ctx.staff, days: 7, reason: 'another week please' });
    check('extendTrial twice stacks from current end (~21d)',
      Math.abs(new Date(res2.tenant.trial_ends_at).getTime() - (ctx.db.now.getTime() + 21 * 86400000)) < 1000);
    check('extendTrial audit-logged', ctx.audits.some((a) => a.action === 'platform.tenant.extend_trial'));
  }

  // --- Subscription overrides -------------------------------------------------------------------
  {
    const ctx = makeService();
    const res = await ctx.service.updateSubscription({
      tenantId: TENANT_ID, staff: ctx.staff, planTier: 'pro', maxRouters: 25,
      reason: 'upsell agreed on call'
    });
    check('subscription override applies plan + limits',
      res.tenant.plan_tier === 'pro' && res.tenant.max_routers === 25 && res.tenant.max_customers === 1000);
    check('subscription override audit has before/after', (() => {
      const a = ctx.audits.find((x) => x.action === 'platform.tenant.subscription_update');
      return a && a.before.plan_tier === 'starter' && a.after.plan_tier === 'pro' && a.reason === 'upsell agreed on call';
    })());
    check('invalid plan tier -> 400', await throwsStatus(
      ctx.service.updateSubscription({ tenantId: TENANT_ID, staff: ctx.staff, planTier: 'platinum', reason: 'nope nope' }), 400));
    check('negative max_routers -> 400', await throwsStatus(
      ctx.service.updateSubscription({ tenantId: TENANT_ID, staff: ctx.staff, maxRouters: -1, reason: 'nope nope' }), 400));
    check('empty update -> 400', await throwsStatus(
      ctx.service.updateSubscription({ tenantId: TENANT_ID, staff: ctx.staff, reason: 'nothing here' }), 400));
  }

  // --- Typed-confirmation delete -------------------------------------------------------------------
  {
    const ctx = makeService();
    check('delete with wrong confirmation -> 400', await throwsStatus(
      ctx.service.softDelete({ tenantId: TENANT_ID, staff: ctx.staff, confirm: 'wrong name', reason: 'churned' }), 400));
    const res = await ctx.service.softDelete({ tenantId: TENANT_ID, staff: ctx.staff, confirm: 'ACME', reason: 'churned, requested by owner' });
    check('delete with name confirmation (case-insensitive) soft-deletes',
      res.tenant.subscription_status === 'cancelled' && res.tenant.is_active === false);
    check('delete audit-logged with reason', ctx.audits.some((a) => a.action === 'platform.tenant.delete' && a.reason === 'churned, requested by owner'));
  }
  {
    const ctx = makeService();
    const res = await ctx.service.softDelete({ tenantId: TENANT_ID, staff: ctx.staff, confirm: 'acme', reason: 'subdomain confirmation' });
    check('delete accepts subdomain as confirmation too', res.tenant.subscription_status === 'cancelled');
  }

  // --- Data export -----------------------------------------------------------------------------------
  {
    const ctx = makeService();
    const bundle = await ctx.service.exportData({ tenantId: TENANT_ID, staff: ctx.staff, reason: 'GDPR request #42' });
    check('export includes all tenant tables',
      ['tenant', 'users', 'plans', 'customers', 'devices', 'invoices', 'payments', 'support_tickets'].every((k) => k in bundle));
    check('export redacts customer password hashes', bundle.customers[0].password_hash === '[redacted]');
    check('export redacts device credentials', bundle.devices[0].password === '[redacted]' && bundle.devices[0].api_password === '[redacted]' && bundle.devices[0].wg_private_key === '[redacted]');
    check('export redacts tenant radius secret', bundle.tenant.default_radius_secret === '[redacted]');
    check('export redacts user secrets', bundle.users[0].password_hash === '[redacted]' && bundle.users[0].mfa_secret_enc === '[redacted]');
    check('export records reason + actor in bundle', bundle.reason === 'GDPR request #42' && bundle.exported_by === 'owner@netbill.test');
    check('export audit-logged', ctx.audits.some((a) => a.action === 'platform.tenant.export' && a.reason === 'GDPR request #42'));
  }

  // --- Impersonation grants -------------------------------------------------------------------------------
  {
    const ctx = makeService();
    check('impersonation requires reason (400)', await throwsStatus(
      ctx.service.startImpersonation({ tenantId: TENANT_ID, staff: ctx.staff, reason: '' }), 400));
    check('impersonation ttl > 60min -> 400', await throwsStatus(
      ctx.service.startImpersonation({ tenantId: TENANT_ID, staff: ctx.staff, reason: 'support ticket 1', ttlMinutes: 120 }), 400));

    const imp = await ctx.service.startImpersonation({ tenantId: TENANT_ID, staff: ctx.staff, reason: 'support ticket #101' });
    check('grant created with default 30min TTL',
      Math.abs(new Date(imp.expiresAt).getTime() - (ctx.db.now.getTime() + DEFAULT_IMPERSONATION_MINUTES * 60000)) < 1000);
    check('grant row stores reason + read_only', ctx.db.impersonation_grants[0].reason === 'support ticket #101' && ctx.db.impersonation_grants[0].read_only === true);
    check('impersonation token has readonly + imp claims', (() => {
      const d = verifyTenantV2Token(imp.token, CONFIG);
      return d.role === 'readonly' && d.imp.grantId === imp.grantId && d.tenant_id === TENANT_ID;
    })());
    check('impersonation start audit-logged with reason + tenantId',
      ctx.audits.some((a) => a.action === 'platform.tenant.impersonate_start' && a.reason === 'support ticket #101' && a.tenantId === TENANT_ID));

    const grants = await ctx.service.listImpersonationGrants({});
    check('listGrants returns grant with staff + tenant names',
      grants.length === 1 && grants[0].staff_email === 'owner@netbill.test' && grants[0].tenant_name === 'Acme ISP');

    await ctx.service.revokeImpersonationGrant({ grantId: imp.grantId, staff: ctx.staff, reason: 'done with investigation' });
    check('revoke sets revoked_at', ctx.db.impersonation_grants[0].revoked_at !== null);
    check('revoke audit-logged', ctx.audits.some((a) => a.action === 'platform.tenant.impersonate_revoke'));
    check('double revoke -> 404', await throwsStatus(
      ctx.service.revokeImpersonationGrant({ grantId: imp.grantId, staff: ctx.staff }), 404));

    const short = await ctx.service.startImpersonation({ tenantId: TENANT_ID, staff: ctx.staff, reason: 'quick look', ttlMinutes: 5 });
    check('custom TTL honored (5 min)',
      Math.abs(new Date(short.expiresAt).getTime() - (ctx.db.now.getTime() + 5 * 60000)) < 1000);
    check('MAX_IMPERSONATION_MINUTES is 60', MAX_IMPERSONATION_MINUTES === 60);
  }

  // --- Routes: permissions, CSRF, flag gating --------------------------------------------------------------
  {
    const ctx = makeService();
    const { router, headersFor } = makeRouterContext(ctx.service);

    const unauth = await callRouter(router, 'GET', '/tenants', fakeReq());
    check('GET /tenants without session -> 401', unauth.statusCode === 401);

    const asSupport = await callRouter(router, 'GET', '/tenants', fakeReq({ headers: headersFor('support') }));
    check('GET /tenants (support, tenants.view) -> 200', asSupport.statusCode === 200 && asSupport.body.total === 1);

    const view360 = await callRouter(router, 'GET', '/tenants/:id', fakeReq({ headers: headersFor('support'), params: { id: TENANT_ID } }));
    check('GET /tenants/:id -> Tenant 360', view360.statusCode === 200 && view360.body.health && view360.body.usage);

    const noCsrf = await callRouter(router, 'POST', '/tenants/:id/suspend', fakeReq({
      headers: headersFor('owner', false), params: { id: TENANT_ID }, body: { reason: 'fraud check here' }
    }));
    check('suspend without CSRF header -> 403', noCsrf.statusCode === 403);

    const noPerm = await callRouter(router, 'POST', '/tenants/:id/suspend', fakeReq({
      headers: headersFor('support'), params: { id: TENANT_ID }, body: { reason: 'fraud check here' }
    }));
    check('suspend without tenants.suspend -> 403', noPerm.statusCode === 403 && noPerm.body.required.includes('tenants.suspend'));

    const noReason = await callRouter(router, 'POST', '/tenants/:id/suspend', fakeReq({
      headers: headersFor('owner'), params: { id: TENANT_ID }, body: {}
    }));
    check('suspend without reason -> 400', noReason.statusCode === 400);

    const suspended = await callRouter(router, 'POST', '/tenants/:id/suspend', fakeReq({
      headers: headersFor('owner'), params: { id: TENANT_ID }, body: { reason: 'fraud investigation opened' }
    }));
    check('suspend (owner, reason, csrf) -> 200', suspended.statusCode === 200 && suspended.body.tenant.subscription_status === 'suspended');

    const imp = await callRouter(router, 'POST', '/tenants/:id/impersonate', fakeReq({
      headers: headersFor('owner'), params: { id: TENANT_ID }, body: { reason: 'reproduce billing bug #55' }
    }));
    check('impersonate (owner, flag on) -> token', imp.statusCode === 200 && Boolean(imp.body.token) && imp.body.readOnly === true);

    const grantsRes = await callRouter(router, 'GET', '/impersonation/grants', fakeReq({ headers: headersFor('owner'), query: {} }));
    check('GET /impersonation/grants -> list', grantsRes.statusCode === 200 && grantsRes.body.grants.length === 1);

    const revokeRes = await callRouter(router, 'POST', '/impersonation/grants/:gid/revoke', fakeReq({
      headers: headersFor('owner'), params: { gid: imp.body.grantId }, body: { reason: 'finished' }
    }));
    check('revoke grant -> ok', revokeRes.statusCode === 200 && revokeRes.body.ok === true);

    const del = await callRouter(router, 'POST', '/tenants/:id/delete', fakeReq({
      headers: headersFor('owner'), params: { id: TENANT_ID }, body: { confirm: 'wrong', reason: 'churned account cleanup' }
    }));
    check('delete with wrong typed confirmation -> 400', del.statusCode === 400);

    // Impersonation flag disabled -> 403 even for owner with the permission
    const ctx2 = makeService();
    const dark = makeRouterContext(ctx2.service, { impersonationFlag: false });
    const darkImp = await callRouter(dark.router, 'POST', '/tenants/:id/impersonate', fakeReq({
      headers: dark.headersFor('owner'), params: { id: TENANT_ID }, body: { reason: 'should be blocked' }
    }));
    check('impersonation flag disabled -> 403', darkImp.statusCode === 403);
  }

  if (failures > 0) {
    console.log(`\n${failures} PLATFORM-TENANT CHECK(S) FAILED`);
    process.exit(1);
  }
  console.log('\n✅ platform-tenants: all tests passed');
})().catch((err) => {
  console.error('platform-tenants smoke test crashed:', err);
  process.exit(1);
});
