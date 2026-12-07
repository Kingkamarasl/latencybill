const assert = require('assert');
const { validateVoucherBatchInput } = require('../lib/voucher-management');\nconst planId = '55555555-5555-4555-8555-555555555555';

const valid = validateVoucherBatchInput({
  count: '25', planId: planId, amountPaid: '4.50',
  currency: 'lrd', expiresInDays: '30', batchId: 'liberia-week-1', maxUses: '2'
});
assert.strictEqual(valid.ok, true);
assert.deepStrictEqual(valid.value, {
  count: 25, maxUses: 2, amountPaid: 4.5, expiresInDays: 30,
  planId: planId, batchId: 'liberia-week-1', currency: 'LRD'
});

const defaults = validateVoucherBatchInput({ count: 1, planId: planId });
assert.strictEqual(defaults.ok, true);
assert.strictEqual(defaults.value.maxUses, 1);
assert.strictEqual(defaults.value.amountPaid, null);
assert.strictEqual(defaults.value.expiresInDays, null);
assert.strictEqual(defaults.value.batchId, null);
assert.strictEqual(defaults.value.currency, null);

for (const body of [
  { count: 0, planId },
  { count: 1.5, planId },
  { count: 1001, planId },
  { count: 1 },
  { count: 1, planId, maxUses: 0 },
  { count: 1, planId, maxUses: 1.2 },
  { count: 1, planId, amountPaid: -1 },
  { count: 1, planId, amountPaid: 'NaN' },
  { count: 1, planId, expiresInDays: 0 },
  { count: 1, planId, expiresInDays: 1.5 },
  { count: 1, planId, currency: 'US' },
  { count: 1, planId, batchId: 'x'.repeat(101) }
]) {
  assert.strictEqual(validateVoucherBatchInput(body).ok, false, JSON.stringify(body));
}

console.log('voucher management validation smoke tests passed');
