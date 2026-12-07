const assert = require('assert');
const { compareRouterOSVersions } = require('../lib/routeros-service');

assert.strictEqual(compareRouterOSVersions('7.17.2', '7.18.1'), -1);
assert.strictEqual(compareRouterOSVersions('7.18.1', '7.17.2'), 1);
assert.strictEqual(compareRouterOSVersions('7.18.1', '7.18.1'), 0);
assert.strictEqual(compareRouterOSVersions('6.49.18', '6.49.20'), -1);
assert.strictEqual(compareRouterOSVersions('6.49.18', '7.1'), -1);
assert.strictEqual(compareRouterOSVersions('7.18.1 (stable)', '7.18.1'), 0);
assert.strictEqual(compareRouterOSVersions(null, '7.18.1'), null);
assert.strictEqual(compareRouterOSVersions('unknown', '7.18.1'), null);

console.log('ALL ROUTEROS VERSION COMPARISON CHECKS PASSED');
