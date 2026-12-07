'use strict';

const { parseNetflowV9, parseIpfix } = require('../lib/netflow-template');

let failures = 0;
function check(name, condition) {
  console.log((condition ? 'PASS' : 'FAIL') + '  ' + name);
  if (!condition) failures++;
}

function makeTemplateSet(setId) {
  const fields = [
    [8, 4], [12, 4], [2, 4], [1, 4], [4, 1], [7, 2], [11, 2], [152, 8], [153, 8]
  ];
  const length = 4 + 4 + fields.length * 4;
  const set = Buffer.alloc(length);
  set.writeUInt16BE(setId, 0);
  set.writeUInt16BE(length, 2);
  set.writeUInt16BE(256, 4);
  set.writeUInt16BE(fields.length, 6);
  let offset = 8;
  for (const [id, size] of fields) {
    set.writeUInt16BE(id, offset);
    set.writeUInt16BE(size, offset + 2);
    offset += 4;
  }
  return set;
}

function makeDataSet() {
  const recordLength = 37;
  const set = Buffer.alloc(4 + recordLength);
  set.writeUInt16BE(256, 0);
  set.writeUInt16BE(set.length, 2);
  const o = 4;
  set.set([10, 1, 2, 3], o);
  set.set([1, 1, 1, 1], o + 4);
  set.writeUInt32BE(9, o + 8);
  set.writeUInt32BE(2048, o + 12);
  set.writeUInt8(6, o + 16);
  set.writeUInt16BE(51515, o + 17);
  set.writeUInt16BE(443, o + 19);
  set.writeBigUInt64BE(1765000000000n, o + 21);
  set.writeBigUInt64BE(1765000005000n, o + 29);
  return set;
}

function makeV9(set) {
  const packet = Buffer.alloc(20 + set.length);
  packet.writeUInt16BE(9, 0);
  packet.writeUInt16BE(1, 2);
  packet.writeUInt32BE(900000, 4);
  packet.writeUInt32BE(1765000010, 8);
  packet.writeUInt32BE(42, 12);
  packet.writeUInt32BE(7, 16);
  set.copy(packet, 20);
  return packet;
}

function makeIpfix(set) {
  const packet = Buffer.alloc(16 + set.length);
  packet.writeUInt16BE(10, 0);
  packet.writeUInt16BE(packet.length, 2);
  packet.writeUInt32BE(1765000010, 4);
  packet.writeUInt32BE(42, 8);
  packet.writeUInt32BE(7, 12);
  set.copy(packet, 16);
  return packet;
}

try {
  const v9Cache = new Map();
  const v9Template = parseNetflowV9(makeV9(makeTemplateSet(0)), v9Cache);
  check('learns NetFlow v9 templates', v9Template.templates.length === 1 && v9Cache.has('9:256'));
  const v9Flow = parseNetflowV9(makeV9(makeDataSet()), v9Cache).flows[0];
  check('decodes NetFlow v9 IPv4 endpoints and transport ports', v9Flow.srcAddress === '10.1.2.3' &&
    v9Flow.dstAddress === '1.1.1.1' && v9Flow.srcPort === 51515 && v9Flow.dstPort === 443);
  check('decodes NetFlow v9 packet/byte counters and protocol', v9Flow.packets === 9 &&
    v9Flow.bytes === 2048 && v9Flow.protocol === 6);
  check('decodes millisecond flow timestamps', v9Flow.startedAt instanceof Date &&
    v9Flow.endedAt instanceof Date && v9Flow.startedAt.getTime() === 1765000000000);

  const ipfixCache = new Map();
  const ipfixTemplate = parseIpfix(makeIpfix(makeTemplateSet(2)), ipfixCache);
  check('learns IPFIX templates independently from v9 templates', ipfixTemplate.templates.length === 1 &&
    ipfixCache.has('10:256') && !ipfixCache.has('9:256'));
  const ipfixFlow = parseIpfix(makeIpfix(makeDataSet()), ipfixCache).flows[0];
  check('decodes IPFIX data sets using previously learned templates',
    ipfixFlow.srcAddress === '10.1.2.3' && ipfixFlow.bytes === 2048 && ipfixFlow.dstPort === 443);

  const ipv6Cache = new Map();
  const ipv6Fields = Buffer.alloc(4 + 4 + 2 * 4);
  ipv6Fields.writeUInt16BE(2, 0);
  ipv6Fields.writeUInt16BE(ipv6Fields.length, 2);
  ipv6Fields.writeUInt16BE(300, 4);
  ipv6Fields.writeUInt16BE(2, 6);
  ipv6Fields.writeUInt16BE(27, 8);
  ipv6Fields.writeUInt16BE(16, 10);
  ipv6Fields.writeUInt16BE(28, 12);
  ipv6Fields.writeUInt16BE(16, 14);
  parseIpfix(makeIpfix(ipv6Fields), ipv6Cache);
  const ipv6Record = Buffer.alloc(4 + 32);
  ipv6Record.writeUInt16BE(300, 0);
  ipv6Record.writeUInt16BE(ipv6Record.length, 2);
  ipv6Record.set(Buffer.from('20010db8000000000000000000000001','hex'), 4);
  ipv6Record.set(Buffer.from('20010db8000000000000000000000002','hex'), 20);
  const ipv6Flow = parseIpfix(makeIpfix(ipv6Record), ipv6Cache).flows[0];
  check('normalizes IPv6 flow endpoints', ipv6Flow.srcAddress === '2001:db8::1' &&
    ipv6Flow.dstAddress === '2001:db8::2');

  let rejected = false;
  const bad = makeIpfix(makeDataSet());
  bad.writeUInt16BE(bad.length - 1, 2);
  try { parseIpfix(bad, ipfixCache); } catch (_) { rejected = true; }
  check('rejects inconsistent IPFIX message lengths', rejected);
} catch (error) {
  console.error('NetFlow template test crashed:', error);
  failures++;
}

if (failures) {
  console.error(failures + ' TEMPLATE DECODER CHECK(S) FAILED');
  process.exit(1);
}
console.log('ALL TEMPLATE DECODER CHECKS PASSED');
