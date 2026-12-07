const assert = require('assert');
const { validateJob, ALLOWED_JOB_KEYS } = require('../lib/automation/job-queue');

assert.ok(ALLOWED_JOB_KEYS.has('expiry_cron'));
assert.deepEqual(validateJob('expiry_cron', {}), { tenantId: null });
const tenantId = '123e4567-e89b-42d3-a456-426614174000';
assert.deepEqual(validateJob('expiry_cron', { tenantId }, tenantId), { tenantId });
assert.throws(() => validateJob('unknown_job', {}), /Unsupported automation job type/);
assert.throws(() => validateJob('expiry_cron', { command: 'rm -rf' }), /Unsupported job payload field/);
assert.throws(() => validateJob('expiry_cron', { tenantId: 'not-a-uuid' }), /Invalid tenantId/);
assert.throws(() => validateJob('expiry_cron', { tenantId }, '123e4567-e89b-42d3-a456-426614174001'), /does not match/);
console.log('ALL AUTOMATION QUEUE SMOKE TESTS PASSED');
