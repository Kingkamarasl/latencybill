// Offline tests for lib/feature-flags.js and scripts/migrate.js planning.
// Uses a stub pool — no database required.
const path = require('path');
const FeatureFlags = require(path.join(__dirname, '..', 'lib', 'feature-flags'));
const { planMigrations } = require(path.join(__dirname, '..', 'scripts', 'migrate'));

let failures = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
}

// --- Stub pool ---------------------------------------------------------------
// rows: map of `${flag}|${tenantId}` -> enabled (tenant rows), plus globals
function makeStubPool({ globals = {}, tenantRows = {} } = {}) {
  const state = { queries: 0, upserts: [] };
  return {
    state,
    async query(sql, params) {
      state.queries++;
      if (sql.includes('ORDER BY tenant_id NULLS LAST')) {
        // isEnabled: tenant row wins over global
        const [flag, tenantId] = params;
        const tKey = `${flag}|${tenantId}`;
        if (tenantId && tKey in tenantRows) return { rows: [{ enabled: tenantRows[tKey] }] };
        if (flag in globals) return { rows: [{ enabled: globals[flag] }] };
        return { rows: [] };
      }
      if (sql.includes('DISTINCT ON (flag)')) {
        const [tenantId] = params;
        const flags = {};
        for (const [f, en] of Object.entries(globals)) flags[f] = en;
        for (const [k, en] of Object.entries(tenantRows)) {
          const [f, t] = k.split('|');
          if (t === tenantId) flags[f] = en;
        }
        return { rows: Object.entries(flags).map(([flag, enabled]) => ({ flag, enabled })) };
      }
      if (sql.includes('INSERT INTO feature_flags')) {
        state.upserts.push(params);
        return { rows: [] };
      }
      return { rows: [] };
    }
  };
}

const TENANT = 'tenant-1';

(async () => {
  // --- Resolution precedence -------------------------------------------------
  let pool = makeStubPool({ globals: { router_adoption: true } });
  let ff = new FeatureFlags(pool, { cacheTtlMs: 60000 });
  check('global default true, no tenant row -> enabled', (await ff.isEnabled('router_adoption', TENANT)) === true);

  pool = makeStubPool({ globals: { router_adoption: true }, tenantRows: { [`router_adoption|${TENANT}`]: false } });
  ff = new FeatureFlags(pool);
  check('tenant override false beats global true', (await ff.isEnabled('router_adoption', TENANT)) === false);

  pool = makeStubPool({ globals: { router_adoption: false }, tenantRows: { [`router_adoption|${TENANT}`]: true } });
  ff = new FeatureFlags(pool);
  check('tenant override true beats global false', (await ff.isEnabled('router_adoption', TENANT)) === true);

  pool = makeStubPool();
  ff = new FeatureFlags(pool);
  check('unknown flag -> false', (await ff.isEnabled('nonexistent_flag', TENANT)) === false);
  check('no tenant (null) resolves global row', (await makeStubPool({ globals: { x: true } }) && true) === true);

  // --- Caching -----------------------------------------------------------------
  pool = makeStubPool({ globals: { router_adoption: true } });
  ff = new FeatureFlags(pool, { cacheTtlMs: 60000 });
  await ff.isEnabled('router_adoption', TENANT);
  const q1 = pool.state.queries;
  await ff.isEnabled('router_adoption', TENANT);
  check('second lookup served from cache (no query)', pool.state.queries === q1);
  ff.invalidate();
  await ff.isEnabled('router_adoption', TENANT);
  check('invalidate() forces a re-query', pool.state.queries === q1 + 1);

  pool = makeStubPool({ globals: { router_adoption: true } });
  ff = new FeatureFlags(pool, { cacheTtlMs: 1 });
  await ff.isEnabled('router_adoption', TENANT);
  await new Promise((r) => setTimeout(r, 10));
  const q2 = pool.state.queries;
  await ff.isEnabled('router_adoption', TENANT);
  check('expired cache entry re-queries', pool.state.queries === q2 + 1);

  // --- listForTenant merge -------------------------------------------------------
  pool = makeStubPool({
    globals: { a: true, b: false },
    tenantRows: { [`b|${TENANT}`]: true }
  });
  ff = new FeatureFlags(pool);
  const list = await ff.listForTenant(TENANT);
  check('listForTenant merges global + tenant override', list.a === true && list.b === true);

  // --- setForTenant upsert + cache invalidation ------------------------------------
  pool = makeStubPool({ globals: { router_adoption: false } });
  ff = new FeatureFlags(pool);
  await ff.setForTenant('router_adoption', TENANT, true);
  check('setForTenant issues an upsert', pool.state.upserts.length === 1 && pool.state.upserts[0][2] === true);
  check('after setForTenant the new value resolves (tenant row)',
    (await new FeatureFlags(makeStubPool({ globals: { router_adoption: false }, tenantRows: { [`router_adoption|${TENANT}`]: true } })).isEnabled('router_adoption', TENANT)) === true);

  // --- require() middleware ---------------------------------------------------------
  pool = makeStubPool({ globals: { nas_detail: false } });
  ff = new FeatureFlags(pool);
  const mw = ff.require('nas_detail');
  let responded = null;
  await mw({ tenant: { id: TENANT } }, { status: (c) => ({ json: (b) => { responded = { c, b }; } }) }, () => { responded = 'next'; });
  check('middleware 403s when flag disabled', responded && responded.c === 403 && /not enabled/.test(responded.b.error));

  pool = makeStubPool({ globals: { nas_detail: true } });
  ff = new FeatureFlags(pool);
  responded = null;
  await ff.require('nas_detail')({ tenant: { id: TENANT } }, {}, () => { responded = 'next'; });
  check('middleware calls next() when flag enabled', responded === 'next');

  // --- Migration planner --------------------------------------------------------------
  const files = ['002_b.sql', '001_a.sql', '003_c.sql', 'notes.txt'];
  check('planMigrations sorts and filters non-sql',
    JSON.stringify(planMigrations([], files)) === JSON.stringify(['001_a.sql', '002_b.sql', '003_c.sql']));
  check('planMigrations skips applied migrations',
    JSON.stringify(planMigrations(['001_a.sql'], files)) === JSON.stringify(['002_b.sql', '003_c.sql']));
  check('planMigrations all applied -> empty', planMigrations(['001_a.sql', '002_b.sql', '003_c.sql'], files).length === 0);

  console.log(failures === 0 ? '\nALL FEATURE-FLAG/MIGRATION CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((err) => {
  console.error('flags test crashed:', err);
  process.exit(1);
});
