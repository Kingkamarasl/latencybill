const assert = require('assert');
const { validateJob } = require('../lib/automation/job-queue');

const tenantId = '11111111-1111-4111-8111-111111111111';
const deviceId = '22222222-2222-4222-8222-222222222222';
const operationId = '33333333-3333-4333-8333-333333333333';
const payload = { action: 'reboot', deviceId, operationId };

assert.deepStrictEqual(validateJob('router_recovery_check', payload, tenantId), { tenantId });
assert.throws(() => validateJob('router_recovery_check', payload, null), /tenant-scoped/);
assert.throws(() => validateJob('router_recovery_check', { ...payload, confirm: true }, tenantId), /payload/);
assert.throws(() => validateJob('router_recovery_check', { ...payload, action: 'installAnything' }, tenantId), /payload/);
assert.throws(() => validateJob('arbitrary_shell', {}, tenantId), /Unsupported/);

// Stub the RouterOS adapter: this test must never contact a physical router.
const routerPath = require.resolve('../lib/routeros-service');
require.cache[routerPath] = {
  id: routerPath,
  filename: routerPath,
  loaded: true,
  exports: {
    runAction: async (_device, action) => {
      assert.strictEqual(action, 'systemHealth');
      return { resource: { version: '7.17.2', uptime: '3d' }, identity: { name: 'test-router' }, clock: {} };
    }
  }
};
const { verifyRouterRecovery, markRouterRecoveryTimeout } = require('../lib/automation/router-recovery');

function fakePool({ operation = true } = {}) {
  const statements = [];
  const client = {
    async query(sql, params) {
      statements.push({ sql, params });
      if (/UPDATE router_operations/.test(sql)) return { rows: operation ? [{ id: operationId }] : [] };
      return { rows: [] };
    },
    release() {}
  };
  return {
    statements,
    async query(sql, params) {
      statements.push({ sql, params });
      if (/SELECT o\.id/.test(sql)) {
        return { rows: operation ? [{
          id: deviceId, tenant_id: tenantId, device_id: deviceId,
          operation_action: 'reboot', operation_status: 'dispatched',
          api_enabled: true, api_username: 'worker-test', api_password: 'encrypted',
          ip_address: '192.0.2.10', api_port: 8728, wg_enabled: false
        }] : [] };
      }
      return { rows: [] };
    },
    async connect() { return client; }
  };
}

async function main() {
  const pool = fakePool();
  const job = { tenant_id: tenantId, attempt_count: 2, payload };
  const verified = await verifyRouterRecovery(pool, job);
  assert.strictEqual(verified.verified, true);
  assert.strictEqual(verified.version, '7.17.2');
  assert(pool.statements.some(s => /UPDATE router_operations/.test(s.sql)));
  assert(pool.statements.some(s => /INSERT INTO router_operation_events/.test(s.sql)));

  const missing = await verifyRouterRecovery(fakePool({ operation: false }), job);
  assert.strictEqual(missing.skipped, true);

  const timeoutPool = fakePool();
  assert.strictEqual(await markRouterRecoveryTimeout(timeoutPool, job, new Error('simulated timeout')), true);
  assert(timeoutPool.statements.some(s => /verification_timeout/.test(s.sql)));
  console.log('ALL ROUTER RECOVERY WORKER CHECKS PASSED');
}

main().catch(err => { console.error(err); process.exitCode = 1; });
