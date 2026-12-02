/**
 * Offline tests for the platform audit trail (stage 2):
 * lib/platform-audit.js (hash chain, redaction, search, CSV, verify),
 * routes/platform/audit.js (permissions), migration 006 enforcement clauses.
 * In-memory fake pool — no database required.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const {
  PlatformAuditService, GENESIS_HASH, computeEntryHash, canonicalJson, redactSecrets, toCsv, CSV_COLUMNS
} = require(path.join(__dirname, '..', 'lib', 'platform-audit'));
const { createPlatformAdminRouter } = require(path.join(__dirname, '..', 'routes', 'platform', 'auth'));
const { hashToken } = require(path.join(__dirname, '..', 'lib', 'auth-v2'));
const { ADMIN_SESSION_COOKIE, ADMIN_CSRF_COOKIE } = require(path.join(__dirname, '..', 'lib', 'platform-auth'));

let failures = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
}

// --- Fake pool -------------------------------------------------------------------
function makeFakeAuditDb({ failInsertOnce = false } = {}) {
  const db = {
    rows: [],
    nextId: 1,
    failInsertOnce,
    queries: 0
  };
  const clone = (row) => (row ? JSON.parse(JSON.stringify(row)) : row);

  function search(params) {
    const [action, actorId, entityType, entityId, tenantId, from, to, beforeId, limit] = params;
    let out = db.rows.filter((r) => {
      if (action && !r.action.toLowerCase().includes(String(action).toLowerCase())) return false;
      if (actorId && r.actor_id !== actorId) return false;
      if (entityType && r.entity_type !== entityType) return false;
      if (entityId && r.entity_id !== entityId) return false;
      if (tenantId && r.tenant_id !== tenantId) return false;
      if (from && new Date(r.occurred_at) < new Date(from)) return false;
      if (to && new Date(r.occurred_at) > new Date(to)) return false;
      if (beforeId && !(Number(r.id) < Number(beforeId))) return false;
      return true;
    });
    out = out.slice().sort((a, b) => Number(b.id) - Number(a.id)).slice(0, limit);
    return out.map(clone);
  }

  const client = {
    async query(sql, params = []) {
      db.queries++;
      const s = sql.replace(/\s+/g, ' ').trim();
      if (/^(BEGIN|COMMIT|ROLLBACK)/.test(s)) return { rows: [] };
      if (s.includes('pg_advisory_xact_lock')) return { rows: [{ pg_advisory_xact_lock: '' }] };
      if (s.includes('SELECT entry_hash FROM platform_audit_log ORDER BY id DESC')) {
        const last = db.rows[db.rows.length - 1];
        return { rows: last ? [{ entry_hash: last.entry_hash }] : [] };
      }
      if (s.includes('INSERT INTO platform_audit_log')) {
        if (db.failInsertOnce) {
          db.failInsertOnce = false;
          const err = new Error('duplicate key value violates unique constraint');
          err.code = '23505';
          throw err;
        }
        const prevHash = params[13];
        if (db.rows.some((r) => r.prev_hash === prevHash)) {
          const err = new Error('duplicate key value violates unique constraint');
          err.code = '23505';
          throw err;
        }
        const row = {
          id: String(db.nextId++),
          occurred_at: params[0], actor_type: params[1], actor_id: params[2],
          actor_email: params[3], action: params[4], entity_type: params[5],
          entity_id: params[6], tenant_id: params[7],
          before_state: params[8] === null ? null : JSON.parse(params[8]),
          after_state: params[9] === null ? null : JSON.parse(params[9]),
          reason: params[10], ip_address: params[11], user_agent: params[12],
          prev_hash: params[13], entry_hash: params[14]
        };
        db.rows.push(row);
        return { rows: [{ id: row.id, entry_hash: row.entry_hash }] };
      }
      throw new Error(`Fake DB: unhandled client query: ${s}`);
    },
    release() {}
  };

  const pool = {
    async query(sql, params = []) {
      db.queries++;
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s.includes('FROM platform_audit_log WHERE ($1::text IS NULL OR action ILIKE')) {
        return { rows: search(params) };
      }
      if (s.includes('WHERE id > $1 ORDER BY id ASC')) {
        const cursor = Number(params[0]);
        const limit = Number(params[1]);
        return { rows: db.rows.filter((r) => Number(r.id) > cursor).slice(0, limit).map(clone) };
      }
      throw new Error(`Fake DB: unhandled pool query: ${s}`);
    },
    async connect() { return client; }
  };

  return { db, pool };
}

// --- Router harness ------------------------------------------------------------------
function fakeFlags(enabled) {
  return {
    require() {
      return (req, res, nextFn) => {
        if (!enabled) return res.status(403).json({ error: 'disabled' });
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

function fakeReq({ headers = {}, body = null, ip = '10.0.0.1', method = 'GET', query = {} } = {}) {
  return { method, headers, body, ip, query, get: (h) => headers[String(h).toLowerCase()] || undefined };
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

/** Minimal staff-session fake for router tests (owner + analyst seeded like migration 005). */
function makeRouterContext(auditDb) {
  const ownerId = 'aaaaaaaa-0000-0000-0000-000000000001';
  const analystId = 'aaaaaaaa-0000-0000-0000-000000000002';
  const ownerRoleId = 'bbbbbbbb-0000-0000-0000-000000000001';
  const analystRoleId = 'bbbbbbbb-0000-0000-0000-000000000002';
  const ownerPerms = ['audit.view', 'audit.export', 'staff.view', 'staff.manage', 'roles.manage'];
  const analystPerms = ['audit.view', 'tenants.view']; // no audit.export (mirrors migration 005)
  const tokens = { owner: 'owner-token', analyst: 'analyst-token' };

  const authService = {
    async resolveStaffSession(req) {
      const cookie = (req.headers.cookie || '');
      const m = cookie.match(new RegExp(`${ADMIN_SESSION_COOKIE}=([^;]+)`));
      if (!m) return null;
      const who = m[1] === tokens.owner ? ownerId : m[1] === tokens.analyst ? analystId : null;
      if (!who) return null;
      return { staff: { id: who, email: `${who.slice(0, 5)}@netbill.test`, status: 'active' }, sessionId: 'sess-1' };
    }
  };
  const rbac = {
    async can(staffId, perms) {
      const held = staffId === ownerId ? ownerPerms : analystPerms;
      return perms.every((p) => held.includes(p));
    }
  };
  const csrf = 'csrf-token';
  const cookieFor = (who) => `${ADMIN_SESSION_COOKIE}=${tokens[who]}; ${ADMIN_CSRF_COOKIE}=${csrf}`;
  return { authService, rbac, csrf, cookieFor, ownerId, analystId, ownerRoleId, analystRoleId, tokens,
    pool: auditDb.pool };
}

