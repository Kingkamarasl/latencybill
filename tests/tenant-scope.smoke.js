const { tenantScopedEnvironment } = require('../lib/automation/tenant-scope');

let failures = 0;
function check(name, condition) {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}`);
  if (!condition) failures++;
}

const inherited = { NODE_ENV: 'test', TENANT_ID: 'platform-wide-tenant' };
const scoped = tenantScopedEnvironment(inherited, 'tenant-123');
check('authenticated tenant overrides inherited TENANT_ID', scoped.TENANT_ID === 'tenant-123');
check('other environment variables are preserved', scoped.NODE_ENV === 'test');
check('input environment is not mutated', inherited.TENANT_ID === 'platform-wide-tenant');

let rejectedMissing = false;
try { tenantScopedEnvironment(inherited, null); } catch (_) { rejectedMissing = true; }
check('missing tenant is rejected', rejectedMissing);

let rejectedBlank = false;
try { tenantScopedEnvironment(inherited, '   '); } catch (_) { rejectedBlank = true; }
check('blank tenant is rejected', rejectedBlank);

if (failures) {
  console.error(`${failures} TENANT SCOPE CHECK(S) FAILED`);
  process.exit(1);
}
console.log('ALL TENANT SCOPE CHECKS PASSED');
