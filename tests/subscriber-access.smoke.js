const assert = require('assert');
const {
  validateCustomerAccessInput,
  validateActivityLimit,
  isUuid
} = require('../lib/subscriber-access');

assert.deepStrictEqual(validateCustomerAccessInput({ blocked: true, reason: 'Policy violation' }), {
  ok: true, value: { blocked: true, reason: 'Policy violation' }
});
assert.deepStrictEqual(validateCustomerAccessInput({ blocked: false }), {
  ok: true, value: { blocked: false, reason: '' }
});
for (const value of [null, [], {}, { blocked: 'true' }, { blocked: 1 }, { blocked: true, reason: 'x'.repeat(501) }]) {
  assert.strictEqual(validateCustomerAccessInput(value).ok, false, JSON.stringify(value));
}
assert.strictEqual(validateActivityLimit(undefined), 50);
assert.strictEqual(validateActivityLimit('100'), 100);
for (const value of ['0', '101', '1.5', 'abc', '-1']) {
  assert.strictEqual(validateActivityLimit(value), null, String(value));
}
assert.strictEqual(isUuid('55555555-5555-4555-8555-555555555555'), true);
assert.strictEqual(isUuid('not-a-uuid'), false);
console.log('subscriber access validation smoke tests passed');
