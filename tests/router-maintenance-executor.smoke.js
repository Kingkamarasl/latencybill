const assert = require('assert');
const { validateJob } = require('../lib/automation/job-queue');
const { runMaintenanceTask } = require('../lib/automation/router-maintenance-worker');

const tenantId = '11111111-1111-4111-8111-111111111111';
const taskId = '22222222-2222-4222-8222-222222222222';
const windowId = '33333333-3333-4333-8333-333333333333';
const deviceId = '44444444-4444-4444-8444-444444444444';

function job() {
  return {
    tenant_id: tenantId,
    payload: { taskId, windowId, deviceId },
    attempt_count: 1
  };
}

function mockPool(taskOverrides = {}) {
  const calls = [];
  const task = {
    task_id: taskId,
    tenant_id: tenantId,
    window_id: windowId,
    device_id: deviceId,
    task_type: 'routerboard_upgrade',
    execution_status: 'queued',
    window_status: 'planned',
    approval_status: 'approved',
    starts_at: new Date(Date.now() - 60_000).toISOString(),
    ends_at: new Date(Date.now() + 60_000).toISOString(),
    approved_by: null,
    id: deviceId,
    api_enabled: false
  };
  async function query(sql, params) {
    calls.push({ sql, params });
    if (sql.includes('SELECT t.id AS task_id')) return { rows: [{ ...task, ...taskOverrides }] };
    if (sql.includes('UPDATE router_maintenance_tasks')) return { rows: [{ id: taskId, execution_status: params[0] }] };
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql.trim())) return { rows: [] };
    throw new Error('Unexpected SQL in smoke test: ' + sql.slice(0, 100));
  }
  return {
    calls,
    query,
    async connect() {
      return { query, release() {} };
    }
  };
}

async function main() {
  assert.strictEqual(validateJob('router_maintenance_task', {
    taskId, windowId, deviceId
  }, tenantId).tenantId, tenantId);
  assert.throws(() => validateJob('router_maintenance_task', {
    taskId, windowId, deviceId, extra: true
  }, tenantId), /Invalid maintenance task job payload/);
  assert.throws(() => validateJob('router_maintenance_task', {
    taskId, windowId
  }, tenantId), /Invalid maintenance task job payload/);

  const pool = mockPool();
  const result = await runMaintenanceTask(pool, job());
  assert.strictEqual(result.manualReview, true);
  assert.match(result.reason, /not supported/);
  assert(pool.calls.some((call) => call.sql.includes("SET execution_status = $1")));
  assert.strictEqual(pool.calls.some((call) => call.sql.includes('INSERT INTO router_operations')), false);

  const unapprovedPool = mockPool({ approval_status: 'pending' });
  const unapproved = await runMaintenanceTask(unapprovedPool, job());
  assert.strictEqual(unapproved.skipped, true);
  assert.strictEqual(unapproved.reason, 'Window is not active and approved');
  assert.strictEqual(unapprovedPool.calls.some((call) => call.sql.includes('INSERT INTO router_operations')), false);

  const replayPool = mockPool({ execution_status: 'running' });
  const replay = await runMaintenanceTask(replayPool, job());
  assert.strictEqual(replay.manualReview, true);
  assert.match(replay.reason, /Prior execution/);
  assert.strictEqual(replayPool.calls.some((call) => call.sql.includes('INSERT INTO router_operations')), false);

  console.log('router maintenance executor smoke tests passed');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
