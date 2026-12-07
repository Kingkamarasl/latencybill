const assert = require('node:assert/strict');
const express = require('express');
const { registerPlatformAutomationRoutes, safeError } = require('../routes/platform/automation');
const { makePlatformGuards } = require('../routes/platform/guards');

const RUN_ID = '3c4b1a4e-2f6a-4f8a-9d71-4f9a1c2b3d4e';
const calls = [];
const pool = {
  async query(sql, params = []) {
    calls.push({ sql, params });
    if (sql.includes('FROM automation_jobs')) return { rows: [{ queued: 2, running: 1, dead: 1, oldest_queued_at: null }] };
    if (sql.includes('COUNT(*) FILTER')) return { rows: [{ runs_24h: 4, running: 1, queued: 0, failed_24h: 1, failed_total: 2, last_run_at: null }] };
    if (sql.includes('WHERE status = \'failed\'') && sql.includes('LIMIT 5')) return { rows: [{ id: RUN_ID, job_key: 'expiry_cron', scope_key: 'all-tenants', status: 'failed', error_message: 'token=abc123', created_at: new Date() }] };
    if (sql.includes('GROUP BY job_key')) return { rows: [{ job_key: 'expiry_cron', runs_24h: 4, failed_24h: 1, last_run_at: null }] };
    if (sql.includes('WHERE id = $1')) return { rows: [{ id: RUN_ID, job_key: 'expiry_cron', scope_key: 'all-tenants', status: 'failed', error_message: 'password=hunter2', result: null }] };
    return { rows: [] };
  }
};
const staff = { id: 'staff-1', email: 'ops@example.test' };
let allowed = true;
const authService = { resolveStaffSession: async () => ({ staff, sessionId: 's1', expiresAt: new Date() }) };
const rbac = { can: async (_id, perms) => allowed && perms.every((p) => p === 'jobs.view') };
const guards = makePlatformGuards({ authService, rbac });
const router = express.Router();
registerPlatformAutomationRoutes(router, { pool, auditService: null, guards });

function makeRes(done) {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; if (done) done(); return this; }
  };
}
async function call(method, path, req = {}) {
  const layer = router.stack.find((item) => item.route && item.route.path === path && item.route.methods[method.toLowerCase()]);
  assert.ok(layer, `route exists: ${method} ${path}`);
  const stack = layer.route.stack;
  const request = { method, params: req.params || {}, query: req.query || {}, headers: {}, ip: '127.0.0.1', ...req };
  let index = 0;
  const res = await new Promise((resolve, reject) => {
    const response = makeRes(() => resolve(response));
    const next = (err) => {
      if (err) return reject(err);
      const handler = stack[index++];
      if (!handler) return resolve();
      try {
        const value = handler.handle(request, response, next);
        if (value && typeof value.then === 'function') value.catch(reject);
      } catch (err) { reject(err); }
    };
    next();
  });
  return res;
}
(async () => {
  assert.equal(safeError('Authorization: Bearer abc123'), 'Authorization: Bearer [redacted]');
  assert.equal(safeError('{\"token\":\"secret-value\"}'), '{\"token\":\"[redacted]\"}');

  const summary = await call('GET', '/automation/summary');
  assert.equal(summary.statusCode, 200);
  assert.equal(summary.body.metrics.runs_24h, 4);
  assert.equal(summary.body.queue.dead, 1);
  assert.equal(summary.body.recentFailures[0].error_message, 'token=[redacted]');

  const detail = await call('GET', '/automation/jobs/:id', { params: { id: RUN_ID } });
  assert.equal(detail.statusCode, 200);
  assert.equal(detail.body.job.error_message, 'password=[redacted]');

  const invalidQueueFilter = await call('GET', '/automation/queue', { query: { status: 'unknown' } });
  assert.equal(invalidQueueFilter.statusCode, 400);
  const queue = await call('GET', '/automation/queue', { query: { status: 'dead' } });
  assert.equal(queue.statusCode, 200);

  const invalidId = await call('GET', '/automation/jobs/:id', { params: { id: 'not-a-uuid' } });
  assert.equal(invalidId.statusCode, 400);

  const invalidFilter = await call('GET', '/automation/jobs', { query: { status: 'unknown' } });
  assert.equal(invalidFilter.statusCode, 400);
  const invalidCursor = await call('GET', '/automation/jobs', { query: { cursor: 'not-a-cursor' } });
  assert.equal(invalidCursor.statusCode, 400);
  const list = await call('GET', '/automation/jobs', { query: { status: 'failed', limit: '10' } });
  assert.equal(list.statusCode, 200);
  assert.ok(calls.some((entry) => entry.sql.includes('ORDER BY created_at DESC, id DESC')));

  allowed = false;
  const forbidden = await call('GET', '/automation/summary');
  assert.equal(forbidden.statusCode, 403);
  const forbiddenQueue = await call('GET', '/automation/queue');
  assert.equal(forbiddenQueue.statusCode, 403);

  console.log('platform-automation: all checks passed');
})().catch((err) => { console.error(err); process.exit(1); });
