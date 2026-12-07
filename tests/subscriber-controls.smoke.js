const assert = require('assert');
const { canUnblockSubscriber, normalizeBlockReason } = require('../lib/subscriber-controls');

const now = Date.parse('2026-12-07T12:00:00Z');
const activeExpiry = { status: 'suspended', expiry_date: '2026-12-10T12:00:00Z', grace_period_days: 3 };
assert.deepStrictEqual(canUnblockSubscriber(activeExpiry, false, now), { ok: true });
assert.strictEqual(canUnblockSubscriber(activeExpiry, true, now).ok, false);
assert.match(canUnblockSubscriber(activeExpiry, true, now).error, /overdue invoice/);

const expired = { status: 'suspended', expiry_date: '2026-12-01T12:00:00Z', grace_period_days: 3 };
assert.strictEqual(canUnblockSubscriber(expired, false, now).ok, false);
assert.match(canUnblockSubscriber(expired, false, now).error, /expired/);

assert.strictEqual(canUnblockSubscriber({ status: 'active' }, false, now).ok, false);
assert.strictEqual(canUnblockSubscriber({ status: 'suspended' }, false, now).ok, true);
assert.strictEqual(normalizeBlockReason('  Staff block  '), 'Staff block');
assert.strictEqual(normalizeBlockReason('x'.repeat(300)).length, 250);
assert.strictEqual(normalizeBlockReason(null), '');

console.log('subscriber control smoke tests passed');
