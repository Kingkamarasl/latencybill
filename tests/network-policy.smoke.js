const assert = require('assert');
const {
  normalizeDomain,
  validateNetworkPolicyInput,
  policyAddressListName,
  domainAddressListName,
  buildRouterPolicyScript
} = require('../lib/network-policy');

assert.strictEqual(normalizeDomain('WWW.Example.com.'), 'www.example.com');
assert.strictEqual(normalizeDomain('example.com'), 'example.com');
for (const value of ['https://example.com', '192.168.1.1', '*.example.com', 'example', 'bad..example.com', '-bad.example.com', 'bad-.example.com']) {
  assert.strictEqual(normalizeDomain(value), null, String(value));
}

const valid = validateNetworkPolicyInput({
  name: 'School time',
  description: 'Block social networks during school hours',
  blockedDomains: ['facebook.com', 'instagram.com', 'FACEBOOK.com.']
});
assert.strictEqual(valid.ok, true);
assert.deepStrictEqual(valid.value.blockedDomains, ['facebook.com', 'instagram.com']);
for (const input of [
  null,
  { name: '', blockedDomains: [] },
  { name: 'x'.repeat(81), blockedDomains: [] },
  { name: 'Valid', blockedDomains: 'facebook.com' },
  { name: 'Valid', blockedDomains: ['https://facebook.com'] },
  { name: 'Valid', blockedDomains: ['*.facebook.com'] },
  { name: 'Valid', blockedDomains: Array.from({ length: 101 }, (_, i) => `d${i}.example.com`) }
]) {
  assert.strictEqual(validateNetworkPolicyInput(input).ok, false);
}

const policyId = '55555555-5555-4555-8555-555555555555';
assert.strictEqual(policyAddressListName(policyId), 'lbp_555555555555');
assert.match(domainAddressListName('facebook.com'), /^lbd_[a-f0-9]{12}$/);

const script = buildRouterPolicyScript([{
  id: policyId,
  name: 'Social restrictions',
  address_list_name: policyAddressListName(policyId),
  blocked_domains: ['facebook.com', 'instagram.com'],
  is_active: true
}]);
assert.match(script, /allow-remote-requests/);
assert.match(script, /type=FWD/);
assert.match(script, /match-subdomain=yes/);
assert.match(script, /src-address-list="lbp_555555555555"/);
assert.match(script, /dst-address-list="lbd_[a-f0-9]{12}"/);
assert.match(script, /LatencyBill:policy:/);
assert.match(script, /LatencyBill:domain:/);
assert.match(script, /firewall\/filter\/remove/);
assert.throws(() => buildRouterPolicyScript(Array.from({ length: 51 }, (_, i) => ({
  id: `55555555-5555-4555-8555-${String(i).padStart(12, '0')}`,
  blocked_domains: []
}))), /50 active network policies/);

console.log('network policy validation and script smoke tests passed');