// =============================================================================
(async () => {
  // --- Migration file sanity ------------------------------------------------------
  const migration = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'migrations', '006_platform_audit.sql'), 'utf8');
  check('migration creates platform_audit_log', migration.includes('CREATE TABLE IF NOT EXISTS platform_audit_log'));
  check('migration blocks UPDATE at DB level', migration.includes('BEFORE UPDATE ON platform_audit_log'));
  check('migration blocks DELETE at DB level', migration.includes('BEFORE DELETE ON platform_audit_log'));
  check('migration blocks TRUNCATE at DB level', migration.includes('BEFORE TRUNCATE ON platform_audit_log'));
  check('migration revokes mutation rights from PUBLIC', migration.includes('REVOKE UPDATE, DELETE, TRUNCATE ON platform_audit_log FROM PUBLIC'));
  check('migration enforces linear chain (unique prev_hash)', /CREATE UNIQUE INDEX[\s\S]*?\(prev_hash\)/.test(migration));
  check('migration has reason column', migration.includes('reason       TEXT') || migration.includes('reason TEXT'));
  check('migration documents rollback', migration.includes('Rollback'));

  // --- Pure helpers -----------------------------------------------------------------
  check('canonicalJson is key-order independent',
    canonicalJson({ b: 1, a: { d: [1, { f: 1, e: 2 }] } }) === canonicalJson({ a: { d: [1, { e: 2, f: 1 }] }, b: 1 }));
  check('redactSecrets masks sensitive keys', (() => {
    const r = redactSecrets({ email: 'a@b.c', password: 'x', nested: { api_password: 'y', token_hash: 'z', keep: 1 } });
    return r.email === 'a@b.c' && r.password === '[redacted]' && r.nested.api_password === '[redacted]' &&
      r.nested.token_hash === '[redacted]' && r.nested.keep === 1;
  })());
  check('redactSecrets handles arrays + null', redactSecrets([{ secret: 's' }, null])[0].secret === '[redacted]');
  const rowA = { occurred_at: '2026-12-02T12:00:00.000Z', actor_type: 'platform_staff', actor_id: 'a1', actor_email: 'a@b.c', action: 'x.y', entity_type: null, entity_id: null, tenant_id: null, before_state: null, after_state: null, reason: null, ip_address: null, user_agent: null };
  check('computeEntryHash deterministic', computeEntryHash(GENESIS_HASH, rowA) === computeEntryHash(GENESIS_HASH, { ...rowA }));
  check('computeEntryHash depends on prev_hash', computeEntryHash(GENESIS_HASH, rowA) !== computeEntryHash('f'.repeat(64), rowA));
  check('computeEntryHash detects content change', computeEntryHash(GENESIS_HASH, rowA) !== computeEntryHash(GENESIS_HASH, { ...rowA, action: 'x.z' }));

  // --- CSV ---------------------------------------------------------------------------
  const csv = toCsv([{ id: '1', occurred_at: 't', action: 'a,b', reason: 'say "hi"\nnext', entry_hash: 'h' }]);
  check('CSV has header row', csv.split('\r\n')[0] === CSV_COLUMNS.join(','));
  check('CSV escapes commas, quotes and newlines', csv.includes('"a,b"') && csv.includes('"say ""hi""\nnext"'));

  // --- Chain behavior ------------------------------------------------------------------
  {
    const { db, pool } = makeFakeAuditDb();
    const svc = new PlatformAuditService(pool);

    const r1 = await svc.log({ action: 'platform_staff.create', actorId: 'a1', actorEmail: 'a@n.test', after: { email: 'x@y.z', password: 'should-not-store' }, reason: 'first owner', ipAddress: '10.0.0.1' });
    check('first row chains from genesis', db.rows[0].prev_hash === GENESIS_HASH);
    check('log returns id + entry_hash', Boolean(r1.id && /^[0-9a-f]{64}$/.test(r1.entry_hash)));
    check('secrets redacted before storage', db.rows[0].after_state.password === '[redacted]' && db.rows[0].after_state.email === 'x@y.z');
    check('reason + ip persisted', db.rows[0].reason === 'first owner' && db.rows[0].ip_address === '10.0.0.1');

    await svc.log({ action: 'platform_staff.update', actorId: 'a1', before: { status: 'active' }, after: { status: 'suspended' }, reason: 'left company' });
    await svc.log({ action: 'platform.login', actorId: 'a2', actorEmail: 'b@n.test', entityType: 'staff_session', entityId: 's9' });
    check('chain links prev->entry across rows', db.rows[1].prev_hash === db.rows[0].entry_hash && db.rows[2].prev_hash === db.rows[1].entry_hash);

    let verify = await svc.verifyChain();
    check('verifyChain ok on intact chain', verify.ok === true && verify.checked === 3);

    // Tamper: alter a stored action -> hash mismatch detected
    db.rows[1].action = 'platform_staff.TAMPERED';
    verify = await svc.verifyChain();
    check('tampered content detected with firstBadId', verify.ok === false && verify.firstBadId === db.rows[1].id && verify.problem.includes('entry_hash'));

    // Restore, then break the link instead
    db.rows[1].action = 'platform_staff.update';
    db.rows[1].prev_hash = 'e'.repeat(64);
    verify = await svc.verifyChain();
    check('broken prev_hash link detected', verify.ok === false && verify.firstBadId === db.rows[1].id && verify.problem.includes('prev_hash'));
    db.rows[1].prev_hash = db.rows[0].entry_hash;

    check('verifyChain ok again after restore', (await svc.verifyChain()).ok === true);

    // Chain-tip race: unique prev_hash violation triggers retry with fresh tail
    const { db: db2, pool: pool2 } = makeFakeAuditDb({ failInsertOnce: true });
    const svc2 = new PlatformAuditService(pool2);
    const raced = await svc2.log({ action: 'race.test' });
    check('chain-tip race (23505) retried transparently', Boolean(raced.id) && db2.rows.length === 1);

    // Empty table verifies
    const { pool: pool3 } = makeFakeAuditDb();
    check('empty chain verifies ok', (await new PlatformAuditService(pool3).verifyChain()).ok === true);

    // --- Search ------------------------------------------------------------------------
    const byAction = await svc.search({ action: 'staff.update' });
    check('search by action substring', byAction.entries.length === 1 && byAction.entries[0].action === 'platform_staff.update');
    const byActor = await svc.search({ actorId: 'a2' });
    check('search by actor', byActor.entries.length === 1 && byActor.entries[0].actor_email === 'b@n.test');
    const byEntity = await svc.search({ entityType: 'staff_session', entityId: 's9' });
    check('search by entity type+id', byEntity.entries.length === 1);
    const page1 = await svc.search({ limit: 2 });
    check('search paginates DESC with cursor', page1.entries.length === 2 && page1.entries[0].id === '3' && page1.nextCursor === '2');
    const page2 = await svc.search({ limit: 2, beforeId: page1.nextCursor });
    check('cursor page returns remainder', page2.entries.length === 1 && page2.entries[0].id === '1' && page2.nextCursor === null);
    const none = await svc.search({ action: 'does.not.exist' });
    check('search miss returns empty', none.entries.length === 0);

    // --- Export --------------------------------------------------------------------------
    const exported = await svc.exportCsv({});
    check('export includes header + all rows', exported.split('\r\n').length === 4 && exported.startsWith(CSV_COLUMNS.join(',')));
  }

  // --- Routes: permissions ---------------------------------------------------------------
  {
    const { db, pool } = makeFakeAuditDb();
    const svc = new PlatformAuditService(pool);
    await svc.log({ action: 'platform_staff.create', actorId: 'a1', after: { email: 'x@y.z' } });
    await svc.log({ action: 'platform.login', actorId: 'a1', entityType: 'staff_session', entityId: 's1' });

    const ctx = makeRouterContext({ pool });
    const router = createPlatformAdminRouter({
      authService: ctx.authService, rbac: ctx.rbac, featureFlags: fakeFlags(true),
      config: { sessionTtlHours: 8, cookieSecure: false }, auditService: svc
    });

    const asOwner = { headers: { cookie: ctx.cookieFor('owner') } };
    const asAnalyst = { headers: { cookie: ctx.cookieFor('analyst') } };

    const unauth = await callRouter(router, 'GET', '/audit', fakeReq());
    check('GET /audit without session -> 401', unauth.statusCode === 401);

    const list = await callRouter(router, 'GET', '/audit', fakeReq({ ...asOwner, query: { action: 'login' } }));
    check('GET /audit (owner) -> 200 + filtered entries', list.statusCode === 200 && list.body.entries.length === 1);

    const analystList = await callRouter(router, 'GET', '/audit', fakeReq({ ...asAnalyst, query: {} }));
    check('GET /audit (analyst, has audit.view) -> 200', analystList.statusCode === 200 && analystList.body.entries.length === 2);

    const analystExport = await callRouter(router, 'GET', '/audit/export', fakeReq({ ...asAnalyst, query: {} }));
    check('GET /audit/export without audit.export -> 403', analystExport.statusCode === 403);

    const ownerExport = await callRouter(router, 'GET', '/audit/export', fakeReq({ ...asOwner, query: {} }));
    check('GET /audit/export (owner) -> CSV attachment',
      ownerExport.statusCode === 200 &&
      String(ownerExport.headers['Content-Type']).includes('text/csv') &&
      String(ownerExport.headers['Content-Disposition']).includes('attachment') &&
      String(ownerExport.body).startsWith('id,occurred_at'));

    const verifyRes = await callRouter(router, 'GET', '/audit/verify', fakeReq({ ...asOwner, query: {} }));
    check('GET /audit/verify -> chain ok', verifyRes.statusCode === 200 && verifyRes.body.ok === true && verifyRes.body.checked === 2);
  }

  if (failures > 0) {
    console.log(`\n${failures} PLATFORM-AUDIT CHECK(S) FAILED`);
    process.exit(1);
  }
  console.log('\n✅ platform-audit: all tests passed');
})().catch((err) => {
  console.error('platform-audit smoke test crashed:', err);
  process.exit(1);
});
