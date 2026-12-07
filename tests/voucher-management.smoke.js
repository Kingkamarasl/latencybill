const assert = require('assert');
const { validateVoucherBatchInput } = require('../lib/voucher-management');

const valid = validateVoucherBatchInput({
  count: '25', planId: 'plan-uuid', amountPaid: '4.50',
  currency: 'lrd', expiresInDays: '30', batchId: 'liberia-week-1', maxUses: '2'
});
assert.strictEqual(valid.ok, true);
assert.deepStrictEqual(valid.value, {
  count: 25, maxUses: 2, amountPaid: 4.5, expiresInDays: 30,
  planId: 'plan-uuid', batchId: 'liberia-week-1', currency: 'LRD'
});

const defaults = validateVoucherBatchInput({ count: 1, planId: 'plan-uuid' });
assert.strictEqual(defaults.ok, true);
assert.strictEqual(defaults.value.maxUses, 1);
assert.strictEqual(defaults.value.amountPaid, null);
assert.strictEqual(defaults.value.expiresInDays, null);
assert.strictEqual(defaults.value.batchId, null);
assert.strictEqual(defaults.value.currency, null);

for (const body of [
  { count: 0, planId: 'p' },
  { count: 1.5, planId: 'p' },
  { count: 1001, planId: 'p' },
  { count: 1 },
  { count: 1, planId: 'p', maxUses: 0 },
  { count: 1, planId: 'p', maxUses: 1.2 },
  { count: 1, planId: 'p', amountPaid: -1 },
  { count: 1, planId: 'p', amountPaid: 'NaN' },
  { count: 1, planId: 'p', expiresInDays: 0 },
  { count: 1, planId: 'p', expiresInDays: 1.5 },
  { count: 1, planId: 'p', currency: 'US' },
  { count: 1, planId: 'p', batchId: 'x'.repeat(101) }
]) {
  assert.strictEqual(validateVoucherBatchInput(body).ok, false, JSON.stringify(body));
}

console.log('voucher management validation smoke tests passed');
