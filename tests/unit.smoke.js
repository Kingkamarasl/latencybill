// Offline unit smoke tests: tenant resolution rules (S1) and payment
// gateway currency helpers (C13). Uses a stub pg pool — no DB required.
const path = require('path');
const jwt = require(path.join(__dirname, '..', 'node_modules', 'jsonwebtoken'));
const { TenantContext } = require(path.join(__dirname, '..', 'lib', 'tenant-middleware'));
const { PaymentGateway } = require(path.join(__dirname, '..', 'lib', 'payment-gateway'));

const SECRET = 'test-secret';
let failures = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
}

// --- Stub pool -------------------------------------------------------------
const TENANT_A = { id: 'aaaa-tenant', name: 'ISP A', subdomain: 'ispa', is_active: true };
const TENANT_B = { id: 'bbbb-tenant', name: 'ISP B', subdomain: 'ispb', is_active: true };

function makeStubPool() {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('WHERE id = $1 AND is_active')) {
        const row = [TENANT_A, TENANT_B].find(t => t.id === params[0]);
        return { rows: row ? [row] : [] };
      }
      if (sql.includes('WHERE subdomain = $1 AND is_active')) {
        const row = [TENANT_A, TENANT_B].find(t => t.subdomain === params[0]);
        return { rows: row ? [row] : [] };
      }
      if (sql.includes('ORDER BY created_at ASC LIMIT 1')) {
        return { rows: [TENANT_A] }; // default = first active
      }
      return { rows: [] };
    }
  };
}

function reqWith(token, headers = {}) {
  const h = { ...headers };
  if (token) h['authorization'] = `Bearer ${token}`;
  return { headers: h };
}

function sign(claims) {
  return jwt.sign(claims, SECRET, { expiresIn: '1h' });
}

(async () => {
  // --- TenantContext rules -------------------------------------------------
  const pool = makeStubPool();
  const ctx = new TenantContext(pool, SECRET);

  // 1. Token tenant wins; spoofed header ignored
  const customerToken = sign({ id: 'c1', role: 'customer', tenant_id: TENANT_B.id });
  let tenant = await ctx.resolve(reqWith(customerToken, { 'x-tenant-id': TENANT_A.id }));
  check('token tenant locked (X-Tenant-Id header ignored)', tenant && tenant.id === TENANT_B.id);

  // 2. Scoped admin (has tenant_id) also cannot override via header
  const scopedAdminToken = sign({ id: 'a2', role: 'admin', tenant_id: TENANT_B.id });
  tenant = await ctx.resolve(reqWith(scopedAdminToken, { 'x-tenant-id': TENANT_A.id }));
  check('scoped admin locked to token tenant', tenant && tenant.id === TENANT_B.id);

  // 3. Super-admin (role admin, no tenant_id) MAY use header override
  const superToken = sign({ id: 'a1', role: 'admin', tenant_id: null });
  tenant = await ctx.resolve(reqWith(superToken, { 'x-tenant-id': TENANT_B.id }));
  check('super-admin can switch tenant via X-Tenant-Id', tenant && tenant.id === TENANT_B.id);

  tenant = await ctx.resolve(reqWith(superToken, { 'x-tenant-subdomain': 'ispa' }));
  check('super-admin can switch tenant via subdomain', tenant && tenant.id === TENANT_A.id);

  // 4. Super-admin without headers falls back to default tenant
  tenant = await ctx.resolve(reqWith(superToken));
  check('super-admin without headers gets default tenant', tenant && tenant.id === TENANT_A.id);

  // 5. Invalid token falls back to default tenant (route auth will 401/403)
  tenant = await ctx.resolve(reqWith('garbage.token.here', { 'x-tenant-id': TENANT_B.id }));
  check('invalid token cannot select tenant via header', tenant && tenant.id === TENANT_A.id);

  // 6. Unauthenticated (login/webhooks) gets default tenant
  tenant = await ctx.resolve(reqWith(null, { 'x-tenant-id': TENANT_B.id }));
  check('unauthenticated request cannot select tenant via header', tenant && tenant.id === TENANT_A.id);

  // --- PaymentGateway currency helpers -------------------------------------
  const gw = new PaymentGateway({ currency: 'USD' });
  check('USD to smallest unit: 40 -> 4000', gw.toSmallestUnit(40, 'USD') === 4000);
  check('USD from smallest unit: 4000 -> 40', gw.fromSmallestUnit(4000, 'USD') === 40);
  check('JPY (zero-decimal) to smallest unit: 4000 -> 4000', gw.toSmallestUnit(4000, 'JPY') === 4000);
  check('JPY (zero-decimal) from smallest unit: 4000 -> 4000', gw.fromSmallestUnit(4000, 'JPY') === 4000);
  check('rounding: 19.99 -> 1999', gw.toSmallestUnit(19.99, 'USD') === 1999);

  console.log(failures === 0 ? '\nALL UNIT CHECKS PASSED' : `\n${failures} UNIT CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
})();
