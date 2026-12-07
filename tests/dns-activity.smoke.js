const assert = require('assert');
const { parseMikroTikDnsLog, normalizeIp, normalizeDomain } = require('../lib/mikrotik-dns-syslog');
const { validateDnsSettings, parseActivityHours } = require('../lib/dns-activity');

const ipv4 = parseMikroTikDnsLog('2026-12-07 10:30:00 dns query from 192.168.88.20: #12345 www.example.com. A');
assert.deepStrictEqual(ipv4, {
  clientIp: '192.168.88.20', queryId: '12345', domain: 'www.example.com', queryType: 'A'
});
const ipv6 = parseMikroTikDnsLog('dns query from [2001:db8::10]: #44 api.example.net. AAAA');
assert.strictEqual(ipv6.clientIp, '2001:db8::10');
assert.strictEqual(ipv6.queryType, 'AAAA');
assert.strictEqual(parseMikroTikDnsLog('dns query from 192.168.1.2: #1 invalid_domain!. A'), null);
assert.strictEqual(parseMikroTikDnsLog('unrelated syslog message'), null);
assert.strictEqual(normalizeIp('::ffff:192.168.1.2'), '192.168.1.2');
assert.strictEqual(normalizeIp('not-an-ip'), null);
assert.strictEqual(normalizeDomain('WWW.Example.COM.'), 'www.example.com');
assert.strictEqual(normalizeDomain('bad..example.com'), null);

assert.deepStrictEqual(validateDnsSettings({ enabled: true, retentionDays: '14' }), {
  ok: true, value: { enabled: true, retentionDays: 14 }
});
assert.strictEqual(validateDnsSettings({ enabled: 'true' }).ok, false);
assert.strictEqual(validateDnsSettings({ enabled: false, retentionDays: 0 }).ok, false);
assert.strictEqual(validateDnsSettings({ enabled: false, retentionDays: 31 }).ok, false);
assert.strictEqual(parseActivityHours(undefined), 24);
assert.strictEqual(parseActivityHours('720'), 720);
assert.strictEqual(parseActivityHours('721'), null);
assert.strictEqual(parseActivityHours('1.5'), null);

console.log('DNS activity parser and settings smoke tests passed');
